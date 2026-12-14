/**
 * 本地音律包络（动感光晕波纹用）。
 *
 * 小程序无法从播放器读取 PCM/频谱，也不依赖服务端：以本地时钟 + 曲目种子派生 BPM，
 * 用衰减拍点 + 小节起伏叠加 0..1 能量值，驱动波纹随节奏起伏。
 */

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)

export const rhythmSeed = (text?: string): number => {
  if (!text) return 7
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h = (h ^ text.charCodeAt(i)) * 16777619
  }
  return (h >>> 0) || 7
}

export const beatEnvelope = (timeSec: number, seed: number, offset: number = 0): number => {
  const bpm = 88 + (seed % 48)
  const beat = (timeSec * bpm) / 60 + offset + (seed % 13) * 0.07
  const phase = beat - Math.floor(beat)
  const pulse = Math.exp(-phase * 5.5)
  const measure = 0.5 + 0.5 * Math.sin(beat * Math.PI * 0.5 + seed * 0.01)
  return clamp01(pulse * 0.62 + measure * 0.38)
}

/** 第 index 根光线/频谱条的能量：拍点主导 + 中频摆动 + 高频碎点（与 mobile barEnergy 逐行一致） */
export const barEnergy = (
  timeSec: number,
  seed: number,
  index: number,
  count: number,
): number => {
  const beat = beatEnvelope(timeSec, seed)
  const band = Math.abs(Math.sin(timeSec * (2.1 + (index % 7) * 0.37) + index * 0.42 + seed * 0.013))
  const sparkle = Math.abs(Math.cos(timeSec * 5.3 + index * 0.83))
  const spread = 1 - (index / Math.max(1, count - 1)) * 0.3
  return clamp01((beat * 0.52 + band * 0.32 + sparkle * 0.16) * spread)
}

/**
 * 能量混合全局节拍底噪：floor 是随拍点起伏的公共分量权重（0~1）。
 * 频谱条按低频→高频线性映射到圆周，低频持续高、高频几乎不动的那几个象限
 * 看着像「不波动」；与全局拍点混合后任何频段都随拍点起伏，整圈光环都动，
 * 同时保留频段轮廓（高能量条始终高于低能量条）。四端共用同一公式。
 */
export const energyWithBeatFloor = (energy: number, beat: number, floor: number = 0.35): number =>
  clamp01(energy * (1 - floor) + beat * floor)
