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
