/**
 * 本地音律包络（动感光晕波纹用，ArkTS 版）。
 *
 * 不依赖服务端频谱/PCM：以本地时钟（秒）+ 曲目种子派生 BPM，
 * 用衰减拍点 + 半拍起伏叠加出 0..1 能量值，驱动光晕波纹随节奏起伏。
 */

/** 把曲目标识折成稳定正整数种子（避免位运算与 overflow，取模收敛） */
export function rhythmSeed(text: string): number {
  let h: number = 7;
  for (let i = 0; i < text.length; i++) {
    h = (h * 31 + text.charCodeAt(i)) % 1000000007;
  }
  return h === 0 ? 7 : h;
}

/** 当前时刻拍点能量：每拍起点最强，指数衰减，叠加小节起伏 */
export function beatEnvelope(timeSec: number, seed: number, offset: number): number {
  const bpm: number = 88 + seed % 48;
  const beat: number = (timeSec * bpm) / 60 + offset + (seed % 13) * 0.07;
  const phase: number = beat - Math.floor(beat);
  const pulse: number = Math.exp(-phase * 5.5);
  const measure: number = 0.5 + 0.5 * Math.sin(beat * Math.PI * 0.5 + seed * 0.01);
  let value: number = pulse * 0.62 + measure * 0.38;
  if (value < 0) value = 0;
  if (value > 1) value = 1;
  return value;
}

/** 第 index 根频谱条的能量：拍点主导 + 中频摆动 + 高频碎点（与 mobile barEnergy 逐行一致） */
export function barEnergy(timeSec: number, seed: number, index: number, count: number): number {
  const beat: number = beatEnvelope(timeSec, seed, 0);
  const band: number = Math.abs(Math.sin(timeSec * (2.1 + (index % 7) * 0.37) + index * 0.42 + seed * 0.013));
  const sparkle: number = Math.abs(Math.cos(timeSec * 5.3 + index * 0.83));
  const spread: number = 1 - (index / Math.max(1, count - 1)) * 0.3;
  let value: number = (beat * 0.52 + band * 0.32 + sparkle * 0.16) * spread;
  if (value < 0) value = 0;
  if (value > 1) value = 1;
  return value;
}

/**
 * 能量混合全局节拍底噪：floor 是随拍点起伏的公共分量权重（0~1）。
 * 频谱条按低频→高频线性映射到圆周，低频持续高、高频几乎不动的那几个象限
 * 看着像「不波动」；与全局拍点混合后任何频段都随拍点起伏，整圈光环都动，
 * 同时保留频段轮廓（高能量条始终高于低能量条）。四端共用同一公式。
 */
export function energyWithBeatFloor(energy: number, beat: number, floor: number): number {
  const value: number = energy * (1 - floor) + beat * floor;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}
