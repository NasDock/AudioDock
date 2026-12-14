/**
 * 服务端节奏包络消费端（动感光晕皮肤）。
 *
 * 数据流（与服务端 services/api/src/services/rhythm.ts 同一份约定）：
 * - 切歌后异步拉取 GET /track/rhythm?key=<source>:<trackId>：
 *   ready → 本地解码 base64，rAF 里按播放位置采样驱动光晕；
 *   pending → 服务端正在 ffmpeg 生成，15s 后重试一次（仍同一首歌才生效）；
 *   unsupported → 服务端给不了（第三方源且 desktop 未回传），回退链照常。
 * - 拉取全程异步，绝不阻塞播放；拉到之前用既有回退链（Android 实时 / 合成）。
 *
 * 采样语义与 services/audioVisualizer.ts（实时）完全一致：
 * bars 快攻慢放、beat 为低频通量相对自适应慢基线的瞬态 —— 两种数据源视觉无缝切换。
 */
import { SOURCEMAP } from "@soundx/services";
import request, { getCurrentSourceType } from "../https";
import { base64ToBytes } from "../utils/dominantColorLocal";
import {
  createSpectrumVisualState,
  mapSpectrumToVisual,
  resetSpectrumVisualState,
  type SpectrumVisualState,
} from "./spectrumVisual";

export const RHYTHM_INTERVAL_MS = 50;
export const RHYTHM_BANDS = 8;

interface ActiveEnvelope {
  key: string;
  frames: Uint8Array;
  frameCount: number;
}

let active: ActiveEnvelope | null = null;
let loadingKey: string | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

/** 差值映射状态（与实时路径同参数）与低频拍点自适应基线 */
let visualState: SpectrumVisualState = createSpectrumVisualState(0);
let lowBaseline = 0;
let beatPulse = 0;
let lastSampleAt = 0;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

const sourceKeyOf = (): string => {
  const name = getCurrentSourceType() || "AudioDock";
  return (SOURCEMAP as Record<string, string>)[name] || "audiodock";
};

const decodeFrames = (b64: string): Uint8Array | null => {
  try {
    // RN 无可靠 atob/Buffer，复用 utils 里的手写解码
    return base64ToBytes(b64);
  } catch {
    return null;
  }
};

const fetchEnvelope = async (key: string): Promise<boolean> => {
  try {
    const resp = await request.get("/track/rhythm", { params: { key } });
    // 响应拦截器（https/index.ts）已 return response.data，拿到的 resp 就是 body
    // { code, message, data }，业务包络在 resp.data。兼容个别未剥外壳的环境多包一层。
    const body = resp as any;
    const data = body?.data?.status ? body.data : body?.data?.data;
    console.log(`[Rhythm] key=${key} status=${data?.status ?? "none"}`);
    if (data?.status === "ready" && typeof data.frames === "string") {
      const frames = decodeFrames(data.frames);
      if (
        frames &&
        data.intervalMs === RHYTHM_INTERVAL_MS &&
        data.bands === RHYTHM_BANDS &&
        frames.length % RHYTHM_BANDS === 0
      ) {
        active = {
          key,
          frames,
          frameCount: frames.length / RHYTHM_BANDS,
        };
        resetSmoothing();
        // 取到包络后结束等待：允许后续 pending 重试的守卫失效
        if (loadingKey === key) loadingKey = null;
        return true;
      }
    }
    if (data?.status === "pending") {
      // 服务端 ffmpeg 异步生成中：保留 loadingKey 让重试守卫生效，15s 后再拉。
      // 长歌曲生成可能超过 15s，这里会递归重试直到 ready / unsupported / 切歌。
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (loadingKey === key) {
          void fetchEnvelope(key);
        }
      }, 15000);
    } else if (loadingKey === key) {
      // unsupported / 格式不符：终态，结束等待（调用方走实时/合成回退链）
      loadingKey = null;
    }
    return false;
  } catch {
    if (loadingKey === key) loadingKey = null;
    return false;
  }
};

/**
 * 切歌后调用：异步拉取该曲包络。返回 Promise<boolean> 表示「最终会有包络」，
 * 供调用方决定是否需要启动 Android 实时 Visualizer（有包络就不碰录音权限）。
 */
