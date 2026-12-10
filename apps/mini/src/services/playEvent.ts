import { playEventRecorder } from '@soundx/services';
import type { PlayEventEndReason } from '@soundx/services';
import Taro from '@tarojs/taro';
import { SOURCEMAP } from '../utils/sourceUtils';

/**
 * 小程序端播放事件上报（PlayEvent，年度报告唯一可信数据源）。
 *
 * mini 之前**完全没有历史上报**，这里补上。记录器复用 `@soundx/services` 的
 * playEventRecorder（与 mobile / desktop 同一份规则），差异只在存储与触发点：
 * - 存储走 Taro storage（队列 + 草稿都落盘，进程被杀 / 断网后补发）
 * - 触发点在 PlayerContext 的 BackgroundAudioManager 回调
 * - 只上报 AudioDock 原生曲库
 *
 * ⚠️ 旧的「最近播放」上报逻辑保持不变，两者并行。
 */

interface MiniTrackLike {
  id: number | string;
  name: string;
  artist?: string;
  album?: string;
  albumId?: number | string | null;
  artistId?: number | string | null;
  type?: string;
  duration?: number | null;
  cover?: string | null;
}

const playEventStorage = {
  getItem: (key: string) => {
    try {
      const value = Taro.getStorageSync(key);
      if (value === undefined || value === null || value === '') return null;
      return typeof value === 'string' ? value : JSON.stringify(value);
    } catch {
      return null;
    }
  },
  setItem: (key: string, value: string) => {
    try {
      Taro.setStorageSync(key, value);
    } catch (e) {
      // 存不下就只保留内存队列，不影响播放
      console.warn('[PlayEvent] persist failed', e);
    }
  },
};

const readStorageJSON = (key: string): any => {
  try {
    const raw = Taro.getStorageSync(key);
    if (!raw) return null;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
};

/** 只上报 AudioDock 原生曲库 */
const isPlayEventSourceSupported = () => {
  const sourceType = Taro.getStorageSync('currentSourceType') || 'AudioDock';
  const mapped = SOURCEMAP[sourceType as keyof typeof SOURCEMAP] || 'audiodock';
  return mapped === 'audiodock';
};

const canRecord = () => {
  try {
    if (!Taro.getStorageSync('token')) return false;
  } catch {
    return false;
  }
  return isPlayEventSourceSupported();
};

const toSnapshot = (track: MiniTrackLike | null) => {
  if (!track) return null;
  return {
    id: track.id,
    name: track.name,
    artist: track.artist ?? null,
    album: track.album ?? null,
    albumId: track.albumId ?? null,
    artistId: track.artistId ?? null,
    type: track.type ?? 'MUSIC',
    duration: track.duration ?? null,
    cover: track.cover ?? null,
  };
};

/** 设备 / 登录态可能变化，每次上报前刷新一次（deviceId 拿不到就传 null，绝不因此丢事件） */
const refreshContext = () => {
  const device = readStorageJSON('device');
  let deviceName: string | null = device?.name ?? null;
  if (!deviceName) {
    try {
      deviceName = Taro.getSystemInfoSync().model || 'Mini Program';
    } catch {
      deviceName = 'Mini Program';
    }
  }
  playEventRecorder.setContext({
    deviceId: device?.id ?? null,
    deviceName,
    platform: 'mini',
    clientType: 'mini',
    source: 'audiodock',
    isSyncMode: false,
  });
};

let initialized = false;

/** 初始化：注入存储并恢复上次未发完的队列与草稿 */
export const initMiniPlayEventRecorder = () => {
  if (initialized) return;
  initialized = true;
  void playEventRecorder
    .configure({ storage: playEventStorage, context: { clientType: 'mini' } })
    .catch(() => {});
  refreshContext();
};

/** 起播 / 切歌。同一首且段未结束则续上。 */
export const startPlayEvent = (track: MiniTrackLike | null, positionSec = 0) => {
  if (!track) return;
  if (!canRecord()) {
    playEventRecorder.end('exit', positionSec);
    return;
  }
  const snapshot = toSnapshot(track);
  if (!snapshot) return;
  refreshContext();
  playEventRecorder.start(snapshot, positionSec);
};

export const pausePlayEvent = (positionSec?: number) => {
  if (!canRecord()) return;
  playEventRecorder.pause(positionSec);
};

/**
 * 恢复播放。
 *
 * 单曲循环 / 冷启动恢复时可能没有活跃段，这时必须补一个 start，
 * 否则这一首在切歌前不会产生任何事件。
 */
export const resumePlayEvent = (track: MiniTrackLike | null, positionSec = 0) => {
  if (!track) return;
  if (!canRecord()) return;
  refreshContext();
  if (!playEventRecorder.hasActiveSegment()) {
    const snapshot = toSnapshot(track);
    if (snapshot) playEventRecorder.start(snapshot, positionSec);
    return;
  }
  playEventRecorder.resume(positionSec);
};

export const tickPlayEvent = (positionSec: number, isPlaying: boolean) => {
  if (!canRecord()) return;
  playEventRecorder.tick(positionSec, isPlaying);
};

export const endPlayEvent = (reason: PlayEventEndReason, positionSec?: number) => {
  if (!canRecord()) return;
  playEventRecorder.end(reason, positionSec);
};

export const flushPlayEvents = () => playEventRecorder.flush();
