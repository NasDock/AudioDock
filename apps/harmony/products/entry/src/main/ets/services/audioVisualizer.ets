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
import { BusinessError } from '@kit.BasicServicesKit';
import { Logger } from 'audiodock_common';
import { SpectrumVisualState, mapSpectrumToVisual } from './SpectrumVisual';

const TAG: string = 'AudioVisualizer';
/** 分析采样率：12kHz 覆盖最高频带 5.12kHz，PCM 体积/算力最省 */
const SAMPLE_RATE: number = 12000;
/** Goertzel 8 频带中心频率（Hz），与服务端 RHYTHM_BAND_FREQS 一致 */
const BAND_FREQS: number[] = [40, 80, 160, 320, 640, 1280, 2560, 5120];
const BAND_COUNT: number = 8;
/** 每帧窗口 50ms → 600 samples @12kHz */
const WINDOW_SAMPLES: number = 600;

/** 采集器与运行状态 */
let capturer: audio.AudioCapturer | null = null;
let state: string = 'idle'; // idle | requesting | ready | unavailable
let disabled: boolean = false;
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

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Goertzel 系数：2*cos(2π*f/sampleRate)，初始化一次 */
function buildCoeffs(): number[] {
  const out: number[] = new Array<number>(BAND_COUNT);
  for (let i = 0; i < BAND_COUNT; i++) {
    out[i] = 2 * Math.cos((2 * Math.PI * BAND_FREQS[i]) / SAMPLE_RATE);
  }
  return out;
}
const COEFFS: number[] = buildCoeffs();

/** readData 回调：S16LE → F32 归一化，累积到窗口即做一次频带分析 */
function onReadData(buffer: ArrayBuffer): void {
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

/** 对一帧 600 样本做 8 频带 Goertzel 能量估计 + 拍点，更新 latestBands/latestBeat */
function analyseFrame(frame: number[]): void {
  let total: number = 0;
  const raw: number[] = new Array<number>(BAND_COUNT);
  for (let b = 0; b < BAND_COUNT; b++) {
    const coeff: number = COEFFS[b];
    let s0: number = 0;
    let s1: number = 0;
    let s2: number = 0;
    for (let i = 0; i < frame.length; i++) {
      s0 = frame[i] + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    const power: number = Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
    // 归一化到 0..1：Goertzel 功率量级随窗口平方，除以窗口数平方后取幅值
    const amp: number = Math.sqrt(power) / frame.length;
    raw[b] = amp * 6; // 经验增益，配合 clamp 落到 0..1 的有效动态区间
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
export function ensureVisualizerStarted(): void {
  if (state !== 'idle') return;
  state = 'requesting';
  void (async (): Promise<void> => {
    let c: audio.AudioCapturer | null = null;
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
      // API 26 新内录：在 options 上加 playbackCaptureMode（运行时字段，SDK 声明缺失）。
      // MODE_MEDIA(0x1)：录制媒体流，包含本 App 正在播放的音乐——正是光晕要抓的。
      const optionsRec: Record<string, Object> = {
        'streamInfo': streamInfo,
        'capturerInfo': capturerInfo,
        'playbackCaptureMode': 1,
      };
      const options = optionsRec as Object as audio.AudioCapturerOptions;
      Logger.i(TAG, 'createAudioCapturer...');
      c = await audio.createAudioCapturer(options);
      capturer = c;
      Logger.i(TAG, 'createAudioCapturer ok, start...');
      c.on('readData', onReadData);
      await c.start();
      state = 'ready';
      Logger.i(TAG, 'playback capture started');
    } catch (e) {
      const err: BusinessError = e as BusinessError;
      Logger.w(TAG, `playback capture create/start failed code=${err.code} msg=${err.message}`);
      // 新 API 的 playbackCaptureMode 字段若被拒，回退不带该字段的旧 options 再试一次
      if (c === null) {
        try {
          const streamInfo2: audio.AudioStreamInfo = {
            samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_12000,
            channels: audio.AudioChannel.CHANNEL_1,
            sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
            encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW,
          };
          const capturerInfo2: audio.AudioCapturerInfo = {
            source: audio.SourceType.SOURCE_TYPE_PLAYBACK_CAPTURE,
            capturerFlags: 0,
          };
          const options2: audio.AudioCapturerOptions = {
            streamInfo: streamInfo2,
            capturerInfo: capturerInfo2,
          };
          c = await audio.createAudioCapturer(options2);
          capturer = c;
          c.on('readData', onReadData);
          await c.start();
          state = 'ready';
          Logger.i(TAG, 'legacy playback capture started');
        } catch (e2) {
          const err2: BusinessError = e2 as BusinessError;
          state = 'unavailable';
          Logger.w(TAG, `legacy capture failed code=${err2.code} msg=${err2.message}`);
        }
      } else {
        state = 'unavailable';
      }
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

/** 停表（暂停）：停采集器省电，恢复时 ensureVisualizerStarted 会重启（state 需复位） */
export function stopVisualizer(): void {
  if (capturer !== null) {
    try { capturer.stop(); } catch (_e) { /* ignore */ }
    try { capturer.off('readData'); } catch (_e) { /* ignore */ }
    try { capturer.release(); } catch (_e) { /* ignore */ }
    capturer = null;
  }
  state = 'idle';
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
