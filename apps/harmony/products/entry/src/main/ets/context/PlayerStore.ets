import { Logger } from 'audiodock_common';
import { kvStore, fileCache } from 'features_storage';
import { audioBackend, findActiveLine, parseLRC } from 'features_player';
import { socketService } from 'features_socket';
import type { LyricLine } from 'features_player';
import { isFnosSource, getFnosPlaybackHeaders, userDataApi, trackEvent, TE } from 'features_network';
import type { TrackDto } from 'features_network';
import { syncStore } from './SyncStore';
import { authStore } from './AuthStore';
import { getSourceKey } from '../utils/device';
import { getImageUrl } from '../utils/image';
import { fetchDominantColor, invalidateDominantColor } from '../utils/dominantColor';
import type { Rgb } from '../utils/dominantColor';
import { hydrateCachedCoverUri, prefetchCoverToDisk } from '../utils/coverCache';
import { playEventRecorder } from '../services/PlayEventRecorder';
import type { PlayEventTrackSnapshot } from '../services/PlayEventRecorder';

export interface Track {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  duration?: number;
  url: string;
  ext?: string;
  coverUrl?: string;
  lyrics?: string;
  /** 内容类型 MUSIC | AUDIOBOOK，来自 TrackDto.type；用于内容模式切换时的状态归属。 */
  contentType?: string;
}

export type PlayMode = 'SEQUENCE' | 'LOOP_LIST' | 'LOOP_SINGLE' | 'SHUFFLE';
export type PlayerState = 'idle' | 'preparing' | 'ready' | 'playing' | 'paused' | 'stopped' | 'error';

/** 同步会话中发送 sync_command 的 payload（对齐 mobile socketClient.emit('sync_command', ...)）。 */
export interface SyncCommandPayload {
  sessionId: string;
  type: 'play' | 'pause' | 'seek' | 'track_change' | 'playlist' | 'leave';
  data?: Object;
  /** 单播时的目标 socketId；undefined 表示广播。 */
  targetSocketId?: string;
}

/** 入站 sync_event 的 payload。 */
export interface SyncEventPayload {
  type: string;
  data: Object;
  fromUserId: string;
}

/** 入站 request_initial_state 的 payload。 */
export interface RequestInitialStatePayload {
  sessionId: string;
  fromSocketId: string;
}

/**
 * 从 SyncStore 传过来的 SyncTrack（=object）字段中重建一个 Track 实例。
 * 之所以不用 `as Track` 直接强转：ArkTS 严格模式禁止 object → interface 的 downcast，
 * 哪怕字段全部齐全也会报 "missing properties"。这里走一遍字段白名单显式构造，
 * 既绕开 downcast 检查，也能在缺失字段时降级为空串而不是 undefined。
 */
function buildTrackFromRaw(raw: Record<string, Object>): Track {
  return {
    id: String(raw['id'] ?? ''),
    title: String(raw['title'] ?? ''),
    url: String(raw['url'] ?? ''),
    artist: raw['artist'] ? String(raw['artist']) : undefined,
    album: raw['album'] ? String(raw['album']) : undefined,
    duration: typeof raw['duration'] === 'number' ? Number(raw['duration']) : undefined,
    ext: raw['ext'] ? String(raw['ext']) : undefined,
    coverUrl: raw['coverUrl'] ? String(raw['coverUrl']) : undefined,
    contentType: raw['contentType'] ? String(raw['contentType']) : undefined,
  };
}

/**
 * 从 features_network 拉到的 TrackHistoryItem.track / TrackLikeItem.track（强类型 TrackDto）
 * 重建 PlayerStore.Track。字段映射同 services/trackResolver.ets#toPlayerTrack，
 * 听过/收藏页面只展示，不直接播放，故 url 留空字符串。
 */
function buildTrackFromDto(dto: TrackDto): Track {
  return {
    id: dto.id,
    title: dto.name,
    url: '',
    artist: dto.artist,
    album: dto.album,
    duration: dto.duration,
    ext: dto.ext,
    coverUrl: dto.cover,
    lyrics: dto.lyrics,
    contentType: dto.type,
  };
}

/**
 * 播放事件用的曲目快照。
 *
 * hm 的 Track 没有 albumId / artistId（服务端会存 null），
 * duration 单位是秒，与 PlayEvent 口径一致。
 */
function toPlayEventSnapshot(t: Track): PlayEventTrackSnapshot {
  const snapshot: PlayEventTrackSnapshot = {
    id: t.id,
    name: t.title,
    artist: t.artist,
    album: t.album,
    type: t.contentType !== undefined ? t.contentType : 'MUSIC',
    duration: t.duration,
    cover: t.coverUrl,
  };
  return snapshot;
}

export interface PlayerStateView {
  queue: Track[];
  currentIndex: number;
  currentMs: number;
  durationMs: number;
  /** 缓存进度百分比 0~100（进度条三段式的中间层，来自 AVPlayer bufferingUpdate；本地文件恒 100） */
  bufferedPercent: number;
  state: PlayerState;
  isPlaying: boolean;
  playMode: PlayMode;
  speed: number;
  shuffleSeed: number;
  radioMode: boolean;
  activeLyricIndex: number;
  lyrics: LyricLine[];
  currentLyric: string;
  /** 修复 3：听过/收藏 tab 数据（对齐 mobile PlaylistModal current/history/favorites） */
  historyTracks: Track[];
  favoritesTracks: Track[];
  /** 有声书：跳过片头/片尾秒数（0 关闭）+ 定时关闭剩余秒数（0 关闭） */
  skipIntroDuration: number;
  skipOutroDuration: number;
  sleepTimerRemainingSec: number;
}

type Listener = () => void;

export class PlayerStore {
  queue: Track[] = [];
  currentIndex: number = -1;
  currentMs: number = 0;
  durationMs: number = 0;
  bufferedPercent: number = 0;
  state: PlayerState = 'idle';
  isPlaying: boolean = false;
  playMode: PlayMode = 'SEQUENCE';
  speed: number = 1.0;
  shuffleSeed: number = 0;
  radioMode: boolean = false;
  lyrics: LyricLine[] = [];
  activeLyricIndex: number = -1;
  currentLyric: string = '';
  /** 当前内容模式 MUSIC | AUDIOBOOK（对齐 mobile PlayModeContext），决定状态持久化的键。 */
  contentMode: string = 'MUSIC';
  // 修复 3：听过/收藏数据
  historyTracks: Track[] = [];
  favoritesTracks: Track[] = [];
  /** 已加载进音频后端的曲目 id，用于恢复态下点播放时判断是否需要重新 load。 */
  private loadedTrackId: string = '';
  // ─── 有声书：跳过片头/片尾 + 定时关闭（对齐 mobile PlayerContext 全局设置） ───
  /** 跳过片头秒数，0 关闭；持久化 kvStore 'skipIntroDuration'，对所有有声书生效 */
  skipIntroDuration: number = 0;
  /** 跳过片尾秒数，0 关闭；持久化 kvStore 'skipOutroDuration' */
  skipOutroDuration: number = 0;
  /** 定时关闭截止时刻（epoch ms），0 关闭；对齐 mobile PlayerContext.sleepTimer */
  sleepTimerEndAt: number = 0;
  /** 定时关闭剩余秒数（每秒刷新，供 UI 展示 mm:ss） */
  sleepTimerRemainingSec: number = 0;
  private sleepTimerIntervalId: number = -1;
  /** 防片尾检测连续多次触发 playNext（对齐 mobile isSkippingOutroRef） */
  private isSkippingOutro: boolean = false;
  /** 预下载去重标记：记录已触发过预下载的 trackId，播放列表变化时清空重新计算。 */
  private preDownloadedIds: Set<string> = new Set();
  /** 已预热过播放页视觉的封面，避免 notify() 高频重复调度（进度 tick ~50ms 一次） */
  private primedCoverKey: string = '';

