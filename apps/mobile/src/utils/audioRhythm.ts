/**
 * 本地音律包络（动感光晕波纹用）。
 *
 * 不依赖服务端频谱，也不读取音频 PCM：以本地播放时钟（秒）+ 曲目种子派生 BPM 与相位，
 * 用「衰减拍点 + 半拍起伏 + 频段谐波」叠加出 0..1 的能量值，让光环/频谱条随节拍起伏。
 * 切歌换种子 → 节奏随之变化；暂停停帧、恢复续接（由调用方的 rAF 生命周期保证）。
 */

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 把字符串（封面 URL / 曲名）折成一个稳定的正整数种子 */
export const rhythmSeed = (text?: string): number => {
  if (!text) return 7;
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h = (h ^ text.charCodeAt(i)) * 16777619;
  }
  return (h >>> 0) || 7;
};

/** 当前时刻的拍点能量：每拍起点最强，随后指数衰减，叠加大小节起伏 */
export const beatEnvelope = (timeSec: number, seed: number, offset: number = 0): number => {
  const bpm = 88 + (seed % 48);
  const beat = (timeSec * bpm) / 60 + offset + (seed % 13) * 0.07;
  const phase = beat - Math.floor(beat);
  const pulse = Math.exp(-phase * 5.5);
  const measure = 0.5 + 0.5 * Math.sin(beat * Math.PI * 0.5 + seed * 0.01);
  return clamp01(pulse * 0.62 + measure * 0.38);
};

/** 第 index 根频谱条的能量：拍点主导 + 中频摆动 + 高频碎点 */
export const barEnergy = (
  timeSec: number,
  seed: number,
  index: number,
  count: number,
): number => {
  const beat = beatEnvelope(timeSec, seed);
  const band = Math.abs(Math.sin(timeSec * (2.1 + (index % 7) * 0.37) + index * 0.42 + seed * 0.013));
  const sparkle = Math.abs(Math.cos(timeSec * 5.3 + index * 0.83));
  const spread = 1 - (index / Math.max(1, count - 1)) * 0.3;
  return clamp01((beat * 0.52 + band * 0.32 + sparkle * 0.16) * spread);
};
