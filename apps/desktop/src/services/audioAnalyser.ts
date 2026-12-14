/**
 * 真实音频频谱（动感光晕用）：Web Audio 挂到主播放 <audio> 上，rAF 每帧采样，
 * 替代本地合成节奏（barEnergy）。
 *
 * 两路输出，对应动感光晕的左右两组视觉：
 * - left / right：左右声道各自的频段能量 → 环形短线分成左右两组，各跟各的声道；
 *   封面呼吸取两声道低频段（节拍）能量，不单独做人声频段解析。
 *
 * 声道语义（ChannelSplitterNode 的 channelInterpretation 是 discrete，不做混音）：
 * - 立体声且左右内容不同 → 左右两组各跳各的，不对称；
 * - 左右内容相同（双声道同内容）→ 两组数值相同，视觉上自然镜像对称；
 * - 单声道文件：MediaElementAudioSourceNode 的输出声道数 = 媒体真实声道数（1），
 *   分离器右路恒为静音 → 只有左半圈短线跳，右半圈静止。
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

// ───────────────────────── 音频图节点
let audioCtx: AudioContext | null = null;
let splitter: ChannelSplitterNode | null = null;
let analyserL: AnalyserNode | null = null;
let analyserR: AnalyserNode | null = null;
/** 0 增益汇点：AnalyserNode 不接到 destination 时可能不被音频图 pull，用它兜底 */
let sink: GainNode | null = null;
let freqL: Float32Array<ArrayBuffer> | null = null;
let freqR: Float32Array<ArrayBuffer> | null = null;
/** 已挂接过的元素（createMediaElementSource 同元素只能调一次，重复调会 throw） */
const wiredElements = new WeakSet<HTMLAudioElement>();
let attachedEl: HTMLAudioElement | null = null;

/**
 * 连续全零帧计数：仅用于诊断告警（播放中 + 数据就绪还长期全零，大概率跨源污染）。
 * 刻意不做「污染闩锁」——零数据帧本来就回退合成节奏，闩锁的唯一作用是把
 * 「缓冲慢 / AudioContext 挂起 / 超长安静前奏」这类**暂时**状态误锁成整首歌回退
 * （实测：慢缓冲 4s、60fps 采样下 2s 就锁死，之后真实频谱永远回不来）。
 * 不闩锁则自愈：任何一帧拿到真实数据，真实频谱立即接管。
 */
let zeroStreak = 0;
/** 真实频谱是否已接管过（一次性诊断日志用，切歌重置） */
let spectrumActive = false;

// ───────────────────────── 采样状态
/** 每声道频段的平滑输出与慢速基线（差值映射用） */
let smoothL: number[] = [];
let smoothR: number[] = [];
let levelL: number[] = [];
let levelR: number[] = [];
let lastSampleAt = 0;

// ───────────────────────── 调参区（观感相关）
/** 1024 点 FFT：512 个 bin、43Hz/bin，足够分出 28 段；窗口 23ms 跟手 */
const FFT_SIZE = 1024;
/** 对数分组覆盖主要音乐能量所在的 40Hz–12kHz，避免把高频段铺到近乎静音的 Nyquist */
const MIN_BIN_HZ = 40;
const MAX_BIN_HZ = 12000;
/**
 * 频谱倾斜补偿：音乐能量天然随频率陡降（低频高、高频贴地），
 * 按频段线性提升 1 → 1+TILT_GAIN，避免高频那几段常年不动。
 * 不能太大：乘到接近 1 会把频段钉在满格，差值映射就看不到起伏了。
 */
const TILT_GAIN = 0.8;
/** 归一化后的频谱噪声门限：min/max=-100/0dBFS 时 0.10 约等于 -90dBFS */
const NOISE_FLOOR = 0.1;
/**
 * 慢速基线：只跟踪长期响度差，时间常数明显长于拍点/音节（0.2–0.5s），
 * 这样瞬时起伏全落在「当前值 - 基线」的差值里。
 */
const BASE_TAU = 3.0;
const BASE_MIN = 0.08;
/**
 * 差值映射（关键）：v = 视觉中位 + (当前能量 - 基线) × 增益。
 * 绝不能用比值 g/基线 —— 持续音乐下 g≈基线，比值恒等于 1，短线被钉在中位不动；
 * 也不能用 g/近期峰值 —— 强瞬态把峰值顶高后长期压住，同样静止。
 * 只有直接放大差值，才能让每一段随自己的频谱起伏而明显跳动。
 */
const DEV_GAIN = 5.0;
const VISUAL_MID = 0.42;
/**
 * 频段能量采用「均值为主、峰值为辅」。只取峰值时，持续伴奏的稳定音会占住
 * 整个宽频段的同一个 bin，其余 bin 的变化完全反映不到视觉上。
 */