  private listeners = new Set<Listener>();

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  view(): PlayerStateView {
    return {
      queue: this.queue, currentIndex: this.currentIndex,
      currentMs: this.currentMs, durationMs: this.durationMs,
      bufferedPercent: this.bufferedPercent,
      state: this.state, isPlaying: this.isPlaying,
      playMode: this.playMode, speed: this.speed,
      shuffleSeed: this.shuffleSeed, radioMode: this.radioMode,
      activeLyricIndex: this.activeLyricIndex,
      lyrics: this.lyrics, currentLyric: this.currentLyric,
      historyTracks: this.historyTracks,
      favoritesTracks: this.favoritesTracks,
      skipIntroDuration: this.skipIntroDuration,
      skipOutroDuration: this.skipOutroDuration,
      sleepTimerRemainingSec: this.sleepTimerRemainingSec,
    };
  }

  /**
   * 修复 3：拉听过的曲目（对齐 mobile PlaylistModal L101-138 调 userDataApi.trackHistory）。
   * 把 TrackHistoryItem 数组投影成 Track[]，存到 view.historyTracks 并 notify。
   */
  async loadHistory(): Promise<void> {
    try {
      const resp = await userDataApi.trackHistory({ pageSize: 50, loadCount: 1, type: 'MUSIC' });
      // LoadMoreResp<T>.list —— 不是 .items（错误 #22/#23 修复）
      // ArkTS 严格模式禁用 type predicate / intersection types / 对象字面量当类型，
      // 这里用 filter(Boolean) + map 内 as TrackDto 显式收窄。
      this.historyTracks = (resp.list ?? [])
        .filter((it): boolean => !!it.track)
        .map((it): Track => buildTrackFromDto(it.track as TrackDto));
      this.notify();
    } catch (e) {
      Logger.w('PlayerStore', `loadHistory failed: ${String(e)}`);
    }
  }

  /**
   * 修复 3：拉收藏的曲目（对齐 mobile PlaylistModal 调 userDataApi.likedTracks）。
   */
  async loadFavorites(): Promise<void> {
    try {
      const resp = await userDataApi.likedTracks({ pageSize: 50, loadCount: 1, type: 'MUSIC' });
      this.favoritesTracks = (resp.list ?? [])
        .filter((it): boolean => !!it.track)
        .map((it): Track => buildTrackFromDto(it.track as TrackDto));
      this.notify();
    } catch (e) {
      Logger.w('PlayerStore', `loadFavorites failed: ${String(e)}`);
    }
  }

  setLyricsText(raw: string): void {
    this.lyrics = parseLRC(raw);
    this.activeLyricIndex = -1;
    this.currentLyric = '';
    this.notify();
  }

  async playTrackList(tracks: Track[], startIndex: number): Promise<void> {
    if (tracks.length === 0) return;
    const playListMeta: Record<string, Object> = {};
    playListMeta['count'] = tracks.length;
    trackEvent(TE.PLAYER_PLAY_LIST, playListMeta).catch((): void => undefined);
    this.applyIncomingContentMode(tracks[Math.max(0, Math.min(startIndex, tracks.length - 1))]);
    this.queue = tracks.slice();
    this.currentIndex = Math.max(0, Math.min(startIndex, tracks.length - 1));
    // 播放列表变化，清空预下载标记，loadCurrent 成功后重新计算前后 5 首
    this.preDownloadedIds.clear();
    this.persistState();
    await this.loadCurrent();
    this.broadcastSync('playlist', this.queue);
    const cur = this.queue[this.currentIndex];
    if (cur) this.broadcastSync('track_change', cur);
  }

  /**
   * 秒播优化：后台队列解析完成后，把完整队列替换进 store，但不打断当前播放。
   * 使用场景：播放页入口先用 resolveFirstFast 解析单首开播，后台 resolveRestParallel
   * 解析完整队列，完成后调本方法把 queue 从「单首占位」升级为「完整列表」。
   *
   * 安全保证：
   * - 若用户在解析期间又点了别的歌（currentTrackId 变了），直接丢弃这次结果。
   * - currentIndex 指向的曲目仍是同一首，仅 queue 长度/内容变化，不重载音频。
   * - persistState + broadcastSync('playlist') 让 UI/跨端同步拿到完整队列。
   */
  replaceQueuePreservingCurrent(fullQueue: Track[], currentTrackId: string): void {
    if (fullQueue.length === 0) return;
    const cur = this.queue[this.currentIndex];
    if (!cur || cur.id !== currentTrackId) return;
    const idx = fullQueue.findIndex((t) => t.id === currentTrackId);
    if (idx < 0) return;
    this.queue = fullQueue.slice();
    this.currentIndex = idx;
    // 队列从「单首占位」升级为「完整列表」，清空预下载标记重新计算
    this.preDownloadedIds.clear();
    this.persistState();
    this.notify();
    this.broadcastSync('playlist', this.queue);
    // 队列补齐后，以完整列表重新触发前后 5 首预下载
    this.triggerPreloadAround(cur).catch(() => undefined);
  }

  async playTrack(track: Track): Promise<void> {
    trackEvent(TE.PLAYER_PLAY_TRACK).catch((): void => undefined);
    if (this.queue.length === 0 || this.queue[this.currentIndex]?.id !== track.id) {
      this.applyIncomingContentMode(track);
      this.queue = [track];
      this.currentIndex = 0;
      this.persistState();
    }
    await this.loadCurrent();
    const cur = this.queue[this.currentIndex];
    if (cur) this.broadcastSync('track_change', cur);
  }

