/**
 * 真实音频频谱（动感光晕用）：Android Visualizer（session 0 全局输出混音）→
 * 原生对数分组频段 → JS 侧快攻慢放平滑 + 低频瞬态拍点，替代本地合成节奏（barEnergy）。
 *
 * 与 desktop services/audioAnalyser.ts 同一套视觉参数语义：
 * - bars：count 个频段能量 0..1（快攻慢放，拍点跟手、回落平滑）
 * - beat：低频（前几个对数频段 ≈ 30-150Hz）能量相对自适应慢基线的瞬态通量
 *
 * 回退链（任一环节失败都返回 null，调用方用 barEnergy 合成节奏）：
 * 非 Android / 原生模块未编译 / RECORD_AUDIO 权限被拒 / OEM 静默全零（连续 ~2s）。
 */
import { PermissionsAndroid, Platform } from "react-native";
import {
  sampleBands,
  startVisualizer,
  stopVisualizer as stopNativeVisualizer,
} from "../../modules/audio-visualizer";
import {
  createSpectrumVisualState,
  mapSpectrumToVisual,
  resetSpectrumVisualState,
  type SpectrumVisualState,
} from "./spectrumVisual";

type State = "idle" | "requesting" | "ready" | "unavailable";

let state: State = "idle";
/** 连续全零帧计数：OEM 禁捕获 / 权限被静默收回时 Visualizer 恒输出 0 */
let zeroStreak = 0;
let disabled = false;
let startRequestId = 0;

/** 差值映射状态（对齐 desktop），低频拍点自适应基线 */
let visualState: SpectrumVisualState = createSpectrumVisualState(0);
let lowBaseline = 0;
let beatPulse = 0;
let lastSampleAt = 0;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 懒启动：首次进入光晕封面播放时调用。异步请求录音权限，期间采样返回 null（合成节奏） */
export const ensureVisualizerStarted = (): void => {
  if (Platform.OS !== "android" || state !== "idle") return;
  state = "requesting";
  const requestId = ++startRequestId;
  void (async () => {
    try {
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        {
          title: "麦克风权限",
          message:
            "「动感光晕」封面需要捕获系统播放的音频来随真实节拍跳动。不会录音或上传任何内容。",
          buttonPositive: "允许",
          buttonNegative: "拒绝",
        },
      );
      // 权限返回前页面可能已切后台/暂停，此时不能再把原生捕获启动起来。
      if (requestId !== startRequestId) return;
      if (granted === PermissionsAndroid.RESULTS.GRANTED && startVisualizer()) {
        state = "ready";
      } else {
        state = "unavailable"; // 用户拒绝 / 启动失败：整个会话回退合成节奏
      }
    } catch {
      if (requestId === startRequestId) state = "unavailable";
    }
  })();
};

/** 主光晕暂停或进入后台时释放原生捕获；回前台后 ensureVisualizerStarted 可重新启动。 */
export const suspendVisualizer = (): void => {
  if (state !== "ready" && state !== "requesting") return;
  startRequestId += 1;
  stopNativeVisualizer();
  state = "idle";
  zeroStreak = 0;
  lastSampleAt = 0;
};

/** 切歌重置：清污染判定 / 平滑历史 / 拍点基线 */
export const resetVisualizerForTrack = (): void => {
  zeroStreak = 0;
  disabled = false;
  resetSpectrumVisualState(visualState);
  lowBaseline = 0;
  beatPulse = 0;
  lastSampleAt = 0;
};

export interface RealtimeRhythm {
  /** count 个频段能量 0..1（对数分组 + 峰值保持 + 快攻慢放） */
  bars: number[];
  /** 拍点强度 0..1（低频瞬态通量，拍间指数衰减） */
  beat: number;
}

/**
 * 采样一帧真实频谱。未就绪 / 权限被拒 / OEM 静默全零时返回 null，
 * 调用方回退本地合成节奏（barEnergy），两端视觉参数无缝衔接。
 */
export const sampleRealtimeRhythm = (count: number): RealtimeRhythm | null => {
  if (state !== "ready" || disabled) return null;
  const raw = sampleBands(count);
  if (raw.length < count) return null;

  let sum = 0;
  for (let i = 0; i < count; i++) sum += raw[i];
  if (sum === 0) {
    zeroStreak += 1;
    // 连续 ~2s（120 帧）全零：判定设备禁捕获，永久回退合成（直到切歌重置）。
    // 阈值放宽避免歌曲开头 / 安静段落的真实静音被误判。
    if (zeroStreak > 120) disabled = true;
    return null;
  }
  zeroStreak = 0;

  const now = Date.now();
  const dt = lastSampleAt
    ? Math.min(0.1, (now - lastSampleAt) / 1000)
    : 0.016;
  lastSampleAt = now;

  // 差值映射（对齐 desktop）：原生幅值 0..255 → 0..1 后交给 spectrumVisual，
  // 每段按自身慢速基线放大瞬时起伏，不做比值/峰值归一化。
  const g = new Array<number>(count);
  for (let i = 0; i < count; i++) g[i] = clamp01(raw[i] / 255);
  const bars = mapSpectrumToVisual(g, count, visualState, dt);

  // 低频拍点：前 3 个对数频段（≈30-150Hz）平均能量 vs 自适应慢基线的瞬态
  const lowBins = Math.min(3, count);
  let low = 0;
  for (let i = 0; i < lowBins; i++) low += raw[i];
  low /= lowBins * 255;
  lowBaseline += (low - lowBaseline) * Math.min(1, dt * 1.5);
  const transient = Math.max(0, low - lowBaseline * 1.12);
  beatPulse = Math.max(
    beatPulse * Math.pow(0.12, dt),
    clamp01(transient * 3.2),
  );
  const beat = clamp01(beatPulse + low * 0.35);

  return { bars, beat };
};
