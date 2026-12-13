/**
 * 曲目节奏包络：desktop 本地解码回传（动感光晕皮肤）。
 *
 * 分工（与服务端 services/api/src/services/rhythm.ts 头部注释同一份约定）：
 * - audiodock 自有曲库：服务端 ffmpeg 离线生成，desktop 不重复劳动；
 * - 第三方源（subsonic/emby/fnos/ugreen/audiobookshelf）：服务端拿不到媒体流，
 *   由 desktop 在「播放地址 CORS 安全」时后台解码全曲、算 8 频带能量包络并回传；
 * - 浏览器里第三方直连地址 CORS 不安全时拿不到音频数据，静默放弃（视觉仍走合成节奏）。
 *
 * 全程异步 fire-and-forget：绝不阻塞/抢占播放主链路，用户可接受晚几秒出现频谱。
 * 包络格式：50ms/帧 × 8 个对数频带（Goertzel），全曲 95 分位归一到 0-255，base64。
 */
import request, { getBaseURL } from "../https";
import { SOURCEMAP } from "../constants/sources";
import { isCorsSafePlaybackUri } from "./audioAnalyser";

export const RHYTHM_INTERVAL_MS = 50;
export const RHYTHM_BANDS = 8;
/** 8 个对数频带中心频率（Hz），四端一致 */
const BAND_FREQS = [40, 80, 160, 320, 640, 1280, 2560, 5120];
/** Goertzel 窗口出让主线程的间隔（帧）：避免 10⁸ 次乘加一次性卡死 UI */
const YIELD_EVERY_FRAMES = 120;

/** 会话级去重：同一首歌只尝试一次（无论成功失败，失败等下次会话） */
const attemptedKeys = new Set<string>();

const sourceKeyOf = (): string => {
  const name = localStorage.getItem("selectedSourceType") || "AudioDock";
  return (SOURCEMAP as Record<string, string>)[name] || "audiodock";
};

/**
 * 切歌后调用。查询服务端缓存：
 * - ready/pending：服务端有或正在生成，无事可做；
 * - unsupported 且播放地址 CORS 安全：后台解码全曲 → POST 回传。
 */
export const ensureRhythmUploaded = (
  track: { id: number | string },
  playbackUri?: string | null,
): void => {
  if (!playbackUri || !isCorsSafePlaybackUri(playbackUri)) return;
  const key = `${sourceKeyOf()}:${track.id}`;
  if (attemptedKeys.has(key)) return;
  attemptedKeys.add(key);

  void (async () => {
    try {
      const resp = await fetch(
        `${getBaseURL().replace(/\/$/, "")}/track/rhythm?key=${encodeURIComponent(key)}`,
      );
      const payload = await resp.json();
      const status = payload?.data?.status;
      if (status === "ready" || status === "pending") return;

      const envelope = await analyseTrackOffline(playbackUri);
      if (!envelope) return;
      await request.post("/track/rhythm", {
        key,
        intervalMs: RHYTHM_INTERVAL_MS,
        bands: RHYTHM_BANDS,
        durationMs: envelope.durationMs,
        frames: envelope.framesBase64,
      });
    } catch {
      // 增强功能失败静默：播放与现有视觉完全不受影响
    }
  })();
};

interface OfflineEnvelope {
  durationMs: number;
  framesBase64: string;
}

/**
 * fetch 全曲 → decodeAudioData → Goertzel 8 频带能量包络。
 * 解码在浏览器内部线程，能量计算分批出让主线程，保证播放/交互不被卡住。
 */
const analyseTrackOffline = async (
  uri: string,
): Promise<OfflineEnvelope | null> => {
  const resp = await fetch(uri);
  if (!resp.ok) return null;
  const encoded = await resp.arrayBuffer();
  if (encoded.byteLength === 0) return null;

  // 用一次性 OfflineAudioContext 解码，不占用播放用的 AudioContext
  const decodeCtx = new OfflineAudioContext(1, 1, 44100);
  const buffer = await decodeCtx.decodeAudioData(encoded);

  // 混成单声道
  const mono = new Float32Array(buffer.length);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) mono[i] += data[i];
  }
  const invCh = 1 / buffer.numberOfChannels;
  for (let i = 0; i < mono.length; i++) mono[i] *= invCh;

  const sampleRate = buffer.sampleRate;
  const windowSize = Math.round((sampleRate * RHYTHM_INTERVAL_MS) / 1000);
  const frameCount = Math.floor(mono.length / windowSize);
  if (frameCount === 0) return null;

  const coeffs = BAND_FREQS.map(
    (f) => 2 * Math.cos((2 * Math.PI * f) / sampleRate),
  );
  const energies = new Float64Array(frameCount * RHYTHM_BANDS);

  for (let w = 0; w < frameCount; w++) {
    const base = w * windowSize;
    for (let b = 0; b < RHYTHM_BANDS; b++) {
      const coeff = coeffs[b];
      let s0 = 0;
      let s1 = 0;
      let s2 = 0;
      for (let i = 0; i < windowSize; i++) {
        s0 = mono[base + i] + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      energies[w * RHYTHM_BANDS + b] = s1 * s1 + s2 * s2 - coeff * s1 * s2;
    }
    // 分批出让主线程（~2.4 秒音频一批），后台任务不造成 UI 卡顿
    if (w % YIELD_EVERY_FRAMES === YIELD_EVERY_FRAMES - 1) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  // 全曲 95 分位归一（与服务端同一口径）
  const sorted = Float64Array.from(energies).sort();
  const p95 = sorted[Math.floor(sorted.length * 0.95)] || 1;
  const bytes = new Uint8Array(energies.length);
  for (let i = 0; i < energies.length; i++) {
    const v = Math.sqrt(energies[i] / p95);
    bytes[i] = v >= 1 ? 255 : Math.round(v * 255);
  }

  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return {
    durationMs: Math.round(buffer.duration * 1000),
    framesBase64: btoa(binary),
  };
};