  /**
   * 切换当前曲目音质：换 URL 重载当前曲目并恢复进度
   * （对齐 mobile PlayerContext.cycleAudioQuality 的 forceReload + 恢复 position）。
   * 注意刻意绕开 fileCache：用户手动切档就是要立刻听到目标音质，
   * 命中的本地缓存是原音质文件，不能顶替转码档。
   */
  async reloadCurrentWithUrl(url: string, resumeMs: number): Promise<void> {
    const cur = this.queue[this.currentIndex];
    if (!cur) return;
    // ArkTS 禁对象 spread（arkts-no-spread），手动拷贝字段
    const updated: Track = {
      id: cur.id, title: cur.title, artist: cur.artist, album: cur.album,
      duration: cur.duration, url, ext: cur.ext, coverUrl: cur.coverUrl,
      lyrics: cur.lyrics, contentType: cur.contentType,
    };
    this.queue[this.currentIndex] = updated;
    this.persistState();
    await this.loadCurrent(resumeMs);
  }

  // ─── 修复 7：电台模式（对齐 mobile PlayerContext.tsx enter/exitRadioPlaybackContext） ───

  /**
   * 进入电台模式：把 radioMode 置 true 并播指定曲目。
   * 调用方（MainPage.toggleRadioMode）负责跳路由与拿曲目。
   */
  async startRadioMode(track: Track): Promise<void> {
    trackEvent(TE.RADIO_ENTER).catch((): void => undefined);
    this.radioMode = true;
    this.notify();
    await this.playTrack(track);
  }

  /**
   * 退出电台模式：复位 radioMode。
   * 注：实际切歌/停止仍由用户主动操作（mobile 也是仅 reset state）。
   */
  exitRadioPlaybackContext(): void {
    if (!this.radioMode) return;
    trackEvent(TE.RADIO_EXIT).catch((): void => undefined);
    this.radioMode = false;
    this.notify();
  }

  /** 新曲目的内容模式与当前不同时，先持久化当前模式状态再切换（对齐 mobile switchContentModeForIncomingTrack）。 */
  private applyIncomingContentMode(track: Track): void {
    const next = track.contentType === 'AUDIOBOOK' ? 'AUDIOBOOK' : 'MUSIC';
    if (next === this.contentMode) return;
    this.persistState();
    this.contentMode = next;
  }

  // insertTracksNext: insert tracks right after the currently playing one.
  // Mirrors mobile PlayerContext.insertTracksNext (apps/mobile/src/context/PlayerContext.tsx:2260).
  // - Empty queue: treat as play-this-batch via playTrackList(tracks, 0)
  // - Otherwise: splice into queue at currentIndex + 1, no currentIndex move, no audio restart
  insertTracksNext(tracks: Track[]): void {
    if (tracks.length === 0) return;
    if (this.queue.length === 0 || this.currentIndex < 0) {
      this.playTrackList(tracks, 0).catch(() => undefined);
      return;
    }
    const insertAt = Math.min(this.currentIndex + 1, this.queue.length);
    this.queue = [
      ...this.queue.slice(0, insertAt),
      ...tracks,
      ...this.queue.slice(insertAt),
    ];
    this.persistState();
    this.notify();
    this.broadcastSync('playlist', this.queue);
  }

  async playNext(): Promise<void> {
    if (this.queue.length === 0) return;
    const next = this.computeNextIndex();
    if (next < 0) return;
    trackEvent(TE.PLAYER_NEXT).catch((): void => undefined);
    this.currentIndex = next;
    this.persistState();
    await this.loadCurrent();
  }

  async playPrevious(): Promise<void> {
    if (this.queue.length === 0) return;
    // 对齐 mobile PlayerContext.playPrevious：点上一首恒切上一首。
    // 移除了「播放 >3s 先 seek(0) 回开头」的分支——mobile 没有该行为，
    // 且该分支 seek 后未同步 this.currentMs，连点两次才切歌，用户感知为 bug。
    const prev = this.computePrevIndex();
    if (prev < 0) return;
    trackEvent(TE.PLAYER_PREVIOUS).catch((): void => undefined);
    this.currentIndex = prev;
    this.persistState();
    await this.loadCurrent();
  }

  /** 横屏封面轮播滑切/点按：直接切到队列指定索引（越界或当前索引则忽略），绕过 playMode 计算。 */
  async playAt(index: number): Promise<void> {
    if (index < 0 || index >= this.queue.length || index === this.currentIndex) return;
    this.currentIndex = index;
    this.persistState();
    await this.loadCurrent();
  }

  async togglePlay(): Promise<void> {
    const toggleMeta: Record<string, Object> = {};
    toggleMeta['playing'] = !this.isPlaying;
    trackEvent(TE.PLAYER_TOGGLE, toggleMeta).catch((): void => undefined);
    const cur = this.queue[this.currentIndex];
    if (cur && this.loadedTrackId !== cur.id) {
      // 恢复态（冷启动/内容模式切换后）曲目尚未加载进后端：加载并从记录位置续播
      await this.loadCurrent(this.currentMs);
      return;
    }
    // 用 isPlaying 判断而不是 state —— state 由 AVPlayer 异步回调设置，
    // 在 await audioBackend.play/pause 返回时可能还没同步；isPlaying 才是用户感知的真实状态。
    // 同时显式同步 state，避免下次 togglePlay 判断时 state 与 isPlaying 不一致
    if (this.isPlaying) {
      await audioBackend.pause();
      this.isPlaying = false;
      this.state = 'paused';
      playEventRecorder.pause(this.currentMs / 1000);
    } else {
      await audioBackend.play();
      this.isPlaying = true;
      this.state = 'playing';
      this.ensurePlayEventSegment();
    }
    this.notify();
    this.broadcastSync(this.isPlaying ? 'play' : 'pause');
  }

  /**
   * 恢复播放时保证有活跃播放段。
   *
   * 冷启动恢复的曲目（从 kvStore 读回）可能没有段（上次进程被杀且草稿已结算），
   * 这时必须补一个 start，否则这一首在切歌前不会产生任何事件。
   */
  private ensurePlayEventSegment(): void {
    const cur = this.queue[this.currentIndex];
    if (!cur) return;
    if (playEventRecorder.hasActiveSegment()) {
      playEventRecorder.resume(this.currentMs / 1000);
    } else {
      playEventRecorder.start(toPlayEventSnapshot(cur), this.currentMs / 1000);
    }
  }

  async seek(ms: number): Promise<void> {
    await audioBackend.seek(ms);
    this.currentMs = ms;
    this.notify();
    this.broadcastSync('seek', ms);
  }

  /**
   * 仅暂停当前音频（不释放、不切歌）。对齐 mobile usePlayer().pause()，
   * 用于「进入 MV 详情页时让出音频通道」场景：MV 详情页 onAppear 调用一次即可。
   */
  async pause(): Promise<void> {
    if (this.state === 'playing' || this.isPlaying) {
      await audioBackend.pause();
      this.isPlaying = false;
      this.state = 'paused';
      playEventRecorder.pause(this.currentMs / 1000);
      this.notify();
      this.broadcastSync('pause');
    }
  }

