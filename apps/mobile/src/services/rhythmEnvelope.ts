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

/** 频段平滑（快攻慢放）与低频拍点自适应基线（与实时路径同参数） */
let smoothBars: number[] = [];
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
    const data = resp?.data?.data;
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
        return true;
      }
    }
    if (data?.status === "pending") {
      // 服务端生成中：15s 后重试一次（重试时仍同一首歌才写 active）
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (loadingKey === key) {
          void fetchEnvelope(key);
        }
      }, 15000);
    }
    // unsupported：服务端给不了，保持 null（调用方走实时/合成回退链）
    return false;
  } catch {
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
  return fetchEnvelope(key).then((ready) => {
    if (loadingKey !== key) return false;
    loadingKey = null;
    return ready;
  });
};

const resetSmoothing = (): void => {
  smoothBars = [];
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
  const idx = Math.floor((positionSec * 1000) / RHYTHM_INTERVAL_MS);
  if (idx < 0 || idx >= active.frameCount) return null;

  const now = Date.now();
  const dt = lastSampleAt
    ? Math.min(0.1, (now - lastSampleAt) / 1000)
    : 0.016;
  lastSampleAt = now;

  const { frames, frameCount } = active;
  const frameAt = (i: number, band: number): number =>
    frames[Math.min(frameCount - 1, Math.max(0, i)) * RHYTHM_BANDS + band] / 255;

  if (smoothBars.length !== count) smoothBars = new Array(count).fill(0);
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
      ((frameAt(idx, b0) * (1 - frac) + frameAt(idx, b1) * frac) +
        (frameAt(idx + 1, b0) * (1 - frac) + frameAt(idx + 1, b1) * frac)) *
      0.5 *
      1.6; // 与实时路径同增益
    const clamped = clamp01(v);
    const prev = smoothBars[i];
    smoothBars[i] =
      clamped > prev
        ? prev + (clamped - prev) * (1 - attack)
        : prev * release + clamped * (1 - release);
    bars[i] = clamp01(smoothBars[i]);
  }

  // 低频拍点：第 0/1 频带（40/80Hz）平均能量 vs 自适应慢基线（与实时同参数）
  const low = (frameAt(idx, 0) + frameAt(idx, 1)) / 2;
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
