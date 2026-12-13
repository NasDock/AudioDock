/**
 * 真实音频频谱（动感光晕用）：Web Audio AnalyserNode 挂到主播放 <audio> 上，
 * rAF 每帧采样 → 对数分组频段能量 + 低频瞬态拍点，替代本地合成节奏（barEnergy）。
 *
 * 为什么有 isCorsSafePlaybackUri 这道闸门（零回归设计）：
 * createMediaElementSource 会把 <audio> 的输出永久改路由进 Web Audio 图。
 * 若媒体是「跨源且未携带 CORS 许可」的，浏览器会把整路输出置零 —— 不仅 analyser
 * 拿不到数据，用户听到的也是静音。所以只有判定为 CORS 安全的地址才允许挂接，
 * 不安全的源继续走原始元素直接播放（Player 用 key 切换两个元素），视觉回退合成节奏。
 *
 * 当前判定为安全的来源：
 * - blob:（CacheStorage 缓存命中生成的，同源）
 * - 同源地址（vite dev 代理 / 生产同域部署）
 * - 127.0.0.1 / localhost 回环（Tauri media_server.rs / fnos_media.rs 响应自带 ACAO:*）
 * - AudioDock 服务端 getBaseURL()（Nest enableCors() 全开）
 * 第三方直连（Subsonic/Emby 等）CORS 不可知 → 不安全 → 合成节奏兜底。
 */
import { getBaseURL } from "../https";

export const isCorsSafePlaybackUri = (uri?: string): boolean => {
  if (!uri) return false;
  if (uri.startsWith("blob:")) return true;
  try {
    const u = new URL(uri, window.location.href);
    if (u.origin === window.location.origin) return true;
    if (u.hostname === "127.0.0.1" || u.hostname === "localhost") return true;
    const base = getBaseURL().replace(/\/$/, "");
    if (base && uri.startsWith(base)) return true;
    return false;
  } catch {
    return false;
  }
};

let audioCtx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let freqData: Uint8Array<ArrayBuffer> | null = null;
/** 已挂接过的元素（createMediaElementSource 同元素只能调一次，重复调会 throw） */
const wiredElements = new WeakSet<HTMLAudioElement>();
let attachedEl: HTMLAudioElement | null = null;

/** 连续全零帧计数：跨源媒体被浏览器 taint 后 analyser 恒输出 0（双保险，正常不会触发） */
let zeroStreak = 0;
let tainted = false;

/** 频段平滑（快攻慢放）与低频拍点自适应基线 */
let smoothBars: number[] = [];
let lowBaseline = 0;
let beatPulse = 0;
let lastSampleAt = 0;

/**
 * 把元素接入 Web Audio 图（幂等）。挂接后元素声音经 analyser → destination 输出，
 * 听感不变。失败（如浏览器不支持）返回 false，元素保持原始直连，无任何副作用。
 */
export const attachAudioAnalyser = (audio: HTMLAudioElement): boolean => {
  if (wiredElements.has(audio)) return analyser !== null;
  try {
    if (!audioCtx) audioCtx = new AudioContext();
    const src = audioCtx.createMediaElementSource(audio);
    if (!analyser) {
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512; // 256 个频 bin，对数分组足够 56 段用
      analyser.smoothingTimeConstant = 0; // 平滑自己做（快攻慢放），原始瞬态更跟手
      analyser.connect(audioCtx.destination);
    }
    src.connect(analyser);
    if (!freqData) freqData = new Uint8Array(analyser.frequencyBinCount);
    wiredElements.add(audio);
    attachedEl = audio;
    resetAnalyserForTrack();
    return true;
  } catch (e) {
    console.warn("[AudioAnalyser] attach failed, keep synthetic rhythm", e);
    return false;
  }
};

/** AudioContext 自动播放策略：首次真实播放（用户手势链路内）恢复 */
export const resumeAudioContext = (): void => {
  if (audioCtx && audioCtx.state === "suspended") {
    void audioCtx.resume().catch(() => {});
  }
};