  /**
   * 仅恢复播放（不切歌、不重置）。对齐 mobile usePlayer().resume()。
   * 主要给 sync_event 入站用：避免触发 togglePlay 的「未加载则加载并续播」分支。
   */
  async resume(): Promise<void> {
    if (this.state === 'paused' || !this.isPlaying) {
      await audioBackend.play();
      this.isPlaying = true;
      this.state = 'playing';
      this.ensurePlayEventSegment();
      this.notify();
      this.broadcastSync('play');
    }
  }

  /**
   * 设置倍速：先调底层（成功才更新 this.speed），失败抛错且不改状态。
   * 这样 UI 永远只展示"实际生效"的倍速，不会出现"点了变 1.25 但播放还是 1x"的假成功。
   * 底层失败原因（状态不对/无枚举映射）由 AVPlayerBackend 日志给出。
   */
  async setSpeed(s: number): Promise<void> {
    await audioBackend.setSpeed(s);
    this.speed = s;
    this.notify();
  }

  setMode(mode: PlayMode): void { this.playMode = mode; this.persistState(); this.notify(); }

  // 对齐 mobile 的 togglePlayMode 循环顺序
  togglePlayMode(): void {
    const order: PlayMode[] = ['SEQUENCE', 'SHUFFLE', 'LOOP_LIST', 'LOOP_SINGLE'];
    const next = order[(order.indexOf(this.playMode) + 1) % order.length];
    this.setMode(next);
  }

  clear(): void {
    this.queue = []; this.currentIndex = -1;
    this.currentMs = 0; this.durationMs = 0; this.bufferedPercent = 0;
    this.state = 'idle'; this.isPlaying = false;
    this.lyrics = []; this.activeLyricIndex = -1; this.currentLyric = '';
    this.loadedTrackId = '';
    playEventRecorder.end('exit');
    audioBackend.stop().catch(() => undefined);
    this.persistState();
    this.notify();
  }

  private async loadCurrent(resumeMs: number = 0): Promise<void> {
    const t = this.queue[this.currentIndex];
    if (!t) return;
    this.state = 'preparing';
    this.bufferedPercent = 0;
    this.notify();
    try {
      // contentType 透传给 AVPlayerBackend，用于设置 AVPlayer.audioRendererInfo.usage，
      // 系统靠它把发声流和 AVSession 关联，通知栏/锁屏才展示媒体播控卡片。
      // 外部源（飞牛音乐）的流需要带鉴权头：现取而不是存到 Track 上，避免 token 进持久化文件。
      const headers: Record<string, string> | undefined = isFnosSource() ? getFnosPlaybackHeaders() : undefined;
      await audioBackend.load(t.url, headers, t.contentType ?? this.contentMode);
      await audioBackend.play();
      this.loadedTrackId = t.id;
      this.state = 'playing'; this.isPlaying = true;
      // 后端 duration 字段单位是秒，PlayerStore 内部统一用毫秒
      this.durationMs = (t.duration ?? 0) * 1000;
      this.currentMs = resumeMs > 0 ? resumeMs : 0;
      // 有声书自动跳过片头 / 续播定位：load 在 prepared 态 resolve，此刻 AVPlayer 处于
      // 稳定可寻址态（prepared），seek 可靠。必须在 play() 之后但进度 tick 开始前下发，
      // 并用 seekDone 确认；若被过渡期吞掉（timeUpdate 校验未到位），在 playing 稳定态补一次。
      if (resumeMs > 0) {
        await this.seekReliably(resumeMs);
      } else if (t.contentType === 'AUDIOBOOK' && this.skipIntroDuration > 0) {
        const skipMs = this.skipIntroDuration * 1000;
        await this.seekReliably(skipMs);
        this.currentMs = skipMs;
      }
      // 新曲目加载完成，解除片尾跳过防抖（对齐 mobile isSkippingOutroRef 在曲目切换后复位）
      this.isSkippingOutro = false;
      // 播放事件：起播 / 切歌（同一首则续上当前段）
      playEventRecorder.start(toPlayEventSnapshot(t), this.currentMs / 1000);
      this.setLyricsText(t.lyrics ?? '');
      Logger.i('PlayerStore', `playing ${t.id} ${t.title}`);
      this.notify();

      // 边播边缓存：开关开启且当前是远程 URL 时，后台静默下载到 audio_cache，
      // 下次播放直接走 fdSrc 本地文件，实现秒播。不写离线下载元数据，失败静默。
      this.triggerCacheWhilePlaying(t).catch(() => undefined);

      // 预下载播放列表前后各 5 首（共 10 首），切歌时命中本地缓存实现秒切。
      this.triggerPreloadAround(t).catch(() => undefined);
    } catch (e) {
      this.state = 'error';
      Logger.e('PlayerStore', `load failed: ${String(e)}`);
      this.notify();
    }
  }

  private computeNextIndex(): number {
    if (this.playMode === 'LOOP_SINGLE') return this.currentIndex;
    if (this.playMode === 'SHUFFLE') {
      if (this.queue.length <= 1) return this.currentIndex;
      let i = Math.floor(Math.random() * this.queue.length);
      if (i === this.currentIndex) i = (i + 1) % this.queue.length;
      return i;
    }
    const next = this.currentIndex + 1;
    if (next >= this.queue.length) return this.playMode === 'LOOP_LIST' ? 0 : -1;
    return next;
  }

  /**
   * 边播边缓存：开关开启 + 远程 URL + 未缓存时，后台静默下载到 audio_cache。
   * 延迟 3s 让当前曲目优先完成初始缓冲，避免和播放流抢带宽。
   * 下次播放 resolveTrackToPlayer 会命中 fileCache.hasAudio，走 fdSrc 本地文件秒播。
   * 失败静默（FileCache 内部已打日志），不影响当前播放。
   */
  private async triggerCacheWhilePlaying(t: Track): Promise<void> {
    // 飞牛音乐的流要带鉴权头，fileCache 的裸 URL 下载会 401：该源不做本地缓存
    if (isFnosSource()) return;
    // 只缓存远程 URL（本地 file:// 已经是缓存，无需再下载）
    if (!t.url.startsWith('http')) return;
    // 对齐 mobile SettingsContext 默认值 true：未显式存过时视为开启
    const cacheEnabled = await kvStore.get('cacheEnabled');
    if (cacheEnabled === 'false') return;
    const ext = t.ext ?? 'mp3';
    // 多数据源隔离：缓存文件按源前缀区分
    const sourceKey = await getSourceKey();
    // 已有缓存则跳过
    if (await fileCache.hasAudio(t.id, ext, sourceKey)) return;
    // 延迟 3 秒让当前曲目优先完成初始缓冲
    await new Promise<void>((r) => setTimeout(r, 3000));
    await fileCache.downloadAudioFromUrl(t.id, ext, t.url, sourceKey);
  }

