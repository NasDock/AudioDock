import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  addAlbumToHistory,
  addToHistory,
  getAlbumHistory,
  getAlbumTracks,
  getLatestHistory,
  getLatestTracks,
  getPlaylistById,
  getPlaylists,
  getRecommendedAlbums,
  getTrackHistory,
  getRecommendedTracks,
  getTrackLyrics,
  searchTracks,
  playEventRecorder,
  reportAudiobookProgress
} from "@soundx/services";
import * as Device from "expo-device";
import React, {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Alert, AppState, NativeEventEmitter, NativeModules, Platform } from "react-native";
import TrackPlayer, {
  AppKilledPlaybackBehavior,
  Capability,
  Event,
  IOSCategory,
  IOSCategoryMode,
  IOSCategoryOptions,
  State,
  useProgress,
  useTrackPlayerEvents,
} from "react-native-track-player";
import { Track, TrackType } from "../models";
import {
  updateMediaControlBridgeMetadata,
  updateMediaControlBridgePlaybackState,
  updateMediaControlBridgeLyrics,
} from "../services/mediaControlBridge";
import {
  showDesktopLyrics,
  hideDesktopLyrics,
  updateDesktopLyricsLine,
  applyDesktopLyricsStyle,
  updateDesktopLyricsPlaybackState,
  addDesktopLyricsEventListener,
} from "../services/desktopLyrics";
import { getActiveLyricLine } from "../utils/lyrics";
import { socketService } from "../services/socket";
import { registerCarPlayController } from "../services/carplayBridge";
import { initCarPlay } from "../services/carplay";
import {
  resolveArtworkUriForPlayer,
  resolveTrackUri,
} from "../services/trackResolver";
import { usePlayMode } from "../utils/playMode";
import { getMediaHeaders, hasMediaHeaders } from "../utils/mediaAuth";
import { useTranslation } from "react-i18next";
import { updateWidget, updateWidgetCollections } from "../native/WidgetBridge";
import { cacheCover, getCachedCover, getCachedTrackPathSync, removeCachedTrack, resolveLocalPath } from "../services/cache";
import { resolveArtworkUri } from "../services/trackResolver";
import { getBaseURL, getCurrentSourceType } from "../https";
import { getMappedSourceType, isFnosSource } from "../constants/sources";
import { toggleTrackLike, toggleTrackUnLike } from "@soundx/services";
import {
  AudioQuality,
  AudioQualityOption,
  buildTrackPlaybackUrl,
  getTrackAudioQualityProfile,
  resolveTrackAudioQuality,
} from "../services/trackQuality";
import { useAuth } from "./AuthContext";
import { useNotification } from "./NotificationContext";
import { useSettings } from "./SettingsContext";
import { useSync } from "./SyncContext";
import { trackEvent } from "../services/tracking";
import { getCurrentPlaybackQualityPreference, getPlaybackQualityPreferenceSync } from "../utils/playbackQuality";
import { primePlayerVisuals } from "../utils/playerVisualPrefetch";

export enum PlayMode {
  SEQUENCE = "SEQUENCE",
  LOOP_LIST = "LOOP_LIST",
  SHUFFLE = "SHUFFLE",
  LOOP_SINGLE = "LOOP_SINGLE",
}
const PLAYBACK_MODE_KEY = "playerPlaybackMode";
const RADIO_PLAYBACK_MODE_KEY = "playerRadioPlaybackMode";
const LEGACY_PLAY_MODE_KEY = "playMode";
const ADOPTED_METADATA_TRACK_CREATED_AT = new Date(0).toISOString();

// 原生接管兜底对象可能被快照带到下一次 JS 恢复。纪元时间戳只用于
// 识别这类瘦身曲目，正常接口曲目即使使用 HTTP path 也不会进入补齐分支。
const isAdoptedMetadataTrack = (track: Track) =>
  track.createdAt === ADOPTED_METADATA_TRACK_CREATED_AT &&
  /^https?:\/\//.test(track.path || "");

/**
 * 播放事件上报的本地存储适配。
 *
 * 队列 + 草稿都落 AsyncStorage：进程被杀 / 没网都不会丢段，
 * 下次启动或网络恢复后补发（这是 2026 年 1-10 月历史全丢的主要教训）。
 */
const playEventStorage = {
  getItem: (key: string) => AsyncStorage.getItem(key),
  setItem: (key: string, value: string) => AsyncStorage.setItem(key, value),
};

/** 只上报 AudioDock 原生曲库的播放（第三方源没有 PlayEvent 语义） */
const isPlayEventSourceSupported = () => getCurrentSourceType() === "AudioDock";

