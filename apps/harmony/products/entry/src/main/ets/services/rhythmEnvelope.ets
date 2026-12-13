/**
 * 服务端节奏包络消费端（动感光晕皮肤）—— harmony 端实现。
 *
 * 数据流（与服务端 services/api/src/services/rhythm.ts 同一份约定）：
 * - 切歌后异步拉取 GET /track/rhythm?key=<source>:<trackId>：
 *   ready → 解码 base64，渲染时按播放位置采样驱动光晕；
 *   pending → 服务端正在 ffmpeg 生成，15s 后重试一次（仍同一首歌才生效）；
 *   unsupported → 服务端给不了（第三方源且 desktop 未回传），保持合成节奏。
 * - 拉取全程异步，绝不阻塞播放；拉到之前用本地合成节奏（barEnergy/beatEnvelope）。
 *
 * 采样语义与 mobile services/rhythmEnvelope.ts 完全一致：
 * bars 快攻慢放、beat 为低频通量相对自适应慢基线的瞬态。
 */
import { httpClient, isFnosSource } from 'features_network';
import { util } from '@kit.ArkTS';

export const RHYTHM_INTERVAL_MS: number = 50;
export const RHYTHM_BANDS: number = 8;

/** 服务端响应 data 段（envelope 格式校验在 decode 时做） */
interface RhythmData {
  status: string;
  intervalMs?: number;
  bands?: number;
  durationMs?: number;
  frames?: string;
}

interface RhythmResp {
  code: number;
  data?: RhythmData;
}

interface ActiveEnvelope {
  key: string;
  frames: Uint8Array;
  frameCount: number;
}

let active: ActiveEnvelope | null = null;
let loadingKey: string = '';
let retryTimer: number = -1;

/** 频段平滑（快攻慢放）与低频拍点自适应基线（与 mobile 同参数） */
let smoothBars: number[] = [];
let lowBaseline: number = 0;
let beatPulse: number = 0;
let lastSampleAt: number = 0;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sourceKeyOf(): string {
  return isFnosSource() ? 'fnos' : 'audiodock';
}

function resetSmoothing(): void {
  smoothBars = [];
  lowBaseline = 0;
  beatPulse = 0;
  lastSampleAt = 0;
}

function base64ToBytes(b64: string): Uint8Array | null {
  try {
    const helper = new util.Base64Helper();
    return helper.decodeSync(b64);
  } catch {
    return null;
  }
}

async function fetchEnvelope(key: string): Promise<boolean> {
  try {
    // ArkTS 严格模式禁对象字面量直接初始化 Record，先建空再赋值（同 api/track.ets）
    const params: Record<string, string | number | boolean> = {};
    params['key'] = key;
    const resp = await httpClient.get<RhythmResp>('/track/rhythm', params);
    const data = resp.data;
    if (
      data && data.status === 'ready' &&
      typeof data.frames === 'string' &&
      data.intervalMs === RHYTHM_INTERVAL_MS &&
      data.bands === RHYTHM_BANDS
    ) {
      const frames = base64ToBytes(data.frames);
      if (frames !== null && frames.length % RHYTHM_BANDS === 0 && frames.length > 0) {
        active = { key: key, frames: frames, frameCount: frames.length / RHYTHM_BANDS };
        resetSmoothing();
        return true;
      }
    }
    if (data && data.status === 'pending') {
      // 服务端生成中：15s 后重试一次（重试时仍同一首歌才写 active）
      if (retryTimer !== -1) clearTimeout(retryTimer);
      retryTimer = setTimeout((): void => {
        retryTimer = -1;
        if (loadingKey === key) {
          void fetchEnvelope(key);
        }
      }, 15000);
    }
    // unsupported：服务端给不了，保持 null（调用方继续合成节奏）
    return false;
  } catch {
    return false;
  }
}

/**
 * 切歌后调用：异步拉取该曲包络（fire-and-forget）。
 * hm 没有实时频谱兜底，拉到前就是合成节奏，无需返回值门控。
 */
export function loadRhythmForTrack(trackId: string): void {
  const key = `${sourceKeyOf()}:${trackId}`;
  if (active !== null && active.key === key) return;
  active = null;
  resetSmoothing();
  if (retryTimer !== -1) {
    clearTimeout(retryTimer);
    retryTimer = -1;
  }
  loadingKey = key;
  void fetchEnvelope(key).then((): void => {
    if (loadingKey === key) loadingKey = '';
  });
}

export interface EnvelopeRhythm {
  bars: number[];
  beat: number;
}

/**
 * 按播放位置（秒）采样一帧包络。无包络 / 位置越界返回 null（合成节奏接管）。
 * 8 频带 → count 根显示条做对数位置线性插值，再过快攻慢放平滑（与 mobile 一致）。
 */
export function sampleEnvelopeRhythm(count: number, positionSec: number): EnvelopeRhythm | null {
  if (active === null) return null;
  const env: ActiveEnvelope = active;
  const idx = Math.floor((positionSec * 1000) / RHYTHM_INTERVAL_MS);
  if (idx < 0 || idx >= env.frameCount) return null;

  const now = Date.now();
  const dt = lastSampleAt > 0 ? Math.min(0.1, (now - lastSampleAt) / 1000) : 0.016;
  lastSampleAt = now;

  if (smoothBars.length !== count) smoothBars = new Array<number>(count).fill(0);
  const release = Math.pow(0.82, dt * 60);
  const attack = Math.pow(0.35, dt * 60);

  const bars = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    // 对数位置映射到 8 频带并线性插值（56 条 → 8 带平滑展开）
    const pos = (i / count) * RHYTHM_BANDS;
    const b0 = Math.min(RHYTHM_BANDS - 1, Math.floor(pos));
    const b1 = Math.min(RHYTHM_BANDS - 1, b0 + 1);
    const frac = pos - b0;
    // 相邻两帧取均值，掩盖 50ms 采样颗粒感
    const v =
      ((frameAt(env, idx, b0) * (1 - frac) + frameAt(env, idx, b1) * frac) +
        (frameAt(env, idx + 1, b0) * (1 - frac) + frameAt(env, idx + 1, b1) * frac)) *
      0.5 * 1.6; // 与 mobile / desktop 实时路径同增益
    const clamped = clamp01(v);
    const prev = smoothBars[i];
    smoothBars[i] =
      clamped > prev
        ? prev + (clamped - prev) * (1 - attack)
        : prev * release + clamped * (1 - release);
    bars[i] = clamp01(smoothBars[i]);
  }

  // 低频拍点：第 0/1 频带（40/80Hz）平均能量 vs 自适应慢基线（与 mobile 同参数）
  const low = (frameAt(env, idx, 0) + frameAt(env, idx, 1)) / 2;
  lowBaseline += (low - lowBaseline) * Math.min(1, dt * 1.5);
  const transient = Math.max(0, low - lowBaseline * 1.12);
  beatPulse = Math.max(beatPulse * Math.pow(0.12, dt), clamp01(transient * 3.2));
  const beat = clamp01(beatPulse + low * 0.35);

  return { bars, beat };
}

function frameAt(env: ActiveEnvelope, idx: number, band: number): number {
  const i = Math.min(env.frameCount - 1, Math.max(0, idx));
  return env.frames[i * RHYTHM_BANDS + band] / 255;
}
