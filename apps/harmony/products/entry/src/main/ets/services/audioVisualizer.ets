/**
 * 真实音频频谱（动感光晕用）—— harmony 端实现，对齐 mobile Android 的 audioVisualizer.ts。
 *
 * 数据源：AudioCapturer 以 SOURCE_TYPE_PLAYBACK_CAPTURE 内录「系统正在播放的音频混音」，
 * 等价于 Android Visualizer(session 0 全局输出混音)。不依赖服务端包络（生产服务端
 * 对 audiodock:* 返回 unsupported，拿不到真实数据），真机本地抓 PCM 一定能拿到真实节拍。
 *
 * 处理链（每 50ms 一帧）：
 * - 16kHz 单声道 S16LE PCM → 8 个对数频带 Goertzel 能量（频点与服务端口径一致）；
 * - 差值映射 SpectrumVisualState（激进档 soft=false，连续数据）→ count 根视觉 bars；
 * - 低频瞬态通量 → beat（拍间指数衰减）。
 *
 * 回退：内录未授权 / 不支持 / 连续 ~2s 全零（OEM 禁抓）时 sampleRealtimeRhythm 返回 null，
 * 调用方回退到服务端包络 / 本地合成节奏，视觉参数无缝衔接。
 *
 * ArkTS 约束：显式类型、无对象 spread、无 as const、禁 indexed access 类型。
 */
import { audio } from '@kit.AudioKit';
import { Logger } from 'audiodock_common';
import { SpectrumVisualState, mapSpectrumToVisual } from './SpectrumVisual';

const TAG: string = 'AudioVisualizer';
/** 分析采样率：12kHz 覆盖最高频带 5.12kHz，PCM 体积/算力最省 */
const SAMPLE_RATE: number = 12000;
/** Goertzel 8 频带中心频率（Hz），与服务端 RHYTHM_BAND_FREQS 一致 */
const BAND_FREQS: number[] = [40, 80, 160, 320, 640, 1280, 2560, 5120];
const BAND_COUNT: number = 8;
/**
 * 每频带在区间 [f/√2, f*√2] 内取样频点数。
 * 单频点在高频段（2.5k/5.1k）能量稀疏、常落在谐波之间 → 上半圈常年不动；
 * 改区间能量后高频带覆盖一个完整八度，能量与起伏都显著增强（对齐 desktop 对数分组）。
 */
const SUB_BANDS: number = 4;
/** 每帧窗口 50ms → 600 samples @12kHz */
const WINDOW_SAMPLES: number = 600;
/**
 * dB 压缩映射范围：线性幅度 → dB → 0..1。
 * 音乐能量随频率陡降（低频高、高频贴地），线性幅度会让高频那几段常年为 0；
 * 用 dB 压缩后高低频绝对能量差被压平，各段都能随自身起伏跳动（对齐 desktop -100/0dB 思路）。
 */
const DB_MIN: number = -100;
const DB_MAX: number = 0;

/** 采集器与运行状态 */
let capturer: audio.AudioCapturer | null = null;
let state: string = 'idle'; // idle | requesting | ready | unavailable
let disabled: boolean = false;
/**
 * 暂停分析标志（不释放采集器）。
 * 鸿蒙内录每次 requestPlaybackCaptureStart 都会触发系统用户授权检查并弹框，
 * 因此授权通过后采集器进程级常驻；暂停/切歌/离开光晕只丢弃 PCM，绝不 stop/release。
 * 对齐 mobile(iOS/Android) 的 audioVisualizer.ts：无 stop/release，只有 resetForTrack。
 */
let paused: boolean = true;
/** 累积 PCM（F32，归一化 -1..1），够一帧窗口就分析 */
let pcmAccum: number[] = [];
/** 连续全零帧计数（判定 OEM 禁抓 / 静音） */
let zeroFrames: number = 0;

/** 差值映射状态与拍点基线 */
let visualState: SpectrumVisualState = new SpectrumVisualState(0);
let lowBaseline: number = 0;
let beatPulse: number = 0;
let lastSampleAt: number = 0;

/** 最近一次计算出的 8 频带能量（0..1），供 sampleRealtimeRhythm 插值展开 */
let latestBands: number[] = new Array<number>(BAND_COUNT).fill(0);
let latestBeat: number = 0;

/**
 * API 26 内录启动能力（本机 SDK 无声明）：AudioCapturer 实例在 API 26 上实现该方法。
 * 用局部接口描述，避免 Function.call（ArkTS 禁止）+ 避免 indexed access 类型。
 */