  /**
   * 预下载播放列表中当前曲目前后各 5 首（共 10 首）。
   * 已缓存/已触发过的曲目跳过（preDownloadedIds 去重），
   * 播放列表变化时（playTrackList / replaceQueuePreservingCurrent）清空标记重新计算。
   *
   * ⚠️ 最多 2 首并发下载（不是串行也不是全并发）：
   * 10 首同时下载会和当前播放的流请求抢带宽，导致播放流异常（mobile 端实测
   * android-io-bad-http-status）。2 并发 + 3s 延迟让当前曲目优先完成初始缓冲。
   * 对齐 mobile：cacheEnabled 默认 true（SettingsContext 未持久化时即开启），
   * 用户显式关闭时才存 'false'，此时跳过预下载。
   */
  private async triggerPreloadAround(current: Track): Promise<void> {
    // 飞牛音乐的流要带鉴权头，预下载会 401：该源跳过预下载
    if (isFnosSource()) return;
    // 对齐 mobile SettingsContext 默认值 true：未显式存过时视为开启
    const cacheEnabled = await kvStore.get('cacheEnabled');
    if (cacheEnabled === 'false') return;
    const idx = this.queue.findIndex((t) => t.id === current.id);
    if (idx < 0) return;

    // 延迟 3 秒让当前曲目优先完成初始缓冲
    await new Promise<void>((r) => setTimeout(r, 3000));

    // 多数据源隔离：sourceKey 随当前 serverAddress 变化，预下载/查重都按源
    const sourceKey = await getSourceKey();

    const PRELOAD_RANGE = 5;
    const CONCURRENCY = 2;
    const start = Math.max(0, idx - PRELOAD_RANGE);
    const end = Math.min(this.queue.length - 1, idx + PRELOAD_RANGE);

    // 收集需要预下载的曲目（跳过当前/已触发/已缓存/本地文件）
    const toDownload: Track[] = [];
    for (let i = start; i <= end; i++) {
      if (i === idx) continue;
      const t = this.queue[i];
      if (!t.url.startsWith('http')) continue;
      if (this.preDownloadedIds.has(t.id)) continue;
      this.preDownloadedIds.add(t.id);
      const ext = t.ext ?? 'mp3';
      if (await fileCache.hasAudio(t.id, ext, sourceKey)) continue;
      toDownload.push(t);
    }

    // 最多 CONCURRENCY 首并发下载
    for (let i = 0; i < toDownload.length; i += CONCURRENCY) {
      const batch = toDownload.slice(i, i + CONCURRENCY);
      await Promise.all(
        batch.map((t) =>
          fileCache.downloadAudioFromUrl(t.id, t.ext ?? 'mp3', t.url, sourceKey).catch(() => undefined)
        )
      );
    }
    Logger.i('PlayerStore', `preload ±${PRELOAD_RANGE} around index ${idx} (${toDownload.length} tracks)`);
  }

  private computePrevIndex(): number {
    const prev = this.currentIndex - 1;
    if (prev < 0) return this.playMode === 'LOOP_LIST' ? this.queue.length - 1 : -1;
    return prev;
  }

  // Called by playbackService on AVPlayer events
  onTimeUpdate(ms: number, durationMs: number): void {
    this.currentMs = ms;
    if (durationMs > 0) this.durationMs = durationMs;
    // 播放事件累计（播放中才计时长，暂停只更新位置）
    playEventRecorder.tick(ms / 1000, this.isPlaying && this.state !== 'paused');
    if (this.lyrics.length > 0) {
      const idx = findActiveLine(this.lyrics, ms);
      if (idx !== this.activeLyricIndex) {
        this.activeLyricIndex = idx;
        this.currentLyric = idx >= 0 ? this.lyrics[idx].text : '';
      }
    }
    this.maybeSkipOutro();
    this.notify();
  }

  /** AVPlayer bufferingUpdate 回调：value 为缓存百分比 0~100，仅对网络流有意义。 */
  onBufferingUpdate(percent: number): void {
    const clamped = Math.max(0, Math.min(100, percent));
    if (clamped === this.bufferedPercent) return;
    this.bufferedPercent = clamped;
    this.notify();
  }

  /**
   * 可靠的自动 seek（片头跳过/续播）：AVPlayer 在 prepared→playing 过渡期会吞掉 seek。
   * 先 await seek（底层等 seekDone）；随后等一个 timeUpdate 周期校验实际进度，
   * 若没跳到目标附近（说明被吞），在 playing 稳定态补 seek 一次。
   */
  private async seekReliably(targetMs: number): Promise<void> {
    try {
      await audioBackend.seek(targetMs);
    } catch (e) {
      Logger.w('PlayerStore', `seekReliably first seek(${Math.round(targetMs / 1000)}s) failed: ${String(e)}`);
    }
    // 等一个 timeUpdate 周期校验实际进度
    await new Promise<void>((resolve) => setTimeout(resolve, 400));
    // 校验：若当前进度远小于目标（说明 seek 没生效），补一次
    if (this.currentMs < targetMs - 2000 && this.state === 'playing') {
      Logger.w('PlayerStore', `seekReliably verify failed (at ${Math.round(this.currentMs / 1000)}s < ${Math.round(targetMs / 1000)}s), retry`);
      try {
        await audioBackend.seek(targetMs);
      } catch (e) {
        Logger.w('PlayerStore', `seekReliably retry failed: ${String(e)}`);
      }
    }
    Logger.i('PlayerStore', `seekReliably target=${Math.round(targetMs / 1000)}s now=${Math.round(this.currentMs / 1000)}s`);
  }

  /**
   * 有声书自动跳过片尾：剩余时长 ≤ skipOutroDuration 且 > 0.5s 时切下一首。
   * 对齐 mobile PlayerContext.tsx L880-906 的 useEffect 监控逻辑；
   * remaining > 0.5 防止刚加载 position=0 时误判；isSkippingOutro 防连续触发。
   */
  private maybeSkipOutro(): void {
    const cur = this.queue[this.currentIndex];
    if (!cur || cur.contentType !== 'AUDIOBOOK') return;
    if (this.skipOutroDuration <= 0 || this.durationMs <= 0) return;
    // 触发门槛用 isPlaying（loadCurrent 播起即置 true，比 state 更早稳定），
    // 但排除明确的暂停/空闲，避免暂停时误触。
    if (!this.isPlaying || this.state === 'paused' || this.state === 'idle') return;
    if (this.isSkippingOutro) return;
    const remainingMs = this.durationMs - this.currentMs;
    if (remainingMs <= this.skipOutroDuration * 1000 && remainingMs > 500) {
      this.isSkippingOutro = true;
      Logger.i('PlayerStore', `auto skip outro (${Math.round(remainingMs / 1000)}s left)`);
      this.playNext().catch(() => undefined);
    }
  }

