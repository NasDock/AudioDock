/**
 * 频谱 → 视觉能量的差值映射（对齐 mobile services/spectrumVisual.ts / desktop audioAnalyser.ts）。
 *
 * 核心是「差值映射」而非比值归一化：v = 中位 + (当前能量 - 慢速基线) × 增益。
 * - 比值 g/基线 在持续音乐下恒 ≈ 1，会把每条频段钉死在中位 → 短线几乎不动；
 * - 差值放大则让每一段随自身频谱起伏明显跳动。
 *
 * 两档参数：
 * - 实时频谱档（soft=false）：harmony 本地 AudioCapturer 内录 PCM，60fps 连续采样，
 *   用 desktop 同款激进参数（DEV_GAIN 5.0 / attack 0.35 / release 0.82）。
 * - 柔和档（soft=true）：服务端粗包络（8 频带 / 20fps，单点带抖动），降增益放慢攻放，
 *   并加数据入口一阶低通先压尖峰，避免「贴底↔满格」猛甩的咋呼感。
 *
 * ArkTS 约束：显式类型、无对象 spread、无 as const。
 */

const BASE_TAU: number = 3.0;
const BASE_MIN: number = 0.08;
/** 实时频谱档（连续数据）差值增益 / 攻放 */
const DEV_GAIN: number = 5.0;
const ATTACK_BASE: number = 0.35;
const RELEASE_BASE: number = 0.82;
/** 柔和档（服务端粗包络）专用 */
const SOFT_DEV_GAIN: number = 3.0;
const SOFT_ATTACK: number = 0.18;
const SOFT_RELEASE: number = 0.88;
/** 柔和档数据入口一阶低通系数（按 60fps 归一，约 5 帧时间常数） */
const SOFT_INPUT_LPF: number = 0.2;

const VISUAL_MID: number = 0.42;
const TILT_GAIN: number = 0.8;
const SHAPE_MIN: number = 0.75;

/** 映射状态：每频段的平滑输出、慢速基线、入口低通（切歌重置） */
export class SpectrumVisualState {
  smooth: number[] = [];
  level: number[] = [];
  input: number[] = [];

  constructor(count: number) {
    for (let i = 0; i < count; i++) {
      this.smooth.push(0);
      this.level.push(BASE_MIN);
      this.input.push(0);
    }
  }

  reset(): void {
    this.smooth = [];
    this.level = [];
    this.input = [];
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
 * @param soft 柔和档（服务端粗包络用）；实时频谱传 false
 */
export function mapSpectrumToVisual(
  raw: number[],
  count: number,
  state: SpectrumVisualState,
  dt: number,
  soft: boolean,
): number[] {
  if (state.smooth.length !== count) {
    state.smooth = new Array<number>(count).fill(0);
    state.level = new Array<number>(count).fill(BASE_MIN);
    state.input = new Array<number>(count).fill(0);
  }
  const devGain: number = soft ? SOFT_DEV_GAIN : DEV_GAIN;
  const release: number = Math.pow(soft ? SOFT_RELEASE : RELEASE_BASE, dt * 60);
  const attack: number = Math.pow(soft ? SOFT_ATTACK : ATTACK_BASE, dt * 60);
  const baseK: number = 1 - Math.exp(-dt / BASE_TAU);
  // 实时档 inputK=1（输入原样通过）；柔和档先做入口低通压尖峰
  const inputK: number = soft ? 1 - Math.pow(1 - SOFT_INPUT_LPF, dt * 60) : 1;
  const span: number = Math.max(1, count - 1);

  const out: number[] = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    let g: number = clamp01((i < raw.length ? raw[i] : 0) * (1 + (i / span) * TILT_GAIN));
    if (soft) {
      state.input[i] += (g - state.input[i]) * inputK;
      g = state.input[i];
    }
    // 慢速基线只吸收长期响度差；瞬时起伏全部留在差值里被放大。
    if (g > 0) {
      state.level[i] += (g - state.level[i]) * baseK;
    }
    const deviation: number = g - state.level[i];
    const v: number = clamp01(
      (VISUAL_MID + deviation * devGain) * (1 - (i / span) * (1 - SHAPE_MIN)),
    );
    const prev: number = state.smooth[i];
    state.smooth[i] = v > prev
      ? prev + (v - prev) * (1 - attack)
      : prev * release + v * (1 - release);
    out[i] = clamp01(state.smooth[i]);
  }
  return out;
}
