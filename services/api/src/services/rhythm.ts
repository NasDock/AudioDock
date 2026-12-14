/**
 * 曲目节奏包络（动感光晕皮肤）服务端缓存与离线生成。
 *
 * 数据流：
 * - audiodock 自有曲库：GET 未命中时异步 ffmpeg 解码生成（pending → ready）；
 * - 第三方源（subsonic/emby/fnos/ugreen/audiobookshelf）：服务端拿不到媒体流
 *   （凭证在端侧），只能吃 desktop 本地解码后的回传（POST upsert）；
 * - 生成失败记 failedKeys（10 分钟冷却），GET 返回 unsupported，
 *   让 CORS 安全的 desktop 端接管本地解码回传。
 *
 * 包络格式（四端约定，勿单边改）：
 * - intervalMs = 50（20fps），bands = 8 个对数频带（中心频率见 RHYTHM_BAND_FREQS）；
 * - frames = base64(Uint8Array)，每帧 8 字节按帧顺序排列，能量按全曲 95 分位归一到 0-255。
 */
import { Injectable, Logger } from '@nestjs/common';
import { PrismaClient } from '@soundx/db';
import { spawn } from 'child_process';
import * as fs from 'fs';
import { TrackService } from './track';

export const RHYTHM_INTERVAL_MS = 50;
export const RHYTHM_BANDS = 8;
/** 8 个对数频带的中心频率（Hz），与 desktop/mobile/hm 的 Goertzel 采样约定一致 */
export const RHYTHM_BAND_FREQS = [40, 80, 160, 320, 640, 1280, 2560, 5120];
/** 分析用采样率：12kHz 足够覆盖 5.1kHz 最高频带，PCM 体积小 */
const ANALYSIS_SAMPLE_RATE = 12000;
/** 生成失败冷却时间（毫秒）：冷却内 GET 返回 unsupported，避免反复打满 CPU */
const FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
/** 上传保护：最多 3 小时包络（20fps * 3h * 8 bands ≈ 1.7MB raw / 2.3MB base64） */
const MAX_FRAMES = 20 * 60 * 60 * 3;

export interface RhythmReadyPayload {
  status: 'ready';
  intervalMs: number;
  bands: number;
  durationMs: number;
  frames: string;
}

export type RhythmQueryPayload =
  | RhythmReadyPayload
  | { status: 'pending' }
  | { status: 'unsupported' };

@Injectable()
export class RhythmService {
  private readonly logger = new Logger(RhythmService.name);
  private readonly prisma = new PrismaClient();
  /** 正在生成中的 key（去重，避免并发重复 ffmpeg） */
  private readonly pendingKeys = new Set<string>();
  /** 生成失败冷却表：key → 失败时间戳 */
  private readonly failedKeys = new Map<string, number>();

  constructor(private readonly trackService: TrackService) {}

  async query(key: string): Promise<RhythmQueryPayload> {
    const cached = await this.prisma.trackRhythm.findUnique({ where: { key } });
    if (cached) {
      return {
        status: 'ready',
        intervalMs: cached.intervalMs,
        bands: cached.bands,
        durationMs: cached.durationMs,
        frames: cached.frames,
      };
    }

    if (this.pendingKeys.has(key)) {
      return { status: 'pending' };
    }
    const failedAt = this.failedKeys.get(key);
    if (failedAt && Date.now() - failedAt < FAILURE_COOLDOWN_MS) {
      return { status: 'unsupported' };
    }

    // 只有 audiodock 自有曲库服务端才能拿到媒体文件
    const match = /^audiodock:(\d+)$/.exec(key);
    if (!match) {
      return { status: 'unsupported' };
    }

    const trackId = parseInt(match[1], 10);
    this.pendingKeys.add(key);
    // 异步生成，绝不阻塞 GET 响应（端上可接受晚几秒出现频谱，不能接受卡播放）
    void this.generate(key, trackId).finally(() => {
      this.pendingKeys.delete(key);
    });
    return { status: 'pending' };
  }

  /** 端上回传（desktop 本地解码结果）。做基本校验后 upsert。 */
  async save(
    key: string,
    intervalMs: number,
    bands: number,
    durationMs: number,
    frames: string,
  ): Promise<void> {
    if (!key || key.length > 200) {
      throw new Error('invalid key');
    }
    if (intervalMs !== RHYTHM_INTERVAL_MS || bands !== RHYTHM_BANDS) {
      throw new Error('unsupported envelope format');
    }
    let raw: Buffer;
    try {
      raw = Buffer.from(frames, 'base64');
    } catch {
      throw new Error('invalid frames encoding');
    }
    if (raw.length === 0 || raw.length % bands !== 0) {
      throw new Error('frames length mismatch');
    }
    if (raw.length / bands > MAX_FRAMES) {
      throw new Error('frames too large');
    }
    await this.prisma.trackRhythm.upsert({
      where: { key },
      create: { key, intervalMs, bands, durationMs, frames },
      update: { intervalMs, bands, durationMs, frames },
    });
    // 端上回传成功则清掉失败冷却（下次 GET 直接 ready）
    this.failedKeys.delete(key);
  }