interface PlaybackCaptureCapable {
  requestPlaybackCaptureStart(callback: (state: number) => void): void;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Goertzel 系数：每个频带在区间 [f/√2, f*√2] 内均匀取 SUB_BANDS 个频点。
 * 系数展平成一维数组，索引 = band * SUB_BANDS + sub。
 */
function buildCoeffs(): number[] {
  const out: number[] = new Array<number>(BAND_COUNT * SUB_BANDS);
  const root2: number = Math.sqrt(2);
  for (let b = 0; b < BAND_COUNT; b++) {
    const fLow: number = BAND_FREQS[b] / root2;
    const fHigh: number = BAND_FREQS[b] * root2;
    for (let s = 0; s < SUB_BANDS; s++) {
      const f: number = fLow + ((fHigh - fLow) * s) / Math.max(1, SUB_BANDS - 1);
      out[b * SUB_BANDS + s] = 2 * Math.cos((2 * Math.PI * f) / SAMPLE_RATE);
    }
  }
  return out;
}
const COEFFS: number[] = buildCoeffs();

/** readData 回调：S16LE → F32 归一化，累积到窗口即做一次频带分析 */
function onReadData(buffer: ArrayBuffer): void {
  // 暂停时系统仍在推送 PCM，直接丢弃即可（流保持 RUNNING，恢复播放免重新授权）
  if (paused) return;
  // Int16Array 视图直接读 S16LE 采样，避免逐字节拼装
  const samples: Int16Array = new Int16Array(buffer);
  for (let i = 0; i < samples.length; i++) {
    pcmAccum.push(samples[i] / 32768);
  }
  // 一帧一个窗口；多出来的样本留到下一帧，保证时间连续
  while (pcmAccum.length >= WINDOW_SAMPLES) {
    const frame: number[] = pcmAccum.splice(0, WINDOW_SAMPLES);
    analyseFrame(frame);
  }
}

/** 对一帧 600 样本做 8 频带区间 Goertzel 能量估计 + 拍点，更新 latestBands/latestBeat */
function analyseFrame(frame: number[]): void {
  let total: number = 0;
  const raw: number[] = new Array<number>(BAND_COUNT);
  for (let b = 0; b < BAND_COUNT; b++) {
    // 频带区间能量：SUB_BANDS 个频点各自 Goertzel 功率，取均值（区间覆盖一个八度）
    let bandPower: number = 0;
    for (let s = 0; s < SUB_BANDS; s++) {
      const coeff: number = COEFFS[b * SUB_BANDS + s];
      let s0: number = 0;
      let s1: number = 0;
      let s2: number = 0;
      for (let i = 0; i < frame.length; i++) {
        s0 = frame[i] + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      bandPower += Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
    }
    const meanPower: number = bandPower / SUB_BANDS;
    // 幅值 → dB → 0..1：压缩高低频能量差，避免高频段常年贴地不动。
    // Goertzel 功率量级随窗口平方，开方除以窗口数得归一化幅值。
    const amp: number = Math.sqrt(meanPower) / frame.length;
    const db: number = 20 * Math.log10(amp + 1e-9);
    raw[b] = clamp01((db - DB_MIN) / (DB_MAX - DB_MIN));
    total += raw[b];
  }
  if (total === 0) {
    zeroFrames++;
    if (zeroFrames > 120) disabled = true; // 连续 ~2s 全零：判定设备禁抓，永久回退
    return;
  }
  zeroFrames = 0;
  for (let b = 0; b < BAND_COUNT; b++) {
    latestBands[b] = clamp01(raw[b]);
  }

  const now: number = Date.now();
  const dt: number = lastSampleAt > 0 ? Math.min(0.1, (now - lastSampleAt) / 1000) : 0.05;
  lastSampleAt = now;
  // 低频拍点：前 2 个频带（40/80Hz）平均能量 vs 慢基线的瞬态通量
  const low: number = (latestBands[0] + latestBands[1]) / 2;
  lowBaseline += (low - lowBaseline) * Math.min(1, dt * 1.5);
  const transient: number = Math.max(0, low - lowBaseline * 1.12);
  beatPulse = Math.max(beatPulse * Math.pow(0.12, dt), clamp01(transient * 3.2));
  latestBeat = clamp01(beatPulse + low * 0.35);
}

/**
 * 懒启动：首次进入光晕封面且播放时调用。异步创建内录采集器。
 * 失败 / 不支持 / 未授权都静默降级到 unavailable，不阻塞播放。
 */
/**
 * API 26 内录启动状态回调值（PlaybackCaptureStartState）：STATE_SUCCESS=0，
 * 其余为权限拒绝/并发冲突/不支持等。本机 SDK 最高 since 24，枚举无声明，按数值判断。
 */
const PLAYBACK_CAPTURE_STATE_SUCCESS: number = 0;

/** 内录授权通过、系统自动把流切到 RUNNING 后由回调置位 */
function markPlaybackCaptureStarted(): void {
  state = 'ready';
  paused = false;
  Logger.i(TAG, 'playback capture STARTED (authorized), readData flowing');
}

export function ensureVisualizerStarted(): void {
  // 已授权常驻：恢复播放只需重新接收 PCM，绝不重建采集器（否则又要弹授权框）
  if (state === 'ready') {
    paused = false;
    return;
  }
  if (state !== 'idle') return;
  state = 'requesting';
  void (async (): Promise<void> => {
    try {
      const streamInfo: audio.AudioStreamInfo = {
        samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_12000,
        channels: audio.AudioChannel.CHANNEL_1,
        sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
        encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW,
      };
      const capturerInfo: audio.AudioCapturerInfo = {
        source: audio.SourceType.SOURCE_TYPE_PLAYBACK_CAPTURE,
        capturerFlags: 0,
      };
      // playbackCaptureMode = MODE_MEDIA(0x1)：录制媒体流，含本 App 正在播放的音乐。
      const optionsRec: Record<string, Object> = {
        'streamInfo': streamInfo,
        'capturerInfo': capturerInfo,
        'playbackCaptureMode': 1,
      };
      const options = optionsRec as Object as audio.AudioCapturerOptions;
      Logger.i(TAG, 'createAudioCapturer...');
      const c: audio.AudioCapturer = await audio.createAudioCapturer(options);
      capturer = c;
      Logger.i(TAG, 'createAudioCapturer ok, register readData...');
      c.on('readData', onReadData);

      // 关键修复：内录流【只能】通过 requestPlaybackCaptureStart 启动，
      // 普通 c.start() 报 6800103 Operation not permit at current state（之前一直错在这）。
      // SDK(≤24) 无该方法声明：把实例断言成带该方法的局部接口后直接调用
      // （ArkTS 禁 Function.call/apply，但允许对已声明方法的接口做正常方法调用）。
      const withCapture = c as Object as PlaybackCaptureCapable;
      Logger.i(TAG, 'requestPlaybackCaptureStart -> waiting user authorization');
      // 回调签名 (state:number)=>void，系统自动弹授权框，用户允许后回调 0(STATE_SUCCESS)
      withCapture.requestPlaybackCaptureStart((startState: number): void => {
        Logger.i(TAG, `playback capture start callback state=${startState}`);
        if (startState === PLAYBACK_CAPTURE_STATE_SUCCESS) markPlaybackCaptureStarted();
        else {
          state = 'unavailable';
          Logger.w(TAG, `playback capture start failed state=${startState}`);
        }
      });
    } catch (e) {
      state = 'unavailable';
      Logger.w(TAG, `playback capture setup failed: ${String(e)}`);
    }
  })();
}

/** 切歌重置：清全零判定 / 平滑历史 / 拍点基线 */
export function resetVisualizerForTrack(): void {
  zeroFrames = 0;
  disabled = false;
  visualState.reset();
  lowBaseline = 0;
  beatPulse = 0;
  lastSampleAt = 0;
  latestBands = new Array<number>(BAND_COUNT).fill(0);
  latestBeat = 0;
  pcmAccum = [];
}

/**
 * 暂停分析（不释放采集器）——对齐 mobile 的进程级常驻策略。
 * 用于暂停播放 / 切歌 / 离开光晕封面：只丢弃 PCM 与缓冲，保持内录流 RUNNING，
 * 恢复播放时 ensureVisualizerStarted 直接把 paused 置回 false，无需再走系统授权弹框。
 * 注意：绝对不要在这里调 capturer.stop()/release()，鸿蒙每次重建内录流都会重新授权。
 */
export function pauseVisualizer(): void {
  paused = true;
  pcmAccum = [];
}

export interface RealtimeRhythm {
  bars: number[];
  beat: number;
}

/**
 * 采样一帧真实频谱。未就绪 / 未授权 / OEM 禁抓时返回 null（调用方回退）。
 * 8 频带按对数位置线性插值展开到 count 根显示条，再走差值映射（激进档）。
 */
export function sampleRealtimeRhythm(count: number): RealtimeRhythm | null {
  if (state !== 'ready' || disabled) return null;
  // 差值映射状态按 count 惰性重建
  if (visualState.smooth.length !== count) {
    visualState = new SpectrumVisualState(count);
  }
  const now: number = Date.now();
  const dt: number = lastSampleAt > 0 ? Math.min(0.1, (now - lastSampleAt) / 1000) : 0.05;
  lastSampleAt = now;

  const g: number[] = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const pos: number = (i / count) * BAND_COUNT;
    const b0: number = Math.min(BAND_COUNT - 1, Math.floor(pos));
    const b1: number = Math.min(BAND_COUNT - 1, b0 + 1);
    const frac: number = pos - b0;
    g[i] = latestBands[b0] * (1 - frac) + latestBands[b1] * frac;
  }
  const bars: number[] = mapSpectrumToVisual(g, count, visualState, dt, false);
  return { bars: bars, beat: latestBeat };
}

/** 当前是否已有可用的实时频谱（供 CoverStyles 决定是否还要拉服务端包络） */
export function hasRealtimeRhythm(): boolean {
  return state === 'ready' && !disabled;
}
