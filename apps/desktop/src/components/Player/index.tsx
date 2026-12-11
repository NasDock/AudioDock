import Icon, {
  AimOutlined,
  DeliveredProcedureOutlined,
  DesktopOutlined,
  DownOutlined,
  HeartFilled,
  HeartOutlined,
  MobileOutlined,
  OrderedListOutlined,
  PauseCircleFilled,
  PlayCircleFilled,
  SoundOutlined,
  StepBackwardOutlined,
  StepForwardOutlined,
  TeamOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import {
  addToHistory,
  addTrackToPlaylist,
  deleteTrack,
  getDeletionImpact,
  getLatestHistory,
  getMiAuthStatus,
  getMiDevices,
  getMiQRCode,
  getMiQRCodeStatus,
  getMvByTrackId,
  getPlaylists,
  getTrackLyrics,
  getUserDevices,
  type Device as OnlineDevice,
  type MiDevice,
  type MiQRCodeResponse,
  type Playlist,
  playMiDeviceByUrl,
  transferSession,
} from "@soundx/services";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import {
  Avatar,
  Button,
  ConfigProvider,
  Drawer,
  Flex,
  InputNumber,
  List,
  Modal,
  notification,
  Popover,
  Slider,
  Space,
  Tabs,
  theme,
  Tooltip,
  Typography,
} from "antd";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { beatEnvelope, rhythmSeed } from "../../utils/audioRhythm";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import ClockOutlined from "../../assets/clock.svg?react";
import LoopOutlined from "../../assets/loop.svg?react";
import MusiclistOutlined from "../../assets/musiclist.svg?react";
import RandomOutlined from "../../assets/random.svg?react";
import SinglecycleOutlined from "../../assets/singlecycle.svg?react";
import XiaoAiOutlined from "../../assets/xiaoai.svg?react";
import { getThemeConfig } from "../../config/themeConfig";
import { useMessage } from "../../context/MessageContext";
import { useActiveUiPlugin } from "../../hooks/useUiTheme";
import {
  rgba,
  shade,
  useCoverDominantColor,
  type Rgb,
} from "../../hooks/useCoverDominantColor";
import { useMediaSession } from "../../hooks/useMediaSession";
import { type Track, TrackType } from "../../models";
import { endPlayEvent } from "../../services/playEvent";
import { socketService } from "../../services/socket";
import { trackEvent } from "../../services/tracking";
import {
  type AudioQuality,
  type AudioQualityOption,
  buildTrackPlaybackUrl,
  getTrackAudioQualityProfile,
  resolveTrackAudioQuality,
} from "../../services/trackQuality";
import {
  resolveArtworkUri,
  resolveTrackUri,
} from "../../services/trackResolver";
import {
  cacheAudioInBackground,
  getCachedAudioUrl,
} from "../../services/audioCache";
import { useAuthStore } from "../../store/auth";
import { usePlayerStore } from "../../store/player";
import type { CoverStyle } from "../../store/playerSkin";
import { useSettingsStore } from "../../store/settings";
import LazyImage from "../LazyImage";
import { useSyncStore } from "../../store/sync";
import { formatDuration } from "../../utils/formatDuration";
import { isFnosSource, isMvSupported, isUgreenSource } from "../../utils";
import { isTauri, tauriGetDeviceName, getOrCreateDeviceId, computeStableDeviceId, tauriMaximizeWindow } from "../../utils/platform";
import { getCurrentPlaybackQualityPreference } from "../../utils/playbackQuality";
import { getPlayMode, setPlayMode, usePlayMode } from "../../utils/playMode";
import PlayingIndicator from "../PlayingIndicator";
import UserSelectModal from "../UserSelectModal";
import styles from "./index.module.less";
import Lyrics from "./Lyrics";
import { QueueList, type QueueListRef } from "./QueueList";
import SkinSettings from "./SkinSettings";

const { Text, Title } = Typography;

interface PlayerProps {
  /** 车机模式下隐藏底部 mini 播放器条，但保留 <audio> 与全屏 Drawer */
  hideMiniPlayer?: boolean;
  /** 向车机模式暴露 seek 能力（audio 元素在 Player 内部） */
  seekBridge?: { current: ((value: number) => void) | null };
}

const Player: React.FC<PlayerProps> = ({ hideMiniPlayer, seekBridge }) => {
  const { t } = useTranslation();
  const message = useMessage();
  const {
    currentTrack,
    isPlaying,
    playlist,
    playMode,
    volume,
    currentTime,
    duration,
    play,
    pause,
    next,
    prev,
    setMode,
    setVolume,
    setCurrentTime,
    setDuration,
    toggleLike,
    syncActiveMode,
    removeTrack,
    isRadioMode,
    playlistSource,
    isLoadingMore,
    loadMoreSourceTracks,
  } = usePlayerStore();
  const { mode: appMode } = usePlayMode();
  // 任务栏缩略图封面（Windows）：300px 档恒走 /image/optimize，体积小、解码快
  const coverUri = currentTrack
    ? resolveArtworkUri(currentTrack, { width: 300 }) ?? currentTrack.cover ?? null
    : null;
  // 低档封面占位：与播放列表行（TrackList width:60 → w=96/q72/webp）同参数，
  // 点击列表播放后该档位已在浏览器缓存中，mini/详情页首帧直接复用，避免高清图下载期间黑屏。
  const coverPlaceholderUri = currentTrack
    ? resolveArtworkUri(currentTrack, { width: 60, format: "webp" }) ?? undefined
    : undefined;
  // 播放详情页背景渐变 + 进度条着色：从当前封面提取主题色（跨源取色失败时为 null，回退主题色）
  const coverColor = useCoverDominantColor(coverUri);
  const [hasMv, setHasMv] = useState(false);
  const [currentAudioQuality, setCurrentAudioQuality] =
    useState<AudioQuality>("lossless");
  const [preferredAudioQuality, setPreferredAudioQuality] =
    useState<AudioQuality>("lossless");
  const [availableAudioQualities, setAvailableAudioQualities] = useState<
    AudioQualityOption[]
  >([]);
  const { user, device } = useAuthStore();
  const { general, updateDesktopLyric } = useSettingsStore();
  const desktopLyricEnable = useSettingsStore(
    (state) => state.desktopLyric.enable,
  );

  // 秒播优化：隐藏 audio 预载下一首。
  // 当前曲目播放时，用另一个 <audio preload="auto"> 拉取播放列表中下一首的首段数据，
  // 让浏览器/CDN 对该 URL 建立连接并缓存首包。切歌时主 audio 换到相同 URL，
  // 若命中 HTTP 缓存则跳过网络往返直接出声，实现接近秒切。
  const preloadAudioRef = useRef<HTMLAudioElement | null>(null);

  // 计算下一首并触发预载（仅当前曲目在播且不是电台模式时）
  useEffect(() => {
    if (!currentTrack || !isPlaying || isRadioMode) {
      if (preloadAudioRef.current) {
        preloadAudioRef.current.src = "";
      }
      return;
    }
    const idx = playlist.findIndex((t) => t.id === currentTrack.id);
    if (idx < 0 || idx + 1 >= playlist.length) {
      if (preloadAudioRef.current) {
        preloadAudioRef.current.src = "";
      }
      return;
    }
    const nextTrack = playlist[idx + 1];
    const nextUrl = buildTrackPlaybackUrl(nextTrack, currentAudioQuality);
    if (!nextUrl) return;
    const el = preloadAudioRef.current;
    if (!el) return;
    // 已在预载同一首则跳过，避免重复拉流
    if (el.src === nextUrl) return;
    el.src = nextUrl;
    el.load();
  }, [currentTrack?.id, isPlaying, isRadioMode, playlist, currentAudioQuality]);

  // 秒播优化：预下载播放列表前后各 5 首（共 10 首）。
  // web 模式用 CacheStorage（cacheAudioInBackground），Tauri 模式走 cache_download IPC。
  // 播放列表变化时 preDownloadedIdsRef 清空重新计算；已触发过的曲目跳过。
  // 注意：effect 体内引用了 cacheEnabled，必须在 cacheEnabled 声明（L388）之后注册，
  // 所以这段 effect 的实际挂载位置在下方 cacheEnabled 声明之后。
  const preDownloadedIdsRef = useRef<Set<string>>(new Set());

  // Sync store active mode with app mode
  useEffect(() => {
    syncActiveMode(appMode);
  }, [appMode, syncActiveMode]);

  useEffect(() => {
    let cancelled = false;

    const checkMv = async () => {
      // 飞牛音乐没有 MV 能力，直接跳过探测请求
      if (!isMvSupported() || !currentTrack || currentTrack.type === TrackType.AUDIOBOOK) {
        if (!cancelled) setHasMv(false);
        return;
      }

      try {
        const mv = await getMvByTrackId(Number(currentTrack.id));
        if (!cancelled) {
          setHasMv(!!mv);
        }
      } catch (error) {
        if (!cancelled) {
          setHasMv(false);
        }
      }
    };

    checkMv();

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, currentTrack?.type]);

  useEffect(() => {
    let cancelled = false;

    const syncTrackQuality = async () => {
      if (!currentTrack || currentTrack.type === TrackType.AUDIOBOOK) {
        if (!cancelled) {
          setAvailableAudioQualities([]);
          setCurrentAudioQuality("lossless");
        }
        return;
      }

      // Pick the user's preferred quality synchronously so the very first
      // URL build uses the right bitrate and we don't re-buffer after the
      // profile resolves in the background.
      const preferred = getCurrentPlaybackQualityPreference(general);
      if (!cancelled) {
        setCurrentAudioQuality((prev) =>
          prev === preferred ? prev : preferred,
        );
      }

      const profile = await getTrackAudioQualityProfile(currentTrack);
      if (cancelled) return;
      const resolved = resolveTrackAudioQuality(profile, preferred);
      // Only swap if it would actually change the audio src — avoids a
      // re-buffer when the user's preferred quality is already available.
      setAvailableAudioQualities(profile.options);
      setCurrentAudioQuality((prev) => (prev === resolved ? prev : resolved));
    };

    syncTrackQuality();

    return () => {
      cancelled = true;
    };
  }, [
    currentTrack?.id,
    currentTrack?.type,
    general.internalPlaybackQuality,
    general.externalPlaybackQuality,
  ]);

  const audioRef = useRef<HTMLAudioElement>(null);
  const ignoreTimeUpdate = useRef(false);

  // Determine if we need to ignore initial time updates (restoring state)
  useEffect(() => {
    if (currentTrack) {
      const state = usePlayerStore.getState();
      if (state.currentTime > 0.5) {
        // Use slight threshold to be safe
        ignoreTimeUpdate.current = true;
      }
      setBufferedTime(0);
    }
  }, [currentTrack?.id]);

  // Local state for UI interactions
  const [isPlaylistOpen, setIsPlaylistOpen] = useState(false);
  const [isFullPlayerVisible, setIsFullPlayerVisible] = useState(false);
  const [skipStart, setSkipStart] = useState(() => {
    const saved = localStorage.getItem("skipStart");
    return saved ? Number(saved) : 0;
  });
  const [skipEnd, setSkipEnd] = useState(() => {
    const saved = localStorage.getItem("skipEnd");
    return saved ? Number(saved) : 0;
  });
  const [activeTab, setActiveTab] = useState<"playlist" | "lyrics">("playlist");
  // 缓存进度（秒）：进度条三段式的中间层，来自 audio.buffered
  const [bufferedTime, setBufferedTime] = useState(0);

  // 监听插件写入的 --ad-detail-cover-style，决定封面渲染样式（六种：square/vinyl/cd/cassette/polaroid/ambient）
  const [coverStyle, setCoverStyle] = useState<CoverStyle>("square");

  // 动感光晕：本地音律包络写 CSS 变量驱动波纹，避免每帧 setState 重渲染播放器。
  // 时钟为本地 rAF 时间，切歌换种子 → 节拍随之变化；暂停时清零停帧。
  const ambientRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ambientRef.current;
    if (coverStyle !== "ambient" || !isPlaying || !el) return;
    const seed = rhythmSeed(currentTrack?.cover || currentTrack?.name || "");
    let raf = 0;
    let last = 0;
    let t = 0;
    const frame = (ts: number) => {
      const dt = last ? Math.min(0.05, (ts - last) / 1000) : 0.016;
      last = ts;
      t += dt;
      el.style.setProperty("--ad-rhythm", String(beatEnvelope(t, seed)));
      el.style.setProperty("--ad-rhythm-2", String(beatEnvelope(t, seed, 0.33)));
      el.style.setProperty("--ad-rhythm-3", String(beatEnvelope(t, seed, 0.66)));
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      el.style.setProperty("--ad-rhythm", "0");
      el.style.setProperty("--ad-rhythm-2", "0");
      el.style.setProperty("--ad-rhythm-3", "0");
    };
  }, [coverStyle, isPlaying, currentTrack?.id]);

  // 监听 --ad-detail-tonearm（"none" | "basic"），决定唱针装饰
  const [tonearm, setTonearm] = useState<"none" | "basic">("none");
  useEffect(() => {
    const sync = () => {
      const root = getComputedStyle(document.documentElement);
      const coverV = root.getPropertyValue("--ad-detail-cover-style").trim();
      const armV = root.getPropertyValue("--ad-detail-tonearm").trim();
      const validStyles: CoverStyle[] = ["square", "vinyl", "cd", "cassette", "polaroid", "ambient"];
      setCoverStyle(validStyles.includes(coverV as CoverStyle) ? (coverV as CoverStyle) : "square");
      setTonearm(armV === "basic" ? "basic" : "none");
    };
    sync();
    // 主题切换由 useUiTheme 触发 effect 重写 :root CSS var；这里用 MutationObserver 兜底
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style"],
    });
    return () => observer.disconnect();
  }, []);

  const navigator = useNavigate();

  const [modalApi, modalContextHolder] = Modal.useModal();
  const [notificationApi, notificationContextHolder] =
    notification.useNotification();

  const queueListRef = useRef<QueueListRef>(null);
  const fullQueueListRef = useRef<QueueListRef>(null);
  const preferredAudioQualityRef = useRef<AudioQuality>(
    getCurrentPlaybackQualityPreference(general),
  );

  useEffect(() => {
    preferredAudioQualityRef.current = preferredAudioQuality;
  }, [preferredAudioQuality]);

  useEffect(() => {
    const nextQuality = getCurrentPlaybackQualityPreference(general);
    setPreferredAudioQuality(nextQuality);
    preferredAudioQualityRef.current = nextQuality;
  }, [general.internalPlaybackQuality, general.externalPlaybackQuality]);

  const handleLocateTrack = () => {
    queueListRef.current?.scrollToActive();
  };

  const handleLocateFullTrack = () => {
    fullQueueListRef.current?.scrollToActive();
  };

  // Sleep Timer State
  const [sleepTimerMode, setSleepTimerMode] = useState<
    "off" | "time" | "count" | "current"
  >(() => {
    const saved = localStorage.getItem("sleepTimerMode");
    return (saved as "off" | "time" | "count" | "current") || "off";
  });
  const cacheEnabled = useSettingsStore((state) => state.download.cacheEnabled);
  const [resolvedUri, setResolvedUri] = useState<string | undefined>(undefined);

  // 播放列表变化时清空预下载标记（重新计算前后 5 首）
  useEffect(() => {
    preDownloadedIdsRef.current.clear();
  }, [playlist]);

  // 当前曲目加载完毕（正在播放）后，预下载播放列表前后各 5 首（共 10 首）。
  // web 模式用 CacheStorage（cacheAudioInBackground），Tauri 模式走 Rust 本地缓存下载。
  // 已触发过的曲目跳过（preDownloadedIdsRef 去重）。
  //
  // ⚠️ 最多 2 首并发 + 3s 延迟：10 首同时下载会和当前播放流抢带宽，
  // 导致播放流异常（mobile 端实测 android-io-bad-http-status）。
  // 3s 延迟让当前曲目优先完成初始缓冲，再以小并发预下载。
  useEffect(() => {
    if (!currentTrack || !isPlaying || !cacheEnabled) return;
    const idx = playlist.findIndex((t) => t.id === currentTrack.id);
    if (idx < 0) return;

    const PRELOAD_RANGE = 5;
    const CONCURRENCY = 2;
    const start = Math.max(0, idx - PRELOAD_RANGE);
    const end = Math.min(playlist.length - 1, idx + PRELOAD_RANGE);

    // 收集需要预下载的曲目（跳过当前/已触发）
    const toDownload: typeof playlist = [];
    for (let i = start; i <= end; i++) {
      if (i === idx) continue;
      const t = playlist[i];
      const key = String(t.id);
      if (preDownloadedIdsRef.current.has(key)) continue;
      preDownloadedIdsRef.current.add(key);
      toDownload.push(t);
    }
    if (toDownload.length === 0) return;

    // 延迟 3 秒让当前曲目优先完成初始缓冲
    const timer = setTimeout(async () => {
      for (let i = 0; i < toDownload.length; i += CONCURRENCY) {
        const batch = toDownload.slice(i, i + CONCURRENCY);
        await Promise.all(
          batch.map((t) => {
            const url = buildTrackPlaybackUrl(t, currentAudioQuality);
            if (!url) return Promise.resolve();
            if (isTauri()) {
              return resolveTrackUri(t, { cacheEnabled }).catch(() => {});
            } else {
              cacheAudioInBackground(url);
              return Promise.resolve();
            }
          })
        );
      }
      console.log(
        `[Player] Pre-loading ±${PRELOAD_RANGE} around index ${idx} (${toDownload.length} tracks)`
      );
    }, 3000);

    return () => clearTimeout(timer);
  }, [currentTrack?.id, isPlaying, cacheEnabled, playlist, currentAudioQuality]);

  useEffect(() => {
    if (!currentTrack) {
      setResolvedUri(undefined);
      return;
    }

    // 1. Determine initial URI synchronously so audio starts streaming on the
    //    very next render — never block playback on async cache or profile work.
    let initialUri = "";
    if (currentTrack.path) {
      initialUri = buildTrackPlaybackUrl(currentTrack, currentAudioQuality);
    } else if ((currentTrack as any).localPath) {
      // Offline audiobook track with no remote URL: resolveTrackUri() below will
      // serve the cached copy as a playable blob URL. Don't set a `media://`
      // URI here - AVPlayer cannot load custom schemes.
      initialUri = "";
    }

    setResolvedUri(initialUri || undefined);

    // 2. Resolve for cache (will upgrade to media:// if cached). This runs in
    //    the background and only swaps the URI when a local cached copy is
    //    available — playback has already started on the remote stream, so the
    //    user does not wait on this.
    if (cacheEnabled && isTauri()) {
      resolveTrackUri(currentTrack, {
        cacheEnabled,
        quality: currentAudioQuality,
      }).then((uri) => {
        if (!uri || uri === initialUri) return;
        const state = usePlayerStore.getState();
        if (state.currentTrack?.id === currentTrack.id) {
          setResolvedUri(uri);
        }
      });
    } else if (cacheEnabled && !isTauri() && initialUri) {
      // 秒播优化（web 模式）：CacheStorage 音频缓存。
      // 复播时 caches.match 是本地索引读取（几十毫秒），命中则换 blob URL 实现秒播；
      // 未命中则延迟 3s 后台缓存整首（让当前曲目优先完成初始缓冲，避免抢带宽）。
      getCachedAudioUrl(initialUri).then((blobUrl) => {
        if (!blobUrl) {
          // 未命中：延迟 3s 后台缓存整首（不阻塞播放）
          setTimeout(() => cacheAudioInBackground(initialUri), 3000);
          return;
        }
        const state = usePlayerStore.getState();
        if (state.currentTrack?.id === currentTrack.id) {
          setResolvedUri(blobUrl);
        }
      });
    }
  }, [currentTrack?.id, currentTrack?.type, currentAudioQuality, cacheEnabled]);

  const cycleAudioQuality = async () => {
    if (
      !currentTrack ||
      currentTrack.type === TrackType.AUDIOBOOK ||
      availableAudioQualities.length <= 1
    ) {
      return;
    }

    const currentIndex = availableAudioQualities.findIndex(
      (option) => option.quality === currentAudioQuality,
    );
    const nextOption =
      availableAudioQualities[
        (currentIndex + 1) % availableAudioQualities.length
      ] || availableAudioQualities[0];

    setPreferredAudioQuality(nextOption.quality);
    setCurrentAudioQuality(nextOption.quality);
  };
  const [sleepTimerEndTime, setSleepTimerEndTime] = useState<number | null>(
    () => {
      const saved = localStorage.getItem("sleepTimerEndTime");
      const time = saved ? Number(saved) : null;
      // If time passed while closed, user will see immediate trigger or we can handle in effect
      return time;
    },
  ); // Timestamp
  const [sleepTimerCount, setSleepTimerCount] = useState<number>(() => {
    const saved = localStorage.getItem("sleepTimerCount");
    return saved ? Number(saved) : 0;
  }); // Remaining episodes
  const [timerDuration, setTimerDuration] = useState<number>(() => {
    const savedEndTime = localStorage.getItem("sleepTimerEndTime");
    if (savedEndTime) {
      const remaining = Number(savedEndTime) - Date.now();
      if (remaining > 0) {
        return Math.floor(remaining / 60000);
      }
    }
    return 0;
  }); // Store the minutes set by slider for UI display

  const [isTimerModalOpen, setIsTimerModalOpen] = useState(false);
  const [timerMinutes, setTimerMinutes] = useState(30);

  // Playlist Modal State
  const [isAddToPlaylistModalOpen, setIsAddToPlaylistModalOpen] =
    useState(false);
  const [selectedTrack, setSelectedTrack] = useState<Track | null>(null);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);

  // Upgrade: Invite User Modal
  const [isUserSelectModalOpen, setIsUserSelectModalOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  // Mi Speaker (XiaoAi) State
  const [miDevices, setMiDevices] = useState<MiDevice[]>([]);
  const [isMiDevicesLoading, setIsMiDevicesLoading] = useState(false);
  const [isMiDevicesPopoverOpen, setIsMiDevicesPopoverOpen] = useState(false);
  const [miAuthStatus, setMiAuthStatus] = useState<{
    logged_in: boolean;
  } | null>(null);
  const [miQRCode, setMiQRCode] = useState<MiQRCodeResponse | null>(null);
  const [isCastingToMi, setIsCastingToMi] = useState(false);
  const miPollingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // 在线设备（播放流转）State
  const [onlineDevices, setOnlineDevices] = useState<OnlineDevice[]>([]);
  const [transferring, setTransferring] = useState<string | null>(null);
  // 本机稳定设备标识（用于从在线列表里排除自己，不依赖后端返回的 device.deviceId）
  // 流转比对必须稳定，用确定性 deviceId；异步加载，算好前先用同步缓存值
  const [selfDeviceId, setSelfDeviceId] = useState<string>(() => getOrCreateDeviceId());
  useEffect(() => {
    let mounted = true;
    computeStableDeviceId().then((id) => {
      if (mounted && id && id !== selfDeviceId) setSelfDeviceId(id);
    }).catch(() => undefined);
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Playback Rate
  const [playbackRate, setPlaybackRate] = useState(() => {
    const saved = localStorage.getItem("playbackRate");
    return saved ? Number(saved) : 1;
  });

  // Sync Logic
  const { isSynced, sessionId, setSynced, setParticipants } = useSyncStore();
  const isProcessingSync = useRef(false);

  useEffect(() => {
    const checkResume = async () => {
      const { acceptRelay } = useSettingsStore.getState().general;
      if (!acceptRelay) return;

      const user = useAuthStore.getState().user;
      if (!user) return;

      try {
        // 获取设备
        const deviceName = await tauriGetDeviceName();
        const res = await getLatestHistory(user.id);
        if (res && res.code === 200 && res.data) {
          const history = res.data;
          // 最近 24 小时
          const diff =
            new Date().getTime() - new Date(history.listenedAt).getTime();
          const isRecent = diff < 24 * 60 * 60 * 1000;

          // 不同设备才有必要
          const isOtherDevice = history.deviceName !== deviceName;

          if (isRecent && isOtherDevice && history.track) {
            const key = `resume-${Date.now()}`;
            notificationApi.open({
              message: t("player.resumePromptTitle"),
              description: (
                <div>
                  <p>
                    {t("player.resumePromptDesc1")} <b>{history.deviceName}</b>
                  </p>
                  {history.track && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        marginBottom: 12,
                        padding: 8,
                        background: "var(--ad-player-control, rgba(255,255,255,0.05))",
                        borderRadius: 4,
                      }}
                    >
                      {history.track.cover && (
                        <LazyImage
                          src={resolveArtworkUri(history.track, { width: 80, format: "webp" })}
                          alt="cover"
                          width={40}
                          height={40}
                          style={{ borderRadius: 4 }}
                        />
                      )}
                      <div style={{ overflow: "hidden" }}>
                        <div
                          style={{
                            fontWeight: "bold",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {history.track.name}
                        </div>
                        <div
                          style={{
                            fontSize: 12,
                            opacity: 0.7,
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {history.track.artist}
                        </div>
                      </div>
                    </div>
                  )}
                  <p>
                    {t("player.resumePromptResume", {
                      time: formatDuration(history.progress),
                    })}
                  </p>
                </div>
              ),
              key,
              btn: (
                <Space style={{ marginTop: 8 }}>
                  <Button
                    type="primary"
                    size="small"
                    onClick={() => {
                      trackEvent({
                        feature: "relay",
                        eventName: "relay_play_accept",
                        userId: user?.id ? String(user.id) : undefined,
                        deviceId: device?.id ? String(device.id) : undefined,
                        metadata: {
                          fromDeviceName: history.deviceName,
                          trackId: history.track?.id,
                          trackType: history.track?.type,
                        },
                      });
                      // Resume Logic
                      play(history.track);
                      // Wait for track to set, then seek.
                      setTimeout(() => {
                        setCurrentTime(history.progress);
                        if (audioRef.current)
                          audioRef.current.currentTime = history.progress;
                      }, 500);
                      notificationApi.destroy(key);
                    }}
                  >
                    {t("common.resume")}
                  </Button>
                  <Button
                    size="small"
                    onClick={() => notificationApi.destroy(key)}
                  >
                    {t("common.ignore")}
                  </Button>
                </Space>
              ),
              showProgress: true,
              duration: 30,
              pauseOnHover: true,
              onClose: () => {
                notificationApi.destroy(key);
              },
            });
          }
        }
      } catch (e) {
        console.error("Failed to check resume", e);
      }
    };

    checkResume();
  }, []); // Run once on mount

  useEffect(() => {
    // Listen for sync session start
    const handleSessionStarted = (payload: any) => {
      setSynced(true, payload.sessionId);

      // Block broadcast temporarily to allow local state (like play) to settle
      // preventing the "Sender is paused -> Broadcast Pause -> Receiver Pauses" race condition.
      isProcessingSync.current = true;
      setTimeout(() => {
        isProcessingSync.current = false;
      }, 500);
    };

    const handleSessionEnded = (payload: any) => {
      console.log("handleSessionEnded", payload);
      message.info(t("player.syncEnded"));
      setSynced(false, null);
      // Optionally pause or continue? Usually continue is fine.
    };

    const handleSyncEvent = (payload: any) => {
      if (payload.senderId === useAuthStore.getState().user?.id) return;

      isProcessingSync.current = true;
      //  type: 'play' | 'pause' | 'seek' | 'track_change'
      switch (payload.type) {
        case "play":
          if (!usePlayerStore.getState().isPlaying) play();
          break;
        case "pause":
          if (usePlayerStore.getState().isPlaying) pause();
          break;
        case "seek":
          if (
            audioRef.current &&
            Math.abs(audioRef.current.currentTime - payload.data) > 1
          ) {
            audioRef.current.currentTime = payload.data;
            setCurrentTime(payload.data);
          }
          break;
        case "track_change":
          // This is complex. We need track object.
          // Simplified: payload.data should be track object
          if (currentTrack?.id !== payload.data.id) {
            play(payload.data);
          }
          break;
      }

      // Reset flag after a short delay
      setTimeout(() => {
        isProcessingSync.current = false;
      }, 300);
    };

    const handleRequestInitialState = (payload: any) => {
      // Only the host (or sender) should respond, but logic targets specific socket anyway.
      // If we receive this, we share our current state.
      console.log("handleRequestInitialState", payload);
      if (!sessionId) return;

      const state = usePlayerStore.getState();
      const commandType = state.isPlaying ? "play" : "pause";

      // Broadcast current state to the room (so the new joiner gets it)
      // We can just emit a sync_command.
      // Note: New joiner will receive it. Existing users will ignore if close.
      if (state.currentTrack) {
        socketService.emit("sync_command", {
          sessionId,
          type: "track_change",
          data: state.currentTrack,
        });
      }

      // Small delay to let track change settle if needed?
      setTimeout(() => {
        socketService.emit("sync_command", {
          sessionId,
          type: commandType,
          data: usePlayerStore?.getState()?.currentTime,
        });
      }, 100);
    };

    const handleParticipantsUpdate = (payload: { participants: any[] }) => {
      useSyncStore.getState().setParticipants(payload.participants);
    };

    const handlePlayerLeft = (payload: {
      userId: number;
      username: string;
      deviceName: string;
    }) => {
      message.info(
        `${payload.username} (${payload.deviceName}) ${t("player.userLeftSync")}`,
      );
      // We might want to remove them from list locally too, though update usually follows
    };

    socketService.on("sync_session_started", handleSessionStarted);
    socketService.on("session_ended", handleSessionEnded);
    socketService.on("sync_event", handleSyncEvent);
    socketService.on("request_initial_state", handleRequestInitialState);
    socketService.on("participants_update", handleParticipantsUpdate);
    socketService.on("player_left", handlePlayerLeft);

    return () => {
      socketService.off("sync_session_started", handleSessionStarted);
      socketService.off("session_ended", handleSessionEnded);
      socketService.off("sync_event", handleSyncEvent);
      socketService.off("request_initial_state", handleRequestInitialState);
      socketService.off("participants_update", handleParticipantsUpdate);
      socketService.off("player_left", handlePlayerLeft);
    };
  }, [play, pause, setCurrentTime, setSynced, currentTrack, sessionId]); // Added sessionId dependency

  const handleDisconnect = () => {
    modalApi.confirm({
      title: t("player.disconnectConfirm").split("？")[0],
      content: t("player.disconnectConfirm"),
      okText: t("common.confirm"),
      cancelText: t("common.cancel"),
      onOk: () => {
        if (sessionId) {
          socketService.emit("player_left", { sessionId });
          setSynced(false, null);
          setParticipants([]);
          message.success(t("player.syncDisconnected"));
        }
      },
    });
  };

  // Broadcast adjustments
  useEffect(() => {
    // Avoid broadcasting immediately after sync event reception or initial load
    if (isSynced && sessionId && !isProcessingSync.current) {
      // Also, ensuring we don't spam.
      const emit = () => {
        if (isPlaying) {
          socketService.emit("sync_command", {
            sessionId,
            type: "play",
            data: null,
          });
        } else {
          socketService.emit("sync_command", {
            sessionId,
            type: "pause",
            data: null,
          });
        }
      };
      emit();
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

  // Sync volume with audio element
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = volume / 100;
    }
  }, [volume]);

  // Handle play/pause and source changes
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !resolvedUri) return;

    const updateAndPlay = async () => {
      try {
        const isNewSource = !audio.src.includes(resolvedUri);

        if (isNewSource) {
          // 换 src 前 revoke 旧的 blob URL（CacheStorage 缓存命中时 generate 的），
          // 避免内存泄漏。普通 http URL 调 revokeObjectURL 是 no-op，无副作用。
          if (audio.src.startsWith("blob:")) {
            URL.revokeObjectURL(audio.src);
          }
          audio.pause();
          audio.src = resolvedUri;
          audio.load();
        }

        if (isPlaying && audio.paused) {
          await audio.play();
        } else if (!isPlaying && !audio.paused) {
          audio.pause();
        }

        // Apply progress if significantly different
        let targetTime = currentTime;
        // Prioritize skipStart if in audiobook mode and we are at the beginning
        if (
          appMode === TrackType.AUDIOBOOK &&
          skipStart > 0 &&
          targetTime < skipStart
        ) {
          targetTime = skipStart;
        }

        if (Math.abs(audio.currentTime - targetTime) > 2) {
          audio.currentTime = targetTime;
        }
      } catch (e: any) {
        // AbortError is normal when src changes while play() is pending
        if (e.name !== "AbortError") {
          console.error("[Player] Playback error:", e);
          pause();
        }
      }
    };

    updateAndPlay();
  }, [isPlaying, resolvedUri]);

  // Save settings
  useEffect(() => {
    localStorage.setItem("playerVolume", String(volume));
  }, [volume]);

  useEffect(() => {
    localStorage.setItem(
      isRadioMode ? "radioPlayOrder" : "playOrder",
      playMode,
    );
  }, [isRadioMode, playMode]);

  useEffect(() => {
    localStorage.setItem("skipStart", String(skipStart));
  }, [skipStart]);

  useEffect(() => {
    localStorage.setItem("skipEnd", String(skipEnd));
  }, [skipEnd]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
    localStorage.setItem("playbackRate", String(playbackRate));
  }, [playbackRate]);

  useEffect(() => {
    if (currentTrack) {
      (async () => {
        const deviceName = await tauriGetDeviceName();
        addToHistory(
          currentTrack.id,
          user?.id || 0,
          0,
          deviceName,
          device.id,
          isSynced,
        );
      })();
    }
  }, [currentTrack?.id]);

  // Record on Pause
  useEffect(() => {
    if (currentTrack) {
      (async () => {
        const deviceName = await tauriGetDeviceName();
        addToHistory(
          currentTrack.id,
          user?.id || 0,
          currentTime,
          deviceName,
          device.id,
          isSynced,
        );
      })();
    }
  }, [isPlaying]);

  const { token } = theme.useToken();

  // 播放详情页背景恒为深色（模糊封面 + 深色渐变罩层，取色失败时是中性黑渐变），
  // 但里面的文字默认继承 App 当前主题的 token —— 浅色主题下 colorText 是黑色，
  // 黑字压深色背景几乎看不见。这里单独算一份「深色主题」的 token/themeConfig，
  // 把详情页内容的 antd 组件（Title/Text/Tabs/Lyrics…）固定在深色 token 下渲染。
  const activeUiPlugin = useActiveUiPlugin();
  const detailTheme = useMemo(
    () => ({
      ...getThemeConfig("dark", activeUiPlugin),
      // 不继承外层（浅色）主题的 token：主题插件只配了 light 段时，
      // 它的浅色 global.token 会顺着嵌套 ConfigProvider 合并进来把深色字色又染回去。
      inherit: false,
    }),
    [activeUiPlugin],
  );
  // 用来给少量内联样式（详情页里的按钮、Drawer body 的基础文字色）取深色值。
  const detailToken = useMemo(
    () => theme.getDesignToken(detailTheme),
    [detailTheme],
  );

  const lastTimeUpdateRef = useRef(0);

  const handleTimeUpdate = () => {
    if (audioRef.current) {
      if (ignoreTimeUpdate.current) return;

      const time = audioRef.current.currentTime;
      setCurrentTime(time);

      // 更新缓存进度：优先取包含当前播放点的缓冲区间末端，否则取最后一段
      const ranges = audioRef.current.buffered;
      let bufferedEnd = 0;
      for (let i = 0; i < ranges.length; i++) {
        if (ranges.start(i) <= time && time <= ranges.end(i)) {
          bufferedEnd = ranges.end(i);
          break;
        }
      }
      if (!bufferedEnd && ranges.length > 0) {
        bufferedEnd = ranges.end(ranges.length - 1);
      }
      setBufferedTime(bufferedEnd);

      // IPC Broadcast for Mini Player (throttled ~250ms)
      const now = Date.now();
      if (isTauri() && now - lastTimeUpdateRef.current > 250) {
        invoke("update_player_state", {
          state: {
            isPlaying: !audioRef.current.paused,
            trackName: currentTrack?.name ?? null,
            trackArtist: currentTrack?.artist ?? null,
            cover: coverUri,
          },
        }).catch(console.error);
        // 同步进度给 mini 小窗（其进度条完全依赖 player:update 事件；
        // mini 未打开时 emitTo 会 reject，静默忽略避免刷屏）。
        emitTo("mini", "player:update", {
          currentTime: time,
          duration,
        }).catch(() => {});
        lastTimeUpdateRef.current = now;
      }

      // Handle skip end - ONLY in Audiobook mode
      if (
        appMode === TrackType.AUDIOBOOK &&
        skipEnd > 0 &&
        duration > 0 &&
        time >= duration - skipEnd
      ) {
        next();
      }
    }
  };

  const handleLoadedMetadata = () => {
    if (audioRef.current) {
      const audioDuration = audioRef.current.duration;

      // Prioritize database duration because streaming/transcoding often reports 0 or Infinity
      if (currentTrack?.duration && currentTrack.duration > 0) {
        setDuration(currentTrack.duration);
      } else if (isFinite(audioDuration)) {
        setDuration(audioDuration);
      }

      // Apply playback rate
      audioRef.current.playbackRate = playbackRate;

      // Critical for Sync: If store has a specific currentTime (set by play or sync), apply it now.
      // We prioritize valid currentTime > 0.
      let startTime = currentTime;
      if (
        appMode === TrackType.AUDIOBOOK &&
        skipStart > 0 &&
        startTime < skipStart
      ) {
        startTime = skipStart;
        audioRef.current.currentTime = skipStart;
      }

      if (startTime > 0) {
        audioRef.current.currentTime = startTime;
      }

      // Allow updates again after metadata loaded and potential seek performed
      ignoreTimeUpdate.current = false;
    }
  };

  // Timer Effect
  useEffect(() => {
    let interval: number;

    if (sleepTimerMode === "time" && sleepTimerEndTime) {
      interval = setInterval(() => {
        const now = Date.now();
        if (now >= sleepTimerEndTime) {
          pause();
          setSleepTimerMode("off");
          setSleepTimerEndTime(null);
          message.success(t("player.sleepTimerTriggered"));
          setDuration(0);
          localStorage.removeItem("sleepTimerEndTime");
          localStorage.setItem("sleepTimerMode", "off");
        } else {
          // Just update UI or check
          // setSleepTimerEndTime(sleepTimerEndTime - 1000); // Don't decrement timestamp, it's absolute
        }
      }, 1000);
    }

    return () => clearInterval(interval);
  }, [sleepTimerMode, sleepTimerEndTime, pause, message]);

  // Persist Sleep Timer State
  useEffect(() => {
    localStorage.setItem("sleepTimerMode", sleepTimerMode);
  }, [sleepTimerMode]);

  useEffect(() => {
    if (sleepTimerEndTime) {
      localStorage.setItem("sleepTimerEndTime", String(sleepTimerEndTime));
    } else {
      localStorage.removeItem("sleepTimerEndTime");
    }
  }, [sleepTimerEndTime]);

  useEffect(() => {
    localStorage.setItem("sleepTimerCount", String(sleepTimerCount));
  }, [sleepTimerCount]);

  const handleEnded = () => {
    // 播完先结算当前播放段（单曲循环 / 顺序播放都从这里走，保证「一遍一段」）
    endPlayEvent("complete", audioRef.current?.duration ?? duration);

    // Sleep Timer Logic
    if (sleepTimerMode === "current") {
      pause();
      setSleepTimerMode("off");
      message.success(t("player.sleepTimerEndedCurrent"));
      return;
    }

    if (sleepTimerMode === "count") {
      if (sleepTimerCount <= 1) {
        pause();
        setSleepTimerMode("off");
        setSleepTimerCount(0);
        message.success(t("player.sleepTimerTriggered"));
        return;
      } else {
        setSleepTimerCount((prev) => prev - 1);
      }
    }

    if (playMode === "single") {
      if (audioRef.current) {
        audioRef.current.currentTime = 0;
        audioRef.current.play();
        setCurrentTime(0);
      }
      return;
    }

    next();
  };

  // Handle play with resume
  const handlePlay = (track: Track) => {
    const shouldResume =
      appMode === TrackType.AUDIOBOOK && track.progress && track.progress > 0;
    play(track, undefined, shouldResume ? track.progress : 0);
  };

  const handleSeek = (value: number) => {
    if (audioRef.current) {
      audioRef.current.currentTime = value;
      setCurrentTime(value);
    }
  };

  /** 歌词中心行「从这行播放」：seek 到该行时间，暂停时一并恢复播放 */
  const handleLyricSeekPlay = (time: number) => {
    handleSeek(time);
    const state = usePlayerStore.getState();
    if (!state.isPlaying) state.play();
  };

  // 顶部边框式进度条：自绘实现，pointer 事件拖动 seek
  const progressBarRef = useRef<HTMLDivElement>(null);
  const [isSeeking, setIsSeeking] = useState(false);

  const seekFromClientX = (clientX: number) => {
    const el = progressBarRef.current;
    if (!el || !duration) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1);
    handleSeek(ratio * duration);
  };

  const handleProgressPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (!duration) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setIsSeeking(true);
    seekFromClientX(e.clientX);
  };

  const handleProgressPointerMove = (
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (isSeeking) seekFromClientX(e.clientX);
  };

  const handleProgressPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isSeeking) return;
    setIsSeeking(false);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };

  // 键盘可访问性：左右方向键 ±5s
  const handleProgressKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!duration) return;
    if (e.key === "ArrowLeft") {
      handleSeek(Math.max(currentTime - 5, 0));
    } else if (e.key === "ArrowRight") {
      handleSeek(Math.min(currentTime + 5, duration));
    }
  };

  // 向车机模式暴露 seek 能力
  useEffect(() => {
    if (seekBridge) {
      seekBridge.current = handleSeek;
      return () => {
        seekBridge.current = null;
      };
    }
  }, [seekBridge]);

  // Integrate System Media Controls
  useMediaSession({
    currentTrack,
    isPlaying,
    play,
    pause,
    next,
    prev,
    seekTo: handleSeek,
  });

  // Send track info to main process for tray display
  useEffect(() => {
    if (isTauri()) {
      invoke("update_player_state", {
        state: {
          isPlaying,
          trackName: currentTrack?.name ?? null,
          trackArtist: currentTrack?.artist ?? null,
          cover: coverUri,
        },
      }).catch(console.error);
    }
  }, [currentTrack?.id, currentTrack?.name, currentTrack?.artist, isPlaying, coverUri]);

  // Global Lyric Sync Logic
  const [parsedLyrics, setParsedLyrics] = useState<
    { time: number; text: string }[]
  >([]);

  const currentTrackId = currentTrack ? String(currentTrack.id) : "";

  // 歌词懒加载：飞牛的曲目列表不带歌词，只有 `GET /lyric/list?trackGUID=` 单曲接口；
  // 其它数据源的 Track 里已经内建 lyrics，命中后直接跳过。
  const [fetchedLyrics, setFetchedLyrics] = useState<{
    id: string;
    text: string | null;
  } | null>(null);

  useEffect(() => {
    // 飞牛/绿联的歌词都是单曲懒加载接口，切歌时按需拉取
    if (!currentTrack || currentTrack.lyrics || (!isFnosSource() && !isUgreenSource())) return;
    let cancelled = false;
    const id = String(currentTrack.id);
    getTrackLyrics(currentTrack.id)
      .then((res) => {
        if (cancelled) return;
        const text = typeof res?.data === "string" && res.data.trim() ? res.data : null;
        setFetchedLyrics({ id, text });
      })
      .catch((error) => {
        if (cancelled) return;
        console.warn("[Player] 加载歌词失败", error);
        setFetchedLyrics({ id, text: null });
      });
    return () => {
      cancelled = true;
    };
  }, [currentTrackId, currentTrack?.lyrics]);

  // 懒加载结果只对同一首曲目生效，切歌时不会串词
  const currentLyrics =
    currentTrack?.lyrics ||
    (fetchedLyrics && fetchedLyrics.id === currentTrackId ? fetchedLyrics.text : null);

  // Parse lyrics when track changes
  useEffect(() => {
    const rawLyrics = currentLyrics;
    if (!rawLyrics) {
      setParsedLyrics([]);
      // Sync empty state immediately
      if (isTauri()) {
        invoke("update_lyric", { currentLyric: "" }).catch(console.error);
        const emptyPayload = { currentLyric: "" };
        emitTo("mini", "lyric:update", emptyPayload).catch(console.error);
        emitTo("lyric", "lyric:update", emptyPayload).catch(console.error);
      }
      return;
    }

    const lines = rawLyrics.split(/\r?\n/);
    const parsed: { time: number; text: string }[] = [];
    const timeRegex = /\[(\d{2}):(\d{2})\.(\d{2,3})\]/g;

    lines.forEach((line: string) => {
      const matches = [...line.matchAll(timeRegex)];
      if (matches.length > 0) {
        const text = line.replace(timeRegex, "").trim();
        if (text) {
          matches.forEach((match) => {
            const minutes = parseInt(match[1], 10);
            const seconds = parseInt(match[2], 10);
            const milliseconds = parseInt(match[3], 10);
            const time = minutes * 60 + seconds + milliseconds / 1000;
            parsed.push({ time, text });
          });
        }
      }
    });

    parsed.sort((a, b) => a.time - b.time);
    setParsedLyrics(parsed);
  }, [currentLyrics]);

  // Sync active lyric line
  useEffect(() => {
    if (parsedLyrics.length === 0 || !isTauri()) return;

    let index = parsedLyrics.findIndex((line) => line.time > currentTime) - 1;
    if (index === -2) index = -1;
    else if (index === -1) index = parsedLyrics.length - 1;

    const currentLineText = index >= 0 ? parsedLyrics[index].text : "";

    invoke("update_lyric", { currentLyric: currentLineText }).catch(
      console.error,
    );
    const lyricPayload = { currentLyric: currentLineText };
    emitTo("mini", "lyric:update", lyricPayload).catch(console.error);
    emitTo("lyric", "lyric:update", lyricPayload).catch(console.error);
  }, [currentTime, parsedLyrics]);

  // Listen for playback control commands from main process
  useEffect(() => {
    if (!isTauri()) return;

    let unlistenToggle: (() => void) | undefined;
    let unlistenNext: (() => void) | undefined;
    let unlistenPrev: (() => void) | undefined;

    listen("player:toggle", () => {
      const state = usePlayerStore.getState();
      if (state.isPlaying) {
        state.pause();
      } else {
        state.play();
      }
    }).then((fn) => {
      unlistenToggle = fn;
    });

    listen("player:next", () => usePlayerStore.getState().next()).then((fn) => {
      unlistenNext = fn;
    });
    listen("player:prev", () => usePlayerStore.getState().prev()).then((fn) => {
      unlistenPrev = fn;
    });

    // mini 窗口打开时回推一次全量状态（含进度），弥补 get_player_state
    // 的 Rust 侧 player_state 从未被写入、恒为默认值的问题。
    let unlistenRequest: (() => void) | undefined;
    listen("player:request-state", () => {
      const s = usePlayerStore.getState();
      const t = s.currentTrack;
      emitTo("mini", "player:update", {
        isPlaying: s.isPlaying,
        currentTime: s.currentTime,
        duration: s.duration,
        track: t
          ? {
              id: t.id,
              name: t.name,
              artist: t.artist,
              album: t.albumEntity?.name || t.album,
              cover: t.cover,
              // mini 心形图标依赖它判断收藏态
              likedByUsers: t.likedByUsers,
            }
          : null,
      }).catch(() => {});
    }).then((fn) => {
      unlistenRequest = fn;
    });

    // mini 窗口的收藏/取消收藏指令：实际操作主窗口 store，
    // toggleLike 更新 currentTrack.likedByUsers 后由下方 push effect 回推 mini。
    let unlistenToggleLike: (() => void) | undefined;
    listen("player:toggle-like", (event: any) => {
      const { id, type } = event.payload || {};
      if (id == null || (type !== "like" && type !== "unlike")) return;
      usePlayerStore.getState().toggleLike(id, type);
    }).then((fn) => {
      unlistenToggleLike = fn;
    });

    // mini 窗口请求播放队列（精简字段，够列表渲染即可）
    let unlistenRequestQueue: (() => void) | undefined;
    listen("player:request-queue", () => {
      const s = usePlayerStore.getState();
      emitTo("mini", "player:queue", {
        list: s.playlist.map((t) => ({
          id: t.id,
          name: t.name,
          artist: t.artist,
          album: t.albumEntity?.name || t.album,
          cover: t.cover,
          duration: t.duration,
        })),
      }).catch(() => {});
    }).then((fn) => {
      unlistenRequestQueue = fn;
    });

    // mini 队列里点歌：在主窗口 playlist 里找到完整 track 再播
    // （有声书沿用 handlePlay 的断点续播逻辑）
    let unlistenPlayTrack: (() => void) | undefined;
    listen("player:play-track", (event: any) => {
      const id = event.payload?.id;
      const s = usePlayerStore.getState();
      const track = s.playlist.find((t) => t.id === id);
      if (!track) return;
      const shouldResume =
        getPlayMode() === TrackType.AUDIOBOOK &&
        track.progress &&
        track.progress > 0;
      s.play(track, undefined, shouldResume ? track.progress : 0);
    }).then((fn) => {
      unlistenPlayTrack = fn;
    });

    return () => {
      if (unlistenToggle) unlistenToggle();
      if (unlistenNext) unlistenNext();
      if (unlistenPrev) unlistenPrev();
      if (unlistenRequest) unlistenRequest();
      if (unlistenToggleLike) unlistenToggleLike();
      if (unlistenRequestQueue) unlistenRequestQueue();
      if (unlistenPlayTrack) unlistenPlayTrack();
    };
  }, []); // 空依赖数组，只在组件挂载时注册一次

  // Mirror Electron's `player:update` IPC: push current track/playing state to
  // the system tray (via Rust command) and to mini/lyric windows (via emitTo).
  useEffect(() => {
    if (!isTauri()) return;
    // 进度取现场值（闭包里的 currentTime/duration 可能是上一首的）
    const s = usePlayerStore.getState();
    const payload = {
      isPlaying,
      currentTime: s.currentTime,
      duration: s.duration,
      track: currentTrack
        ? {
            id: currentTrack.id,
            name: currentTrack.name,
            artist: currentTrack.artist,
            album: currentTrack.albumEntity?.name || currentTrack.album,
            cover: currentTrack.cover,
            // mini 心形图标依赖它判断收藏态，必须跟随推送
            likedByUsers: currentTrack.likedByUsers,
          }
        : null,
    };
    invoke("update_player_state", {
      state: {
        isPlaying,
        trackName: currentTrack?.name ?? null,
        trackArtist: currentTrack?.artist ?? null,
        cover: coverUri,
      },
    }).catch(console.error);
    emitTo("mini", "player:update", payload).catch(console.error);
    emitTo("lyric", "player:update", payload).catch(console.error);
    // likedByUsers 进依赖：mini/lyric 窗口的收藏图标靠这个 effect 实时同步
  }, [isPlaying, currentTrack?.id, currentTrack?.name, currentTrack?.artist, currentTrack?.likedByUsers, coverUri]);

  const togglePlay = () => {
    if (isPlaying) {
      pause();
    } else {
      play();
    }
  };

  // progressRgb：播放详情页（全屏 Drawer）传入封面主题色，底栏不传则用全局主题色
  const renderMiniPlayer = (expandable: boolean, progressRgb?: Rgb | null) => {
    const playedColor = progressRgb ? rgba(progressRgb, 1) : token.colorPrimary;
    const bufferedColor = progressRgb
      ? rgba(progressRgb, 0.3)
      : `${token.colorPrimary}4D`;
    return (
    <>
      {/* 顶部边框式进度条（参考 mini 播放器）：常驻细条贴播放器上边缘，
          悬停/拖动时加粗，并在当前播放位置浮出 当前时间/总时间 */}
      <div
        ref={progressBarRef}
        className={`${styles.topProgress} ${
          isSeeking ? styles.topProgressActive : ""
        }`}
        role="slider"
        aria-valuemin={0}
        aria-valuemax={duration || 0}
        aria-valuenow={Math.round(currentTime)}
        tabIndex={0}
        onPointerDown={handleProgressPointerDown}
        onPointerMove={handleProgressPointerMove}
        onPointerUp={handleProgressPointerUp}
        onPointerCancel={handleProgressPointerUp}
        onKeyDown={handleProgressKeyDown}
      >
        <div className={styles.topProgressBar}>
          <div
            className={styles.topProgressRail}
            style={{ backgroundColor: token.colorBorder }}
          />
          <div
            className={styles.topProgressBuffered}
            style={{
              width: `${
                duration > 0
                  ? Math.min((bufferedTime / duration) * 100, 100)
                  : 0
              }%`,
              backgroundColor: bufferedColor,
            }}
          />
          <div
            className={styles.topProgressPlayed}
            style={{
              width: `${
                duration > 0
                  ? Math.min((currentTime / duration) * 100, 100)
                  : 0
              }%`,
              backgroundColor: playedColor,
            }}
          />
          {isLoading && (
            <div
              className={styles.loadingIndicator}
              style={{
                color: playedColor,
                // 卡住缓冲时圆圈跟随当前播放位置，而不是固定在 0 点
                left: `${
                  duration > 0
                    ? Math.min((currentTime / duration) * 100, 100)
                    : 0
                }%`,
              }}
              aria-hidden
            />
          )}
        </div>
        <div
          className={styles.topProgressBubble}
          style={{
            // clamp 防止气泡在两端溢出窗口
            left: `clamp(48px, ${
              duration > 0
                ? Math.min((currentTime / duration) * 100, 100)
                : 0
            }%, calc(100% - 48px))`,
          }}
        >
          {formatDuration(currentTime)} / {formatDuration(duration)}
        </div>
      </div>
      <div
        className={styles.songInfo}
        onClick={() => expandable && setIsFullPlayerVisible(true)}
      >
        <div
          className={
            !expandable
              ? `${styles.coverWrapper} ${styles.coverWrapperClickable}`
              : styles.coverWrapper
          }
          onClick={(e) => {
            // 播放详情页底部的封面：点一下关闭详情页（详情页本就是点底部条封面展开的，
            // 再点一次封面即收起，进出一个入口）。主窗口底部条（expandable=true）不拦截，
            // 继续走 songInfo 的「展开详情页」。
            if (expandable) return;
            e.stopPropagation();
            setIsFullPlayerVisible(false);
          }}
        >
          {currentTrack && (
            <LazyImage
              src={resolveArtworkUri(currentTrack, { width: 240, format: "webp" })}
              placeholderSrc={coverPlaceholderUri}
              alt="cover"
              width={"100%"}
              height={"100%"}
              className={styles.coverImage}
            />
          )}
        </div>
        <div className={styles.songDetails}>
          <Text strong ellipsis style={{ maxWidth: 250 }}>
            {currentTrack?.name || "No Track"}
          </Text>
          <div className={styles.trackMetaRow}>
            <Text
              type="secondary"
              className={styles.artistText}
              style={{ fontSize: "12px" }}
            >
              {currentTrack?.artist || "Unknown Artist"}
            </Text>
            {currentTrack?.type !== TrackType.AUDIOBOOK && (
              <button
                type="button"
                className={`${styles.qualityButton} ${
                  availableAudioQualities.length <= 1
                    ? styles.qualityButtonDisabled
                    : ""
                }`}
                style={{ color: token.colorTextSecondary }}
                onClick={(event) => {
                  event.stopPropagation();
                  void cycleAudioQuality();
                }}
                disabled={availableAudioQualities.length <= 1}
              >
                {availableAudioQualities.find(
                  (item) => item.quality === currentAudioQuality,
                )?.label || "无损"}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Controls */}
      <div className={styles.controls}>
        <div className={styles.controlButtons}>
          <Popover
            content={
              <List
                size="small"
                header={<Text strong>{t("player.syncingUsers")}</Text>}
                dataSource={useSyncStore.getState().participants}
                renderItem={(item: any) => (
                  <List.Item>
                    <List.Item.Meta
                      avatar={
                        <Avatar
                          size={30}
                          style={{
                            backgroundColor: token.colorPrimary,
                          }}
                        >
                          {item.username[0]}
                        </Avatar>
                      }
                      title={
                        item.username +
                        `${
                          item.userId === useAuthStore.getState().user?.id
                            ? t("common.you")
                            : ""
                        }`
                      }
                      description={item.deviceName}
                    />
                  </List.Item>
                )}
                style={{ width: 250 }}
              />
            }
            trigger="hover"
            placement="top"
          >
            {isSynced ? (
              <div
                className={styles.controlIcon}
                onClick={() => {
                  if (isSynced) {
                    handleDisconnect();
                  }
                }}
              >
                <PlayingIndicator />
              </div>
            ) : (
              <TeamOutlined
                className={styles.controlIcon}
                onClick={() => {
                  if (isPlaying) pause();
                  setIsUserSelectModalOpen(true);
                }}
              />
            )}
          </Popover>
          <StepBackwardOutlined className={styles.controlIcon} onClick={prev} />
          <div onClick={togglePlay} style={{ cursor: "pointer" }}>
            {isPlaying ? (
              <PauseCircleFilled
                className={styles.playIcon}
                style={{ color: token.colorPrimary }}
              />
            ) : (
              <PlayCircleFilled
                className={styles.playIcon}
                style={{ color: token.colorPrimary }}
              />
            )}
          </div>
          <StepForwardOutlined className={styles.controlIcon} onClick={next} />
          {/* 收藏按钮：放在「下一首」右侧，与控制按钮同款尺寸/交互 */}
          {appMode !== TrackType.AUDIOBOOK &&
            currentTrack &&
            (currentTrack.likedByUsers?.find(
              (n) => n.userId === (user?.id || 0),
            ) ? (
              <HeartFilled
                onClick={() => toggleLike(currentTrack.id, "unlike")}
                className={styles.controlIcon}
                style={{ color: token.colorError }}
              />
            ) : (
              <HeartOutlined
                onClick={() => toggleLike(currentTrack.id, "like")}
                className={styles.controlIcon}
              />
            ))}
        </div>
      </div>
      {/* Volume & Settings */}
      <div className={styles.settings}>
        {isMvSupported() && appMode !== TrackType.AUDIOBOOK && currentTrack && hasMv && (
          <VideoCameraOutlined
            onClick={() => {
              if (isPlaying) pause();
              window.location.href = `#/mv?trackId=${currentTrack.id}`;
            }}
            className={styles.settingIcon}
            style={{ fontSize: "18px" }}
          />
        )}
        {/* Play Order */}
        {renderPlayOrderButton()}

        {appMode === TrackType.AUDIOBOOK && (
          <Popover
            content={
              <Flex vertical justify="center" gap="16px">
                <Flex align="center" justify="space-between">
                  <Flex align="center" gap={8}>
                    <Icon
                      component={ClockOutlined}
                      style={{ fontSize: "24px", fontWeight: "bold" }}
                    />
                    <Text>{t("player.sleepTimer")}</Text>
                    {sleepTimerMode === "time" && (
                      <Text>
                        {t("common.remaining")}
                        {formatDuration(
                          (sleepTimerEndTime! - Date.now()) / 1000,
                        )}
                      </Text>
                    )}
                    {sleepTimerMode === "time" && (
                      <Button
                        onClick={() => {
                          setSleepTimerMode("off");
                          setTimerDuration(0);
                        }}
                        size="small"
                      >
                        {t("common.cancelTimer")}
                      </Button>
                    )}
                  </Flex>
                </Flex>
                <Flex>
                  <Slider
                    style={{ width: "300px" }}
                    min={0}
                    max={150}
                    step={1}
                    value={timerDuration}
                    onChange={(val) => setTimerDuration(val)}
                    onChangeComplete={(val) => {
                      if (val > 0) {
                        setSleepTimerMode("time");
                        setSleepTimerEndTime(Date.now() + val * 60 * 1000);
                        trackEvent({
                          feature: "player",
                          eventName: "sleep_timer_set",
                          userId: user?.id ? String(user.id) : undefined,
                          deviceId: device?.id ? String(device.id) : undefined,
                          value: val,
                        });
                      } else {
                        setSleepTimerMode("off");
                      }
                    }}
                    tooltip={{
                      formatter: (val) => `${val} ${t("player.minutes")}`,
                    }}
                  />
                </Flex>

                {/* <Flex align="center" justify="space-between">
                  <Flex align="center">
                    <Icon
                      component={MusiclistOutlined}
                      style={{ fontSize: "24px", fontWeight: "bold" }}
                    />
                    <Text style={{ marginLeft: 8 }}>{t("player.episodeTimer")}</Text>
                    {sleepTimerMode === "count" && <Text>{t("player.timerActive")}</Text>}
                  </Flex>
                </Flex>
                <Flex>
                  <Slider
                    style={{ width: "200px" }}
                    min={0}
                    max={10}
                    step={1}
                    value={sleepTimerCount}
                    onChangeComplete={(val) => {
                      console.log(val);
                        setSleepTimerMode("count");
                        setSleepTimerCount(val);
                    }}
                    tooltip={{ formatter: (val) => `${val} ${t("player.episodes")}` }}
                  />
                </Flex>
                <Button
                  block
                  type={sleepTimerMode === "current" ? "primary" : "default"}
                  onClick={() => {
                    if (sleepTimerMode === "current") {
                      setSleepTimerMode("off");
                    } else {
                      setSleepTimerMode("current");
                      message.success(t('player.willStopAfterCurrent'));
                    }
                  }}
                >
                  {sleepTimerMode === "current"
                    ? t('player.cancelAfterCurrent')
                    : t('player.afterCurrent')}
                </Button> */}
              </Flex>
            }
            trigger="click"
            placement="top"
          >
            <Tooltip title={t("player.sleepTimer")}>
              <Icon
                component={ClockOutlined}
                className={styles.settingIcon}
                style={{ fontSize: "24px", fontWeight: "bold" }}
              />
            </Tooltip>
          </Popover>
        )}

        {/* Speed Selector */}
        {appMode === TrackType.AUDIOBOOK && (
          <Popover
            content={
              <Flex vertical gap={4}>
                {[0.5, 1, 1.25, 1.5, 2, 3].map((rate) => (
                  <Button
                    key={rate}
                    type={playbackRate === rate ? "primary" : "text"}
                    onClick={() => setPlaybackRate(rate)}
                    size="small"
                  >
                    {rate}x
                  </Button>
                ))}
              </Flex>
            }
            trigger="click"
            placement="top"
          >
            <Tooltip title={t("player.playbackSpeed")}>
              <div className={styles.playbackRateIcon}>
                {playbackRate}
                {t("common.times")}
              </div>
            </Tooltip>
          </Popover>
        )}

        {appMode === TrackType.MUSIC && (
          <Tooltip title={t("player.desktopLyrics")}>
            <div
              className={`${styles.lyricButton} ${
                desktopLyricEnable ? styles.activeLyricButton : ""
              }`}
              style={{
                color: desktopLyricEnable ? token.colorPrimary : "inherit",
              }}
              onClick={handleDesktopLyricToggle}
            >
              词
            </div>
          </Tooltip>
        )}

        {/* Mi Speaker (XiaoAi) Devices */}
        <Popover
          content={
            <Flex
              vertical
              style={{ width: 280, maxHeight: 320, overflow: "auto" }}
            >
              <Text strong style={{ marginBottom: 8 }}>
                {t("player.miSpeakerTitle")}
              </Text>

              {/* 我的在线设备（播放流转） */}
              {onlineDevices.filter(
                (d) => d.isOnline && d.deviceId && d.deviceId !== selfDeviceId,
              ).length > 0 && (
                <>
                  <Text type="secondary" style={{ fontSize: 12, marginBottom: 4 }}>
                    {t("player.onlineDevices")}
                  </Text>
                  <List
                    size="small"
                    dataSource={onlineDevices.filter(
                      (d) => d.isOnline && d.deviceId && d.deviceId !== selfDeviceId,
                    )}
                    renderItem={(d) => (
                      <List.Item
                        style={{
                          cursor: currentTrack && !transferring ? "pointer" : "not-allowed",
                        }}
                        onClick={() => {
                          if (!currentTrack || transferring) return;
                          handleTransferToDevice(d);
                        }}
                      >
                        <List.Item.Meta
                          avatar={
                            <Avatar
                              size={32}
                              style={{ backgroundColor: "#52c41a" }}
                              icon={
                                d.platform === "desktop" ? (
                                  <DesktopOutlined style={{ color: token.colorTextLightSolid }} />
                                ) : d.platform === "tv" ? (
                                  <DesktopOutlined style={{ color: token.colorTextLightSolid }} />
                                ) : (
                                  <MobileOutlined style={{ color: token.colorTextLightSolid }} />
                                )
                              }
                            />
                          }
                          title={d.name || t("player.platform_web")}
                          description={
                            transferring === d.deviceId
                              ? t("common.loading")
                              : d.platform
                                ? t(`player.platform_${d.platform}`, { defaultValue: d.platform })
                                : t("player.platform_web")
                          }
                        />
                      </List.Item>
                    )}
                  />
                  <Text type="secondary" style={{ fontSize: 12, margin: "8px 0 4px" }}>
                    {t("player.miSpeakerSection")}
                  </Text>
                </>
              )}

              {isMiDevicesLoading ? (
                <Text type="secondary">{t("common.loading")}</Text>
              ) : miAuthStatus?.logged_in ? (
                // 已登录：展示设备列表
                miDevices.length === 0 ? (
                  <Text type="secondary">{t("player.noMiDevices")}</Text>
                ) : (
                  <>
                    <List
                      size="small"
                      dataSource={miDevices}
                      renderItem={(device) => (
                        <List.Item
                          style={{
                            cursor:
                              currentTrack && !isCastingToMi
                                ? "pointer"
                                : "not-allowed",
                          }}
                          onClick={() => {
                            if (!currentTrack || isCastingToMi) return;
                            handleCastToMi(device.device_id, device.name);
                          }}
                        >
                          <List.Item.Meta
                            avatar={
                              <Avatar
                                size={32}
                                style={{ backgroundColor: token.colorPrimary }}
                                icon={
                                  <XiaoAiOutlined
                                    style={{
                                      width: 20,
                                      height: 20,
                                      color: token.colorTextLightSolid,
                                    }}
                                  />
                                }
                              />
                            }
                            title={device.name}
                            description={device.model}
                          />
                        </List.Item>
                      )}
                    />
                  </>
                )
              ) : miQRCode?.qrcode_url ? (
                // 未登录：展示二维码
                <Flex vertical align="center" gap="12px">
                  <Text type="secondary">{t("player.miLoginRequired")}</Text>
                  <img
                    src={miQRCode.qrcode_url}
                    alt="小米扫码登录"
                    style={{ width: 180, height: 180, borderRadius: 8 }}
                  />
                  <Text type="secondary" style={{ fontSize: "12px" }}>
                    {t("player.miScanQRCode")}
                  </Text>
                </Flex>
              ) : (
                <Text type="secondary">{t("player.miLoginRequired")}</Text>
              )}
            </Flex>
          }
          trigger="click"
          placement="top"
          open={isMiDevicesPopoverOpen}
          onOpenChange={(open) => {
            setIsMiDevicesPopoverOpen(open);
            if (open) {
              handleLoadMiDevices();
            } else {
              // 关闭时停止轮询
              if (miPollingTimerRef.current) {
                clearInterval(miPollingTimerRef.current);
                miPollingTimerRef.current = null;
              }
            }
          }}
        >
          <Tooltip title={t("player.miSpeaker")}>
            <XiaoAiOutlined
              className={styles.settingIcon}
              style={{ width: 18, height: 18 }}
            />
          </Tooltip>
        </Popover>

        {/* Volume */}
        <Popover
          content={
            <Flex vertical justify="center">
              <Text style={{ fontSize: "12px" }}>
                {t("player.volume")}: {volume}%
              </Text>
              <Slider
                style={{ width: "100px" }}
                value={volume}
                max={100}
                onChange={setVolume}
              />
            </Flex>
          }
          trigger="click"
          placement="top"
        >
          <Tooltip title={t("player.volume")}>
            <SoundOutlined className={styles.settingIcon} />
          </Tooltip>
        </Popover>

        {/* Skip Intro - Only in Audiobook mode */}
        {appMode === TrackType.AUDIOBOOK && (
          <Popover
            content={
              <div style={{ width: "250px", padding: "10px" }}>
                <div style={{ marginBottom: "15px" }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginBottom: "5px",
                    }}
                  >
                    <span>
                      {t("player.skipIntro")}: {skipStart}s
                    </span>
                  </div>
                  <Slider
                    value={skipStart}
                    onChange={setSkipStart}
                    max={90}
                    tooltip={{ formatter: (value) => `${value}s` }}
                  />
                </div>
                <div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginBottom: "5px",
                    }}
                  >
                    <span>
                      {t("player.skipOutro")}: {skipEnd}s
                    </span>
                  </div>
                  <Slider
                    value={skipEnd}
                    onChange={setSkipEnd}
                    max={90}
                    tooltip={{ formatter: (value) => `${value}s` }}
                  />
                </div>
              </div>
            }
            trigger="click"
            placement="top"
          >
            <Tooltip title={t("player.skipIntroOutro")}>
              <DeliveredProcedureOutlined className={styles.settingIcon} />
            </Tooltip>
          </Popover>
        )}

        <UserSelectModal
          visible={isUserSelectModalOpen}
          onCancel={() => setIsUserSelectModalOpen(false)}
          onSessionStart={() => {
            setIsUserSelectModalOpen(false);
            play();
          }}
        />

        {/* Playlist Modal */}

        {/* Playlist */}
        {renderPlaylistButton(styles.settingIcon)}
      </div>
    </>
    );
  };

  // Set sleep timer
  const setSleepTimer = () => {
    // ... exist logic
  };

  const handleDesktopLyricToggle = () => {
    const { enable } = useSettingsStore.getState().desktopLyric;
    updateDesktopLyric("enable", !enable);
  };

  useEffect(() => {
    if (isTauri()) {
      let unlisten: (() => void) | undefined;
      listen("lyric:toggle", () => handleDesktopLyricToggle()).then((fn) => {
        unlisten = fn;
      });
      return () => {
        if (unlisten) unlisten();
      };
    }
  }, []);

  useEffect(() => {
    // Initial sync of desktop lyric window on mount
    const { enable } = useSettingsStore.getState().desktopLyric;
    if (enable && appMode === TrackType.MUSIC && isTauri()) {
      invoke("create_lyric_window").catch(console.error);
    }
  }, []);

  const openAddToPlaylistModal = async (e: React.MouseEvent, track: Track) => {
    e.stopPropagation();
    setSelectedTrack(track);
    setIsAddToPlaylistModalOpen(true);
    try {
      const res = await getPlaylists(appMode, user?.id);
      if (res.code === 200) {
        setPlaylists(res.data);
      }
    } catch (error) {
      console.error(error);
      message.error(t("player.getPlaylistsFailed"));
    }
  };

  const handleAddToPlaylist = async (playlistId: number | string) => {
    if (!selectedTrack) return;
    try {
      const res = await addTrackToPlaylist(playlistId, selectedTrack.id);
      if (res.code === 200) {
        message.success(t("common.addedToPlaylist"));
        setIsAddToPlaylistModalOpen(false);
      } else {
        message.error(t("common.addToPlaylistFailed"));
      }
    } catch (error) {
      message.error(t("common.addToPlaylistFailed"));
    }
  };

  const handleDeleteSubTrack = async (track: Track) => {
    try {
      const { data: impact } = await getDeletionImpact(track.id);

      modalApi.confirm({
        title: t("player.confirmDelete"),
        content: impact?.isLastTrackInAlbum
          ? t("player.deleteLastTrackInAlbum", { albumName: impact.albumName })
          : t("player.deleteWarning"),
        okText: t("common.delete"),
        okType: "danger",
        cancelText: t("common.cancel"),
        onOk: async () => {
          try {
            const res = await deleteTrack(track.id, impact?.isLastTrackInAlbum);
            if (res.code === 200) {
              message.success(t("player.deleteSuccess"));
              removeTrack(track.id);
            } else {
              message.error(t("player.deleteFailed"));
            }
          } catch (error) {
            message.error(t("player.deleteFailed"));
          }
        },
      });
    } catch (error) {
      message.error(t("player.getDeletionImpactFailed"));
    }
  };

  const handleLoadMiDevices = async () => {
    setIsMiDevicesLoading(true);
    try {
      // 先检查登录状态
      const authRes = await getMiAuthStatus();
      setMiAuthStatus(authRes);

      if (authRes.logged_in) {
        const res = await getMiDevices();
        setMiDevices(res.devices || []);
      } else {
        // 未登录，获取二维码
        const qrRes = await getMiQRCode();
        setMiQRCode(qrRes);
        if (qrRes.already_logged_in) {
          // 已登录但状态不同步，重新加载设备
          const res = await getMiDevices();
          setMiDevices(res.devices || []);
        } else if (qrRes.status_url) {
          // 开始轮询扫码状态
          startMiQRPolling(qrRes.status_url);
        }
      }
    } catch (error) {
      console.error("Failed to load Mi devices:", error);
      message.error(t("player.loadMiDevicesFailed"));
      setMiDevices([]);
    } finally {
      setIsMiDevicesLoading(false);
    }
  };

  const handleCastToMi = async (deviceId: string, deviceName: string) => {
    if (!currentTrack) {
      message.warning(t("player.miCastNoTrack"));
      return;
    }
    setIsCastingToMi(true);
    try {
      const url = buildTrackPlaybackUrl(currentTrack, currentAudioQuality);
      const title = `${currentTrack.name} - ${currentTrack.artist}`;
      await playMiDeviceByUrl({ device_id: deviceId, url, title });
      if (isPlaying) {
        pause();
      }
      message.success(t("player.miCastSuccess", { device: deviceName }));
      setIsMiDevicesPopoverOpen(false);
    } catch (error) {
      console.error("Failed to cast to Mi device:", error);
      message.error(t("player.miCastFailed"));
    } finally {
      setIsCastingToMi(false);
    }
  };

  // 加载当前账号的在线设备列表
  const loadOnlineDevices = async () => {
    try {
      const res = await getUserDevices();
      if (res.code === 200 && res.data) {
        setOnlineDevices(res.data);
      }
    } catch (e) {
      console.error("Failed to load online devices:", e);
    }
  };

  // 弹窗打开时加载 + 订阅 WS 设备上下线事件实时刷新
  useEffect(() => {
    if (!isMiDevicesPopoverOpen) return;
    loadOnlineDevices();
    const refresh = () => loadOnlineDevices();
    socketService.on("device_online", refresh);
    socketService.on("device_offline", refresh);
    return () => {
      socketService.off("device_online", refresh);
      socketService.off("device_offline", refresh);
    };
  }, [isMiDevicesPopoverOpen]);

  // 播放流转：把当前播放推给同账号下的目标在线设备
  const handleTransferToDevice = async (targetDevice: OnlineDevice) => {
    if (!currentTrack) {
      message.warning(t("player.miCastNoTrack"));
      return;
    }
    const targetDeviceId = targetDevice.deviceId;
    if (!targetDeviceId) {
      message.error(t("player.transferFailed"));
      return;
    }
    const currentIndex = playlist.findIndex((t) => t.id === currentTrack.id);
    const progressSec = Math.floor(currentTime || 0);
    // 变量传递（而非对象字面量）以便带上 targetDeviceName/targetPlatform 兜底维度，
    // 服务端 REST/WS 两条链路都按 deviceName+platform 做 deviceId 漂移兜底匹配。
    const transferPayload = {
      targetDeviceId,
      targetDeviceName: targetDevice.name,
      targetPlatform: targetDevice.platform,
      currentTrack,
      playlist: { list: playlist, index: currentIndex },
      progress: progressSec,
    };

    // WS 未连接 / 明确 ack 失败时走后端已有的 REST 转发接口，由服务端代为投递或暂存。
    // 之前这两条路径都直接弹「流转失败」，其实后端 /user/devices/transfer 完全可用。
    const restFallback = async (): Promise<boolean> => {
      try {
        const res = await transferSession(transferPayload);
        const ok = res?.code === 200 && !!res?.data?.delivered;
        console.log(`[Transfer] REST 兜底结果: ${ok ? "已投递/已暂存" : "失败"}`);
        return ok;
      } catch (e) {
        console.warn("[Transfer] REST 兜底异常:", e);
        return false;
      }
    };

    setTransferring(targetDeviceId);
    try {
      let delivered = false;
      if (!socketService.connected) {
        console.warn("[Transfer] WS 未连接，改走 REST 转发兜底");
        delivered = await restFallback();
      } else {
        console.log(`[Transfer] emit transfer_session: target=${targetDeviceId} (${targetDevice.name}) track=${currentTrack.name} progress=${progressSec}s`);
        // ack 三态：sent 成功 / failed 明确失败可安全重试 / timeout 结果未知不能重发（避免目标端重复播放）
        const ack = await new Promise<"sent" | "failed" | "timeout">((resolve) => {
          let settled = false;
          const cleanup = () => {
            settled = true;
            socketService.off("transfer_sent", onSent);
            socketService.off("transfer_failed", onFailed);
            clearTimeout(timer);
          };
          const onSent = (p: any) => {
            if (settled || p?.targetDeviceId !== targetDeviceId) return;
            console.log(`[Transfer] ✅ transfer_sent ack for ${targetDeviceId}${p?.queued ? "（目标暂离线，服务端已暂存，上线后自动送达）" : ""}`);
            cleanup();
            resolve("sent");
          };
          const onFailed = (p: any) => {
            if (settled || p?.targetDeviceId !== targetDeviceId) return;
            console.warn(`[Transfer] ❌ transfer_failed: reason=${p?.reason} target=${p?.targetDeviceId} 服务端在线 deviceIds=[${(p?.onlineDeviceIds ?? []).join(", ") || "空"}]`);
            cleanup();
            resolve("failed");
          };
          const timer = setTimeout(() => {
            if (settled) return;
            console.warn(`[Transfer] ⏱ ack timeout for ${targetDeviceId}（服务端 5s 未回，结果未知，不重发）`);
            cleanup();
            resolve("timeout");
          }, 5000);
          socketService.on("transfer_sent", onSent);
          socketService.on("transfer_failed", onFailed);
          socketService.emit("transfer_session", transferPayload);
        });

        if (ack === "sent") {
          delivered = true;
        } else if (ack === "failed") {
          delivered = await restFallback();
        }
      }

      if (!delivered) {
        message.error(t("player.transferFailed"));
        return;
      }
      if (isPlaying) pause();
      message.success(t("player.transferSuccess", { device: targetDevice.name }));
      setIsMiDevicesPopoverOpen(false);
    } catch (e) {
      console.error("[Transfer] Failed to transfer session:", e);
      message.error(t("player.transferFailed"));
    } finally {
      setTransferring(null);
    }
  };

  // 接收端：监听其他设备发来的流转请求，接管播放
  useEffect(() => {
    const onTransferReceived = async (payload: any) => {
      try {
        // 各端 Track 模型字段命名不同（web/mobile 用 name/path/cover，hm 用 title/url/coverUrl），
        // 统一规范化后再交给播放器，否则只有同名字段（artist 等）能存活，歌名/播放地址全丢。
        const normalizeTrack = (t: any): Track => {
          const id = String(t?.id ?? "");
          const name = t?.name ?? t?.title ?? "";
          const path = t?.path ?? t?.url ?? "";
          return {
            ...t,
            id,
            name,
            path,
            cover: t?.cover ?? t?.coverUrl ?? null,
            type: t?.type ?? t?.contentType,
          } as Track;
        };
        const rawList: any[] | undefined = payload?.playlist?.list;
        const index: number = payload?.playlist?.index ?? 0;
        const rawTrack: any = payload?.currentTrack;
        const progressSec: number = payload?.progress ?? 0;
        const list: Track[] | undefined =
          rawList && Array.isArray(rawList) && rawList.length > 0
            ? rawList.map(normalizeTrack)
            : undefined;
        const track: Track | undefined = rawTrack ? normalizeTrack(rawTrack) : undefined;
        console.log(`[Transfer] handle transfer_received: from=${payload?.fromDeviceName} track=${track?.name} listLen=${list?.length ?? 0} index=${index} progress=${progressSec}s`);
        const store = usePlayerStore.getState();
        // 根据流转曲目的内容类型切换到对应模式（音乐/有声书），否则目标端会在错误模式下播放
        const targetTrack = list?.[Math.max(0, index)] ?? track;
        if (targetTrack?.type) {
          const targetMode = targetTrack.type === "AUDIOBOOK" ? TrackType.AUDIOBOOK : TrackType.MUSIC;
          if (getPlayMode() !== targetMode) {
            setPlayMode(targetMode);
            store.syncActiveMode(targetMode);
          }
        }
        if (list && list.length > 0) {
          store.setPlaylist(list);
          const target = list[Math.max(0, index)] || list[0];
          await store.play(target, undefined, progressSec);
        } else if (track) {
          await store.play(track, undefined, progressSec);
        } else {
          console.warn("[Transfer] transfer_received payload 为空（无 playlist 且无 currentTrack），忽略");
        }
        message.info(t("player.transferReceived", { device: payload?.fromDeviceName || "" }));
      } catch (e) {
        console.error("[Transfer] Failed to handle transfer_received:", e);
      }
    };
    socketService.on("transfer_received", onTransferReceived);
    return () => socketService.off("transfer_received", onTransferReceived);
  }, []);

  const startMiQRPolling = (lpUrl: string) => {
    // 清除之前的轮询
    if (miPollingTimerRef.current) {
      clearInterval(miPollingTimerRef.current);
      miPollingTimerRef.current = null;
    }

    // 每 3 秒轮询一次
    miPollingTimerRef.current = setInterval(async () => {
      try {
        const statusRes = await getMiQRCodeStatus(lpUrl);
        if (statusRes.status === "success") {
          // 扫码成功，停止轮询，重新加载设备
          if (miPollingTimerRef.current) {
            clearInterval(miPollingTimerRef.current);
            miPollingTimerRef.current = null;
          }
          message.success(t("player.miLoginSuccess"));
          setMiAuthStatus({ logged_in: true });
          const res = await getMiDevices();
          setMiDevices(res.devices || []);
        } else if (
          statusRes.status === "expired" ||
          statusRes.status === "error"
        ) {
          // 二维码过期或错误，停止轮询
          if (miPollingTimerRef.current) {
            clearInterval(miPollingTimerRef.current);
            miPollingTimerRef.current = null;
          }
          setMiQRCode(null);
        }
      } catch (error) {
        console.error("QR polling error:", error);
      }
    }, 3000);
  };

  // 清理轮询定时器
  useEffect(() => {
    return () => {
      if (miPollingTimerRef.current) {
        clearInterval(miPollingTimerRef.current);
      }
    };
  }, []);

  const renderPlayOrderButton = () => {
    if (isRadioMode) return null;
    return (
      <Popover
        content={
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "5px",
              padding: "0px",
            }}
          >
            <div
              onClick={() => setMode("sequence")}
              style={{
                cursor: "pointer",
                padding: "8px 12px",
                borderRadius: "4px",
                backgroundColor:
                  playMode === "sequence"
                    ? token.colorFillTertiary
                    : "transparent",
              }}
            >
              <Flex align="center">
                <Icon
                  component={MusiclistOutlined}
                  style={{ fontSize: "24px", fontWeight: "bold" }}
                />
                {t("player.sequencePlay")}
              </Flex>
            </div>
            <div
              onClick={() => setMode("shuffle")}
              style={{
                cursor: "pointer",
                padding: "8px 12px",
                borderRadius: "4px",
                backgroundColor:
                  playMode === "shuffle"
                    ? token.colorFillTertiary
                    : "transparent",
              }}
            >
              <Flex align="center">
                <Icon
                  component={RandomOutlined}
                  style={{ fontSize: "24px", fontWeight: "bold" }}
                />
                {t("player.shufflePlay")}
              </Flex>
            </div>
            <div
              onClick={() => setMode("loop")}
              style={{
                cursor: "pointer",
                padding: "8px 12px",
                borderRadius: "4px",
                backgroundColor:
                  playMode === "loop" ? token.colorFillTertiary : "transparent",
              }}
            >
              <Flex align="center">
                <Icon
                  component={LoopOutlined}
                  style={{ fontSize: "24px", fontWeight: "bold" }}
                />
                {t("player.loopList")}
              </Flex>
            </div>
            <div
              onClick={() => setMode("single")}
              style={{
                cursor: "pointer",
                padding: "8px 12px",
                borderRadius: "4px",
                backgroundColor:
                  playMode === "single"
                    ? token.colorFillTertiary
                    : "transparent",
              }}
            >
              <Flex align="center">
                <Icon
                  component={SinglecycleOutlined}
                  style={{ fontSize: "24px", fontWeight: "bold" }}
                />
                {t("player.singleLoop")}
              </Flex>
            </div>
          </div>
        }
        getPopupContainer={(triggerNode) => triggerNode.parentElement!}
        trigger="click"
        placement="top"
      >
        <Tooltip title={t("player.playOrder")}>
          {playMode === "sequence" ? (
            <Icon
              component={MusiclistOutlined}
              style={{ fontSize: "24px", fontWeight: "bold" }}
            />
          ) : playMode === "shuffle" ? (
            <Icon
              component={RandomOutlined}
              style={{ fontSize: "24px", fontWeight: "bold" }}
            />
          ) : playMode === "loop" ? (
            <Icon
              component={LoopOutlined}
              style={{ fontSize: "24px", fontWeight: "bold" }}
            />
          ) : playMode === "single" ? (
            <Icon
              component={SinglecycleOutlined}
              style={{ fontSize: "24px", fontWeight: "bold" }}
            />
          ) : null}
        </Tooltip>
      </Popover>
    );
  };

  const renderPlaylistButton = (className: string) => {
    if (isRadioMode) return null;
    return (
      <Tooltip title={t("player.playlist")}>
        <OrderedListOutlined
          onClick={() => setIsPlaylistOpen(true)}
          className={className}
        />
      </Tooltip>
    );
  };

  if (!currentTrack?.id) {
    // 车机模式下即使暂无播放也要保持 <audio> 挂载，避免退出播放后整个音频链路被卸载
    if (hideMiniPlayer) {
      return (
        <audio
          ref={audioRef}
          preload="auto"
          onTimeUpdate={handleTimeUpdate}
          onLoadedMetadata={handleLoadedMetadata}
          onEnded={handleEnded}
        />
      );
    }
    return <></>;
  }

  return (
    <div
      className={styles.player}
      style={{ color: token.colorText, borderRightColor: token.colorBorder }}
    >
      <audio
        ref={audioRef}
        // 注意：src 不通过 JSX 绑定，否则 React 重渲染可能触发 audio 重载并把 currentTime 重置为 0。
        // src 完全由下面的 useEffect（play/pause/src 同步）控制。
        preload="auto"
        onTimeUpdate={handleTimeUpdate}
        onLoadedMetadata={handleLoadedMetadata}
        onEnded={handleEnded}
        onWaiting={() => setIsLoading(true)}
        onPlaying={() => setIsLoading(false)}
        onCanPlay={() => setIsLoading(false)}
      />
      {/* 秒播优化：隐藏 audio 预载下一首，切歌时若 URL 命中浏览器缓存则秒切 */}
      <audio ref={preloadAudioRef} preload="auto" style={{ display: "none" }} />

      {!isFullPlayerVisible && !hideMiniPlayer && (
        <div className={styles.miniPlayer}>{renderMiniPlayer(true)}</div>
      )}
      <Drawer
        placement="bottom"
        height="100%"
        open={isFullPlayerVisible}
        onClose={() => setIsFullPlayerVisible(false)}
        zIndex={1100}
        classNames={{ body: styles.fullPlayerBody }}
        styles={{
          header: { display: "none" },
          // 详情页背景恒为暗色：body 基础文字色固定取深色主题的 colorText，
          // 供没有 antd Typography 包裹的裸文本/图标（如关闭按钮）继承。
          body: { color: detailToken.colorText },
        }}
        closeIcon={null}
        destroyOnClose={false}
      >
        <ConfigProvider theme={detailTheme}>
          {/* 播放详情页背景：模糊放大封面打底 + 封面主题色渐变罩层
              （取色失败时用中性暗渐变兜底，保证文字可读）。
              模糊层 scale(1.2) 的 transform 会计入 scrollable overflow，
              必须用裁剪容器包住，否则 Drawer body 会被撑出滚动条 */}
          <div className={styles.fullPlayerBg}>
            <div
              className={styles.fullPlayerBgImage}
              style={
                coverUri ? { backgroundImage: `url(${coverUri})` } : undefined
              }
            />
          </div>
          <div
            className={styles.fullPlayerBgTint}
            style={{
              background: coverColor
                ? `linear-gradient(160deg, ${rgba(coverColor, 0.5)} 0%, ${rgba(
                    shade(coverColor, 0.22),
                    0.94,
                  )} 100%)`
                : "linear-gradient(160deg, rgba(0, 0, 0, 0.35) 0%, rgba(0, 0, 0, 0.85) 100%)",
            }}
          />
          {/* 顶部窗口拖动区：全屏 Drawer 盖住了 Header 的拖动区，
              mac（Overlay 红绿灯）会无处可拖；双击与 TitleBar 一致切换最大化 */}
          <div
            className={styles.fullPlayerDragRegion}
            data-tauri-drag-region
            onDoubleClick={() => void tauriMaximizeWindow()}
          />
          {/* Skin Settings + Close Button。
              必须是 fullPlayerContent 的兄弟节点而非子节点：
              content 自身 z-index:1 会形成层叠上下文，内部 z-index:10 也压不过
              外层的拖动区（z-index:2），win 上按钮上半截会被挡住点不到 */}
          <div className={styles.fullPlayerClose}>
            <SkinSettings className={styles.fullPlayerCloseIcon} />
            <DownOutlined
              onClick={() => setIsFullPlayerVisible(false)}
              className={styles.fullPlayerCloseIcon}
            />
          </div>
          <div className={styles.fullPlayerContent}>
            {/* Left Side - Cover (1/3) */}
            <div className={styles.fullPlayerLeft}>
              {/* Background Blur Effect */}
              {/* <div
                  className={styles.fullPlayerBackground}
                  style={{ backgroundImage: drawerBgImage }}
                /> */}

              <Flex vertical align="center" gap={20}>
                <div
                  className={
                    coverStyle === "vinyl"
                      ? `${styles.fullPlayerCoverVinyl} ${isPlaying ? styles.spinning : ""}`
                      : coverStyle === "cd"
                      ? `${styles.fullPlayerCoverCd} ${isPlaying ? styles.spinning : ""}`
                      : coverStyle === "cassette"
                      ? `${styles.fullPlayerCoverCassette} ${isPlaying ? styles.spinning : ""}`
                      : coverStyle === "polaroid"
                      ? styles.fullPlayerCoverPolaroid
                      : coverStyle === "ambient"
                      ? `${styles.fullPlayerCoverAmbient} ${isPlaying ? styles.ambientBreathing : ""}`
                      : styles.fullPlayerCoverSquare
                  }
                  ref={coverStyle === "ambient" ? ambientRef : undefined}
                  style={
                    coverStyle === "ambient"
                      ? ({ "--ad-ambient-cover": `url("${resolveArtworkUri(currentTrack, { width: 300, format: "webp", quality: 70 })}")` } as React.CSSProperties)
                      : undefined
                  }
                >
                  {coverStyle === "ambient" && (
                    <>
                      <div className={styles.ambientRipple} aria-hidden />
                      <div className={`${styles.ambientRipple} ${styles.ambientRippleB}`} aria-hidden />
                      <div className={`${styles.ambientRipple} ${styles.ambientRippleC}`} aria-hidden />
                    </>
                  )}
                  <LazyImage
                    src={resolveArtworkUri(currentTrack, { width: 600, format: "webp", quality: 80 })}
                    placeholderSrc={coverPlaceholderUri}
                    alt="Current Cover"
                    // LazyImage 的 inline width/height 会覆盖 less 里的 .fullPlayerCover 尺寸，
                    // 因此这里按样式给出准确尺寸：黑胶 130 圆标签 / CD 112 圆标签 / 卡带 196×84 标签 / 其余 220 方图
                    width={coverStyle === "vinyl" ? 130 : coverStyle === "cd" ? 112 : coverStyle === "cassette" ? 196 : 220}
                    height={coverStyle === "vinyl" ? 130 : coverStyle === "cd" ? 112 : coverStyle === "cassette" ? 84 : 220}
                    style={
                      coverStyle === "square" || coverStyle === "polaroid" || coverStyle === "ambient"
                        ? { maxWidth: "100%" }
                        : undefined
                    }
                    className={styles.fullPlayerCover}
                  />
                  {coverStyle === "cassette" && (
                    <>
                      <div className={`${styles.cassetteReel} ${styles.reelLeft}`} aria-hidden />
                      <div className={`${styles.cassetteReel} ${styles.reelRight}`} aria-hidden />
                    </>
                  )}
                  {coverStyle === "vinyl" && tonearm === "basic" && (
                    <div
                      className={`${styles.tonearm} ${
                        isPlaying ? styles.tonearmPlaying : styles.tonearmPaused
                      }`}
                      aria-hidden
                    >
                      <div className={styles.tonearmPivot} />
                      <div className={styles.tonearmArm}>
                        <div className={styles.tonearmHead} />
                      </div>
                    </div>
                  )}
                </div>
              </Flex>
            </div>

            {/* Right Side - Info & Playlist/Lyrics (2/3) */}
            <div
              className={styles.fullPlayerRight}
              style={{
                textAlign: appMode !== TrackType.MUSIC ? "left" : "center",
              }}
            >
              {/* Top: Title */}
              <div
                style={
                  {
                    marginBottom: "24px",
                    textAlign: "var(--ad-detail-lyrics-align, inherit)",
                  } as unknown as React.CSSProperties
                }
              >
                <Title level={3} style={{ margin: "0 0 10px 0" }}>
                  {currentTrack?.name || "No Track"}
                </Title>
                <Text type="secondary">
                  <Flex
                    justify={appMode !== TrackType.MUSIC ? "start" : "center"}
                    gap={16}
                    style={{
                      justifyContent:
                        "var(--ad-detail-lyrics-justify, " +
                        (appMode !== TrackType.MUSIC ? "flex-start" : "center") +
                        ")",
                    }}
                  >
                    <Flex
                      align="center"
                      justify={appMode !== TrackType.MUSIC ? "start" : "center"}
                      gap={8}
                      style={{
                        cursor: "pointer",
                        justifyContent:
                          "var(--ad-detail-lyrics-justify, " +
                          (appMode !== TrackType.MUSIC ? "flex-start" : "center") +
                          ")",
                      }}
                      onClick={() => {
                        setIsFullPlayerVisible(false);
                        navigator(`/artist/${currentTrack?.artistEntity?.id}`);
                      }}
                    >
                      <LazyImage
                        src={resolveArtworkUri(
                          {
                            cover: currentTrack?.artistEntity?.avatar,
                            id: currentTrack?.id,
                            name: currentTrack?.artist,
                          } as any,
                          { width: 30, format: "webp" },
                        )}
                        alt="Current Cover"
                        width={15}
                        height={15}
                        style={{ borderRadius: "50%" }}
                      />
                      <Text ellipsis className={styles.artistText}>
                        {currentTrack?.artist || "Unknown Artist"}
                      </Text>
                      {currentTrack?.type !== TrackType.AUDIOBOOK && (
                        <button
                          type="button"
                          className={`${styles.qualityButton} ${
                            availableAudioQualities.length <= 1
                              ? styles.qualityButtonDisabled
                              : ""
                          }`}
                          // 详情页在深色背景上，文字色取深色主题 token（同 Drawer body）
                          style={{ color: detailToken.colorTextSecondary }}
                          onClick={(event) => {
                            event.stopPropagation();
                            void cycleAudioQuality();
                          }}
                          disabled={availableAudioQualities.length <= 1}
                        >
                          {availableAudioQualities.find(
                            (item) => item.quality === currentAudioQuality,
                          )?.label || "无损"}
                        </button>
                      )}
                    </Flex>
                    <Flex
                      align="center"
                      justify={appMode !== TrackType.MUSIC ? "start" : "center"}
                      gap={8}
                      style={{
                        cursor: "pointer",
                        justifyContent:
                          "var(--ad-detail-lyrics-justify, " +
                          (appMode !== TrackType.MUSIC ? "flex-start" : "center") +
                          ")",
                      }}
                      onClick={() => {
                        setIsFullPlayerVisible(false);
                        navigator(`/detail?id=${currentTrack?.albumEntity?.id}`);
                      }}
                    >
                      <LazyImage
                        src={resolveArtworkUri(
                          {
                            cover: currentTrack?.albumEntity?.cover,
                            id: currentTrack?.id,
                            name: currentTrack?.album,
                          } as any,
                          { width: 30, format: "webp" },
                        )}
                        alt="Current Cover"
                        width={15}
                        height={15}
                        style={{ borderRadius: "1px" }}
                      />
                      <Text ellipsis>
                        {currentTrack?.album || "Unknown Album"}
                      </Text>
                    </Flex>
                  </Flex>
                </Text>
              </div>

              {/* Tab Switcher - Only for non-MUSIC mode */}
              {appMode !== TrackType.MUSIC && (
                <div className={styles.tabHeader}>
                  <Tabs
                    activeKey={activeTab}
                    onChange={(e) => setActiveTab(e as "playlist" | "lyrics")}
                    tabBarExtraContent={
                      activeTab === "playlist" ? (
                        <Button
                          type="text"
                          icon={<AimOutlined />}
                          onClick={handleLocateFullTrack}
                          title={t("player.locateCurrentTrack")}
                        />
                      ) : undefined
                    }
                    items={[
                      { key: "lyrics", label: t("player.lyrics") },
                      {
                        key: "playlist",
                        label: t("player.playlistCount", {
                          count: playlist.length,
                        }),
                      },
                    ].filter((item) => item.key !== "lyrics")}
                  />
                </div>
              )}

              {/* Content */}
              <div
                style={{
                  flex: 1,
                  overflow: "hidden",
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                {appMode === TrackType.MUSIC ? (
                  <Lyrics
                    lyrics={currentLyrics || null}
                    currentTime={currentTime}
                    onSeekPlay={handleLyricSeekPlay}
                    trackId={currentTrackId}
                  />
                ) : activeTab === "playlist" ? (
                  <div
                    style={{ flex: 1, overflowY: "auto", paddingRight: "10px" }}
                  >
                    <QueueList
                      ref={fullQueueListRef}
                      tracks={playlist}
                      currentTrack={currentTrack}
                      isPlaying={isPlaying}
                      hasMore={playlistSource?.hasMore}
                      isLoadingMore={isLoadingMore}
                      onLoadMore={loadMoreSourceTracks}
                      onPuse={pause}
                      onPlay={handlePlay}
                      onAddToPlaylist={openAddToPlaylistModal}
                      onToggleLike={(_, track, type) =>
                        toggleLike(track.id, type)
                      }
                      onDelete={handleDeleteSubTrack}
                    />
                  </div>
                ) : (
                  <Lyrics
                    lyrics={currentLyrics || null}
                    currentTime={currentTime}
                    onSeekPlay={handleLyricSeekPlay}
                    trackId={currentTrackId}
                  />
                )}
              </div>
            </div>
          </div>
        </ConfigProvider>
        <div className={styles.miniPlayer}>
          {renderMiniPlayer(false, coverColor)}
        </div>
      </Drawer>

      {modalContextHolder}
      {notificationContextHolder}

      <Drawer
        title={t("player.playlistTitle")}
        placement="right"
        open={isPlaylistOpen}
        width={"50%"}
        zIndex={1200}
        onClose={() => setIsPlaylistOpen(false)}
        extra={
          <Button
            type="text"
            icon={<AimOutlined />}
            onClick={handleLocateTrack}
            title={t("player.locateCurrentTrack")}
          />
        }
      >
        <QueueList
          ref={queueListRef}
          tracks={playlist}
          currentTrack={currentTrack}
          isPlaying={isPlaying}
          hasMore={playlistSource?.hasMore}
          isLoadingMore={isLoadingMore}
          onLoadMore={loadMoreSourceTracks}
          onPuse={pause}
          onPlay={handlePlay}
          onAddToPlaylist={openAddToPlaylistModal}
          onToggleLike={(_, track, type) => toggleLike(track.id, type)}
          onDelete={handleDeleteSubTrack}
        />
      </Drawer>

      {/* Timer Modal */}
      <Modal
        title={t("player.sleepTimer")}
        open={isTimerModalOpen}
        zIndex={1300}
        onCancel={() => setIsTimerModalOpen(false)}
        onOk={setSleepTimer}
        okText={t("common.confirm")}
        cancelText={t("common.cancel")}
      >
        <Flex vertical gap={16} style={{ padding: "20px 0" }}>
          <Text>{t("player.setTimerPrompt")}</Text>
          <InputNumber
            min={1}
            max={180}
            value={timerMinutes}
            onChange={(value: number | null) => setTimerMinutes(value || 30)}
            addonAfter={t("player.minutes")}
            style={{ width: "100%" }}
          />
        </Flex>
      </Modal>

      <Modal
        title={t("player.addToPlaylist")}
        open={isAddToPlaylistModalOpen}
        zIndex={1400}
        onCancel={() => setIsAddToPlaylistModalOpen(false)}
        footer={null}
      >
        <List
          dataSource={playlists}
          renderItem={(item) => (
            <List.Item
              onClick={() => handleAddToPlaylist(item.id)}
              style={{ cursor: "pointer" }}
              className={styles.playlistItem}
            >
              <Text>{item.name}</Text>
              <Text type="secondary">
                {t("player.trackCount", { count: item._count?.tracks || 0 })}
              </Text>
            </List.Item>
          )}
        />
      </Modal>
    </div>
  );
};

export default Player;
