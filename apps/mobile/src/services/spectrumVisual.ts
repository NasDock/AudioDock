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

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 映射状态：每频段的平滑输出与慢速基线（切歌重置） */
export interface SpectrumVisualState {
  smooth: number[];
  level: number[];
}

export const createSpectrumVisualState = (count: number): SpectrumVisualState => ({
  smooth: new Array<number>(count).fill(0),
  level: new Array<number>(count).fill(BASE_MIN),
});

export const resetSpectrumVisualState = (state: SpectrumVisualState): void => {
  state.smooth = [];
  state.level = [];
};

/**
 * 把 count 段原始能量（0..1）映射为视觉能量（0..1）。
 * @param raw 原始频段能量
 * @param count 频段数
 * @param state 映射状态（跨帧持有，切歌重置）
 * @param dt 距上一帧的秒数
 */
export const mapSpectrumToVisual = (
  raw: number[],
  count: number,
  state: SpectrumVisualState,
  dt: number,
): number[] => {
  if (state.smooth.length !== count) {
    state.smooth = new Array<number>(count).fill(0);
    state.level = new Array<number>(count).fill(BASE_MIN);
  }
  // 快攻慢放 / 基线系数：按 dt 归一到 60fps 基准
  const release = Math.pow(0.82, dt * 60);
  const attack = Math.pow(0.35, dt * 60);
  const baseK = 1 - Math.exp(-dt / BASE_TAU);
  const span = Math.max(1, count - 1);

  const out = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const g = clamp01((raw[i] ?? 0) * (1 + (i / span) * TILT_GAIN));
    // 慢速基线只吸收长期响度差；瞬时起伏全部留在差值里被放大。
    if (g > 0) state.level[i] += (g - state.level[i]) * baseK;
    const deviation = g - state.level[i];
    const v = clamp01(
      (VISUAL_MID + deviation * DEV_GAIN) * (1 - (i / span) * (1 - SHAPE_MIN)),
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