/** 曲目快照：事件里冗余存一份，曲目被删/改名也不影响报告 */
const toPlayEventTrackSnapshot = (track: Track | null) => {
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

interface PlayerContextType {
  isPlaying: boolean;
  currentTrack: Track | null;
  position: number;
  duration: number;
  /** 缓存进度（秒）：进度条三段式的中间层，来自 TrackPlayer 的 buffered */
  buffered: number;
  isLoading: boolean;
  playTrack: (
    track: Track,
    initialPosition?: number,
    fromRadio?: boolean,
    forceReload?: boolean,
    preferredQuality?: AudioQuality,
  ) => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  seekTo: (position: number) => Promise<void>;
  trackList: Track[];
  playTrackList: (tracks: Track[], index: number, initialPosition?: number) => Promise<void>;
  playMode: PlayMode;
  togglePlayMode: () => void;
  playNext: () => Promise<void>;
  playPrevious: () => Promise<void>;
  /** 横屏封面轮播滑切/点按：直接播放队列指定索引（绕过 playMode） */
  playAt: (index: number) => Promise<void>;
  insertTracksNext: (tracks: Track[]) => Promise<void>;
  isSynced: boolean;
  sessionId: string | null;
  handleDisconnect: () => void;
  showPlaylist: boolean;
  setShowPlaylist: (show: boolean) => void;
  sleepTimer: number | null;
  setSleepTimer: (minutes: number) => void;
  clearSleepTimer: () => void;
  playbackRate: number;
  setPlaybackRate: (rate: number) => Promise<void>;
  currentAudioQuality: AudioQuality;
  availableAudioQualities: AudioQualityOption[];
  cycleAudioQuality: () => Promise<void>;

  // ✨ 新增：跳过片头/片尾全局配置
  skipIntroDuration: number;
  setSkipIntroDuration: (seconds: number) => void;
  skipOutroDuration: number;
  setSkipOutroDuration: (seconds: number) => void;

  reset: () => Promise<void>;

  // 📻 电台模式
  isRadioMode: boolean;
  startRadioMode: () => Promise<void>;

  /** 流转接收端专用：根据传入曲目的内容类型切换 MUSIC/AUDIOBOOK 模式（不恢复目标模式的历史状态） */
  switchContentModeForIncomingTrack: (track?: Track | null) => Promise<void>;
}

const PlayerContext = createContext<PlayerContextType>({
  isPlaying: false,
  currentTrack: null,
  position: 0,
  duration: 0,
  buffered: 0,
  isLoading: false,
  playTrack: async () => {},
  pause: async () => {},
  resume: async () => {},
  seekTo: async () => {},
  trackList: [],
  playTrackList: async () => {},
  playMode: PlayMode.SEQUENCE,
  togglePlayMode: () => {},
  playNext: async () => {},
  playPrevious: async () => {},
  playAt: async () => {},
  insertTracksNext: async () => {},
  isSynced: false,
  sessionId: null,
  handleDisconnect: () => {},
  showPlaylist: false,
  setShowPlaylist: () => {},
  sleepTimer: null,
  setSleepTimer: () => {},
  clearSleepTimer: () => {},
  playbackRate: 1,
  setPlaybackRate: async () => {},
  currentAudioQuality: "lossless",
  availableAudioQualities: [],
  cycleAudioQuality: async () => {},
  // ✨ 默认值
  skipIntroDuration: 0,
  setSkipIntroDuration: () => {},
  skipOutroDuration: 0,
  setSkipOutroDuration: () => {},
  isRadioMode: false,
  startRadioMode: async () => {},
  reset: async () => {},
  switchContentModeForIncomingTrack: async () => {},
});

export const usePlayer = () => useContext(PlayerContext);

export const PlayerProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { user, device, isLoading: isAuthLoading } = useAuth();
  // 飞牛的音频接口只认 Authorization 头：RNTP 的 track 支持 headers，
  // 构造队列时统一带上（其它源为空对象）。
  const mediaHeaders = getMediaHeaders();
  // 飞牛这类「媒体接口只认 Authorization 头」的源，封面也得靠头才能拉到，
  // 而原生播控（通知栏 / 锁屏）拉图时带不了请求头 —— 只能先把封面落盘，
  // 再把本地 file:// 路径喂给 RNTP。其它源直接用远端 URL，不做额外 IO。
  const needsLocalArtwork = hasMediaHeaders(mediaHeaders);

  /**
   * 拿到已缓存的本地封面（file:// 路径）；没缓存过返回 undefined。
   *
   * 只查不下载，命中时是一次很快的原生 stat 调用；用来在起播瞬间就把
   * 通知栏封面换成本地图，避免系统去裸拉远端地址（飞牛会 401）。
   */
  const resolveCachedArtwork = async (track: Track): Promise<string | undefined> => {
    if (!needsLocalArtwork) return undefined;
    const remote = resolveArtworkUri(track);
    if (!remote) return undefined;
    try {
      const cached = await getCachedCover(remote);
      return cached ? resolveLocalPath(cached) : undefined;
    } catch {
      return undefined;
    }
  };

  /**
   * 后台把封面下载到本地并写回原生播控的元数据。
   *
   * 用 `getActiveTrackIndex` 而不是记下入队时的下标：起播后旧曲目会被
   * 移除，队列下标会整体前移，按旧下标更新会改错歌的封面。
   */
  const syncArtworkToActiveTrack = async (track: Track) => {
    if (!needsLocalArtwork) return;
    try {
      const local = await resolveArtworkUriForPlayer(track, { shouldDownload: true });
      if (!local || local.startsWith("http://") || local.startsWith("https://")) return;
      const activeIndex = await TrackPlayer.getActiveTrackIndex();
      if (activeIndex === undefined) return;
      const active = await TrackPlayer.getActiveTrack();
      if (!active || String(active.id) !== String(track.id)) return;
      await TrackPlayer.updateMetadataForTrack(activeIndex, { artwork: local } as any);
    } catch (error) {
      console.warn("[Player] 同步本地封面到原生播控失败", error);
    }
  };

  const { t } = useTranslation();
  const { mode, setMode, modeLoaded } = usePlayMode();
  const { showNotification } = useNotification();
  const {
    acceptRelay,
    cacheEnabled,
    recommendationLikeRatio,
    internalPlaybackQuality,
    externalPlaybackQuality,
    desktopLyricsEnabled,
    desktopLyricsFontSize,
    desktopLyricsTextColor,
    desktopLyricsStrokeColor,
    desktopLyricsStrokeWidth,
    updateSetting,
  } = useSettings();
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [trackList, setTrackList] = useState<Track[]>([]);
  const [playMode, setPlayMode] = useState<PlayMode>(PlayMode.SEQUENCE);
  const [showPlaylist, setShowPlaylist] = useState(false);
  const [isSetup, setIsSetup] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [sleepTimer, setSleepTimerState] = useState<number | null>(null);
  const [playbackRate, setPlaybackRateState] = useState(1);
  const [currentAudioQuality, setCurrentAudioQuality] = useState<AudioQuality>("lossless");
  const [preferredAudioQuality, setPreferredAudioQuality] = useState<AudioQuality>("lossless");
  const [availableAudioQualities, setAvailableAudioQualities] = useState<AudioQualityOption[]>([]);
  const [isRadioMode, setIsRadioMode] = useState(false);

  // ✨ 新增 State
  const [skipIntroDuration, setSkipIntroDurationState] = useState(0);
  const [skipOutroDuration, setSkipOutroDurationState] = useState(0);
  const isSkippingOutroRef = useRef(false); // 防止重复触发切歌
  const lastAutoNextAtRef = useRef(0);
  // 播放错误计数（按曲目 id）：用于「缓存损坏重试一次 → 仍失败则跳下一首」的兜底策略
  const playbackErrorCountRef = useRef<Record<string, number>>({});
  const playbackRequestIdRef = useRef(0);
  const isPlaybackRequestPendingRef = useRef(false);
  const pendingPlaybackTrackIdRef = useRef<string | null>(null);
  // 用户是否主动暂停（用于区分「加载完停住」和「用户手动暂停」）
  const userPausedRef = useRef(false);
  // 禁止「切歌/连播兜底」自动补播（PlaybackState 停在 Ready/Stopped 时的
  // TrackPlayer.play() 兜底）。冷启动/模式切换的状态恢复只重建队列与进度，
  // 绝不许出声——恢复路径会把此标记置 true；只有显式播放意图
  // （playTrack / playTrackList / resume）才清除。
  const suppressAutoResumeRef = useRef(true);

  const prevModeRef = useRef(mode);
  const isInitialLoadRef = useRef(true);
  const skipNextModeRestoreRef = useRef(false);

  // Hook for progress
  const { position, duration, buffered } = useProgress();

  // Refs for accessing latest state in callbacks
  const playModeRef = React.useRef(playMode);
  const normalPlayModeRef = React.useRef(playMode);
  const radioPlayModeRef = React.useRef<PlayMode>(PlayMode.SEQUENCE);
  const trackListRef = React.useRef(trackList);
  const currentTrackRef = React.useRef(currentTrack);
  const lastWidgetStateRef = React.useRef({
    trackId: null as number | string | null,
    isPlaying: false,
    coverPath: "",
    playMode: "",
    isLiked: false,
    position: 0,
    duration: 0,
  });
  const widgetModeLockRef = React.useRef<{
    until: number;
    playMode: PlayMode | null;
  }>({ until: 0, playMode: null });
  const positionRef = React.useRef(position);
  const playbackRateRef = React.useRef(playbackRate);
  const currentAudioQualityRef = React.useRef<AudioQuality>("lossless");
  const preferredAudioQualityRef = React.useRef<AudioQuality>("lossless");
  const isRadioModeRef = React.useRef(isRadioMode);
  const skipIntroDurationRef = React.useRef(skipIntroDuration);
  const skipOutroDurationRef = React.useRef(skipOutroDuration);
  const radioNextTrackRef = React.useRef<Track | null>(null);
  // 电台续播串行锁：PlaybackQueueEnded / PlaybackError / 用户点 next 可能
  // 同时触发 playNext，并发的 playTrack 交错会破坏原生队列导致卡 Loading。
  const radioAdvanceInFlightRef = useRef(false);
  // Loading 看门狗：PlaybackState 停在 Buffering/Loading 且迟迟不来下一条
  // 事件时（原生队列错位的典型症状），自愈重建，避免永久"加载中"。
  const loadingWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const knownTrackByIdRef = React.useRef<Map<string, Track>>(new Map());
  // 无快照接管时，原生 RNTP metadata 只能还原播放字段。记录这些瘦身曲目，
  // 当前曲目切换后再按 ID 补齐业务字段，避免音质、歌词等持续停在回退状态。
  const adoptedMetadataOnlyTrackIdsRef = React.useRef<Set<string>>(new Set());
  const adoptedMetadataHydrationInFlightRef = React.useRef<Set<string>>(new Set());
  // 音质设置快照 ref：playTrack/playTrackList 可能被 widget/同步事件等
  // 旧闭包调用，用 ref 保证起播时总能拿到最新的内/外网音质设置。
  const qualitySettingsRef = React.useRef({
    internalPlaybackQuality,
    externalPlaybackQuality,
  });

  const setCurrentTrackState = useCallback((track: Track | null) => {
    if (track) {
      const id = String(track.id);
      const cached = knownTrackByIdRef.current.get(id);
      // 队列快照为了控制 AsyncStorage 体积剥掉了 lyrics；若内存里已有完整曲目，
      // 切到这首时把歌词带回来，避免播放页歌词面板误报“暂无歌词”。
      const merged = !track.lyrics && cached?.lyrics ? { ...track, lyrics: cached.lyrics } : track;
      knownTrackByIdRef.current.set(id, merged);
      currentTrackRef.current = merged;
      setCurrentTrack(merged);
      return;
    }
    currentTrackRef.current = track;
    setCurrentTrack(track);
  }, []);

  /**
   * mini 态闲时预热播放页视觉（主题色 + 全屏大封面）。
   *
   * /player 是首次挂载时才会触发取色，若不预热，进全屏首帧拿不到主题色 → 背景先中性黑
   * 再跳色；900 档大封面也才从头下载。这里按 cover（而非 track 对象）触发，
   * 飞牛歌词懒加载并回 currentTrack 时不会重复调度。
   */
  useEffect(() => {
    primePlayerVisuals(currentTrack?.cover);
  }, [currentTrack?.cover]);

  /**
   * 歌词懒加载。
   *
   * 飞牛的曲目列表接口**不返回 lyrics**，歌词只有单曲接口
   * `GET /lyric/list?trackGUID=<guid>` 能取到（见 docs/fnos-music-api.md）；
   * AudioDock 原生源虽然列表带歌词，但持久化队列会剥掉非当前曲目的歌词，
   * 切歌后同样需要按 `GET /track/:id/lyrics` 补一次。
   * 拉到后并回当前曲目 —— 播放页歌词面板、车机歌词（CarWith /
   * Android Auto / CarPlay）、歌词字号预览共用同一份。
   *
   * 其它数据源的 Track 里已内建 lyrics，命中后直接跳过。
   */
  const lyricsCacheRef = useRef<Map<string, string>>(new Map());

  const applyLyricsToCurrentTrack = useCallback(
    (trackId: string, text: string) => {
      const current = currentTrackRef.current;
      if (!current || String(current.id) !== trackId) return;
      if (current.lyrics) return;
      setCurrentTrackState({ ...current, lyrics: text });
    },
    [setCurrentTrackState],
  );

  useEffect(() => {
    const track = currentTrackRef.current;
    if (!track) return;
    const trackId = String(track.id);
    // 数据源自带歌词 → 不用再拉
    if (track.lyrics) return;

    // 播放队列持久化时会剥掉非当前曲目的 lyrics，切到下一首后
    // currentTrack 可能拿到的是瘦快照；先查内存里的完整曲目缓存。
    const knownTrack = knownTrackByIdRef.current.get(trackId);
    if (knownTrack?.lyrics) {
      applyLyricsToCurrentTrack(trackId, knownTrack.lyrics);
      return;
    }

    // 飞牛列表不返回歌词；AudioDock 原生源切歌后队列快照也可能缺歌词，
    // 这两类源都按需拉单曲歌词（其它源歌词随列表一起下发）。
    const mappedSource = getMappedSourceType(getCurrentSourceType());
    if (
      !isFnosSource(getCurrentSourceType()) &&
      mappedSource !== "audiodock" &&
      mappedSource !== "ugreen" &&
      mappedSource !== "zspace"
    ) {
      return;
    }

    const cached = lyricsCacheRef.current.get(trackId);
    if (cached) {
      applyLyricsToCurrentTrack(trackId, cached);
      return;
    }

    let cancelled = false;
    getTrackLyrics(track.id)
      .then((res) => {
        if (cancelled) return;
        const text =
          typeof res?.data === "string" && res.data.trim() ? res.data : null;
        if (!text) return;
        lyricsCacheRef.current.set(trackId, text);
        applyLyricsToCurrentTrack(trackId, text);
      })
      .catch((error) => {
        console.warn("[Player] 加载歌词失败", error);
      });

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, applyLyricsToCurrentTrack]);

  // 预下载去重标记：记录已触发过预下载的 trackId，避免同一首歌重复下载。
  // setTrackListState 时清空（播放列表变化 → 重新计算预下载范围）。
  const preDownloadedIdsRef = useRef<Set<string>>(new Set());

  const setTrackListState = useCallback((tracks: Track[]) => {
    tracks.forEach((track) => {
      knownTrackByIdRef.current.set(String(track.id), track);
    });
    trackListRef.current = tracks;
    // 播放列表变化，清空预下载标记，下次切歌时重新计算前后 5 首
    preDownloadedIdsRef.current.clear();
    setTrackList(tracks);
  }, []);

  // 原生接管先立即显示 metadata，后台只补当前曲目的完整业务字段。
  // 自然连播到下一首时同一 effect 会继续补，不为整个原生队列批量发请求。
  useEffect(() => {
    const track = currentTrack;
    if (!track || !track.name) return;
    const id = String(track.id);
    const metadataOnly =
      adoptedMetadataOnlyTrackIdsRef.current.has(id) ||
      isAdoptedMetadataTrack(track);
    if (
      !metadataOnly ||
      adoptedMetadataHydrationInFlightRef.current.has(id)
    ) {
      return;
    }

    adoptedMetadataOnlyTrackIdsRef.current.add(id);
    const sourceType = getCurrentSourceType();
    adoptedMetadataHydrationInFlightRef.current.add(id);
    searchTracks(track.name, track.type, 50)
      .then((res) => {
        if (sourceType !== getCurrentSourceType()) return;
        const fullTrack = res.data?.find((item) => String(item.id) === id);
        if (!fullTrack) return;

        adoptedMetadataOnlyTrackIdsRef.current.delete(id);
        knownTrackByIdRef.current.set(id, fullTrack);
        const latestQueue = trackListRef.current;
        if (latestQueue.some((item) => String(item.id) === id)) {
          setTrackListState(
            latestQueue.map((item) => (String(item.id) === id ? fullTrack : item)),
          );
        }
        if (String(currentTrackRef.current?.id) === id) {
          setCurrentTrackState(fullTrack);
        }
      })
      .catch((error) => {
        console.warn("[Player] 补齐原生接管曲目失败", error);
      })
      .finally(() => {
        adoptedMetadataHydrationInFlightRef.current.delete(id);
      });
  }, [currentTrack, setCurrentTrackState, setTrackListState]);

  const getActiveTrackFromQueue = async (
    index: number,
    eventTrack?: unknown,
  ): Promise<Track | null> => {
    const queueTrack = eventTrack || await TrackPlayer.getTrack(index);
    const queueTrackId = (queueTrack as any)?.id;

    if (queueTrackId !== undefined && queueTrackId !== null) {
      const id = String(queueTrackId);
      return (
        trackListRef.current.find((track) => String(track.id) === id) ||
        knownTrackByIdRef.current.get(id) ||
        null
      );
    }

    return trackListRef.current[index] || null;
  };


  const normalizeStoredPlayMode = (storedPlayMode: string | null): PlayMode | null => {
    if (!storedPlayMode) return null;
    if (storedPlayMode === "SINGLE_ONCE") return PlayMode.SEQUENCE;
    if (Object.values(PlayMode).includes(storedPlayMode as PlayMode)) {
      return storedPlayMode as PlayMode;
    }
    return null;
  };

  const setActivePlayMode = (nextMode: PlayMode) => {
    playModeRef.current = nextMode;
    setPlayMode(nextMode);
  };

  const enterRadioPlaybackContext = () => {
    if (!isRadioModeRef.current) {
      normalPlayModeRef.current = playModeRef.current;
    }
    isRadioModeRef.current = true;
    setIsRadioMode(true);
    setActivePlayMode(radioPlayModeRef.current);
  };

  const exitRadioPlaybackContext = () => {
    if (!isRadioModeRef.current) return;
    radioPlayModeRef.current = playModeRef.current;
    isRadioModeRef.current = false;
    setIsRadioMode(false);
    // 退出电台：丢弃陈旧预载，避免下次进入电台时拿到上一段时间的曲目
    radioNextTrackRef.current = null;
    setIsLoading(false);
    if (loadingWatchdogRef.current) {
      clearTimeout(loadingWatchdogRef.current);
      loadingWatchdogRef.current = null;
    }
    setActivePlayMode(normalPlayModeRef.current);
  };

  useEffect(() => {
    skipIntroDurationRef.current = skipIntroDuration;
  }, [skipIntroDuration]);

  useEffect(() => {
    skipOutroDurationRef.current = skipOutroDuration;
  }, [skipOutroDuration]);

  useEffect(() => {
    isRadioModeRef.current = isRadioMode;
  }, [isRadioMode]);

  useEffect(() => {
    currentAudioQualityRef.current = currentAudioQuality;
  }, [currentAudioQuality]);

  useEffect(() => {
    preferredAudioQualityRef.current = preferredAudioQuality;
  }, [preferredAudioQuality]);

  useEffect(() => {
    let cancelled = false;
    const syncPreferredQuality = async () => {
      const nextQuality = await getCurrentPlaybackQualityPreference({
        internalPlaybackQuality,
        externalPlaybackQuality,
      });
      if (cancelled) return;
      setPreferredAudioQuality(nextQuality);
      preferredAudioQualityRef.current = nextQuality;
    };
    qualitySettingsRef.current = {
      internalPlaybackQuality,
      externalPlaybackQuality,
    };
    void syncPreferredQuality();
    return () => {
      cancelled = true;
    };
  }, [internalPlaybackQuality, externalPlaybackQuality]);

  useEffect(() => {
    playModeRef.current = playMode;
  }, [playMode]);

  useEffect(() => {
    trackListRef.current = trackList;
  }, [trackList]);

  useEffect(() => {
    currentTrackRef.current = currentTrack;
  }, [currentTrack]);

  useEffect(() => {
    let cancelled = false;

    const syncCurrentTrackQuality = async () => {
      if (!currentTrack || currentTrack.type === TrackType.AUDIOBOOK) {
        if (!cancelled) {
          setAvailableAudioQualities([]);
          setCurrentAudioQuality("lossless");
        }
        return;
      }

      const profile = await getTrackAudioQualityProfile(currentTrack);
      if (cancelled) return;
      setAvailableAudioQualities(profile.options);
      setCurrentAudioQuality(
        resolveTrackAudioQuality(
          profile,
          await getCurrentPlaybackQualityPreference({
            internalPlaybackQuality,
            externalPlaybackQuality,
          }),
        ),
      );
    };

    syncCurrentTrackQuality();

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, currentTrack?.type, internalPlaybackQuality, externalPlaybackQuality]);

  useEffect(() => {
    let cancelled = false;

    const syncWidget = async () => {
      if (!currentTrack) {
        try {
          const playbackState = await TrackPlayer.getPlaybackState();
          const activeTrack: any = await TrackPlayer.getActiveTrack();
          if (activeTrack) {
            const title = activeTrack.title || activeTrack.name || t('player.notPlaying');
            const artist = activeTrack.artist || "";
            const artwork = typeof activeTrack.artwork === "string" ? activeTrack.artwork : "";
            let coverPath: string | null = null;
            if (artwork) {
              const cached = await cacheCover(artwork);
              if (!cached.startsWith("http://") && !cached.startsWith("https://")) {
                coverPath = cached;
              }
            }
            const isPlayingNow = playbackState.state === State.Playing;
        await updateWidget({
          title,
          artist,
          coverPath,
          isPlaying: isPlayingNow,
          playMode: playMode,
          isLiked: false,
          position: Math.floor(positionRef.current),
          duration: Math.floor((activeTrack.duration as number | undefined) || 0),
        });
        lastWidgetStateRef.current = {
          trackId: activeTrack.id ?? null,
          isPlaying: isPlayingNow,
          coverPath: coverPath || "",
          playMode: playMode,
          isLiked: false,
          position: Math.floor(positionRef.current),
          duration: Math.floor((activeTrack.duration as number | undefined) || 0),
        };
            return;
          }
        } catch {
          // fall through
        }

        await updateWidget({
          title: t('player.notPlaying'),
          artist: "",
          coverPath: null,
          isPlaying: false,
          playMode: "",
          isLiked: false,
          position: 0,
          duration: 0,
        });
        lastWidgetStateRef.current = {
          trackId: null,
          isPlaying: false,
          coverPath: "",
          playMode: "",
          isLiked: false,
          position: 0,
          duration: 0,
        };
        return;
      }

      let coverPath: string | null = null;
      const artworkUrl = resolveArtworkUri(currentTrack);
      if (artworkUrl) {
        const cached = await cacheCover(artworkUrl);
        if (!cached.startsWith("http://") && !cached.startsWith("https://")) {
          coverPath = cached;
        }
      }

      if (cancelled) return;

      const isLiked = !!currentTrack.likedByUsers?.some((like: any) => like.userId === user?.id);
      const lock = widgetModeLockRef.current;
      const playModeValue =
        lock.until > Date.now() && lock.playMode ? lock.playMode : playModeRef.current;

      const lastState = lastWidgetStateRef.current;
      const nextCoverPath = coverPath || "";
      if (
        lastState.trackId === currentTrack.id &&
        lastState.isPlaying === isPlaying &&
        lastState.coverPath === nextCoverPath &&
        lastState.playMode === playModeValue &&
        lastState.isLiked === isLiked &&
        lastState.position === Math.floor(positionRef.current) &&
        lastState.duration === Math.floor(duration || currentTrack.duration || 0)
      ) {
        return;
      }

      lastWidgetStateRef.current = {
        trackId: currentTrack.id,
        isPlaying,
        coverPath: nextCoverPath,
        playMode: playModeValue,
        isLiked,
        position: Math.floor(positionRef.current),
        duration: Math.floor(duration || currentTrack.duration || 0),
      };

      await updateWidget({
        title: currentTrack.name,
        artist: currentTrack.artist,
        coverPath,
        isPlaying,
        playMode: playModeValue,
        isLiked,
        position: Math.floor(positionRef.current),
        duration: Math.floor(duration || currentTrack.duration || 0),
      });
    };

    syncWidget();
    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, isPlaying, playMode, user?.id, duration]);

  useEffect(() => {
    const syncWidgetProgress = async () => {
      const track = currentTrackRef.current;
      if (!track) return;

      const nextPosition = Math.floor(position);
      const nextDuration = Math.floor(duration || track.duration || 0);
      const lastState = lastWidgetStateRef.current;

      if (
        lastState.trackId === track.id &&
        lastState.position === nextPosition &&
        lastState.duration === nextDuration
      ) {
        return;
      }

      const isLiked =
        lastState.isLiked ??
        !!track.likedByUsers?.some((like: any) => like.userId === user?.id);

      await updateWidget({
        title: track.name,
        artist: track.artist,
        coverPath: lastState.coverPath || null,
        isPlaying,
        playMode: lastState.playMode || playModeRef.current,
        isLiked,
        position: nextPosition,
        duration: nextDuration,
      });

      lastWidgetStateRef.current = {
        ...lastState,
        trackId: track.id,
        isPlaying,
        position: nextPosition,
        duration: nextDuration,
      };
    };

    syncWidgetProgress();
  }, [currentTrack?.id, position, duration, isPlaying, user?.id]);

  const refreshWidgetCollections = useCallback(async () => {
    if (!user) return;
    try {
      const playlistsRes = await getPlaylists(mode as any, user.id);
      const historyRes =
        mode === "AUDIOBOOK"
          ? await getAlbumHistory(user.id, 0, 4, "AUDIOBOOK")
          : await getTrackHistory(user.id, 0, 4, "MUSIC");
      const latestRes = await getLatestTracks("MUSIC", false, 7);
      const recommendationsRes = await getRecommendedAlbums(
        mode,
        true,
        4,
        recommendationLikeRatio
      );
      const playlists = playlistsRes.code === 200 ? playlistsRes.data : [];
      const history = historyRes.code === 200
        ? mode === "AUDIOBOOK"
          ? historyRes.data.list.map((item: any) => ({
              id: item.trackId ?? item.track?.id ?? item.album?.id,
              name: item.album?.name || item.album?.title || t('player.untitled'),
              artist: item.album?.artist || "",
              cover: item.album?.cover || "",
              type: item.album?.type || "AUDIOBOOK",
              album: item.album?.name || "",
              resumeTrackId: item.trackId,
              resumeProgress: item.progress,
              albumId: item.album?.id,
            }))
          : historyRes.data.list.map((item: any) => item.track).filter(Boolean)
        : [];
      const latest = latestRes.code === 200 ? latestRes.data : [];
      const recommendations =
        recommendationsRes.code === 200 ? recommendationsRes.data : [];
      await updateWidgetCollections({
        playlists,
        history,
        latest,
        recommendations,
      });
    } catch (error) {
      if (__DEV__) {
        console.warn("[Widget] Failed to sync collections", error);
      }
    }
  }, [user?.id, mode, recommendationLikeRatio]);

  const refreshLatestWidgetItems = useCallback(async () => {
    try {
      const latestRes = await getLatestTracks("MUSIC", false, 7);
      const latest = latestRes.code === 200 ? latestRes.data : [];
      await updateWidgetCollections({ latest });
    } catch (error) {
      if (__DEV__) {
        console.warn("[Widget] Failed to refresh latest", error);
      }
    }
  }, []);

  const refreshRecommendationWidgetItems = useCallback(async () => {
    try {
      const recommendationsRes = await getRecommendedAlbums(
        mode,
        true,
        4,
        recommendationLikeRatio
      );
      const recommendations =
        recommendationsRes.code === 200 ? recommendationsRes.data : [];
      await updateWidgetCollections({ recommendations });
    } catch (error) {
      if (__DEV__) {
        console.warn("[Widget] Failed to refresh recommendations", error);
      }
    }
  }, [mode, recommendationLikeRatio]);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      await refreshWidgetCollections();
    };
    if (!cancelled) {
      run();
    }
    return () => {
      cancelled = true;
    };
  }, [refreshWidgetCollections]);

  useEffect(() => {
    positionRef.current = position;
  }, [position]);

  // 桌面歌词控制面板事件回调用的最新状态/动作引用
  // （事件监听只需注册一次，通过 ref 读取最新值，避免因依赖变化反复订阅）
  const isPlayingRef = React.useRef(false);
  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);
  const lyricActionsRef = React.useRef<{
    playNext: () => Promise<void>;
    playPrevious: () => Promise<void>;
    pause: () => Promise<void>;
    resume: () => Promise<void>;
  }>({
    playNext: async () => {},
    playPrevious: async () => {},
    pause: async () => {},
    resume: async () => {},
  });

  useEffect(() => {
    playbackRateRef.current = playbackRate;
  }, [playbackRate]);

  // ✨ 车机歌词推送：当播放进度变化时，推送当前歌词行到 CarWith / Android Auto / CarPlay
  const lastLyricRef = React.useRef<string>("");
  useEffect(() => {
    const track = currentTrackRef.current;
    if (!track?.lyrics) {
      if (lastLyricRef.current !== "") {
        lastLyricRef.current = "";
        updateMediaControlBridgeLyrics("");
        updateDesktopLyricsLine("");
      }
      return;
    }
    const line = getActiveLyricLine(track.lyrics, position);
    if (line !== lastLyricRef.current) {
      lastLyricRef.current = line;
      updateMediaControlBridgeLyrics(line);
      updateDesktopLyricsLine(line);
    }
  }, [position, currentTrack]);

  // ✨ 桌面歌词（Android 悬浮窗）：开关联动显示/隐藏，样式变化实时下发
  useEffect(() => {
    if (!desktopLyricsEnabled) {
      hideDesktopLyrics();
      return;
    }
    showDesktopLyrics();
    return () => {
      hideDesktopLyrics();
    };
  }, [desktopLyricsEnabled]);

  useEffect(() => {
    if (!desktopLyricsEnabled) return;
    applyDesktopLyricsStyle({
      fontSize: desktopLyricsFontSize,
      textColor: desktopLyricsTextColor,
      strokeColor: desktopLyricsStrokeColor,
      strokeWidth: desktopLyricsStrokeWidth,
    });
  }, [
    desktopLyricsEnabled,
    desktopLyricsFontSize,
    desktopLyricsTextColor,
    desktopLyricsStrokeColor,
    desktopLyricsStrokeWidth,
  ]);

  // 悬浮窗一体式控制面板事件：样式调整回写设置持久化；「关闭歌词」联动关闭开关；
  // 播放控制按钮（prev/next/togglePlay）经 ref 执行最新播放动作。
  // applyStyle 由上面的 effect 幂等回灌原生层（原生 applyStyle 不发事件，无循环）。
  useEffect(() => {
    const sub = addDesktopLyricsEventListener((event) => {
      if (event.action === "styleChanged") {
        void updateSetting("desktopLyricsFontSize", event.fontSize);
        void updateSetting("desktopLyricsTextColor", event.textColor);
        void updateSetting("desktopLyricsStrokeColor", event.strokeColor);
        void updateSetting("desktopLyricsStrokeWidth", event.strokeWidth);
      } else if (event.action === "closeRequested") {
        void updateSetting("desktopLyricsEnabled", false);
      } else if (event.action === "prev") {
        void lyricActionsRef.current.playPrevious();
      } else if (event.action === "next") {
        void lyricActionsRef.current.playNext();
      } else if (event.action === "togglePlay") {
        if (isPlayingRef.current) {
          void lyricActionsRef.current.pause();
        } else {
          void lyricActionsRef.current.resume();
        }
      }
    });
    return () => sub.remove();
  }, [updateSetting]);

  // 桌面歌词：播放状态实时回推悬浮窗（切换播放/暂停图标）
  useEffect(() => {
    if (!desktopLyricsEnabled) return;
    updateDesktopLyricsPlaybackState(isPlaying);
  }, [desktopLyricsEnabled, isPlaying]);

  const syncMediaControlCenterState = async () => {
    if (Platform.OS !== "android") return;
    try {
      const playback = await TrackPlayer.getPlaybackState();
      const queue = await TrackPlayer.getQueue();
      const hasTrack = !!currentTrackRef.current || queue.length > 0;

      let state: "playing" | "paused" | "buffering" | "loading" | "stopped" | "none" = "paused";
      if (playback.state === State.Playing) state = "playing";
      else if (playback.state === State.Buffering) state = "buffering";
      else if (playback.state === State.Loading) state = "loading";
      else if (playback.state === State.Stopped) state = "stopped";

      await updateMediaControlBridgePlaybackState({
        state,
        position: positionRef.current,
        speed: state === "playing" ? 1 : 0,
        // HyperOS 控制中心对 skip 能力比较敏感，这里稳定开启，具体是否可跳由业务逻辑决定
        canSkipNext: hasTrack,
        canSkipPrevious: hasTrack,
      });

      if (currentTrackRef.current) {
        await updateMediaControlBridgeMetadata({
          title: currentTrackRef.current.name,
          artist: currentTrackRef.current.artist,
          album: currentTrackRef.current.album || "Unknown Album",
          duration: currentTrackRef.current.duration || 0,
        });
      }
    } catch (e) {
      console.warn("[MediaControlBridge] sync state failed", e);
    }
  };

  // ✨ 加载本地存储的跳过设置
  useEffect(() => {
    const loadSkipSettings = async () => {
      try {
        const intro = await AsyncStorage.getItem("skipIntroDuration");
        const outro = await AsyncStorage.getItem("skipOutroDuration");
        if (intro) setSkipIntroDurationState(parseInt(intro, 10));
        if (outro) setSkipOutroDurationState(parseInt(outro, 10));
        const storedPlayMode = normalizeStoredPlayMode(
          (await AsyncStorage.getItem(PLAYBACK_MODE_KEY)) ??
          (await AsyncStorage.getItem(LEGACY_PLAY_MODE_KEY))
        );
        const storedRadioPlayMode = normalizeStoredPlayMode(
          await AsyncStorage.getItem(RADIO_PLAYBACK_MODE_KEY)
        );

        if (storedPlayMode) {
          normalPlayModeRef.current = storedPlayMode;
          if (!isRadioModeRef.current) {
            setActivePlayMode(storedPlayMode);
          }
        }
        if (storedRadioPlayMode) {
          radioPlayModeRef.current = storedRadioPlayMode;
        }
      } catch (e) {
        console.error("Failed to load skip settings", e);
      }
    };
    loadSkipSettings();
  }, []);

  // ✨ 封装 Setter 并持久化
  const setSkipIntroDuration = async (seconds: number) => {
    setSkipIntroDurationState(seconds);
    await AsyncStorage.setItem("skipIntroDuration", String(seconds));
  };

  const setSkipOutroDuration = async (seconds: number) => {
    setSkipOutroDurationState(seconds);
    await AsyncStorage.setItem("skipOutroDuration", String(seconds));
  };

  // Setup Player
  useEffect(() => {
    const setupPlayer = async () => {
      try {
        await TrackPlayer.setupPlayer({
          iosCategory: IOSCategory.Playback,
          iosCategoryMode: IOSCategoryMode.Default,
          iosCategoryOptions: [
            IOSCategoryOptions.AllowBluetooth,
            IOSCategoryOptions.AllowBluetoothA2DP,
            IOSCategoryOptions.AllowAirPlay,
            IOSCategoryOptions.DuckOthers,
          ],
          // 秒播优化（缓冲参数单位均为秒）：
          // minBuffer 默认 50s 过大——播放器会一直等到缓冲了 50s 才稳定播放，起播慢。
          // 降到 15s 保证流畅度的同时显著缩短起播等待。
          minBuffer: 15,
          // maxBuffer 限制总缓冲量，避免无限拉流占内存；与 minBuffer 保持合理比例。
          maxBuffer: 50,
          // playBuffer 是「起播/seek 后需要多少缓冲才开始出声」的阈值，默认 2.5s 合理，
          // 显式写出避免被 minBuffer 间接拉高。
          playBuffer: 2.5,
          // backBuffer 保留已播内容，避免 seek 回退时重新拉流；30s 够覆盖常见回退场景。
          backBuffer: 30,
        });
        await updatePlayerCapabilities();
        setIsSetup(true);
      } catch (error: any) {
        if (error?.message?.includes("already been initialized")) {
          setIsSetup(true);
        } else {
          console.error("[TrackPlayer] setup failed", error);
        }
      }
    };
    setupPlayer();
  }, []);

  // ✨ 播放错误兜底（如 iOS SwiftAudioEx itemWasUnplayable / error 4）：
  // 1. 若当前曲目正用本地缓存 file:// 播放 —— 缓存文件可能损坏/半成品/
  //    扩展名漂移，剔除缓存后原地用远端 URL 重建该曲目并重试一次；
  // 2. 重试仍失败或本来就是远端播放 —— 跳到下一首，避免卡死在坏曲目上。
  const handlePlaybackError = async () => {
    const track = currentTrackRef.current;
    if (!track) {
      await playNext();
      return;
    }

    const key = String(track.id);
    const count = (playbackErrorCountRef.current[key] ?? 0) + 1;
    playbackErrorCountRef.current[key] = count;

    const cachedPath = getCachedTrackPathSync(track.id, track.path);
    if (count === 1 && cachedPath) {
      console.warn(
        `[Player] Cached file unplayable, evicting & retrying remote: ${key}`
      );
      try {
        await removeCachedTrack(track.id, track.path);
        const activeIndex = await TrackPlayer.getActiveTrackIndex();
        if (activeIndex === undefined) {
          await playNext();
          return;
        }
        const retryQuality = getPlaybackQualityPreferenceSync(
          qualitySettingsRef.current
        );
        const remoteUri = track.path.startsWith("http")
          ? track.path
          : track.type === TrackType.AUDIOBOOK
            ? `${getBaseURL()}${track.path
                .split("/")
                .map(encodeURIComponent)
                .join("/")}`
            : buildTrackPlaybackUrl(track, retryQuality);
        await TrackPlayer.remove(activeIndex);
        await TrackPlayer.add(
          {
            id: String(track.id),
            url: remoteUri,
            title: track.name,
            artist: track.artist,
            album: track.album || "Unknown Album",
            artwork: resolveArtworkUri(track),
            duration: track.duration || 0,
            type: track.type,
            headers: mediaHeaders,
          } as any,
          activeIndex
        );
        await TrackPlayer.skip(activeIndex);
        await TrackPlayer.play();
        return;
      } catch (e) {
        console.warn("[Player] Cache-evict retry failed", e);
      }
    }

    // 远端本身不可播（404/鉴权/不支持的编码）或重试失败：跳过坏曲目防止卡死
    await playNext();
  };

  useTrackPlayerEvents(
    [
      Event.PlaybackState,
      Event.PlaybackError,
      Event.PlaybackQueueEnded,
      Event.PlaybackActiveTrackChanged,
    ],
    async (event) => {
      if (event.type === Event.PlaybackError) {
        console.error(
          "An error occurred while playing the current track.",
          event
        );
        // 播放出错时清空预加载缓存，避免可能的问题
        radioNextTrackRef.current = null;
        if (isRadioModeRef.current) {
          playNext();
        } else {
          void handlePlaybackError();
        }
      }
      if (event.type === Event.PlaybackState) {
        setIsPlaying(event.state === State.Playing);
        // 成功起播后清空错误计数，后续再出错允许重新走「剔缓存重试」
        if (event.state === State.Playing) {
          playbackErrorCountRef.current = {};
        }
        const isBuffering =
          event.state === State.Buffering || event.state === State.Loading;
        setIsLoading(isBuffering);

        // 电台 Loading 看门狗：若原生状态长时间停在 Buffering/Loading 不再变化
        // （队列错位/active track 丢失的典型症状），主动自愈——清 loading 并
        // 用 setQueue 单曲重建当前曲目，避免永久卡在"加载中"要重进 app。
        // 只在电台模式启用，普通模式不动。
        if (loadingWatchdogRef.current) {
          clearTimeout(loadingWatchdogRef.current);
          loadingWatchdogRef.current = null;
        }
        if (isRadioModeRef.current && isBuffering) {
          loadingWatchdogRef.current = setTimeout(() => {
            loadingWatchdogRef.current = null;
            if (!isRadioModeRef.current || !isBuffering) return;
            console.warn("[Radio] Loading watchdog fired, recovering current track");
            setIsLoading(false);
            // 用当前曲目重建单曲队列；没有当前曲目则直接续播下一首随机曲
            const stuck = currentTrackRef.current;
            if (stuck) {
              void playTrack(stuck, undefined, true, true);
            } else if (!radioAdvanceInFlightRef.current) {
              void playNext();
            }
          }, 12000);
        }
        await syncMediaControlCenterState();

        // ✨ 切歌/连播兜底：加载结束后若原生状态停在 Stopped/Ready（而非 Playing/Paused），
        // 说明 play() 意图被 setQueue/skip/remove 的队列重建吞掉了，这里自动补播。
        // 触发条件（同时满足）：
        //   1. 状态不是 Buffering/Loading/Playing/Paused（即 Stopped/Ready/None）
        //   2. 用户没有主动暂停（userPausedRef.current === false）
        //   3. 有明确切歌请求（手动切歌）或当前有活跃曲目（自动连播）
        // 手动切歌：pendingPlaybackTrackIdRef 非空且匹配当前曲目
        // 自动连播：pending 已清空但 currentTrack 存在（TrackPlayer 自动切下一首后停在 Ready）
        const isManualSwitchPending =
          isPlaybackRequestPendingRef.current &&
          pendingPlaybackTrackIdRef.current &&
          String(currentTrackRef.current?.id) === pendingPlaybackTrackIdRef.current;
        const isAutoAdvanceStuck =
          !isPlaybackRequestPendingRef.current &&
          !suppressAutoResumeRef.current &&
          currentTrackRef.current &&
          !userPausedRef.current;

        if (
          !suppressAutoResumeRef.current &&
          event.state !== State.Buffering &&
          event.state !== State.Loading &&
          event.state !== State.Playing &&
          event.state !== State.Paused &&
          (isManualSwitchPending || isAutoAdvanceStuck)
        ) {
          console.log(
            "[Player] Auto-resume after track switch, state:",
            event.state,
            "manual:",
            isManualSwitchPending,
            "auto:",
            isAutoAdvanceStuck
          );
          TrackPlayer.play().catch(() => {});
        }
      }
      if (event.type === Event.PlaybackActiveTrackChanged) {
        // ✨ 当切歌发生（无论是手动还是自动播放下一首）
        if (event.index !== undefined) {
          const nextTrack = await getActiveTrackFromQueue(
            event.index,
            (event as any).track,
          );
          if (!nextTrack) return;
          if (
            isPlaybackRequestPendingRef.current &&
            pendingPlaybackTrackIdRef.current &&
            String(nextTrack.id) !== pendingPlaybackTrackIdRef.current
          ) {
            return;
          }

          console.log(`[Player] Active track changed to index ${event.index}: ${nextTrack.name}`);

          setCurrentTrackState(nextTrack);
          isSkippingOutroRef.current = false;

          // 飞牛这类源：原生播控的封面是裸远端地址（系统拉图带不了
          // Authorization 头），后台落盘后把本地封面写回去
          syncArtworkToActiveTrack(nextTrack).catch(() => {});

          // ✨ 智能预缓存：当前曲目开始播放时，预下载播放列表前后各 5 首（共 10 首）。
          // 已缓存/已触发过的曲目跳过（preDownloadedIdsRef 去重），
          // 播放列表变化时 setTrackListState 会清空该标记重新计算。
          //
          // ⚠️ 最多 2 首并发下载（不是串行也不是全并发）：
          // 10 首同时 fetch 会和当前播放的流请求抢带宽，导致播放流
          // android-io-bad-http-status（实测日志 00:31:09）。
          // 2 并发 + 3s 延迟让当前曲目优先完成初始缓冲，再以小并发预下载。
          // 流量敏感用户可关闭「边播边缓存」开关（cacheEnabled=false 时 resolveTrackUri 直接走远端）。
          const currentListIndex = trackListRef.current.findIndex((t) => t.id === nextTrack.id);
          if (currentListIndex >= 0) {
            const PRELOAD_RANGE = 5;
            const CONCURRENCY = 2;
            const list = trackListRef.current;
            // 延迟 3 秒让当前曲目优先完成初始缓冲
            await new Promise((r) => setTimeout(r, 3000));

            // 收集需要预下载的曲目（跳过当前/已触发/已缓存）
            const toDownload: Track[] = [];
            for (
              let i = Math.max(0, currentListIndex - PRELOAD_RANGE);
              i <= Math.min(list.length - 1, currentListIndex + PRELOAD_RANGE);
              i++
            ) {
              if (i === currentListIndex) continue;
              const t = list[i];
              const key = String(t.id);
              if (preDownloadedIdsRef.current.has(key)) continue;
              preDownloadedIdsRef.current.add(key);
              toDownload.push(t);
            }

            // 最多 CONCURRENCY 首并发下载
            for (let i = 0; i < toDownload.length; i += CONCURRENCY) {
              const batch = toDownload.slice(i, i + CONCURRENCY);
              await Promise.all(
                batch.map((t) =>
                  resolveTrackUri(t, { cacheEnabled, shouldDownload: true }).catch(() => {})
                )
              );
            }
            console.log(
              `[Player] Pre-loading ±${PRELOAD_RANGE} around index ${currentListIndex} (${toDownload.length} tracks)`
            );
          }

          // ✨ 处理有声书自动跳过片头
          if (
            nextTrack.type === TrackType.AUDIOBOOK &&
            skipIntroDurationRef.current > 0 &&
            event.lastIndex !== undefined // 确保是自动切换或手动切，不是第一次加载
          ) {
            console.log(`[AutoSkip] Native transition detected, skipping intro: ${skipIntroDurationRef.current}s`);
            await TrackPlayer.seekTo(skipIntroDurationRef.current);
          }

          await updateMediaControlBridgeMetadata({
            title: nextTrack.name,
            artist: nextTrack.artist,
            album: nextTrack.album || "Unknown Album",
            duration: nextTrack.duration || 0,
          });
          await syncMediaControlCenterState();
        }
      }
      if (event.type === Event.PlaybackQueueEnded) {
        if (isPlaybackRequestPendingRef.current) return;

        const now = Date.now();
        if (now - lastAutoNextAtRef.current < 800) {
          return;
        }
        lastAutoNextAtRef.current = now;

        // 如果是电台模式，需要手动加载下一首
        if (isRadioModeRef.current) {
            await playNext();
            return;
        }

        // 兜底：队列结束后按业务播放列表续播，避免依赖控制中心远程事件
        await playNext();
      }
    }
  );

  // ✨ 监控片尾自动跳过逻辑
  useEffect(() => {
    // 只有有声书且正在播放且设置了跳过片尾才生效
    if (
      !isPlaying ||
      skipOutroDuration <= 0 ||
      duration <= 0 ||
      currentTrack?.type !== TrackType.AUDIOBOOK
    )
      return;

    const remaining = duration - position;

    // remaining > 1 是为了防止刚加载时 position 为 0 导致误判 (虽然 playTrack 会 Seek)
    // 或者是防止 duration 还没完全加载出来
    if (
      remaining <= skipOutroDuration &&
      remaining > 0.5 &&
      !isSkippingOutroRef.current
    ) {
      console.log(
        `[AutoSkip] Outro detected (${remaining.toFixed(1)}s left), skipping to next.`
      );
      isSkippingOutroRef.current = true;
      playNext();
    }
  }, [position, duration, isPlaying, skipOutroDuration, currentTrack]);

  const getNextIndex = (
    currentIndex: number,
    mode: PlayMode,
    list: Track[]
  ) => {
    if (list.length === 0) return -1;
    switch (mode) {
      case PlayMode.SEQUENCE:
        return currentIndex + 1 < list.length ? currentIndex + 1 : -1;
      case PlayMode.LOOP_LIST:
        return (currentIndex + 1) % list.length;
      case PlayMode.SHUFFLE:
        return getRandomIndex(list.length, currentIndex);
      case PlayMode.LOOP_SINGLE:
        return currentIndex;
      default:
        return currentIndex + 1 < list.length ? currentIndex + 1 : -1;
    }
  };

  const getRandomIndex = (listLength: number, excludeIndex: number) => {
    if (listLength <= 1) return listLength === 1 ? 0 : -1;
    let randomIndex = Math.floor(Math.random() * listLength);
    if (randomIndex === excludeIndex) {
      randomIndex = (randomIndex + 1) % listLength;
    }
    return randomIndex;
  };

  const prepareAudioQuality = async (
    track: Track,
    preferredQuality?: AudioQuality,
  ): Promise<{ selectedQuality: AudioQuality; options: AudioQualityOption[] }> => {
    if (track.type === TrackType.AUDIOBOOK) {
      return { selectedQuality: "lossless", options: [] };
    }

    const profile = await getTrackAudioQualityProfile(track);
    const selectedQuality = resolveTrackAudioQuality(
      profile,
      preferredQuality ??
        (await getCurrentPlaybackQualityPreference({
          internalPlaybackQuality,
          externalPlaybackQuality,
        })),
    );

    return { selectedQuality, options: profile.options };
  };

  const getPreviousIndex = (
    currentIndex: number,
    mode: PlayMode,
    list: Track[]
  ) => {
    if (list.length === 0) return -1;
    if (mode === PlayMode.SHUFFLE) {
      return getRandomIndex(list.length, currentIndex);
    }
    if (currentIndex > 0) return currentIndex - 1;
    return list.length - 1;
  };

  const updatePlayerCapabilities = async (track?: Track) => {
    const isAudiobookAndroid =
      Platform.OS === "android" && track?.type === TrackType.AUDIOBOOK;

    const capabilities = [
      Capability.Play,
      Capability.Pause,
      Capability.SkipToNext,
      Capability.SkipToPrevious,
      Capability.Stop,
      Capability.SeekTo,
    ];

    const compactCapabilities = [
      Capability.Play,
      Capability.Pause,
      Capability.SkipToNext,
      Capability.SkipToPrevious,
    ];

    if (isAudiobookAndroid) {
      capabilities.push(Capability.JumpBackward);
      capabilities.push(Capability.JumpForward);
      compactCapabilities.push(Capability.JumpBackward);
      compactCapabilities.push(Capability.JumpForward);
    }

    const jumpOptions = isAudiobookAndroid
      ? {
          // @ts-ignore
          jumpForwardInterval: 15,
          // @ts-ignore
          jumpBackwardInterval: 15,
        }
      : {};

    await TrackPlayer.updateOptions({
      capabilities,
      compactCapabilities,
      ...jumpOptions,
      // ✨ 优化：缩短进度更新间隔以提高片尾跳过精度
      progressUpdateEventInterval: 1,
      android: {
        appKilledPlaybackBehavior:
          AppKilledPlaybackBehavior.ContinuePlayback,
      },
    } as any);
  };

  const fetchRadioTrackWithRetry = async (retries = 3): Promise<Track | null> => {
    for (let i = 0; i < retries; i++) {
      try {
        let res = await getRecommendedTracks(TrackType.MUSIC, 1, recommendationLikeRatio);
        if (res.code === 200 && res.data && res.data.length > 0) {
          if (res.data[0].id !== currentTrackRef.current?.id) {
            return res.data[0];
          }
          // 如果和当前相同，再请求一次
          res = await getRecommendedTracks(TrackType.MUSIC, 1, recommendationLikeRatio);
          if (res.code === 200 && res.data && res.data.length > 0) {
            return res.data[0];
          }
        }
      } catch (e) {
        console.error(`Radio track fetch attempt ${i + 1} failed`, e);
      }
      if (i < retries - 1) {
        await new Promise((r) => setTimeout(r, 500 * (i + 1)));
      }
    }
    return null;
  };

  const preloadNextRadioTrack = async () => {
    if (!isRadioModeRef.current) return;
    const track = await fetchRadioTrackWithRetry();
    if (track) {
      radioNextTrackRef.current = track;
    }
  };

  const playNext = async () => {
    if (isRadioModeRef.current) {
      // 串行锁：QueueEnded / PlaybackError / 用户点 next 可能同时进入，
      // 并发 playTrack 交错是队列错位、卡 Loading 的根因之一，直接丢弃重入。
      if (radioAdvanceInFlightRef.current) return;
      radioAdvanceInFlightRef.current = true;
      try {
        let nextTrack = radioNextTrackRef.current;
        if (!nextTrack || nextTrack.id === currentTrackRef.current?.id) {
          nextTrack = await fetchRadioTrackWithRetry();
        }
        radioNextTrackRef.current = null;

        if (nextTrack) {
          await playTrack(nextTrack, undefined, true);
          preloadNextRadioTrack();
        } else {
          console.error("Radio playNext failed: no track available after retries");
          setIsLoading(false);
          await TrackPlayer.pause();
        }
      } catch (e) {
        console.error("Radio playNext failed", e);
        setIsLoading(false);
        await TrackPlayer.pause();
      } finally {
        radioAdvanceInFlightRef.current = false;
      }
      return;
    }

    const list = trackListRef.current;
    if (playModeRef.current === PlayMode.LOOP_SINGLE) {
      await seekTo(0);
      return;
    }
    
    // 非随机模式下，优先使用原生队列切歌，减少重建队列开销。
    // 队列结束事件触发时，原生队列仍可能保留多首歌但 active index 已经在最后一首，
    // 这时直接 skipToNext 会失败并中断业务列表兜底续播。
    const queue = await TrackPlayer.getQueue();
    const activeIndex = await TrackPlayer.getActiveTrackIndex();
    if (
      playModeRef.current !== PlayMode.SHUFFLE &&
      activeIndex !== undefined &&
      activeIndex < queue.length - 1
    ) {
      await TrackPlayer.skipToNext();
      return;
    }

    const current = currentTrackRef.current;
    if (!current || list.length === 0) return;
    const currentIndex = list.findIndex((t) => t.id === current.id);
    if (currentIndex === -1) return;
    const nextIndex = getNextIndex(currentIndex, playModeRef.current, list);
    if (nextIndex !== -1) {
      await playTrack(list[nextIndex]);
    } else {
      await TrackPlayer.pause();
    }
  };

  const playPrevious = async () => {
    if (isRadioModeRef.current) {
      await playNext(); // Previous also plays random in radio mode
      return;
    }

    const list = trackListRef.current;
    const current = currentTrackRef.current;
    if (!current || list.length === 0) return;
    const currentIndex = list.findIndex((t) => t.id === current.id);
    if (currentIndex === -1) return;
    const prevIndex = getPreviousIndex(currentIndex, playModeRef.current, list);
    if (prevIndex !== -1) {
      await playTrack(list[prevIndex]);
    }
  };

  /** 横屏封面轮播滑切/点按：直接播放队列指定索引（绕过 playMode，对齐点列表直跳语义） */
  const playAt = async (index: number) => {
    const list = trackListRef.current;
    if (index < 0 || index >= list.length) return;
    const current = currentTrackRef.current;
    if (current && list[index]?.id === current.id) return;
    await playTrack(list[index]);
  };

  const getNextPlayMode = (current: PlayMode) => {
    const modes = [
      PlayMode.SEQUENCE,
      PlayMode.SHUFFLE,
      PlayMode.LOOP_LIST,
      PlayMode.LOOP_SINGLE,
    ];
    const currentIndex = modes.indexOf(current);
    return modes[(currentIndex + 1) % modes.length];
  };

  const updateWidgetWithOverrides = async (overrides: {
    playMode?: PlayMode;
    isLiked?: boolean;
    isPlaying?: boolean;
  }) => {
    const track = currentTrackRef.current;
    if (!track) return;

    const liked =
      overrides.isLiked ??
      !!track.likedByUsers?.some((like: any) => like.userId === user?.id);
    const lock = widgetModeLockRef.current;
    const nextPlayMode =
      overrides.playMode ??
      (lock.until > Date.now() && lock.playMode ? lock.playMode : playModeRef.current);
    const nextIsPlaying = overrides.isPlaying ?? lastWidgetStateRef.current.isPlaying;
    const coverPath = lastWidgetStateRef.current.coverPath || null;

    await updateWidget({
      title: track.name,
      artist: track.artist,
      coverPath,
      isPlaying: nextIsPlaying,
      playMode: nextPlayMode,
      isLiked: liked,
      position: Math.floor(positionRef.current),
      duration: Math.floor(duration || track.duration || 0),
    });

    lastWidgetStateRef.current = {
      trackId: track.id,
      isPlaying: nextIsPlaying,
      coverPath: coverPath || "",
      playMode: nextPlayMode,
      isLiked: liked,
      position: Math.floor(positionRef.current),
      duration: Math.floor(duration || track.duration || 0),
    };
  };

  const applyPlayMode = async (nextMode: PlayMode) => {
    // Update ref immediately to avoid widget refresh reverting during state lag.
    setActivePlayMode(nextMode);
    if (isRadioModeRef.current) {
      radioPlayModeRef.current = nextMode;
      await AsyncStorage.setItem(RADIO_PLAYBACK_MODE_KEY, nextMode);
    } else {
      normalPlayModeRef.current = nextMode;
      await AsyncStorage.setItem(PLAYBACK_MODE_KEY, nextMode);
    }
    savePlaybackState(mode);
  };

  const togglePlayMode = async () => {
    const nextMode = getNextPlayMode(playModeRef.current);
    await applyPlayMode(nextMode);
  };

  const getContentModeForTrack = (track?: Track | null) =>
    track?.type === TrackType.AUDIOBOOK ? "AUDIOBOOK" : "MUSIC";

  const switchContentModeForIncomingTrack = async (track?: Track | null) => {
    exitRadioPlaybackContext();
    const nextMode = getContentModeForTrack(track);
    if (mode === nextMode) return;

    await savePlaybackState(prevModeRef.current);
    skipNextModeRestoreRef.current = true;
    await setMode(nextMode);
    prevModeRef.current = nextMode;
  };

  // 持久化瘦身：Track 带 lyrics 长文本和 likedByUsers/listenedByUsers/playlists
  // 等嵌套数组。音乐队列常是整个曲库（数百上千首），整列原始 JSON 可达数 MB，
  // 超出 AsyncStorage（Android 默认 6MB）容量后写入永远失败、catch 只打日志——
  // playbackState_MUSIC 一直缺失，冷启动恢复不到 mini 播放器
  // （有声书队列只是单专辑几十集，体积小所以一直正常）。
  // 因此只保留当前曲目前后各 PERSIST_TRACK_WINDOW 首，并剥离大字段
  // （当前曲目保留歌词，供播放页/车机歌词直接用）。
  const sanitizeTrackForPersist = (t: Track, keepLyrics = false): Track => {
    const {
      lyrics,
      likedByUsers,
      listenedByUsers,
      likedAsAudiobookByUsers,
      listenedAsAudiobookByUsers,
      playlists,
      ...rest
    } = t as any;
    if (keepLyrics) {
      rest.lyrics = lyrics ?? null;
    }
    return rest as Track;
  };
  const PERSIST_TRACK_WINDOW = 50;

  const savePlaybackState = async (targetMode: string) => {
    if (!currentTrackRef.current || !isSetup) return;
    const current = currentTrackRef.current;
    const fullList = trackListRef.current;
    const currentIndex = Math.max(
      0,
      fullList.findIndex((t) => t.id === current.id)
    );
    const windowStart = Math.max(0, currentIndex - PERSIST_TRACK_WINDOW);
    const persistCurrent = sanitizeTrackForPersist(current, true);
    const persistList = fullList
      .slice(windowStart, windowStart + PERSIST_TRACK_WINDOW * 2 + 1)
      .map((t) => sanitizeTrackForPersist(t, t.id === current.id));
    const playModeToSave = isRadioModeRef.current
      ? normalPlayModeRef.current
      : playModeRef.current;
    const state = {
      currentTrack: persistCurrent,
      trackList: persistList,
      position: positionRef.current,
      playMode: playModeToSave,
      playbackRate: playbackRateRef.current,
    };
    try {
      await AsyncStorage.setItem(
        `playbackState_${targetMode}`,
        JSON.stringify(state)
      );
    } catch (e) {
      // 兜底：即便窗口化后仍写失败（极端大歌词/存储满），降级为单曲目最小状态，
      // 至少保证下次冷启动 mini 播放器能恢复。
      console.error("Failed to save playback state", e);
      try {
        await AsyncStorage.setItem(
          `playbackState_${targetMode}`,
          JSON.stringify({
            currentTrack: persistCurrent,
            trackList: [persistCurrent],
            position: positionRef.current,
            playMode: playModeToSave,
            playbackRate: playbackRateRef.current,
          })
        );
      } catch (fallbackError) {
        console.error("Failed to save minimal playback state", fallbackError);
      }
    }
  };

  /**
   * JS/UI 进程被系统回收后，原生播放服务可能仍在续播。此时原生队列才是
   * 实时真相，持久化快照只负责补齐业务字段，不能再 setQueue/skip/seekTo
   * 把原生当前曲目和进度覆盖回上次保存的位置。
   */
  const restoreNativePlayback = async (
    targetMode: string,
    shouldAdopt: boolean,
    savedState?: {
      currentTrack?: Track;
      trackList?: Track[];
    },
  ): Promise<boolean> => {
    if (!shouldAdopt) return false;

    try {
      const [nativeQueue, activeIndex, playback] = await Promise.all([
        TrackPlayer.getQueue(),
        TrackPlayer.getActiveTrackIndex(),
        TrackPlayer.getPlaybackState(),
      ]);
      if (activeIndex === undefined) return false;

      const nativeActive = await TrackPlayer.getActiveTrack();
      if (!nativeActive || nativeActive.id === undefined || nativeActive.id === null) {
        return false;
      }

      const savedById = new Map<string, Track>();
      for (const track of savedState?.trackList || []) {
        savedById.set(String(track.id), track);
      }
      if (savedState?.currentTrack) {
        savedById.set(String(savedState.currentTrack.id), savedState.currentTrack);
      }

      // 原生队列可能比持久化的 ±50 首窗口更长，也可能已在后台自动切到
      // 窗口外的曲目。按原生队列顺序恢复业务列表，未知曲目用 RNTP 元数据
      // 兜底；后续 playNext/playPrevious 和 ActiveTrackChanged 都按 ID 对齐，
      // 不把持久化窗口下标误当成原生队列下标。
      const toBusinessTrack = (nativeTrack: any): Track => {
        const id = String(nativeTrack.id);
        const known = savedById.get(id) || knownTrackByIdRef.current.get(id);
        if (known && !isAdoptedMetadataTrack(known)) {
          adoptedMetadataOnlyTrackIdsRef.current.delete(id);
          return known;
        }
        adoptedMetadataOnlyTrackIdsRef.current.add(id);
        if (known) return known;

        const type =
          nativeTrack.type === TrackType.AUDIOBOOK || targetMode === "AUDIOBOOK"
            ? TrackType.AUDIOBOOK
            : TrackType.MUSIC;
        return {
          id: nativeTrack.id,
          name: nativeTrack.title || nativeTrack.name || "",
          path: nativeTrack.url || "",
          artist: nativeTrack.artist || "",
          album: nativeTrack.album || "",
          cover: typeof nativeTrack.artwork === "string" ? nativeTrack.artwork : null,
          duration: nativeTrack.duration ?? null,
          lyrics: null,
          index: null,
          type,
          createdAt: ADOPTED_METADATA_TRACK_CREATED_AT,
        } as Track;
      };

      const businessQueue = nativeQueue.length
        ? nativeQueue.map((track) => toBusinessTrack(track))
        : [toBusinessTrack(nativeActive)];
      const activeId = String(nativeActive.id);
      const activeTrack =
        businessQueue.find((track) => String(track.id) === activeId) ||
        toBusinessTrack(nativeActive);

      setTrackListState(businessQueue);
      setCurrentTrackState(activeTrack);
      setIsPlaying(playback.state === State.Playing);
      setIsLoading(
        playback.state === State.Buffering || playback.state === State.Loading,
      );
      userPausedRef.current = playback.state === State.Paused;
      // 接管已经在播放/缓冲的原生服务不属于“恢复时自动出声”，后续连播
      // 仍需保持原有兜底；暂停/就绪状态则继续禁止任何自动补播。
      suppressAutoResumeRef.current = !(
        playback.state === State.Playing ||
        playback.state === State.Buffering ||
        playback.state === State.Loading
      );

      await updatePlayerCapabilities(activeTrack);
      await syncMediaControlCenterState();
      syncArtworkToActiveTrack(activeTrack).catch(() => {});
      return true;
    } catch (error) {
      console.warn("[Player] Failed to adopt native playback state", error);
      return false;
    }
  };

  const loadPlaybackState = async (targetMode: string, restorePlayMode = false) => {
    if (!isSetup) return;
    // 状态恢复只重建队列/进度，期间及恢复后禁止兜底逻辑自动补播，
    // 直到用户显式播放（playTrack/playTrackList/resume 会清除该标记）。
    suppressAutoResumeRef.current = true;
    try {
      const saved = await AsyncStorage.getItem(`playbackState_${targetMode}`);
      if (saved) {
        const state = JSON.parse(saved);
        const savedList = Array.isArray(state.trackList) ? state.trackList : [];
        setTrackListState(savedList);
        if (restorePlayMode && state.playMode) {
          const restoredPlayMode = normalizeStoredPlayMode(state.playMode);
          if (restoredPlayMode) {
            normalPlayModeRef.current = restoredPlayMode;
            if (!isRadioModeRef.current) {
              setActivePlayMode(restoredPlayMode);
            }
          }
        }
        if (state.playbackRate) {
          setPlaybackRateState(state.playbackRate);
        }
        if (await restoreNativePlayback(targetMode, restorePlayMode, state)) return;
        if (state.currentTrack) {
          const list = savedList.length > 0 ? savedList : [state.currentTrack];
          const activeIndex = Math.max(
            0,
            list.findIndex((t: Track) => t.id === state.currentTrack.id)
          );

          const activeTrack = list[activeIndex];
          setTrackListState(list);
          setCurrentTrackState(activeTrack);

          // 恢复播放同样遵循设置页的内外网音质偏好（仅影响音乐播放 URL；
          // 后台缓存下载仍拉原音质，见 trackResolver）。
          const restoreQuality = getPlaybackQualityPreferenceSync(
            qualitySettingsRef.current,
          );

          // 原生队列恢复包一层独立 try：任何一步失败（网络不可达、
          // TrackPlayer 异常等）只告警，绝不清掉上面已恢复的 UI 状态——
          // 否则外层 catch 会把 currentTrack 置空，mini 播放器直接消失。
          try {
            // 与 playTrackList 同款同步 URL 计算：缓存内存索引命中给 file://，
            // 未命中走远端。恢复路径不做逐曲异步解析——旧实现用 Promise.all
            // 并发解析整列 URI/封面，任何一首失败都会整体抛错。
            const buildSyncUri = (t: Track): string => {
              const cached = cacheEnabled
                ? getCachedTrackPathSync(t.id, t.path)
                : null;
              if (cached) return cached;
              return t.type === TrackType.AUDIOBOOK
                ? (t.path.startsWith("http")
                    ? t.path
                    : `${getBaseURL()}${t.path
                        .split("/")
                        .map(encodeURIComponent)
                        .join("/")}`)
                : buildTrackPlaybackUrl(t, restoreQuality);
            };

            const shouldUseSingleTrackQueue = state.playMode === PlayMode.SHUFFLE;
            if (shouldUseSingleTrackQueue) {
              await TrackPlayer.setQueue([
                {
                  id: String(activeTrack.id),
                  url: buildSyncUri(activeTrack),
                  title: activeTrack.name,
                  artist: activeTrack.artist,
                  album: activeTrack.album || "Unknown Album",
                  artwork: resolveArtworkUri(activeTrack),
                  duration: activeTrack.duration || 0,
                  type: activeTrack.type,
                  headers: mediaHeaders,
                } as any,
              ]);
              await TrackPlayer.skip(0);
            } else {
              const queue = list.map(
                (track: Track) =>
                  ({
                    id: String(track.id),
                    url: buildSyncUri(track),
                    title: track.name,
                    artist: track.artist,
                    album: track.album || "Unknown Album",
                    artwork: resolveArtworkUri(track),
                    duration: track.duration || 0,
                    type: track.type,
                    headers: mediaHeaders,
                  }) as any,
              );

              await TrackPlayer.setQueue(queue);
              await TrackPlayer.skip(activeIndex);
            }

            if (state.position) {
              await TrackPlayer.seekTo(state.position);
            }

            await updatePlayerCapabilities(activeTrack);

            // 后台缓存升级：仅当前/下一首，延迟 3s 不阻塞恢复（对齐 playTrackList）
            const nearTracks = [list[activeIndex], list[activeIndex + 1]].filter(Boolean);
            setTimeout(() => {
              nearTracks.forEach((t) => {
                resolveTrackUri(t, { cacheEnabled, shouldDownload: true }).catch(() => {});
                resolveArtworkUriForPlayer(t, { shouldDownload: true }).catch(() => {});
              });
            }, 3000);
          } catch (queueError) {
            console.warn(
              "[Player] Failed to restore native queue, keeping restored UI state",
              queueError,
            );
          }
        } else {
          setCurrentTrackState(null);
          setTrackListState([]);
          await TrackPlayer.reset();
        }
      } else {
        // 持久化快照可能尚未写入或已被系统清理，但原生服务仍可能在续播；
        // 初始恢复同样先接管原生实时状态，不能无条件 reset 把音乐停掉。
        if (await restoreNativePlayback(targetMode, restorePlayMode)) return;
        setCurrentTrackState(null);
        setTrackListState([]);
        await TrackPlayer.reset();
      }
    } catch (e) {
      console.error("Failed to load playback state", e);
      // 快照读取/解析失败不代表原生没有活动曲目，清空前再做一次接管兜底。
      if (await restoreNativePlayback(targetMode, restorePlayMode)) return;
      setCurrentTrackState(null);
      setTrackListState([]);
      try {
        await TrackPlayer.reset();
      } catch {
        // Ignore reset errors after a failed restore; the UI state has already been cleared.
      }
    }
  };

  useEffect(() => {
    // 等 contentMode 从 AsyncStorage 读完再恢复，避免先按默认 MUSIC 恢复一轮、
    // loadMode 完成后又切到持久化模式重复恢复（两次 setQueue 并发交错）。
    if (!isSetup || isAuthLoading || !modeLoaded) return;
    const handleModeChange = async () => {
      if (isInitialLoadRef.current) {
        await loadPlaybackState(mode, true); // 初始加载时恢复播放模式
        isInitialLoadRef.current = false;
        prevModeRef.current = mode;
      } else if (prevModeRef.current !== mode) {
        exitRadioPlaybackContext();
        if (skipNextModeRestoreRef.current) {
          skipNextModeRestoreRef.current = false;
          prevModeRef.current = mode;
          return;
        }
        await savePlaybackState(prevModeRef.current);
        await loadPlaybackState(mode); // 内容模式切换时不恢复播放模式，保留用户选择
        prevModeRef.current = mode;
      }
    };
    handleModeChange();
  }, [mode, isSetup, isAuthLoading, modeLoaded]);

  useEffect(() => {
    const interval = setInterval(() => {
      if (isPlaying && isSetup) {
        savePlaybackState(mode);
      }
    }, 10000);
    return () => clearInterval(interval);
  }, [isPlaying, isSetup, mode]);

  const playTrack = async (
    track: Track,
    initialPosition?: number,
    fromRadio = false,
    forceReload = false,
    preferredQuality?: AudioQuality,
  ) => {
    if (!isSetup) return;

    const requestId = playbackRequestIdRef.current + 1;
    playbackRequestIdRef.current = requestId;
    isPlaybackRequestPendingRef.current = true;
    pendingPlaybackTrackIdRef.current = String(track.id);
    userPausedRef.current = false;
    suppressAutoResumeRef.current = false; // 显式播放意图，允许切歌兜底补播

    const isLatestRequest = () => requestId === playbackRequestIdRef.current;

    if (!fromRadio) {
      exitRadioPlaybackContext();
    }
    if (preferredQuality) {
      setPreferredAudioQuality(preferredQuality);
    }
    try {
      // ✨ 幂等性检查：如果已经是当前歌曲，且没有大幅度进度偏差，则不重置播放器
      if (!forceReload && currentTrackRef.current?.id === track.id) {
        console.log("[Player] Already playing this track, skipping reset.");
        if (initialPosition !== undefined) {
          await TrackPlayer.seekTo(initialPosition);
        }
        return;
      }

      // ✨ 重置片尾跳过锁
      isSkippingOutroRef.current = false;

      // Pick the quality synchronously so we can hand TrackPlayer a URL on
      // the very next tick. The async profile fetch + cache check + artwork
      // download run in the background and only upgrade state when they
      // resolve — they never gate the play call.
      //
      // 音质来源（优先级）：显式传入 preferredQuality（如播放页手动切音质）
      // > 设置页按当前内外网环境推导的偏好（同步读取，不阻塞起播）。
      // 服务端 /track/stream 会按曲目实际可用的音质档位校验，用户选的档位
      // 不存在时自动回落到 defaultQuality，所以这里可以放心透传。
      // 注意不在播放中途换 URL —— 会重新缓冲。
      const initialQuality: AudioQuality =
        preferredQuality ??
        getPlaybackQualityPreferenceSync(qualitySettingsRef.current);

      // 秒播优化：起播前同步查音频缓存内存索引（cache.ts 启动时已预热）。
      // 命中 → 直接用本地 file:// 路径，复播零网络；未命中 → 走远端，后台下载供下次。
      const cachedPath = cacheEnabled
        ? getCachedTrackPathSync(track.id, track.path)
        : null;
      const remoteUri = cachedPath ?? buildTrackPlaybackUrl(track, initialQuality);

      // Artwork: use the remote URL immediately. A cached / downloaded
      // copy is wired up in the background and just swaps the metadata.
      const remoteArtwork = resolveArtworkUri(track);
      // 飞牛的封面必须带头才能拉（原生播控拉不到），命中本地缓存时直接用本地文件
      const cachedArtwork = await resolveCachedArtwork(track);

      console.log("Playing track:", track.id, "URI:", remoteUri);

      const trackData: any = {
        id: String(track.id),
        url: remoteUri,
        title: track.name,
        artist: track.artist,
        album: track.album || "Unknown Album",
        artwork: cachedArtwork ?? remoteArtwork,
        duration: track.duration || 0,
        type: track.type, // ✨ 传递类型
        // 飞牛的音频接口只认 Authorization 头（RNTP 支持 track 级 headers）
        headers: mediaHeaders,
      };
      knownTrackByIdRef.current.set(String(track.id), track);

      // ✨ 电台模式：直接 setQueue 重建为单曲队列，彻底绕开“先加后跳再删”。
      // 原 add→skip→fire-and-forget remove 用旧队列长度算索引、且吞掉失败，
      // 电台连续切歌+并发时索引越界被原生整体拒绝或删到刚 add 的 active track，
      // 队列残留旧歌 → 原生停在 Buffering/Loading → UI 永久“加载中”，需重进 app。
      // 电台每首都是全新随机曲目、无连续队列收益，setQueue 单曲最稳（同
      // loadPlaybackState 恢复路径，已被验证可靠）；普通模式不受影响。
      // queue 快照：电台模式由 setQueue 重建，无需它；普通模式用于“加后删旧”
      let queue: any[] = [];
      if (fromRadio) {
        await TrackPlayer.setQueue([trackData]);
        if (!isLatestRequest()) return;
        await TrackPlayer.skip(0);
        if (!isLatestRequest()) return;
      } else {
        // 普通模式：保留“先加后跳再删”，防止 reset 导致音频焦点丢失和通知栏闪烁
        queue = await TrackPlayer.getQueue();
        if (!isLatestRequest()) return;

        if (queue.length > 0) {
          await TrackPlayer.add(trackData);
          if (!isLatestRequest()) return;
          await TrackPlayer.skip(queue.length);
          // 旧歌曲延迟到 play() 之后移除（见下方），避免 fire-and-forget remove
          // 与 play 竞争导致原生队列索引位移、把刚发出的 play 意图吞掉。
        } else {
          await TrackPlayer.add(trackData);
        }
        if (!isLatestRequest()) return;
      }

      await updatePlayerCapabilities(track);
      if (!isLatestRequest()) return;

      // ✨ 处理初始位置 & 自动跳过片头
      let startPos = 0;

      // 优先级：显式指定的 initialPosition (恢复进度) > 自动跳过设置
      if (initialPosition !== undefined) {
        startPos = initialPosition;
      } else if (
        skipIntroDurationRef.current > 0 &&
        track.type === TrackType.AUDIOBOOK // 仅有声书生效
      ) {
        console.log(`[AutoSkip] Skipping intro: ${skipIntroDurationRef.current}s`);
        startPos = skipIntroDurationRef.current;
      }

      if (startPos > 0) {
        await TrackPlayer.seekTo(startPos);
        if (!isLatestRequest()) return;
      }

      await TrackPlayer.play();
      if (!isLatestRequest()) return;

      // play() 已发出后再清理旧队列：此时 remove 即使触发索引位移，
      // 也只会影响后续队列顺序，不会吞掉本次起播意图。
      // 电台模式队列已由 setQueue 重建为单曲，无需清理。
      if (!fromRadio && queue.length > 0) {
        TrackPlayer.remove(Array.from({ length: queue.length }, (_, i) => i)).catch(() => {});
      }

      setCurrentTrackState(track);
      setCurrentAudioQuality(initialQuality);

      // ✨ 异步升级：拉取 quality profile + 缓存 + 封面，全部不阻塞播放
      if (track.type !== TrackType.AUDIOBOOK) {
        prepareAudioQuality(track, initialQuality)
          .then(({ selectedQuality, options }) => {
            if (!isLatestRequest()) return;
            setAvailableAudioQualities(options);
            setCurrentAudioQuality((prev) =>
              prev === selectedQuality ? prev : selectedQuality
            );
          })
          .catch(() => {
            /* keep initial quality */
          });
      }
      // 秒播优化：音乐+有声书都走缓存升级分支。
      // - 已命中缓存（cachedPath 非空）：起播已是本地文件，跳过下载，什么也不做
      // - 未命中：后台下载供下次复播命中。延迟 3s 让当前曲目优先完成初始缓冲。
      //   所有网络类型都下载（不只 Wi-Fi）；流量敏感用户可关闭「边播边缓存」开关。
      if (!cachedPath) {
        setTimeout(() => {
          resolveTrackUri(track, { cacheEnabled, shouldDownload: true })
            .then((cachedUri) => {
              if (!isLatestRequest()) return;
              if (cachedUri && cachedUri !== remoteUri) {
                console.log(
                  `[Player] Cached copy available for ${track.id}, will use on next play.`
                );
              }
            })
            .catch(() => {
              /* keep remote URI */
            });
        }, 3000);
      }

      // Background: download cover art for future metadata use.
      // 飞牛这类源会顺带把本地封面写回原生播控（远端 URL 系统拉不下来）。
      syncArtworkToActiveTrack(track).catch(() => {
        /* keep remote artwork */
      });

      savePlaybackState(mode);
    } catch (error) {
      if (isLatestRequest()) {
        console.error("Failed to play track:", error);
      }
    } finally {
      if (isLatestRequest()) {
        isPlaybackRequestPendingRef.current = false;
        pendingPlaybackTrackIdRef.current = null;
      }
    }
  };

  const playTrackList = async (tracks: Track[], index: number, initialPosition?: number) => {
    if (!isSetup) return;

    const requestId = playbackRequestIdRef.current + 1;
    playbackRequestIdRef.current = requestId;
    isPlaybackRequestPendingRef.current = true;
    pendingPlaybackTrackIdRef.current = tracks[index] ? String(tracks[index].id) : null;
    userPausedRef.current = false;
    suppressAutoResumeRef.current = false; // 显式播放意图，允许切歌兜底补播

    const isLatestRequest = () => requestId === playbackRequestIdRef.current;

    try {
      exitRadioPlaybackContext();
      setTrackListState(tracks);
      isSkippingOutroRef.current = false;

      // Pick the preferred quality synchronously for the same reason as
      // playTrack: never block queue setup on an HTTP profile fetch.
      // 整列 URL 统一用设置页按当前内外网推导的音质；服务端会对每首曲目
      // 校验档位合法性，不存在时回落 defaultQuality。
      const listQuality: AudioQuality = getPlaybackQualityPreferenceSync(
        qualitySettingsRef.current,
      );

      // 秒播优化：同步查缓存内存索引，命中的曲目直接给 file:// 本地路径，
      // 整列 setQueue 依然零 IO 阻塞；未命中的走远端 URL。
      const buildSyncUri = (t: Track): string => {
        const cached = cacheEnabled ? getCachedTrackPathSync(t.id, t.path) : null;
        if (cached) return cached;
        return t.type === TrackType.AUDIOBOOK
          ? (t.path.startsWith("http")
              ? t.path
              : `${getBaseURL()}${t.path
                  .split("/")
                  .map(encodeURIComponent)
                  .join("/")}`)
          : buildTrackPlaybackUrl(t, listQuality);
      };

      const shouldUseSingleTrackQueue = playModeRef.current === PlayMode.SHUFFLE;
      if (shouldUseSingleTrackQueue) {
        const track = tracks[index];
        const uri = buildSyncUri(track);
        const artwork =
          (await resolveCachedArtwork(track)) ?? resolveArtworkUri(track);
        if (!isLatestRequest()) return;

        await TrackPlayer.setQueue([
          {
            id: String(track.id),
            url: uri,
            title: track.name,
            artist: track.artist,
            album: track.album || "Unknown Album",
            artwork,
            duration: track.duration || 0,
            type: track.type,
            headers: mediaHeaders,
          } as any,
        ]);
        if (!isLatestRequest()) return;

        await TrackPlayer.skip(0);

        // Background upgrades for the playing track (non-blocking).
        if (track.type === TrackType.AUDIOBOOK) {
          resolveTrackUri(track, { cacheEnabled, shouldDownload: true }).catch(
            () => {}
          );
        }
        resolveArtworkUriForPlayer(track, { shouldDownload: true }).catch(
          () => {}
        );
        syncArtworkToActiveTrack(track).catch(() => {});
      } else {
        // ✨ 核心改进：预加载整个列表进入原生队列。全部使用同步 URL
        // 计算 + 远程封面，确保 setQueue 不被任何 IO 操作阻塞。
        const playerTracks = tracks.map((t) => ({
          id: String(t.id),
          url: buildSyncUri(t),
          title: t.name,
          artist: t.artist,
          album: t.album || "Unknown Album",
          artwork: resolveArtworkUri(t),
          duration: t.duration || 0,
          // ✨ 附加自定义字段，方便背景服务识别
          type: t.type,
          headers: mediaHeaders,
        } as any));
        if (!isLatestRequest()) return;

        await TrackPlayer.setQueue(playerTracks);
        if (!isLatestRequest()) return;

        await TrackPlayer.skip(index);

        // 飞牛这类源：当前曲目的封面拉不到（要 Authorization 头），
        // 后台落盘后把本地封面写回原生播控
        syncArtworkToActiveTrack(tracks[index]).catch(() => {});

        // ✨ 后台异步触发当前和下一首的缓存/封面升级（不阻塞播放）
        // 秒播优化：延迟 3s 让当前曲目优先完成初始缓冲，再触发下载；
        // 最多 2 首并发（当前+下一首），避免和播放流抢带宽。
        // 流量敏感用户可在设置里关闭「边播边缓存」开关（cacheEnabled=false 时 resolveTrackUri 直接走远端）。
        const nearTracks = [tracks[index], tracks[index + 1]].filter(Boolean);
        setTimeout(() => {
          Promise.all(
            nearTracks.map((t) =>
              resolveTrackUri(t, { cacheEnabled, shouldDownload: true }).catch(() => {})
            )
          ).catch(() => {});
          nearTracks.forEach((t) => {
            resolveArtworkUriForPlayer(t, { shouldDownload: true }).catch(() => {});
          });
        }, 3000);
      }
      if (!isLatestRequest()) return;

      if (initialPosition !== undefined) {
        await TrackPlayer.seekTo(initialPosition);
      } else if (tracks[index].type === TrackType.AUDIOBOOK && skipIntroDurationRef.current > 0) {
        await TrackPlayer.seekTo(skipIntroDurationRef.current);
      }
      if (!isLatestRequest()) return;

      await TrackPlayer.play();
      if (!isLatestRequest()) return;

      setCurrentTrackState(tracks[index]);
      savePlaybackState(mode);
    } catch (error) {
      if (isLatestRequest()) {
        console.error("Failed to play track list:", error);
      }
    } finally {
      if (isLatestRequest()) {
        isPlaybackRequestPendingRef.current = false;
        pendingPlaybackTrackIdRef.current = null;
      }
    }
  };

  const startRadioMode = async () => {
    enterRadioPlaybackContext();
    // Fetch a random track and start playing
    try {
      const track = await fetchRadioTrackWithRetry();
      if (track) {
        await playTrack(track, undefined, true);
        preloadNextRadioTrack();
      }
    } catch (e) {
      console.error("Failed to start radio mode", e);
    }
  };

  const broadcastSync = (type: string, data?: any) => {
    if (isSynced && sessionId && !isProcessingSync.current) {
      socketService.emit("sync_command", {
        sessionId,
        type,
        data,
      });
    }
  };

  const pause = async () => {
    if (isSetup) {
      try {
        userPausedRef.current = true;
        await TrackPlayer.pause();
        savePlaybackState(mode);
      } catch (error) {
        console.error("Failed to pause:", error);
      }
    }
  };

  const resume = async () => {
    if (isSetup) {
      try {
        userPausedRef.current = false;
        suppressAutoResumeRef.current = false; // 显式恢复播放
        // 兜底：原生队列被回收/恢复失败导致为空，但 UI 还有当前曲目时，
        // play() 不会有任何效果——用当前曲目强制重建播放（跳过幂等检查）。
        const queue = await TrackPlayer.getQueue();
        if (queue.length === 0 && currentTrackRef.current) {
          await playTrack(currentTrackRef.current, positionRef.current, false, true);
          return;
        }
        await TrackPlayer.play();
        savePlaybackState(mode);
      } catch (error) {
        console.error("Failed to resume:", error);
      }
    }
  };

  // 桌面歌词控制面板事件回调引用最新播放动作（渲染期赋值，监听器无需重订阅）
  lyricActionsRef.current = { playNext, playPrevious, pause, resume };

  const seekTo = async (pos: number) => {
    if (isSetup) {
      try {
        await TrackPlayer.seekTo(pos);
        broadcastSync("seek", pos);
      } catch (error) {
        console.error("Failed to seek:", error);
      }
    }
  };

  const setPlaybackRate = async (rate: number) => {
    if (isSetup) {
      try {
        await TrackPlayer.setRate(rate);
        setPlaybackRateState(rate);
        savePlaybackState(mode);
      } catch (error) {
        console.error("Failed to set playback rate:", error);
      }
    }
  };

  const handleDisconnect = () => {
    Alert.alert(t('sync.syncStatus'), t('sync.disconnectConfirm'), [
      {
        text: t('common.cancel'),
        style: "cancel",
      },
      {
        text: t('common.confirm'),
        onPress: () => {
          console.log("User confirmed disconnect", sessionId);
          if (sessionId) {
            socketService.emit("player_left", { sessionId });
            setSynced(false, null);
            setParticipants([]);
          }
        },
      },
    ]);
  };

  // Progress reporting interval (5 seconds)
  const REPORT_INTERVAL = 5000;
  const lastReportTimeRef = useRef(0);

  const recordHistory = async (force = false) => {
    if (currentTrackRef.current && user) {
      const currentTime = Math.floor(positionRef.current);
      const now = Date.now();
      
      // Only report if forced or interval has passed
      if (!force && (now - lastReportTimeRef.current < REPORT_INTERVAL)) {
        return;
      }
      
      const deviceName = Device.modelName || "Mobile Device";
      const deviceId = device?.id;
      try {
        await addToHistory(
          currentTrackRef.current.id,
          user.id,
          currentTime,
          deviceName,
          deviceId,
          isSynced
        );
        if (currentTrackRef.current.albumId) {
          await addAlbumToHistory(currentTrackRef.current.albumId, user.id);
        }
        if (currentTrackRef.current.type === TrackType.AUDIOBOOK) {
          await reportAudiobookProgress({
            userId: user.id,
            trackId: currentTrackRef.current.id,
            progress: currentTime,
          });
        }
        
        lastReportTimeRef.current = now;
        // fix: sync local progress after report
        const reportedProgress = currentTime;
        if (currentTrackRef.current) {
          currentTrackRef.current = { ...currentTrackRef.current, progress: reportedProgress };
          setCurrentTrack(currentTrackRef.current);
        }
        const updatedTrackList = trackListRef.current.map(t =>
          t.id === currentTrackRef.current?.id ? { ...t, progress: reportedProgress } : t
        );
        setTrackList(updatedTrackList);
      } catch (e) {
        console.log(
          "Background history sync skipped due to network/transient error"
        );
      }
    }
  };

  const isProcessingSync = useRef(false);
  const {
    isSynced,
    sessionId,
    setSynced,
    setParticipants,
    lastAcceptedInvite,
  } = useSync();

  useEffect(() => {
    if (isSynced && sessionId) {
      const handleSyncEvent = async (payload: {
        type: string;
        data: any;
        fromUserId: number;
      }) => {
        if (String(payload.fromUserId) === String(user?.id)) return;
        isProcessingSync.current = true;
        try {
          switch (payload.type) {
            case "play":
              await resume();
              break;
            case "pause":
              await pause();
              break;
            case "seek":
              await seekTo(payload.data);
              break;
            case "track_change":
              if (currentTrackRef.current?.id !== payload.data.id) {
                await switchContentModeForIncomingTrack(payload.data);
                await playTrack(payload.data);
              }
              break;
            case "playlist":
              setTrackListState(payload.data);
              break;
            case "leave":
              console.log("Participant left the session");
              Alert.alert("同步状态", "对方已断开同步连接");
              break;
          }
        } finally {
          setTimeout(() => {
            isProcessingSync.current = false;
          }, 100);
        }
      };

      const handleRequestInitialState = (payload: {
        sessionId: string;
        fromSocketId: string;
      }) => {
        if (currentTrack) {
          socketService.emit("sync_command", {
            sessionId: payload.sessionId,
            type: "track_change",
            data: currentTrack,
            targetSocketId: payload.fromSocketId,
          });
          setTimeout(() => {
            socketService.emit("sync_command", {
              sessionId: payload.sessionId,
              type: isPlaying ? "play" : "pause",
              data: position,
              targetSocketId: payload.fromSocketId,
            });
          }, 200);
        }
      };

      socketService.on("sync_event", handleSyncEvent);
      socketService.on("request_initial_state", handleRequestInitialState);

      return () => {
        socketService.off("sync_event", handleSyncEvent);
        socketService.off("request_initial_state", handleRequestInitialState);
      };
    }
  }, [isSynced, sessionId, currentTrack, isPlaying, position]);

  useEffect(() => {
    if (isSynced && lastAcceptedInvite) {
      console.log("Applying invite context: playlist and track");
      const applyInviteContext = async () => {
        isProcessingSync.current = true;
        if (lastAcceptedInvite.currentTrack) {
          await switchContentModeForIncomingTrack(lastAcceptedInvite.currentTrack);
        }
        if (lastAcceptedInvite.playlist) {
          setTrackListState(lastAcceptedInvite.playlist);
        }
        if (lastAcceptedInvite.currentTrack && isSetup) {
          await playTrack(
            lastAcceptedInvite.currentTrack,
            lastAcceptedInvite.progress
          );
        }
        setTimeout(() => {
          isProcessingSync.current = false;
        }, 1000);
      };

      applyInviteContext();
    }
  }, [isSynced, lastAcceptedInvite?.sessionId, isSetup]);

  // ✨ 优化：当同步 Session 正式启动时（有人加入），发起者自动恢复播放
  const prevIsSyncedRef = useRef(false);
  useEffect(() => {
    if (isSynced && !prevIsSyncedRef.current && !lastAcceptedInvite) {
      console.log("[Sync] Session active, initiator resuming playback.");
      resume();
    }
    prevIsSyncedRef.current = isSynced;
  }, [isSynced, lastAcceptedInvite]);

  useEffect(() => {
    const handleSessionEnded = () => {
      Alert.alert(t('sync.syncStatus'), t('sync.syncEndedNotification'));
      setSynced(false, null);
      setParticipants([]);
      console.log("Sync session ended");
    };
    const handlePlayerLeft = (payload: {
      username: string;
      deviceName: string;
    }) => {
      Alert.alert(
        t('sync.syncStatus'),
        t('player.userDisconnected', { username: payload.username, deviceName: payload.deviceName })
      );
    };
    socketService.on("session_ended", handleSessionEnded);
    socketService.on("player_left", handlePlayerLeft);
    return () => {
      socketService.off("session_ended", handleSessionEnded);
      socketService.off("player_left", handlePlayerLeft);
    };
  }, [setSynced, setParticipants]);

  useEffect(() => {
    if (isSynced && sessionId && !isProcessingSync.current) {
      socketService.emit("sync_command", {
        sessionId,
        type: isPlaying ? "play" : "pause",
        data: null,
      });
    }
  }, [isPlaying, isSynced, sessionId]);

  useEffect(() => {
    if (isSynced && sessionId && !isProcessingSync.current && currentTrack) {
      socketService.emit("sync_command", {
        sessionId,
        type: "track_change",
        data: currentTrack,
      });
    }
  }, [currentTrack?.id, isSynced, sessionId]);

  useEffect(() => {
    if (
      isSynced &&
      sessionId &&
      !isProcessingSync.current &&
      trackList.length > 0
    ) {
      socketService.emit("sync_command", {
        sessionId,
        type: "playlist",
        data: trackList,
      });
    }
  }, [trackList, isSynced, sessionId]);

  useEffect(() => {
    const module = NativeModules.WidgetCommandEmitter;
    if (!module) return;

    const emitter = new NativeEventEmitter(module);
    const subscription = emitter.addListener("widgetCommand", async (payload) => {
      const action = String(payload?.action || "").toLowerCase();
      switch (action) {
        case "play":
          if (isPlaying) {
            await pause();
          } else {
            await resume();
          }
          break;
        case "pause":
          await pause();
          break;
        case "next":
          await playNext();
          break;
        case "mode":
          {
            const explicitNext = String(payload?.payload?.nextPlayMode || "");
            const explicitMode = Object.values(PlayMode).includes(explicitNext as PlayMode)
              ? (explicitNext as PlayMode)
              : null;
            const incoming = String(payload?.payload?.playMode || "");
            const nextMode =
              explicitMode ??
              (Object.values(PlayMode).includes(incoming as PlayMode)
                ? getNextPlayMode(incoming as PlayMode)
                : getNextPlayMode(playModeRef.current));
            widgetModeLockRef.current = {
              until: Date.now() + 2000,
              playMode: nextMode,
            };
            await applyPlayMode(nextMode);
            await updateWidgetWithOverrides({ playMode: nextMode });
          }
          break;
        case "like":
          if (currentTrack && user) {
            await toggleTrackLike(currentTrack.id, user.id);
          }
          break;
        case "unlike":
          if (currentTrack && user) {
            await toggleTrackUnLike(currentTrack.id, user.id);
          }
          break;
        case "prev":
        case "previous":
          await playPrevious();
          break;
        case "play_playlist": {
          const rawId = String(payload?.payload?.id || payload?.id || "");
          const playlistId = rawId ? Number(rawId) : NaN;
          if (!Number.isNaN(playlistId)) {
            try {
              const res = await getPlaylistById(playlistId);
              if (res.code === 200 && res.data?.tracks?.length) {
                await playTrackList(res.data.tracks, 0);
              }
            } catch (error) {
              console.warn("Failed to play playlist from widget", error);
            }
          }
          break;
        }
        case "play_history": {
          const rawId = String(payload?.payload?.id || payload?.id || "");
          const trackId = rawId ? Number(rawId) : NaN;
          if (!Number.isNaN(trackId) && user) {
            try {
              if (mode === "AUDIOBOOK") {
                const res = await getAlbumHistory(user.id, 0, 50, "AUDIOBOOK");
                if (res.code === 200) {
                  const entry = res.data.list.find((item: any) => Number(item.trackId) === trackId);
                  const albumId = entry?.album?.id;
                  const resumeProgress = entry?.progress || 0;
                  if (albumId) {
                    const tracksRes = await getAlbumTracks(albumId, 1000, 0);
                    if (tracksRes.code === 200 && tracksRes.data.list.length > 0) {
                      const tracks = tracksRes.data.list;
                      let index = tracks.findIndex((t: any) => Number(t.id) === trackId);
                      if (index === -1) index = 0;
                      await playTrackList(tracks, index, resumeProgress);
                    }
                  }
                }
              } else {
                const res = await getTrackHistory(user.id, 0, 50, "MUSIC");
                if (res.code === 200) {
                  const list = res.data.list.map((item: any) => item.track).filter(Boolean);
                  const index = list.findIndex((t: any) => Number(t.id) === trackId);
                  if (index >= 0) {
                    await playTrackList(list, index);
                  }
                }
              }
            } catch (error) {
              console.warn("Failed to play history track from widget", error);
            }
          }
          break;
        }
        case "play_latest": {
          const rawId = String(payload?.payload?.id || payload?.id || "");
          const trackId = rawId ? Number(rawId) : NaN;
          if (!Number.isNaN(trackId)) {
            try {
              const res = await getLatestTracks("MUSIC", false, 50);
              if (res.code === 200) {
                const list = res.data || [];
                const index = list.findIndex((t: any) => Number(t.id) === trackId);
                if (index >= 0) {
                  await playTrackList(list, index);
                }
              }
            } catch (error) {
              console.warn("Failed to play latest track from widget", error);
            }
          }
          break;
        }
        case "play_recommendation": {
          const rawId = String(payload?.payload?.id || payload?.id || "");
          const albumId = rawId ? Number(rawId) : NaN;
          if (!Number.isNaN(albumId)) {
            try {
              const tracksRes = await getAlbumTracks(albumId, 1000, 0);
              if (tracksRes.code === 200 && tracksRes.data.list.length > 0) {
                await playTrackList(tracksRes.data.list, 0);
              }
            } catch (error) {
              console.warn("Failed to play recommendation album from widget", error);
            }
          }
          break;
        }
        case "refresh_latest": {
          await refreshLatestWidgetItems();
          break;
        }
        case "refresh_recommendation": {
          await refreshRecommendationWidgetItems();
          break;
        }
        default:
          break;
      }
    });

    return () => subscription.remove();
  }, [
    isPlaying,
    pause,
    resume,
    playNext,
    playPrevious,
    togglePlayMode,
    currentTrack,
    user,
    refreshLatestWidgetItems,
    refreshRecommendationWidgetItems,
  ]);

  // Force report on track change
  useEffect(() => {
    if (currentTrack) {
      recordHistory(true);
    }
  }, [currentTrack?.id]);

  // Force report on pause
  useEffect(() => {
    if (!isPlaying && currentTrack) {
      recordHistory(true);
    }
  }, [isPlaying]);

  // Regular interval reporting (5 seconds)
  useEffect(() => {
    let interval: any;
    if (isPlaying) {
      interval = setInterval(() => {
        recordHistory();
      }, REPORT_INTERVAL);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isPlaying]);

  // =========================================================================
  // 播放事件上报（PlayEvent，年度报告唯一可信数据源）
  //
  // 与上面的 recordHistory 并行：旧三张表继续服务「最近播放 / 续听」UI，
  // PlayEvent 负责可统计的口径（playedMs 墙钟增量 + 播完判定 + 幂等去重）。
  // =========================================================================
  const playEventUserRef = React.useRef(user);
  playEventUserRef.current = user;
  const playEventIsPlayingRef = React.useRef(isPlaying);
  playEventIsPlayingRef.current = isPlaying;

  const canRecordPlayEvents = () =>
    !!playEventUserRef.current?.id && isPlayEventSourceSupported();

  // 初始化：注入存储 + 上下文，并恢复上次未发完的队列与草稿
  useEffect(() => {
    playEventRecorder
      .configure({
        storage: playEventStorage,
        context: {
          deviceId: device?.id ?? null,
          deviceName: Device.modelName || "Mobile Device",
          platform: Platform.OS,
          clientType: "mobile",
          source: "audiodock",
        },
      })
      .catch(() => {});
  }, []);

  // 设备 / 同步状态变化时刷新上下文。deviceId 拿不到就传 null，绝不因此丢事件。
  useEffect(() => {
    playEventRecorder.setContext({
      deviceId: device?.id ?? null,
      deviceName: Device.modelName || "Mobile Device",
      platform: Platform.OS,
      clientType: "mobile",
      isSyncMode: isSynced,
    });
  }, [device?.id, isSynced]);

  // 切歌：结算上一段，起新段（同一首则续上）
  useEffect(() => {
    if (!currentTrack) return;
    if (!canRecordPlayEvents()) {
      playEventRecorder.end("exit", positionRef.current);
      return;
    }
    const snapshot = toPlayEventTrackSnapshot(currentTrack);
    if (!snapshot) return;
    playEventRecorder.start(snapshot, positionRef.current);
    // 切歌时若处于暂停态，立刻标记暂停，避免把暂停时间算进 playedMs
    if (!playEventIsPlayingRef.current) {
      playEventRecorder.pause(positionRef.current);
    }
  }, [currentTrack?.id]);

  // 播放 / 暂停（暂停 ≤30s 内恢复算同一遍，超过算新的一遍）
  useEffect(() => {
    if (!currentTrack) return;
    if (isPlaying) {
      playEventRecorder.resume(positionRef.current);
    } else {
      playEventRecorder.pause(positionRef.current);
    }
  }, [isPlaying]);

  // 播放中定时累计时长
  useEffect(() => {
    if (!isPlaying) return;
    const timer = setInterval(() => {
      if (!canRecordPlayEvents()) return;
      playEventRecorder.tick(positionRef.current, true);
    }, 5000);
    return () => clearInterval(timer);
  }, [isPlaying, currentTrack?.id]);

  // 退后台 / 回前台：只落草稿 + 冲队列，**不结束播放段**（锁屏继续听）
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "background" || nextState === "inactive") {
        if (canRecordPlayEvents()) {
          playEventRecorder.tick(
            positionRef.current,
            playEventIsPlayingRef.current,
          );
        }
        void playEventRecorder.flush();
      } else if (nextState === "active") {
        void playEventRecorder.flush();
      }
    });
    return () => subscription.remove();
  }, []);

  // 登出：结算当前段
  useEffect(() => {
    if (!user?.id) {
      playEventRecorder.end("exit", positionRef.current);
    }
  }, [user?.id]);

  // 卸载：结算 + 冲一次队列
  useEffect(() => {
    return () => {
      playEventRecorder.end("exit", positionRef.current);
      void playEventRecorder.flush();
    };
  }, []);

  useEffect(() => {
    if (user && isSetup && acceptRelay) {
      const checkResume = async () => {
        try {
          const res = await getLatestHistory(user.id);
          if (res.code === 200 && res.data) {
            const history = res.data;
            const deviceName = Device.modelName || "Mobile Device";
            const diff =
              new Date().getTime() - new Date(history.listenedAt).getTime();
            const isRecent = diff < 24 * 60 * 60 * 1000;
            const isOtherDevice = history.deviceName !== deviceName;
            if (isRecent && isOtherDevice && history.track) {
              const m = Math.floor(history.progress / 60);
              const s = Math.floor(history.progress % 60)
                .toString()
                .padStart(2, "0");
              showNotification({
                type: "resume",
                track: history.track,
                title: t('player.continuePlaying'),
                description: t('player.foundPlaybackHistory', { deviceName: history.deviceName, time: `${m}:${s}` }),
                onAccept: async () => {
                  const trackData = history.track;
                  trackEvent({
                    feature: "relay",
                    eventName: "relay_play_accept",
                    userId: user?.id ? String(user.id) : undefined,
                    deviceId: device?.id ? String(device.id) : undefined,
                    metadata: {
                      fromDeviceName: history.deviceName,
                      trackId: trackData?.id,
                      trackType: trackData?.type,
                    },
                  });
                  // ✨ 有声书恢复时同时恢复整个专辑的播放列表
                  await switchContentModeForIncomingTrack(trackData);
                  if (trackData.type === TrackType.AUDIOBOOK && trackData.albumId) {
                    try {
                      const tracksRes = await getAlbumTracks(
                        trackData.albumId,
                        20000,
                        0,
                        "asc",
                        undefined,
                        user.id,
                        "episodeNumber"
                      );
                      if (tracksRes.code === 200 && tracksRes.data.list.length > 0) {
                        const albumTracks = tracksRes.data.list;
                        const trackIndex = albumTracks.findIndex((t: Track) => t.id === trackData.id);
                        if (trackIndex !== -1) {
                          await playTrackList(albumTracks, trackIndex, history.progress);
                          return;
                        }
                      }
                    } catch (e) {
                      console.error("Failed to restore audiobook album tracks during resume", e);
                    }
                  }
                  playTrack(trackData, history.progress);
                },
                onReject: () => {},
              });
            }
          }
        } catch (e) {
          console.error("Check resume error", e);
        }
      };
      checkResume();
    }
  }, [user?.id, isSetup]);

  const setSleepTimer = (minutes: number) => {
    const expiryTime = Date.now() + minutes * 60 * 1000;
    setSleepTimerState(expiryTime);
  };

  const insertTracksNext = async (tracksToInsert: Track[]) => {
    try {
      if (!currentTrack || trackList.length === 0) {
        // If nothing playing, just play these tracks
        await playTrackList(tracksToInsert, 0);
        return;
      }

      // Find current track index
      const currentIndex = trackList.findIndex(t => t.id === currentTrack.id);
      if (currentIndex === -1) {
        // Fallback: append to end
        const newList = [...trackList, ...tracksToInsert];
        setTrackList(newList);
        return;
      }

      // Insert after current track
      const newList = [
        ...trackList.slice(0, currentIndex + 1),
        ...tracksToInsert,
        ...trackList.slice(currentIndex + 1)
      ];
      
      setTrackList(newList);
    } catch (e) {
      console.error("Failed to insert tracks next", e);
    }
  };

  const clearSleepTimer = () => {
    setSleepTimerState(null);
  };

  const cycleAudioQuality = async () => {
    if (
      !currentTrackRef.current ||
      currentTrackRef.current.type === TrackType.AUDIOBOOK ||
      availableAudioQualities.length <= 1
    ) {
      return;
    }

    const currentIndex = availableAudioQualities.findIndex(
      (option) => option.quality === currentAudioQualityRef.current,
    );
    const nextOption =
      availableAudioQualities[(currentIndex + 1) % availableAudioQualities.length] ||
      availableAudioQualities[0];

    setPreferredAudioQuality(nextOption.quality);
    await playTrack(
      currentTrackRef.current,
      positionRef.current,
      false,
      true,
      nextOption.quality,
    );
  };

  useEffect(() => {
    if (!sleepTimer || !isPlaying) return;
    const checkTimer = setInterval(() => {
      if (Date.now() >= sleepTimer) {
        pause();
        setSleepTimerState(null);
      }
    }, 1000);
    return () => clearInterval(checkTimer);
  }, [sleepTimer, isPlaying]);

  // ─── CarPlay 桥接：把播控能力注册到模块级注册表，供 CarPlay 服务调用 ───
  const carPlayApiRef = useRef({
    playTrackList,
    pause,
    resume,
    playNext,
    playPrevious,
    seekTo,
    isPlaying,
    userId: user?.id,
  });
  carPlayApiRef.current = {
    playTrackList,
    pause,
    resume,
    playNext,
    playPrevious,
    seekTo,
    isPlaying,
    userId: user?.id,
  };

  useEffect(() => {
    registerCarPlayController({
      playTrackList: (tracks, index) =>
        carPlayApiRef.current.playTrackList(tracks, index),
      togglePlay: async () => {
        if (carPlayApiRef.current.isPlaying) {
          await carPlayApiRef.current.pause();
        } else {
          await carPlayApiRef.current.resume();
        }
      },
      playNext: () => carPlayApiRef.current.playNext(),
      playPrevious: () => carPlayApiRef.current.playPrevious(),
      seekTo: (seconds) => carPlayApiRef.current.seekTo(seconds),
      getUserId: () => carPlayApiRef.current.userId ?? null,
    });
    initCarPlay();
    return () => registerCarPlayController(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <PlayerContext.Provider
      value={{
        isPlaying,
        currentTrack,
        position,
        duration,
        buffered,
        isLoading,
        playTrack,
        pause,
        resume,
        seekTo,
        trackList,
        playTrackList,
        playMode,
        togglePlayMode,
        playNext,
        playPrevious,
        playAt,
        insertTracksNext,
        isSynced,
        sessionId,
        handleDisconnect,
        showPlaylist,
        setShowPlaylist,
        sleepTimer,
        setSleepTimer,
        clearSleepTimer,
        playbackRate,
        setPlaybackRate,
        currentAudioQuality,
        availableAudioQualities,
        cycleAudioQuality,
        // ✨ Exports
        skipIntroDuration,
        setSkipIntroDuration,
        skipOutroDuration,
        setSkipOutroDuration,
        isRadioMode,
        startRadioMode,
        switchContentModeForIncomingTrack,
        reset: () => TrackPlayer.reset()
      }}
    >
      {children}
    </PlayerContext.Provider>
  );
};
