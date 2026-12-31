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
import { httpClient, isFnosSource, isZspaceSource } from 'features_network';
import { util } from '@kit.ArkTS';
import { SpectrumVisualState, mapSpectrumToVisual } from './SpectrumVisual';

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

interface ActiveEnvelope {
  key: string;
  frames: Uint8Array;
  frameCount: number;
}

let active: ActiveEnvelope | null = null;
let loadingKey: string = '';
let retryTimer: number = -1;

/** 差值映射状态（与 mobile / desktop 同参数）与低频拍点自适应基线 */
let visualState: SpectrumVisualState = new SpectrumVisualState(0);
let lowBaseline: number = 0;
let beatPulse: number = 0;
let lastSampleAt: number = 0;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sourceKeyOf(): string {
  if (isFnosSource()) return 'fnos';
  if (isZspaceSource()) return 'zspace';
  return 'audiodock';
}

function resetSmoothing(): void {
  visualState.reset();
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
    // httpClient.get 内部已解包后端 body 的 data 段（HarmonyHttpClient.request
    // return env.data as T），这里拿到的就是 RhythmData，不能再取 .data。
    const data = await httpClient.get<RhythmData>('/track/rhythm', params);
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
        // 取到包络结束等待，让 pending 重试守卫失效
        if (loadingKey === key) loadingKey = '';
        return true;
      }
    }
    if (data && data.status === 'pending') {
      // 服务端 ffmpeg 异步生成中：保留 loadingKey 让 15s 重试守卫生效，
      // 长歌曲会持续重试直到 ready / unsupported / 切歌。
      if (retryTimer !== -1) clearTimeout(retryTimer);
      retryTimer = setTimeout((): void => {
        retryTimer = -1;
        if (loadingKey === key) {
          void fetchEnvelope(key);
        }
      }, 15000);
    } else if (loadingKey === key) {
      // unsupported / 格式不符：终态，结束等待
      loadingKey = '';
    }
    // unsupported：服务端给不了，保持 null（调用方继续合成节奏）
    return false;
  } catch {
    if (loadingKey === key) loadingKey = '';
    return false;
  }
}

/**
 * 切歌后调用：异步拉取该曲包络（fire-and-forget）。
 * hm 没有实时频谱兜底，拉到前就是合成节奏，无需返回值门控。
 */
export function loadRhythmForTrack(trackId: string): void {
  // 极空间源没有 AudioDock 服务端（baseURL 为空），直接保持合成节奏
  if (isZspaceSource()) return;
  const key = `${sourceKeyOf()}:${trackId}`;
  if (active !== null && active.key === key) return;
  active = null;
  resetSmoothing();
  if (retryTimer !== -1) {
    clearTimeout(retryTimer);
    retryTimer = -1;
  }
  loadingKey = key;
  // 不在 .then 里无条件清 loadingKey：pending 时会把重试守卫清掉导致永远拿不到包络。
  // loadingKey 只在 ready / unsupported / catch 终态里由 fetchEnvelope 清理。
  void fetchEnvelope(key);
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
  const framePos: number = (positionSec * 1000) / RHYTHM_INTERVAL_MS;
  const idx = Math.floor(framePos);
  if (idx < 0 || idx >= env.frameCount) return null;
  // 帧内小数：相邻两包络帧线性插值，消除 20fps 阶梯的「一顿一顿」
  const frameMix: number = framePos - idx;

  const now = Date.now();
  const dt = lastSampleAt > 0 ? Math.min(0.1, (now - lastSampleAt) / 1000) : 0.016;
  lastSampleAt = now;

  // 对数位置映射到 8 频带并线性插值（count 条 → 8 带平滑展开），
  // 相邻两帧取均值掩盖 50ms 采样颗粒感，再交给 SpectrumVisual 做差值映射。
  const g: number[] = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const pos: number = (i / count) * RHYTHM_BANDS;
    const b0: number = Math.min(RHYTHM_BANDS - 1, Math.floor(pos));
    const b1: number = Math.min(RHYTHM_BANDS - 1, b0 + 1);
    const frac: number = pos - b0;
    // 相邻帧按播放位置插值，而不是固定取两帧均值（后者在 50ms 窗口内恒定 → 阶梯）
    const cur: number = frameAt(env, idx, b0) * (1 - frac) + frameAt(env, idx, b1) * frac;
    const next: number = frameAt(env, idx + 1, b0) * (1 - frac) + frameAt(env, idx + 1, b1) * frac;
    g[i] = cur * (1 - frameMix) + next * frameMix;
  }
  // 服务端粗包络走柔和档；实时频谱走激进档（audioVisualizer.ets）
  const bars: number[] = mapSpectrumToVisual(g, count, visualState, dt, true);

  // 低频拍点：第 0/1 频带（40/80Hz）平均能量 vs 自适应慢基线（与 mobile 同参数）
  const low: number =
    ((frameAt(env, idx, 0) + frameAt(env, idx, 1)) / 2) * (1 - frameMix) +
    ((frameAt(env, idx + 1, 0) + frameAt(env, idx + 1, 1)) / 2) * frameMix;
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