  // ─── 有声书全局设置：跳过片头/片尾 + 定时关闭（对齐 mobile PlayerContext） ───

  /** 启动时读本地设置（对齐 mobile loadSkipSettings：AsyncStorage skipIntro/OutroDuration）。 */
  async loadSkipSettings(): Promise<void> {
    try {
      const intro = await kvStore.get('skipIntroDuration');
      const outro = await kvStore.get('skipOutroDuration');
      if (intro !== null) this.skipIntroDuration = Number(intro) || 0;
      if (outro !== null) this.skipOutroDuration = Number(outro) || 0;
      this.notify();
    } catch (e) {
      Logger.w('PlayerStore', `loadSkipSettings failed: ${String(e)}`);
    }
  }

  setSkipIntroDuration(seconds: number): void {
    this.skipIntroDuration = Math.max(0, Math.round(seconds));
    kvStore.set('skipIntroDuration', String(this.skipIntroDuration)).catch(() => undefined);
    this.notify();
  }

  setSkipOutroDuration(seconds: number): void {
    this.skipOutroDuration = Math.max(0, Math.round(seconds));
    kvStore.set('skipOutroDuration', String(this.skipOutroDuration)).catch(() => undefined);
    this.notify();
  }

  /**
   * 设定定时关闭（分钟）。0 = 取消。
   * 对齐 mobile SleepTimerModal + PlayerContext.sleepTimer（存截止时刻，每秒刷剩余）。
   * 返回新剩余分钟数，供 UI toast；到点后自动 pause。
   */
  setSleepTimer(minutes: number): number {
    if (this.sleepTimerIntervalId !== -1) {
      clearInterval(this.sleepTimerIntervalId);
      this.sleepTimerIntervalId = -1;
    }
    if (minutes <= 0) {
      this.sleepTimerEndAt = 0;
      this.sleepTimerRemainingSec = 0;
      this.notify();
      return 0;
    }
    this.sleepTimerEndAt = Date.now() + minutes * 60000;
    this.sleepTimerRemainingSec = minutes * 60;
    this.sleepTimerIntervalId = setInterval((): void => {
      const remainMs = this.sleepTimerEndAt - Date.now();
      if (remainMs <= 0) {
        clearInterval(this.sleepTimerIntervalId);
        this.sleepTimerIntervalId = -1;
        this.sleepTimerEndAt = 0;
        this.sleepTimerRemainingSec = 0;
        this.pause().catch(() => undefined);
        this.notify();
        return;
      }
      this.sleepTimerRemainingSec = Math.ceil(remainMs / 1000);
      this.notify();
    }, 1000);
    this.notify();
    return minutes;
  }

  sleepTimerActive(): boolean {
    return this.sleepTimerEndAt > 0;
  }

  onStateChange(s: PlayerState): void {
    this.state = s; this.isPlaying = s === 'playing'; this.notify();
  }

  onEndOfStream(): void {
    // 播完先结算当前播放段（单曲循环 / 顺序播放都从这里走，保证「一遍一段」）
    playEventRecorder.end('complete', this.durationMs / 1000);
    if (this.playMode === 'LOOP_SINGLE') {
      audioBackend.seek(0).then(() => audioBackend.play()).catch(() => undefined);
      // 单曲循环 = 新的一遍，另起一段
      const cur = this.queue[this.currentIndex];
      if (cur) playEventRecorder.start(toPlayEventSnapshot(cur), 0);
      return;
    }
    this.playNext().catch(() => undefined);
  }

  onError(): void {
    this.state = 'error'; this.notify();
    this.playNext().catch(() => undefined);
  }

  // ─── 持久化（对齐 mobile playbackState_${mode} 机制：音乐/有声书各自独立播放上下文） ───
  private stateKey(): string {
    return `playbackState_${this.contentMode}`;
  }

  private persistState(): void {
    if (this.queue.length === 0) {
      kvStore.set(this.stateKey(), '').catch(() => undefined);
      return;
    }
    const data = JSON.stringify({
      queue: this.queue,
      currentIndex: this.currentIndex,
      playMode: this.playMode,
      currentMs: this.currentMs,
    });
    kvStore.set(this.stateKey(), data).catch(() => undefined);
  }

  /** 切换内容模式：持久化当前模式状态、停止播放，恢复目标模式的状态（对齐 mobile 的 mode 变化 effect）。 */
  async switchContentMode(mode: string): Promise<void> {
    if (mode !== 'MUSIC' && mode !== 'AUDIOBOOK') return;
    if (mode === this.contentMode) return;
    this.persistState();
    this.contentMode = mode;
    audioBackend.stop().catch(() => undefined);
    this.loadedTrackId = '';
    await this.loadPersistedState();
  }

  /** 从当前内容模式的持久化键恢复队列（不自动播放）。 */
  private async loadPersistedState(): Promise<void> {
    try {
      let raw = await kvStore.get(this.stateKey());
      // 旧版本只有一个全局 playbackState 键，音乐模式下做一次迁移读取
      if ((raw === null || raw.length === 0) && this.contentMode === 'MUSIC') {
        raw = await kvStore.get('playbackState');
      }
      if (raw === null || raw.length === 0) {
        this.resetToIdle();
        return;
      }
      const parsed = JSON.parse(raw) as Record<string, Object>;
      const queue = parsed['queue'] as Track[];
      if (!Array.isArray(queue) || queue.length === 0) {
        this.resetToIdle();
        return;
      }
      this.queue = queue;
      this.currentIndex = (parsed['currentIndex'] as number) ?? 0;
      if (this.currentIndex < 0 || this.currentIndex >= queue.length) this.currentIndex = 0;
      const pm = parsed['playMode'] as string;
      if (pm === 'SEQUENCE' || pm === 'LOOP_LIST' || pm === 'LOOP_SINGLE' || pm === 'SHUFFLE') {
        this.playMode = pm;
      }
      this.currentMs = (parsed['currentMs'] as number) ?? 0;
      this.state = 'paused';
      this.isPlaying = false;
      this.durationMs = (queue[this.currentIndex]?.duration ?? 0) * 1000;
      this.setLyricsText(queue[this.currentIndex]?.lyrics ?? '');
      Logger.i('PlayerStore', `restored[${this.contentMode}] ${queue.length} tracks, index=${this.currentIndex}`);
      this.notify();
    } catch (e) {
      Logger.w('PlayerStore', `loadPersistedState failed: ${String(e)}`);
      this.resetToIdle();
    }
  }

  /** 目标模式没有保存的播放状态时回到空态（MiniPlayer 随之隐藏），不触发持久化。 */
  private resetToIdle(): void {
    this.queue = []; this.currentIndex = -1;
    this.currentMs = 0; this.durationMs = 0; this.bufferedPercent = 0;
    this.state = 'idle'; this.isPlaying = false;
    this.lyrics = []; this.activeLyricIndex = -1; this.currentLyric = '';
    this.notify();
  }

