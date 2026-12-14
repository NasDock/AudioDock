/**
 * 频谱 → 视觉能量的差值映射（对齐 desktop services/audioAnalyser.ts 的核心算法）。
 *
 * desktop 靠浏览器 Web Audio 拿到真实左右声道频谱后，做的是「差值映射」而不是
 * 比值归一化：v = 中位 + (当前能量 - 慢速基线) × 增益。
 * - 比值 g/基线 在持续音乐下恒 ≈ 1，会把每条频段钉死在中位 → 短线几乎不动；
 * - 差值放大则让每一段随自身频谱起伏明显跳动。
 *
 * mobile 的真实数据源（Android Visualizer / 服务端节奏包络）拿不到左右声道分离，
 * 只能给单路频段；本模块把单路频段映射成视觉能量，封面左右两半镜像取同一路，
 * 等价于 desktop 单声道 / 双声道同内容时的自然表现。
 */

/** 慢速基线时间常数：明显长于音节/拍点，瞬时起伏全部留在差值里 */
const BASE_TAU = 3.0;
const BASE_MIN = 0.08;
/** 差值增益：当前值偏离自身基线一个单位时，视觉值的变化量 */
const DEV_GAIN = 5.0;
/** 视觉中位：无偏差时的静态高度 */
const VISUAL_MID = 0.42;
/** 频谱倾斜补偿：能量天然随频率陡降，按频段线性提升避免高频段常年不动 */
const TILT_GAIN = 0.8;
/** 频段轮廓：低频 1.0 → 高频 SHAPE_MIN，保留一圈长一圈短的层次 */
const SHAPE_MIN = 0.75;

/**
 * 服务端包络专用「柔和」档：包络只有 8 频带 / 20fps，远粗于 desktop 的 60fps
 * 连续频谱。若照搬 desktop 的激进参数（增益 5.0 / 快攻 0.35 / 慢放 0.82），
 * 视觉值会在「贴底 ↔ 满格」之间猛甩，观感咋呼、一顿一顿。
 * 柔和档降低增益、放慢攻放，把最大帧跳变减半、抬高静态底噪，同时保留顶部节拍冲击。
 * 仅服务端包络路径开启；Android 实时 Visualizer（连续数据）与 desktop 不受影响。
 */
const SOFT_DEV_GAIN = 3.0;
const SOFT_ATTACK = 0.18;
const SOFT_RELEASE = 0.88;
/**
 * 数据入口一阶低通（柔和档专属）：desktop 的输入是 Web Audio 每帧全新采样，
 * 天然连续；服务端包络是 20fps 离散点、单点 Goertzel 能量带抖动，帧间插值
 * 只能抹平台阶、抹不掉点的尖峰。入口低通把尖峰先压掉再进差值映射，
 * 是「咋呼」的最后一环。系数按 60fps 归一，约 5 帧(~80ms)时间常数，跟手不拖拍。
 */
const SOFT_INPUT_LPF = 0.2;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 映射状态：每频段的平滑输出、慢速基线、入口低通（切歌重置） */
export interface SpectrumVisualState {
  smooth: number[];
  level: number[];
  input: number[];
}

export const createSpectrumVisualState = (count: number): SpectrumVisualState => ({
  smooth: new Array<number>(count).fill(0),
  level: new Array<number>(count).fill(BASE_MIN),
  input: new Array<number>(count).fill(0),
});

export const resetSpectrumVisualState = (state: SpectrumVisualState): void => {
  state.smooth = [];
  state.level = [];
  state.input = [];
};

/**
 * 把 count 段原始能量（0..1）映射为视觉能量（0..1）。
 * @param raw 原始频段能量
 * @param count 频段数
 * @param state 映射状态（跨帧持有，切歌重置）
 * @param dt 距上一帧的秒数
 * @param soft 柔和档（服务端粗包络用）；默认 false，留给连续频谱的激进参数
 */
export const mapSpectrumToVisual = (
  raw: number[],
  count: number,
  state: SpectrumVisualState,
  dt: number,
  soft: boolean = false,
): number[] => {
  if (state.smooth.length !== count) {
    state.smooth = new Array<number>(count).fill(0);
    state.level = new Array<number>(count).fill(BASE_MIN);
    state.input = new Array<number>(count).fill(0);
  }
  // 快攻慢放 / 基线系数：按 dt 归一到 60fps 基准
  const devGain = soft ? SOFT_DEV_GAIN : DEV_GAIN;
  const release = Math.pow(soft ? SOFT_RELEASE : 0.82, dt * 60);
  const attack = Math.pow(soft ? SOFT_ATTACK : 0.35, dt * 60);
  const baseK = 1 - Math.exp(-dt / BASE_TAU);
  const inputK = soft ? 1 - Math.pow(1 - SOFT_INPUT_LPF, dt * 60) : 1;
  const span = Math.max(1, count - 1);

  const out = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    let g = clamp01((raw[i] ?? 0) * (1 + (i / span) * TILT_GAIN));
    // 入口低通（仅柔和档）：先压掉包络单点的尖峰，再进差值映射。
    // 连续频谱档 inputK=1，输入原样通过，desktop / Android 实时路径行为不变。
    if (soft) {
      state.input[i] += (g - state.input[i]) * inputK;
      g = state.input[i];
    }
    // 慢速基线只吸收长期响度差；瞬时起伏全部留在差值里被放大。
    if (g > 0) state.level[i] += (g - state.level[i]) * baseK;
    const deviation = g - state.level[i];
    const v = clamp01(
      (VISUAL_MID + deviation * devGain) * (1 - (i / span) * (1 - SHAPE_MIN)),
    );
    const prev = state.smooth[i];
    state.smooth[i] =
      v > prev
        ? prev + (v - prev) * (1 - attack)
        : prev * release + v * (1 - release);
    out[i] = clamp01(state.smooth[i]);
  }
  return out;
};
