/**
 * 频谱 → 视觉能量的差值映射（对齐 desktop services/audioAnalyser.ts 的核心算法）。
 *
 * desktop 靠浏览器 Web Audio 拿到真实左右声道频谱后，做的是「差值映射」而不是
 * 比值归一化：v = 中位 + (当前能量 - 慢速基线) × 增益。
 * - 比值 g/基线 在持续音乐下恒 ≈ 1，会把每条频段钉死在中位 → 短线几乎不动；
 * - 差值放大则让每一段随自身频谱起伏明显跳动。
 *
 * harmony 的真实数据源只有服务端节奏包络（单路 8 频带），拿不到左右声道分离；
 * 本模块把单路频段映射成视觉能量，封面左右两半镜像取同一路，等价于 desktop
 * 单声道 / 双声道同内容时的自然表现。
 *
 * ArkTS 约束：显式类型、无对象 spread、无 as const。
 */

const BASE_TAU: number = 3.0;
const BASE_MIN: number = 0.08;
const DEV_GAIN: number = 5.0;
const VISUAL_MID: number = 0.42;
const TILT_GAIN: number = 0.8;
const SHAPE_MIN: number = 0.75;

/** 映射状态：每频段的平滑输出与慢速基线（切歌重置） */
export class SpectrumVisualState {
  smooth: number[] = [];
  level: number[] = [];

  constructor(count: number) {
    for (let i = 0; i < count; i++) {
      this.smooth.push(0);
      this.level.push(BASE_MIN);
    }
  }

  reset(): void {
    this.smooth = [];
    this.level = [];
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * 把 count 段原始能量（0..1）映射为视觉能量（0..1）。
 * @param raw 原始频段能量
 * @param count 频段数
 * @param state 映射状态（跨帧持有，切歌重置）
 * @param dt 距上一帧的秒数
 */
export function mapSpectrumToVisual(
  raw: number[],
  count: number,
  state: SpectrumVisualState,
  dt: number,
): number[] {
  if (state.smooth.length !== count) {
    state.smooth = new Array<number>(count).fill(0);
    state.level = new Array<number>(count).fill(BASE_MIN);
  }
  const release: number = Math.pow(0.82, dt * 60);
  const attack: number = Math.pow(0.35, dt * 60);
  const baseK: number = 1 - Math.exp(-dt / BASE_TAU);
  const span: number = Math.max(1, count - 1);

  const out: number[] = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const g: number = clamp01((i < raw.length ? raw[i] : 0) * (1 + (i / span) * TILT_GAIN));
    if (g > 0) {
      state.level[i] += (g - state.level[i]) * baseK;
    }
    const deviation: number = g - state.level[i];
    const v: number = clamp01(
      (VISUAL_MID + deviation * DEV_GAIN) * (1 - (i / span) * (1 - SHAPE_MIN)),
    );
    const prev: number = state.smooth[i];
    state.smooth[i] = v > prev
      ? prev + (v - prev) * (1 - attack)
      : prev * release + v * (1 - release);
    out[i] = clamp01(state.smooth[i]);
  }
  return out;
}
