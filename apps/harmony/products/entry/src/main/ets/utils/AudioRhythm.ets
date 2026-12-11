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