  /**
   * ffmpeg 离线解码 → Goertzel 8 频带能量包络。
   * 选 Goertzel 而非 FFT：固定 8 个频点做全曲扫描，计算量只有 FFT 的零头。
   */
  private async generate(key: string, trackId: number): Promise<void> {
    try {
      const track = await this.trackService.findById(trackId);
      if (!track) {
        throw new Error(`track ${trackId} not found`);
      }

      // http(s) 路径（含 .strm 外链）直接喂给 ffmpeg；本地路径解析到真实文件
      let input: string;
      if (track.path.startsWith('http')) {
        input = track.path;
      } else {
        const filePath = await this.trackService.getFilePath(track.path);
        if (!filePath || !fs.existsSync(filePath)) {
          throw new Error(`file not found: ${track.path}`);
        }
        input = filePath;
      }

      const pcm = await this.decodeToPcm(input);
      const envelope = this.computeEnvelope(pcm);
      await this.save(
        key,
        RHYTHM_INTERVAL_MS,
        RHYTHM_BANDS,
        Math.round((pcm.length / ANALYSIS_SAMPLE_RATE) * 1000),
        envelope.toString('base64'),
      );
      this.logger.log(
        `[Rhythm] generated ${key}: ${envelope.length / RHYTHM_BANDS} frames`,
      );
    } catch (error) {
      this.failedKeys.set(key, Date.now());
      this.logger.warn(`[Rhythm] generate ${key} failed: ${error}`);
    }
  }

  /** ffmpeg → 12kHz 单声道 f32le PCM（5 分钟 ≈ 14MB，内存可承受） */
  private decodeToPcm(input: string): Promise<Float32Array> {
    return new Promise((resolve, reject) => {
      const proc = spawn('ffmpeg', [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        input,
        '-ac',
        '1',
        '-ar',
        String(ANALYSIS_SAMPLE_RATE),
        '-f',
        'f32le',
        'pipe:1',
      ]);
      const chunks: Buffer[] = [];
      let stderr = '';
      proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
      proc.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
        if (stderr.length > 2000) stderr = stderr.slice(-2000);
      });
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code !== 0 || chunks.length === 0) {
          reject(new Error(stderr || `ffmpeg exited with code ${code}`));
          return;
        }
        const buf = Buffer.concat(chunks);
        resolve(
          new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4),
        );
      });
    });
  }

  /**
   * 每 50ms 窗口对 8 个频点做 Goertzel 能量估计，按全曲 95 分位归一到 0-255。
   * 12kHz 采样下 5 分钟 ≈ 6000 窗口 × 8 频点 × 600 样本 ≈ 2900 万次乘加，秒级完成。
   */
  private computeEnvelope(pcm: Float32Array): Buffer {
    const windowSize = Math.round(
      (ANALYSIS_SAMPLE_RATE * RHYTHM_INTERVAL_MS) / 1000,
    );
    const frameCount = Math.floor(pcm.length / windowSize);
    if (frameCount === 0) {
      throw new Error('track too short to analyse');
    }

    // Goertzel 系数：2 * cos(2π * f / sampleRate)
    const coeffs = RHYTHM_BAND_FREQS.map(
      (f) => 2 * Math.cos((2 * Math.PI * f) / ANALYSIS_SAMPLE_RATE),
    );
    const energies = new Float64Array(frameCount * RHYTHM_BANDS);

    for (let w = 0; w < frameCount; w++) {
      const base = w * windowSize;
      for (let b = 0; b < RHYTHM_BANDS; b++) {
        const coeff = coeffs[b];
        let s0 = 0;
        let s1 = 0;
        let s2 = 0;
        for (let i = 0; i < windowSize; i++) {
          s0 = pcm[base + i] + coeff * s1 - s2;
          s2 = s1;
          s1 = s0;
        }
        // Goertzel 功率
        energies[w * RHYTHM_BANDS + b] = s1 * s1 + s2 * s2 - coeff * s1 * s2;
      }
    }

    // 全局 95 分位做归一基准（抗个别爆点把整体压扁）
    const sorted = Float64Array.from(energies).sort();
    const p95 = sorted[Math.floor(sorted.length * 0.95)] || 1;
    const out = Buffer.alloc(frameCount * RHYTHM_BANDS);
    for (let i = 0; i < energies.length; i++) {
      const v = Math.sqrt(energies[i] / p95);
      out[i] = v >= 1 ? 255 : Math.round(v * 255);
    }
    return out;
  }
}