  /** 应用启动时调用：按首页保存的内容模式恢复对应播放上下文（不自动播放）。 */
  async restoreState(): Promise<void> {
    try {
      const savedMode = await kvStore.get('playMode');
      if (savedMode === 'MUSIC' || savedMode === 'AUDIOBOOK') {
        this.contentMode = savedMode;
      }
    } catch (e) {
      Logger.w('PlayerStore', `read playMode failed: ${String(e)}`);
    }
    await this.loadSkipSettings();
    await this.loadPersistedState();
  }

  // ────────────────────────────────────────────────────────────
  // 同步播放（对齐 mobile PlayerContext 的 isSynced / broadcastSync / sync_event 处理）
  // ────────────────────────────────────────────────────────────

  /**
   * 防止「处理 sync_event 导致的本地状态变更」再次触发 broadcastSync 引发回环。
   * 用普通字段而非 ref，结构体本身即可变；调用方在 await 块前后手动 set/clear。
   */
  private isProcessingSync: boolean = false;

  /** 同步相关的 socket listener 是否已绑定（幂等）。 */
  private syncListenersBound: boolean = false;

  /**
   * 在自身状态变化（pause/play/seek/track_change/playlist）时向同步会话广播。
   * 仅在已加入会话且非由 sync_event 触发的本地操作时发送。
   */
  broadcastSync(type: 'play' | 'pause' | 'seek' | 'track_change' | 'playlist' | 'leave',
                data?: Object): void {
    const sv = syncStore.view();
    if (!sv.isSynced || !sv.sessionId) return;
    if (this.isProcessingSync) return;
    const payload: SyncCommandPayload = {
      sessionId: sv.sessionId,
      type,
      data,
    };
    socketService.emit('sync_command', payload);
  }

  /** 由调用方（一般是 Index.ets 启动后）触发：注册 sync_event / request_initial_state 监听。 */
  bindSyncSocketListeners(): void {
    if (this.syncListenersBound) return;
    this.syncListenersBound = true;
    socketService.on('sync_event', (payload: Object | null | undefined): void => {
      if (!payload) return;
      this.handleSyncEvent(payload as SyncEventPayload);
    });
    socketService.on('request_initial_state', (payload: Object | null | undefined): void => {
      if (!payload) return;
      this.handleRequestInitialState(payload as RequestInitialStatePayload);
    });
    // 监听 SyncStore 的 lastAcceptedInvite，自动应用对方的播放上下文
    // 同时根据 isSynced 翻转触发发起方自动 resume
    syncStore.subscribe((): void => {
      this.maybeApplyAcceptedInvite();
      this.maybeAutoResumeOnSessionStart();
    });
    Logger.i('PlayerStore', 'sync listeners bound');
  }

  unbindSyncSocketListeners(): void {
    if (!this.syncListenersBound) return;
    this.syncListenersBound = false;
    socketService.off('sync_event');
    socketService.off('request_initial_state');
  }

  /**
   * 当 SyncStore 标记自己已加入会话（isSynced=true）且本端是「发起方」（没有
   * lastAcceptedInvite）时，自动恢复播放，让被邀请方加入后能跟上节奏。
   * 对齐 mobile 的 prevIsSyncedRef useEffect。
   */
  private prevIsSynced: boolean = false;
  maybeAutoResumeOnSessionStart(): void {
    const sv = syncStore.view();
    if (sv.isSynced && !this.prevIsSynced && !sv.lastAcceptedInvite) {
      Logger.i('PlayerStore', '[Sync] Session active, initiator resuming playback');
      this.resume().catch((e: Error): void => {
        Logger.w('PlayerStore', `auto-resume failed: ${String(e)}`);
      });
    }
    this.prevIsSynced = sv.isSynced;
  }

  /**
   * 处理来自其他端的同步命令。isProcessingSync 在块执行期间为 true，
   * 防止由此触发的本端 broadcastSync 引发回环。
   */
  private async handleSyncEvent(payload: SyncEventPayload): Promise<void> {
    // 忽略自己发出的事件（理论上 socket 服务端不会回环，但保底）
    const localId = authStore.state_.user?.id ?? '';
    if (payload.fromUserId === localId) return;
    this.isProcessingSync = true;
    try {
      switch (payload.type) {
        case 'play':
          await this.resume();
          break;
        case 'pause':
          await this.pause();
          break;
        case 'seek':
          await this.audioSeekOnly(Number(payload.data));
          break;
        case 'track_change': {
          const raw = payload.data as Record<string, Object>;
          const incomingId = typeof raw['id'] === 'string' ? raw['id'] : '';
          if (incomingId && this.queue[this.currentIndex]?.id !== incomingId) {
            const incoming = buildTrackFromRaw(raw);
            await this.applyIncomingContentMode(incoming);
            this.queue = [incoming];
            this.currentIndex = 0;
            await this.loadCurrent();
          }
          break;
        }
        case 'playlist': {
          const list = payload.data as Record<string, Object>[];
          if (Array.isArray(list) && list.length > 0) {
            this.queue = list.map((r): Track => buildTrackFromRaw(r));
            if (this.currentIndex < 0 || this.currentIndex >= list.length) {
              this.currentIndex = 0;
            }
            await this.loadCurrent();
          }
          break;
        }
        case 'leave':
          Logger.i('PlayerStore', 'remote participant left sync session');
          break;
        default:
          break;
      }
    } catch (e) {
      Logger.w('PlayerStore', `handleSyncEvent failed: ${String(e)}`);
    } finally {
      // 短暂防回环窗口：避免 pause/play 后立即 broadcast 同一事件
      setTimeout((): void => {
        this.isProcessingSync = false;
      }, 100);
    }
  }

  /**
   * 仅 seek，不广播（用于 sync_event 入站，避免回环）。
   * 与公开 seek() 的差异：seek() 会调 broadcastSync('seek', ms)，这里不会。
   */
  private async audioSeekOnly(ms: number): Promise<void> {
    await audioBackend.seek(ms);
    this.currentMs = ms;
    this.notify();
  }

  /**
   * 收到 request_initial_state 时，把自己当前曲目 + 播放/暂停状态推给请求方。
   * 对齐 mobile 的 handleRequestInitialState：先发 track_change 再发 play/pause。
   */
  private handleRequestInitialState(payload: RequestInitialStatePayload): void {
    const cur = this.queue[this.currentIndex];
    if (!cur) return;
    const tcPayload: SyncCommandPayload = {
      sessionId: payload.sessionId,
      type: 'track_change',
      data: cur,
      targetSocketId: payload.fromSocketId,
    };
    socketService.emit('sync_command', tcPayload);
    setTimeout((): void => {
      const ppPayload: SyncCommandPayload = {
        sessionId: payload.sessionId,
        type: this.isPlaying ? 'play' : 'pause',
        data: this.currentMs,
        targetSocketId: payload.fromSocketId,
      };
      socketService.emit('sync_command', ppPayload);
    }, 200);
  }