export const loadRhythmForTrack = (trackId: number | string): Promise<boolean> => {
  const key = `${sourceKeyOf()}:${trackId}`;
  if (active?.key === key) return Promise.resolve(true);
  active = null;
  resetSmoothing();
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  loadingKey = key;
  // 直接透传 fetchEnvelope：pending 时不能清 loadingKey，否则 15s 重试的
  // 守卫（loadingKey === key）永远为 false，服务端异步生成完成后再也拿不到。
  // loadingKey 只在 ready / unsupported / catch 终态里由 fetchEnvelope 清理。
  return fetchEnvelope(key);
};

const resetSmoothing = (): void => {
  resetSpectrumVisualState(visualState);
  lowBaseline = 0;
  beatPulse = 0;
  lastSampleAt = 0;
};

export interface EnvelopeRhythm {
  bars: number[];
  beat: number;
}

/**
 * 按播放位置（秒）采样一帧包络。无包络 / 位置越界返回 null（回退链接管）。
 * 8 频带 → count 根显示条做对数位置线性插值，再过快攻慢放平滑（与实时一致）。
 */
export const sampleEnvelopeRhythm = (
  count: number,
  positionSec: number,
): EnvelopeRhythm | null => {
  if (!active) return null;
  const framePos = (positionSec * 1000) / RHYTHM_INTERVAL_MS;
  const idx = Math.floor(framePos);
  if (idx < 0 || idx >= active.frameCount) return null;
  // 帧内小数：在相邻两包络帧之间线性插值，消除 20fps 阶梯的「一顿一顿」。
  const frameMix = framePos - idx;

  const now = Date.now();
  const dt = lastSampleAt
    ? Math.min(0.1, (now - lastSampleAt) / 1000)
    : 0.016;
  lastSampleAt = now;

  const { frames, frameCount } = active;
  const frameAt = (i: number, band: number): number =>
    frames[Math.min(frameCount - 1, Math.max(0, i)) * RHYTHM_BANDS + band] / 255;

  // 对数位置映射到 8 频带并线性插值（count 条 → 8 带平滑展开），
  // 相邻两帧取均值掩盖 50ms 采样颗粒感，再交给 spectrumVisual 做差值映射。
  const g = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const pos = (i / count) * RHYTHM_BANDS;
    const b0 = Math.min(RHYTHM_BANDS - 1, Math.floor(pos));
    const b1 = Math.min(RHYTHM_BANDS - 1, b0 + 1);
    const frac = pos - b0;
    // 相邻帧按播放位置插值，而不是固定取两帧均值（后者在 50ms 窗口内恒定 → 阶梯）
    const cur = frameAt(idx, b0) * (1 - frac) + frameAt(idx, b1) * frac;
    const next = frameAt(idx + 1, b0) * (1 - frac) + frameAt(idx + 1, b1) * frac;
    g[i] = cur * (1 - frameMix) + next * frameMix;
  }
  // 服务端包络是粗数据（8 频带 / 20fps），用柔和档避免视觉在贴底↔满格间猛甩
  const bars = mapSpectrumToVisual(g, count, visualState, dt, true);

  // 低频拍点：第 0/1 频带（40/80Hz）平均能量 vs 自适应慢基线（与实时同参数）
  const low =
    ((frameAt(idx, 0) + frameAt(idx, 1)) / 2) * (1 - frameMix) +
    ((frameAt(idx + 1, 0) + frameAt(idx + 1, 1)) / 2) * frameMix;
  lowBaseline += (low - lowBaseline) * Math.min(1, dt * 1.5);
  const transient = Math.max(0, low - lowBaseline * 1.12);
  beatPulse = Math.max(
    beatPulse * Math.pow(0.12, dt),
    clamp01(transient * 3.2),
  );
  const beat = clamp01(beatPulse + low * 0.35);

  return { bars, beat };
};

/** 当前是否已有可用包络（供 CoverStyles 决定是否还要启动实时 Visualizer） */
export const hasEnvelopeRhythm = (): boolean => active !== null;