const PEAK_MIX = 0.25;
/**
 * 频谱轮廓：差值映射让各段都在跳，再按频段施加一条静态轮廓
 * （低频 1.0 → 高频 SHAPE_MIN），保留高低频一圈长一圈短的层次，不整圈齐平。
 */
const SHAPE_MIN = 0.75;

/**
 * 把元素接入 Web Audio 图（幂等）。声音仍原样直出 destination，听感不变；
 * 另接一路 splitter → 左右 analyser 取真实频谱。
 * 失败（如浏览器不支持）返回 false，元素保持原始直连，无任何副作用。
 */
export const attachAudioAnalyser = (audio: HTMLAudioElement): boolean => {
  if (wiredElements.has(audio)) return analyserL !== null && analyserR !== null;
  try {
    if (!audioCtx) audioCtx = new AudioContext();
    const src = audioCtx.createMediaElementSource(audio);
    // 先把声音直出接好：此后任何一步失败都不会让元素变哑（挂接不可逆，必须零风险）
    src.connect(audioCtx.destination);

    if (!analyserL || !analyserR || !splitter || !sink) {
      const make = (): AnalyserNode => {
        const a = audioCtx!.createAnalyser();
        a.fftSize = FFT_SIZE;
        // 默认 maxDecibels=-30 会把持续伴奏所在的频段全部钉在满格，
        // 后续归一化看不到任何偏差，反映到画面就是中段短线长期静止。
        // 用 0dBFS 上限保留完整幅度范围，避免削顶。
        a.minDecibels = -100;
        a.maxDecibels = 0;
        a.smoothingTimeConstant = 0; // 平滑自己做（快攻慢放），原始瞬态更跟手
        return a;
      };
      analyserL = make();
      analyserR = make();
      splitter = audioCtx.createChannelSplitter(2);
      sink = audioCtx.createGain();
      sink.gain.value = 0;
      // 分离器输出 0/1 = 左/右声道；单声道媒体只有 1 声道 → 右路恒静音
      splitter.connect(analyserL, 0);
      splitter.connect(analyserR, 1);
      analyserL.connect(sink);
      analyserR.connect(sink);
      sink.connect(audioCtx.destination);
    }
    src.connect(splitter);

    // 任何播放路径（点击 / 媒体键 / 流转恢复）都在手势或已激活链路内，
    // 借 play 事件把可能被自动播放策略挂起的 AudioContext 拉起来。
    audio.addEventListener("play", resumeAudioContext);

    if (!freqL) freqL = new Float32Array(analyserL.frequencyBinCount);
    if (!freqR) freqR = new Float32Array(analyserR.frequencyBinCount);
    wiredElements.add(audio);
    attachedEl = audio;
    resetAnalyserForTrack();
    return true;
  } catch (e) {
    // 已建好的 source 仍直连 destination，播放不受影响，只是没有真实频谱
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

/** 切歌重置：清诊断计数 / 平滑历史 / 基线（Player 换 src 时调用） */
export const resetAnalyserForTrack = (): void => {
  zeroStreak = 0;
  spectrumActive = false;
  smoothL = [];
  smoothR = [];
  levelL = [];
  levelR = [];
  lastSampleAt = 0;
};

export interface RealtimeRhythm {
  /** 左声道 count 段频谱 0..1（对数分组 + 倾斜补偿 + 差值映射 + 快攻慢放） */
  left: number[];
  /** 右声道 count 段频谱 0..1 */
  right: number[];
  /** 右声道当前帧是否有信号（false = 单声道或右路静音） */
  stereo: boolean;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * 采样一帧真实频谱。未挂接 / 暂停中 / 缓冲中 / AudioContext 挂起 / 数据全零时
 * 返回 null，调用方回退本地合成节奏（barEnergy），两端视觉参数无缝衔接；
 * 不做永久回退闩锁 —— 任何一帧拿到真实数据立即切回真实频谱（自愈）。
 *
 * count = 每个声道的频段数（左右各 count 段）。
 */
export const sampleRealtimeRhythm = (count: number): RealtimeRhythm | null => {
  const aL = analyserL;
  const aR = analyserR;
  const fL = freqL;
  const fR = freqR;
  if (!aL || !aR || !fL || !fR) return null;
  const el = attachedEl;
  // 暂停时不推进任何状态（数据本就静止），直接交合成节奏出静态帧
  if (el && el.paused) return null;
  // AudioContext 被自动播放策略挂起：此期间 analyser 恒输出 0，是假象不是静音。
  // 不计零帧、直接回退合成并尝试恢复；恢复成功后的帧自然走真实频谱。
  if (audioCtx && audioCtx.state !== "running") {
    resumeAudioContext();
    return null;
  }

  aL.getFloatFrequencyData(fL);
  aR.getFloatFrequencyData(fR);

  // 浮点 dB 先映射到 AnalyserNode 的 0..1 动态范围。不要用 getByteFrequencyData：
  // 小幅频谱变化会被 8 位量化抹平，后续 AGC/对比度无从恢复。
  let sumL = 0;
  let sumR = 0;
  const rangeL = aL.maxDecibels - aL.minDecibels;
  const rangeR = aR.maxDecibels - aR.minDecibels;
  for (let i = 0; i < fL.length; i++) {
    const dbL = fL[i];
    const dbR = fR[i];
    fL[i] = Number.isFinite(dbL) ? clamp01((dbL - aL.minDecibels) / rangeL) : 0;
    fR[i] = Number.isFinite(dbR) ? clamp01((dbR - aR.minDecibels) / rangeR) : 0;
    sumL += fL[i];
    sumR += fR[i];
  }
  if (sumL + sumR === 0) {
    // 缓冲中（数据未就绪）：是网络慢不是静音，不计零帧，等数据到了自然恢复
    if (el && el.readyState < 3) return null;
    zeroStreak += 1;
    // 播放中 + context 在跑 + 数据就绪还连续 ~2s 全零：大概率跨源污染（或超长安静前奏）。
    // 只告警、不闩锁：零数据帧本帧回退合成即可，数据一恢复下一帧自动切回真实频谱。
    if (zeroStreak === 120) {
      console.warn(
        "[AudioAnalyser] 连续 2s 频谱全零，疑似跨源污染或超长安静段落，暂用合成节奏（数据恢复会自动切回真实频谱）",
      );
    }
    return null;
  }
  zeroStreak = 0;
  if (!spectrumActive) {
    spectrumActive = true;
    console.info(
      `[AudioAnalyser] 真实频谱已接管动感光晕（${sumR > 0 ? "立体声" : "单声道"}）`,
    );
  }

  const now = performance.now();
  const dt = lastSampleAt ? Math.min(0.1, (now - lastSampleAt) / 1000) : 0.016;
  lastSampleAt = now;

  const bins = fL.length;
  const sampleRate = audioCtx?.sampleRate ?? 44100;
  const nyquist = sampleRate / 2;
  // 对数分组：40Hz ~ min(12kHz, Nyquist)，低采样率下仍保持合法 bin 范围
  const minBin = Math.max(1, Math.floor((MIN_BIN_HZ / nyquist) * bins));
  const maxBin = Math.max(
    minBin + 1,
    Math.min(bins - 1, Math.floor((MAX_BIN_HZ / nyquist) * bins)),
  );

  if (smoothL.length !== count) {
    smoothL = new Array(count).fill(0);
    smoothR = new Array(count).fill(0);
    levelL = new Array(count).fill(BASE_MIN);
    levelR = new Array(count).fill(BASE_MIN);
  }

  // 快攻慢放 / 基线系数：按 dt 归一到 60fps 基准
  const release = Math.pow(0.82, dt * 60);
  const attack = Math.pow(0.35, dt * 60);
  const baseK = 1 - Math.exp(-dt / BASE_TAU);
  const span = Math.max(1, count - 1);

  /** 单声道频谱 → count 段 0..1 */
  const bandsOf = (
    freq: Float32Array<ArrayBuffer>,
    smooth: number[],
    level: number[],
  ): number[] => {
    const out = new Array<number>(count);
    for (let i = 0; i < count; i++) {
      const start = Math.floor(minBin * Math.pow(maxBin / minBin, i / count));
      const end = Math.max(
        start + 1,
        Math.floor(minBin * Math.pow(maxBin / minBin, (i + 1) / count)),
      );
      let peakBin = 0;
      let sumBin = 0;
      let binCount = 0;
      for (let b = start; b < end && b < bins; b++) {
        if (freq[b] > peakBin) peakBin = freq[b];
        sumBin += freq[b];
        binCount += 1;
      }
      // 宽频段取峰值会被持续伴奏的稳定音占满；均值为主保留整段起伏，
      // 少量峰值保住鼓点与齿音的瞬态。门限仍看峰值，避免整段底噪被放大。
      const meanBin = binCount > 0 ? sumBin / binCount : 0;
      const blendedBin = meanBin * (1 - PEAK_MIX) + peakBin * PEAK_MIX;
      const raw = peakBin < NOISE_FLOOR ? 0 : blendedBin;
      const g = clamp01(raw * (1 + (i / span) * TILT_GAIN));
      // 慢速基线只吸收长期响度差；瞬时起伏全部留在差值里被放大。
      if (g > 0) level[i] += (g - level[i]) * baseK;
      const deviation = g - level[i];
      const v = clamp01(
        (VISUAL_MID + deviation * DEV_GAIN) * (1 - (i / span) * (1 - SHAPE_MIN)),
      );
      const prev = smooth[i];
      smooth[i] =
        v > prev ? prev + (v - prev) * (1 - attack) : prev * release + v * (1 - release);
      out[i] = clamp01(smooth[i]);
    }
    return out;
  };

  return {
    left: bandsOf(fL, smoothL, levelL),
    right: bandsOf(fR, smoothR, levelR),
    stereo: sumR > 0,
  };
};