  /**
   * SyncStore.lastAcceptedInvite 变化时自动应用对方上下文（setQueue → setTrack → seekTo）。
   * 只在「刚 accept、本地还未载入该曲」时执行，避免重复触发。
   */
  private appliedInviteSessionId: string = '';
  private maybeApplyAcceptedInvite(): void {
    const sv = syncStore.view();
    const inv = sv.lastAcceptedInvite;
    if (!inv || inv.sessionId === this.appliedInviteSessionId) return;
    this.appliedInviteSessionId = inv.sessionId;
    this.isProcessingSync = true;
    const apply = async (): Promise<void> => {
      try {
        // 从 SyncInvite 的 SyncTrack（=object）读取 id/title/url 等字段，避免 ArkTS 不允许 object → Track 的 downcast
        const incomingRaw: Record<string, Object> | null =
          inv.currentTrack ? (inv.currentTrack as Record<string, Object>) : null;
        let activeTrack: Track | null = null;
        if (inv.playlist && inv.playlist.length > 0) {
          const remoteRaw: Record<string, Object>[] = inv.playlist as Record<string, Object>[];
          this.queue = remoteRaw.map((raw): Track => buildTrackFromRaw(raw));
          const idx = incomingRaw
            ? this.queue.findIndex((t): boolean => t.id === String(incomingRaw['id'] ?? ''))
            : 0;
          this.currentIndex = idx >= 0 ? idx : 0;
          activeTrack = this.queue[this.currentIndex] ?? null;
        } else if (incomingRaw) {
          activeTrack = buildTrackFromRaw(incomingRaw);
          this.queue = [activeTrack];
          this.currentIndex = 0;
        }
        if (activeTrack) {
          await this.applyIncomingContentMode(activeTrack);
          await this.loadCurrent(typeof inv.progress === 'number' ? inv.progress : 0);
        }
      } catch (e) {
        Logger.w('PlayerStore', `applyInviteContext failed: ${String(e)}`);
      } finally {
        setTimeout((): void => {
          this.isProcessingSync = false;
        }, 1000);
      }
    };
    apply().catch((e: Error): void => {
      Logger.w('PlayerStore', `applyInviteContext rejected: ${String(e)}`);
    });
  }

  /**
   * 由 UI（PlayerPage 「断开」按钮）调用：发送 player_left 并清空 SyncStore 状态。
   * 注意：这里不主动 stop 当前播放，让用户继续听自己的本地队列。
   */
  leaveSyncSession(): void {
    syncStore.leaveSession();
  }

  /**
   * mini 态闲时预热播放页视觉（主题色 + 全屏大封面）。
   *
   * PlayerPage 是独立 @Entry 页，router.pushUrl 时才首次挂载：此前只有它的
   * refreshCoverColor() 会调用 fetchDominantColor，内存缓存必为空 → 首帧 coverColor=null
   * 退中性黑渐变，异步取色回来才跳成主题色；大封面（600 档 / 背景 300 档）也要重新下载。
   *
   * 这里挂在 notify() 上按封面去重，覆盖起播、切歌、冷启动恢复（loadPersistedState
   * 也会 notify）、车机 embedded 等全部入口，mini 隐藏时同样生效：
   *  ① 主题色立即起步 —— 它决定「闪不闪」，不能等闲时延迟；
   *  ② 先只查磁盘补内存索引（冷启动零网络就能复用上次落盘的封面）；
   *  ③ 大图下载延迟 3s，对齐 triggerCacheWhilePlaying / triggerPreloadAround 的
   *     「让当前曲目优先完成初始缓冲」原则，不与音频流抢带宽。
   * 落盘结果由 utils/coverCache.ets 的同步索引交给 CoverImage / PlayerPage 背景图读取。
   */
  private primePlayerVisuals(): void {
    const cur: Track | undefined = this.queue[this.currentIndex];
    const cover: string = cur?.coverUrl ?? '';
    if (cover.length === 0 || cover === this.primedCoverKey) return;
    this.primedCoverKey = cover;

    fetchDominantColor(cover)
      .then((c: Rgb | null): void => {
        // 冷启动早期源配置可能还没水合，取色会失败。别把 null 留在缓存里，
        // 否则 PlayerPage 首帧会一直读到「已解析但无色」，反而彻底没有主题色；
        // 清掉后播放页挂载时会重新解析一次（那时配置已就绪）。
        if (c === null) invalidateDominantColor(cover);
      })
      .catch(() => undefined);

    // 与 CoverImage(imgWidth:200 → bucketWidth(400)=600) 和 PlayerPage 背景图(300) 保持一致
    const bigUrl: string = getImageUrl(cover, 600);
    const bgUrl: string = getImageUrl(cover, 300);
    hydrateCachedCoverUri(bigUrl).catch(() => undefined);
    hydrateCachedCoverUri(bgUrl).catch(() => undefined);
    setTimeout((): void => {
      prefetchCoverToDisk(bigUrl).catch(() => undefined);
      prefetchCoverToDisk(bgUrl).catch(() => undefined);
    }, 3000);
  }

  private notify(): void {
    // 曲目确定后尽早备好播放页视觉（内部按 cover 去重，高频 tick 只有一次字符串比较）
    this.primePlayerVisuals();
    for (const l of this.listeners) l();
    // 状态变化时主动推卡片（不依赖 widgetBridge.install 的订阅时机，
    // 对齐 iOS 的 commit() 三连：写 Preferences → 批量 updateForm）
    // 注意：loadPersistedState 恢复状态时也会调 notify()，但此时 isPlaying=false，
    // 推空状态会覆盖 restoreNowPlayingFromPersistedState 恢复的卡片数据。
    // 所以只在「真正播放状态变化」时才推（isPlaying 或 queue 有值）。
    if (this.isPlaying || this.queue.length > 0) {
      // 走 WidgetBridge.scheduleSyncNowPlaying 的 300ms 节流，避免进度 tick（~50ms 一次）
      // 高频 notify() 把 formProvider.updateForm 打爆（系统 hilog: isReportOverSize,checkFail）。
      this.schedulePushToWidget();
    }
  }

  private schedulePushToWidget(): void {
    // 动态 import 避免循环依赖（PlayerStore → WidgetBridge → PlayerStore）
    import('../services/WidgetBridge').then((mod): void => {
      mod.widgetBridge.scheduleSyncNowPlaying();
    }).catch((e: Error): void => {
      Logger.w('PlayerStore', `schedulePushToWidget import: ${e.message}`);
    });
  }
}

export const playerStore: PlayerStore = new PlayerStore();
