import {
  playEventRecorder,
  type PlayEventEndReason,
  type PlayEventTrackSnapshot,
} from "@soundx/services";
import type { Track } from "../models";
import { useAuthStore } from "../store/auth";
import { useSyncStore } from "../store/sync";
import { getPlatform, tauriGetDeviceName } from "../utils/platform";

/**
 * desktop 播放事件上报（PlayEvent，年度报告唯一可信数据源）。
 *
 * 与 mobile 共用 `@soundx/services` 的记录器，差异只在存储与触发点：
 * - 存储走 localStorage（队列 + 草稿都落盘，进程被杀/断网后补发）
 * - 触发点在 player store（切歌 / 播放暂停 / timeupdate）与 Player 组件（播完）
 * - 只上报 AudioDock 原生曲库；第三方源（飞牛/绿联/Emby/Subsonic/ABS）没有 PlayEvent 语义
 *
 * ⚠️ 旧的 `addToHistory` 仍在跑（服务「最近播放」UI），两者并行、互不影响。
 */

const playEventStorage = {
  getItem: (key: string) => localStorage.getItem(key),
  setItem: (key: string, value: string) => localStorage.setItem(key, value),
};

/** 只上报 AudioDock 原生曲库 */
const isPlayEventSourceSupported = () =>
  (localStorage.getItem("selectedSourceType") || "AudioDock") === "AudioDock";

const toTrackSnapshot = (track: Track | null): PlayEventTrackSnapshot | null => {
  if (!track) return null;
  return {
    id: track.id,
    name: track.name,
    artist: track.artist,
    album: track.album,
    albumId: track.albumId ?? null,
    artistId: track.artistId ?? null,
    type: track.type,
    duration: track.duration ?? null,
    cover: track.cover ?? null,
  };
};

let initialized = false;
let cachedDeviceName: string | null = null;

/** 设备 / 同步状态可能变化，每次上报前刷新一次（deviceId 拿不到就传 null，绝不因此丢事件） */
const refreshContext = () => {
  const device = useAuthStore.getState().device;
  playEventRecorder.setContext({
    deviceId: device?.id ?? null,
    deviceName: cachedDeviceName,
    platform: getPlatform(),
    clientType: "desktop",
    source: "audiodock",
    isSyncMode: useSyncStore.getState().isSynced === true,
  });
};

const canRecord = () =>
  !!useAuthStore.getState().user?.id && isPlayEventSourceSupported();

/** 初始化：注入存储、恢复上次未发完的队列与草稿，并挂上窗口级兜底 */
export const initPlayEventRecorder = () => {
  if (initialized) return;
  initialized = true;

  void playEventRecorder
    .configure({ storage: playEventStorage, context: { clientType: "desktop" } })
    .catch(() => {});

  // 设备名是异步的（Tauri invoke），拿到后补进上下文
  tauriGetDeviceName()
    .then((name) => {
      cachedDeviceName = name;
      refreshContext();
    })
    .catch(() => {});

  if (typeof window === "undefined") return;

  // 关闭 / 刷新前结算当前段并冲一次队列
  window.addEventListener("beforeunload", () => {
    if (canRecord()) {
      playEventRecorder.end("exit");
    }
    void playEventRecorder.flush();
  });

  // 页面隐藏（最小化 / 切走）时冲队列，**不结束播放段**（后台继续听）
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      void playEventRecorder.flush();
    }
  });

  // 网络恢复后补发
  window.addEventListener("online", () => {
    void playEventRecorder.flush();
  });
};

/** 起播 / 切歌。同一首且段未结束则续上。 */
export const startPlayEvent = (track: Track | null, positionSec = 0) => {
  if (!track) return;
  if (!canRecord()) {
    playEventRecorder.end("exit", positionSec);
    return;
  }
  const snapshot = toTrackSnapshot(track);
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
 * 冷启动恢复的曲目（从 localStorage 读回）没有活跃播放段，
 * 此时必须补一个 start，否则这一首在切歌前都不会产生任何事件。
 */
export const resumePlayEvent = (track: Track | null, positionSec = 0) => {
  if (!track) return;
  if (!canRecord()) return;
  refreshContext();
  if (!playEventRecorder.hasActiveSegment()) {
    const snapshot = toTrackSnapshot(track);
    if (snapshot) playEventRecorder.start(snapshot, positionSec);
    return;
  }
  playEventRecorder.resume(positionSec);
};

/** 播放中定时调用（timeupdate 驱动，频率高也没关系，记录器内部节流落盘） */
export const tickPlayEvent = (positionSec: number, isPlaying: boolean) => {
  if (!canRecord()) return;
  playEventRecorder.tick(positionSec, isPlaying);
};

export const endPlayEvent = (reason: PlayEventEndReason, positionSec?: number) => {
  if (!canRecord()) return;
  playEventRecorder.end(reason, positionSec);
};

export const flushPlayEvents = () => playEventRecorder.flush();