/** 切歌重置：清污染判定 / 平滑历史 / 拍点基线（Player 换 src 时调用） */
export const resetAnalyserForTrack = (): void => {
  zeroStreak = 0;
  tainted = false;
  smoothBars = [];
  lowBaseline = 0;
  beatPulse = 0;
  lastSampleAt = 0;
};

export interface RealtimeRhythm {
  /** count 根频段能量 0..1（对数分组 + 峰值保持 + 快攻慢放） */
  bars: number[];
  /** 拍点强度 0..1（低频能量相对自适应慢基线的瞬态通量，拍间指数衰减） */
  beat: number;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * 采样一帧真实频谱。未挂接 / 暂停中 / 判定跨源污染时返回 null，
 * 调用方回退本地合成节奏（barEnergy），两端视觉参数无缝衔接。
 */
export const sampleRealtimeRhythm = (count: number): RealtimeRhythm | null => {
  if (!analyser || !freqData || tainted) return null;
  // 暂停时不推进污染计数（数据本就静止），直接交合成节奏出静态帧
  if (attachedEl && attachedEl.paused) return null;

  analyser.getByteFrequencyData(freqData);

  let sum = 0;
  for (let i = 0; i < freqData.length; i++) sum += freqData[i];
  if (sum === 0) {
    zeroStreak += 1;
    // 连续 ~2s（120 帧）播放中全零：判定跨源污染，永久回退合成（直到切歌重置）。
    // 阈值放宽避免歌曲开头/安静段落的真实静音被误判。
    if (zeroStreak > 120) tainted = true;
    return null;
  }
  zeroStreak = 0;

  const now = performance.now();
  const dt = lastSampleAt ? Math.min(0.1, (now - lastSampleAt) / 1000) : 0.016;
  lastSampleAt = now;

  const bins = freqData.length;
  const sampleRate = audioCtx?.sampleRate ?? 44100;
  const nyquist = sampleRate / 2;
  // 对数分组：30Hz ~ Nyquist 等比映射到 count 段（低频段窄、高频段宽，符合听感）
  const minBin = Math.max(1, Math.floor((30 / nyquist) * bins));
  const maxBin = bins - 1;

  if (smoothBars.length !== count) smoothBars = new Array(count).fill(0);
  // 快攻慢放：按 dt 归一到 60fps 基准
  const release = Math.pow(0.82, dt * 60);
  const attack = Math.pow(0.35, dt * 60);

  const bars = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const start = Math.floor(minBin * Math.pow(maxBin / minBin, i / count));
    const end = Math.max(
      start + 1,
      Math.floor(minBin * Math.pow(maxBin / minBin, (i + 1) / count)),
    );
    let peak = 0;
    for (let b = start; b < end && b < bins; b++) {
      if (freqData[b] > peak) peak = freqData[b];
    }
    // 数字音频电平普遍偏低，1.6 倍增益把常规段落拉回可观感区间
    const v = clamp01((peak / 255) * 1.6);
    const prev = smoothBars[i];
    smoothBars[i] =
      v > prev ? prev + (v - prev) * (1 - attack) : prev * release + v * (1 - release);
    bars[i] = clamp01(smoothBars[i]);
  }

  // 低频拍点：30-150Hz 平均能量 vs 自适应慢基线的瞬态，拍间 0.12^(dt) 指数衰减
  const lowEnd = Math.min(bins - 1, Math.max(1, Math.ceil((150 / nyquist) * bins)));
  let low = 0;
  for (let b = 1; b <= lowEnd; b++) low += freqData[b];
  low /= Math.max(1, lowEnd) * 255;
  lowBaseline += (low - lowBaseline) * Math.min(1, dt * 1.5);
  const transient = Math.max(0, low - lowBaseline * 1.12);
  beatPulse = Math.max(beatPulse * Math.pow(0.12, dt), clamp01(transient * 3.2));
  const beat = clamp01(beatPulse + low * 0.35);

  return { bars, beat };
};
