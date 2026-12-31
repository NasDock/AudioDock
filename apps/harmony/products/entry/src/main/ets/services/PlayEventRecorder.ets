import { Logger } from 'audiodock_common';
import { kvStore } from 'features_storage';
import { httpClient, isFnosSource, isZspaceSource, playEventApi } from 'features_network';
import type { PlayEventPayload } from 'features_network';
import { authStore } from '../context/AuthStore';
import { syncStore } from '../context/SyncStore';
import { getDevicePlatform } from '../utils/device';

/**
 * 鸿蒙端播放事件记录器 + 本地持久化上报队列。
 *
 * ⚠️ ArkTS 不能直接复用 `packages/services/src/playEventRecorder.ts`，
 * 这里按**完全相同的规则**单独实现一份，改动时两边必须同步：
 * - 一个「播放段」= 起播/续播 → 切歌/暂停/播完/退出
 * - playedMs 用墙钟增量累计（播放中才计），position 只用于起止位置与播完判定
 * - 暂停 ≤30s 内恢复算同一遍，超过算新的一遍
 * - 队列 + 草稿都落 kvStore，进程被杀 / 没网后补发
 * - 发送失败必须重试（指数退避），不能静默丢弃
 *
 * 2026 年 1-10 月单曲历史全丢的根因就是「失败不重试 + 只看 HTTP 200」，
 * 这里 httpClient 已校验 body.code，失败会抛错 → 进重试。
 */

const TAG = 'PlayEvent';

const QUEUE_KEY = 'audiodock_play_event_queue';
const DRAFT_KEY = 'audiodock_play_event_draft';
/** 队列上限，超出丢最旧并计数（宁可丢最旧也不能撑爆本地存储） */
const MAX_QUEUE = 500;
/** 单批上限，与服务端 PLAY_EVENT_BATCH_LIMIT 对齐 */
const MAX_BATCH = 200;
/** 暂停 ≤30s 内继续算同一遍，超过算新的一遍 */
const RESUME_CONTINUE_MS = 30 * 1000;
/** 单次 tick 最多计入 60s，防止进程挂起后一次性补记 */
const MAX_TICK_MS = 60 * 1000;
/** 草稿落盘间隔 */
const DRAFT_SAVE_INTERVAL_MS = 10 * 1000;
/** 入队后延迟一点再发，合并同一时刻的多条 */
const FLUSH_DEBOUNCE_MS = 1000;
const MAX_BACKOFF_MS = 60 * 1000;
const COMPLETION_RATIO = 0.95;
/** 只上报真正播放过的段（秒切 / 误触不产生噪音） */
const MIN_PLAYED_MS = 1000;

/** 记录进事件的曲目快照（hm 的 Track 没有 albumId / artistId，服务端会存 null） */
export interface PlayEventTrackSnapshot {
  id: string;
  name: string;
  artist?: string;
  album?: string;
  type?: string;
  duration?: number;
  cover?: string;
}

export type PlayEventEndReason =
  'track_change' | 'pause' | 'complete' | 'background' | 'exit' | 'recover';

interface PlayEventContext {
  deviceId: number | null;
  deviceName: string;
  platform: string;
  clientType: string;
  source: string;
  isSyncMode: boolean;
}

interface ActiveSegment {
  eventUuid: string;
  track: PlayEventTrackSnapshot;
  context: PlayEventContext;
  startedAt: number;
  lastTickAt: number;
  playedMs: number;
  progressStart: number;
  progressEnd: number;
  /** 最近一次暂停的时间戳；null 表示正在播放 */
  pausedAt: number | null;
  lastDraftAt: number;
}

interface DraftSegment {
  eventUuid: string;
  track: PlayEventTrackSnapshot;
  context: PlayEventContext;
  startedAt: number;
  lastTickAt: number;
  playedMs: number;
  progressStart: number;
  progressEnd: number;
}

export interface PlayEventLocalStats {
  enqueued: number;
  sent: number;
  dropped: number;
  failed: number;
  queueSize: number;
}

let uuidCounter: number = 0;

function createEventUuid(): string {
  uuidCounter += 1;
  const rand: string = Math.random().toString(36).substring(2, 10);
  return `pe_${Date.now().toString(36)}_${uuidCounter.toString(36)}_${rand}`;
}

function copyTrack(t: PlayEventTrackSnapshot): PlayEventTrackSnapshot {
  const copy: PlayEventTrackSnapshot = {
    id: t.id,
    name: t.name,
    artist: t.artist,
    album: t.album,
    type: t.type,
    duration: t.duration,
    cover: t.cover,
  };
  return copy;
}

function copyContext(c: PlayEventContext): PlayEventContext {
  const copy: PlayEventContext = {
    deviceId: c.deviceId,
    deviceName: c.deviceName,
    platform: c.platform,
    clientType: c.clientType,
    source: c.source,
    isSyncMode: c.isSyncMode,
  };
  return copy;
}

function secToInt(sec: number): number {
  if (!Number.isFinite(sec) || sec < 0) return 0;
  return Math.floor(sec);
}

export class PlayEventRecorder {
  private queue: PlayEventPayload[] = [];
  private segment: ActiveSegment | null = null;
  private ready: boolean = false;
  private initPromise: Promise<void> | null = null;
  private flushing: boolean = false;
  private flushTimer: number = -1;
  private backoffMs: number = 0;
  private deviceId: number | null = null;
  private deviceName: string = 'HarmonyOS Device';
  private statsEnqueued: number = 0;
  private statsSent: number = 0;
  private statsDropped: number = 0;
  private statsFailed: number = 0;

  /** 初始化：读设备信息、恢复上次未发完的队列与草稿。幂等。 */
  init(): Promise<void> {
    if (this.initPromise === null) {
      this.initPromise = this.doInit();
    }
    return this.initPromise;
  }

  private async doInit(): Promise<void> {
    await this.refreshDevice();

    try {
      const raw: string | null = await kvStore.get(QUEUE_KEY);
      if (raw !== null && raw.length > 0) {
        const parsed = JSON.parse(raw) as PlayEventPayload[] | null;
        if (parsed !== null && Array.isArray(parsed)) {
          const valid: PlayEventPayload[] = [];
          for (let i = 0; i < parsed.length; i++) {
            const item: PlayEventPayload = parsed[i];
            if (item !== null && item !== undefined && typeof item.eventUuid === 'string' && item.eventUuid.length > 0) {
              valid.push(item);
            }
          }
          this.queue = valid;
        }
      }
    } catch (e) {
      Logger.w(TAG, `restore queue failed: ${String(e)}`);
      this.queue = [];
    }

    try {
      const draftRaw: string | null = await kvStore.get(DRAFT_KEY);
      if (draftRaw !== null && draftRaw.length > 0) {
        const draft = JSON.parse(draftRaw) as DraftSegment | null;
        if (draft !== null && draft !== undefined && typeof draft.eventUuid === 'string' && draft.eventUuid.length > 0) {
          this.enqueueFromDraft(draft);
        }
      }
    } catch (e) {
      // 草稿损坏直接丢弃，不影响后续
      Logger.w(TAG, `restore draft failed: ${String(e)}`);
    }

    try {
      await kvStore.set(DRAFT_KEY, '');
    } catch (e) {
      // ignore
    }

    this.ready = true;
    this.scheduleFlush(0);
  }

  /** 读服务端设备 ID（登录时落盘在 `device_${serverAddress}`）。拿不到就保持 null。 */
  private async refreshDevice(): Promise<void> {
    try {
      const url: string = httpClient.getBaseURL();
      const raw: string | null = await kvStore.get(`device_${url}`);
      if (raw !== null && raw.length > 0) {
        const num: number = Number(raw);
        this.deviceId = Number.isFinite(num) ? Math.trunc(num) : null;
      } else {
        this.deviceId = null;
      }
    } catch (e) {
      this.deviceId = null;
    }
    const name: string = authStore.state_.deviceName;
    this.deviceName = name !== undefined && name !== null && name.length > 0 ? name : 'HarmonyOS Device';
  }

  private canRecord(): boolean {
    const state = authStore.state_;
    if (state.token === null || state.token.length === 0) return false;
    if (isFnosSource() || isZspaceSource()) return false;
    return state.sourceType === 'audiodock';
  }

  private buildContext(): PlayEventContext {
    const ctx: PlayEventContext = {
      deviceId: this.deviceId,
      deviceName: this.deviceName,
      platform: getDevicePlatform(),
      clientType: 'harmony',
      source: 'audiodock',
      isSyncMode: syncStore.view().isSynced,
    };
    return ctx;
  }

  // ---------------------------------------------------------------- 播放段

  /** 起播 / 切歌。同一首且段未结束则续上，否则结束旧段开新段。 */
  start(track: PlayEventTrackSnapshot, positionSec: number = 0): void {
    if (!track) return;
    if (!this.canRecord()) {
      this.end('exit', positionSec);
      return;
    }

    const current: ActiveSegment | null = this.segment;
    if (current !== null && current.track.id === track.id) {
      this.resume(positionSec);
      return;
    }
    if (current !== null) {
      this.end('track_change', positionSec);
    }

    const now: number = Date.now();
    const segment: ActiveSegment = {
      eventUuid: createEventUuid(),
      track: copyTrack(track),
      context: this.buildContext(),
      startedAt: now,
      lastTickAt: now,
      playedMs: 0,
      progressStart: secToInt(positionSec),
      progressEnd: secToInt(positionSec),
      pausedAt: null,
      lastDraftAt: now,
    };
    this.segment = segment;
    // 设备信息可能在登录后才落盘，异步刷新一次（不阻塞播放）
    this.refreshDevice().catch((): void => undefined);
  }

  /** 播放中定时调用（onTimeUpdate 驱动）。isPlaying=false 时只更新位置，不计时长。 */
  tick(positionSec: number, isPlaying: boolean): void {
    const segment: ActiveSegment | null = this.segment;
    if (segment === null) return;

    const now: number = Date.now();
    const wallMs: number = now - segment.lastTickAt;
    segment.lastTickAt = now;
    segment.progressEnd = secToInt(positionSec);

    if (isPlaying && wallMs > 0 && wallMs <= MAX_TICK_MS) {
      segment.playedMs += wallMs;
    }

    if (now - segment.lastDraftAt >= DRAFT_SAVE_INTERVAL_MS) {
      segment.lastDraftAt = now;
      this.saveDraft().catch((): void => undefined);
    }
  }

  /** 暂停。不立即结算：30s 内恢复算同一遍，超过算新的一遍。 */
  pause(positionSec?: number): void {
    const segment: ActiveSegment | null = this.segment;
    if (segment === null) return;
    if (positionSec !== undefined) {
      segment.progressEnd = secToInt(positionSec);
    }
    if (segment.pausedAt === null) {
      segment.pausedAt = Date.now();
      segment.lastTickAt = Date.now();
      this.saveDraft().catch((): void => undefined);
    }
  }

  /** 恢复播放 */
  resume(positionSec?: number): void {
    const segment: ActiveSegment | null = this.segment;
    if (segment === null) return;
    const now: number = Date.now();
    if (positionSec !== undefined) {
      segment.progressEnd = secToInt(positionSec);
    }

    if (segment.pausedAt !== null) {
      const pausedMs: number = now - segment.pausedAt;
      segment.pausedAt = null;
      if (pausedMs > RESUME_CONTINUE_MS) {
        // 暂停太久：结算旧段，另起一段（算新的一遍）
        const track: PlayEventTrackSnapshot = copyTrack(segment.track);
        const endPos: number = segment.progressEnd;
        this.end('pause', endPos);
        this.start(track, positionSec !== undefined ? positionSec : endPos);
        return;
      }
    }
    // 暂停期间不计入时长
    segment.lastTickAt = now;
  }

  /** 结束当前段并入队（切歌 / 播完 / 退出） */
  end(reason: PlayEventEndReason, positionSec?: number): void {
    const segment: ActiveSegment | null = this.segment;
    if (segment === null) return;
    this.segment = null;

    const now: number = Date.now();
    if (positionSec !== undefined) {
      segment.progressEnd = secToInt(positionSec);
    }

    // 补上最后一次 tick 到结束之间的时长（仅当正在播放）
    if (segment.pausedAt === null) {
      const tail: number = now - segment.lastTickAt;
      if (tail > 0 && tail <= MAX_TICK_MS) {
        segment.playedMs += tail;
      }
    }

    const duration: number = segment.track.duration !== undefined ? Number(segment.track.duration) : 0;
    const hasDuration: boolean = Number.isFinite(duration) && duration > 0;
    const completed: boolean = hasDuration
      ? segment.progressEnd >= duration * COMPLETION_RATIO
      : reason === 'complete';

    const payload: PlayEventPayload = {
      eventUuid: segment.eventUuid,
      trackId: segment.track.id,
      trackName: segment.track.name,
      artistName: segment.track.artist !== undefined ? segment.track.artist : '',
      albumName: segment.track.album !== undefined ? segment.track.album : '',
      trackType: segment.track.type !== undefined ? segment.track.type : 'MUSIC',
      duration: hasDuration ? Math.trunc(duration) : 0,
      cover: segment.track.cover !== undefined ? segment.track.cover : '',
      playedMs: Math.max(0, Math.round(segment.playedMs)),
      startedAt: new Date(segment.startedAt).toISOString(),
      endedAt: new Date(now).toISOString(),
      progressStart: segment.progressStart,
      progressEnd: segment.progressEnd,
      completed: completed,
      deviceName: segment.context.deviceName,
      platform: segment.context.platform,
      clientType: segment.context.clientType,
      source: segment.context.source,
      isSyncMode: segment.context.isSyncMode,
    };
    if (segment.context.deviceId !== null) {
      payload.deviceId = segment.context.deviceId;
    }

    if (payload.playedMs >= MIN_PLAYED_MS) {
      this.enqueue(payload);
    }

    this.clearDraft().catch((): void => undefined);
  }

  hasActiveSegment(): boolean {
    return this.segment !== null;
  }

  getLocalStats(): PlayEventLocalStats {
    const stats: PlayEventLocalStats = {
      enqueued: this.statsEnqueued,
      sent: this.statsSent,
      dropped: this.statsDropped,
      failed: this.statsFailed,
      queueSize: this.queue.length,
    };
    return stats;
  }

  // ---------------------------------------------------------------- 队列

  private enqueue(payload: PlayEventPayload): void {
    this.queue.push(payload);
    this.statsEnqueued += 1;

    while (this.queue.length > MAX_QUEUE) {
      this.queue.shift();
      this.statsDropped += 1;
    }

    this.persistQueue().catch((): void => undefined);
    this.scheduleFlush(FLUSH_DEBOUNCE_MS);
  }

  private enqueueFromDraft(draft: DraftSegment): void {
    const endedAt: number = draft.lastTickAt > 0 ? draft.lastTickAt : Date.now();
    const payload: PlayEventPayload = {
      eventUuid: draft.eventUuid,
      trackId: draft.track.id,
      trackName: draft.track.name,
      artistName: draft.track.artist !== undefined ? draft.track.artist : '',
      albumName: draft.track.album !== undefined ? draft.track.album : '',
      trackType: draft.track.type !== undefined ? draft.track.type : 'MUSIC',
      duration: draft.track.duration !== undefined ? Math.trunc(Number(draft.track.duration)) : 0,
      cover: draft.track.cover !== undefined ? draft.track.cover : '',
      playedMs: Math.max(0, Math.round(draft.playedMs)),
      startedAt: new Date(draft.startedAt > 0 ? draft.startedAt : endedAt).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
      progressStart: draft.progressStart,
      progressEnd: draft.progressEnd,
      completed: false,
      deviceName: draft.context.deviceName,
      platform: draft.context.platform,
      clientType: draft.context.clientType,
      source: draft.context.source,
      isSyncMode: draft.context.isSyncMode,
    };
    if (draft.context.deviceId !== null) {
      payload.deviceId = draft.context.deviceId;
    }
    if (payload.playedMs >= MIN_PLAYED_MS) {
      this.enqueue(payload);
    }
  }

  private async persistQueue(): Promise<void> {
    try {
      await kvStore.set(QUEUE_KEY, JSON.stringify(this.queue));
    } catch (e) {
      // 存不下就只保留内存队列，不影响播放
      Logger.w(TAG, `persist queue failed: ${String(e)}`);
    }
  }

  private async saveDraft(): Promise<void> {
    const segment: ActiveSegment | null = this.segment;
    if (segment === null) return;
    const draft: DraftSegment = {
      eventUuid: segment.eventUuid,
      track: copyTrack(segment.track),
      context: copyContext(segment.context),
      startedAt: segment.startedAt,
      lastTickAt: segment.lastTickAt,
      playedMs: segment.playedMs,
      progressStart: segment.progressStart,
      progressEnd: segment.progressEnd,
    };
    try {
      await kvStore.set(DRAFT_KEY, JSON.stringify(draft));
    } catch (e) {
      // ignore
    }
  }

  private async clearDraft(): Promise<void> {
    try {
      await kvStore.set(DRAFT_KEY, '');
    } catch (e) {
      // ignore
    }
  }

  private scheduleFlush(delayMs: number): void {
    if (this.flushTimer !== -1) return;
    this.flushTimer = setTimeout((): void => {
      this.flushTimer = -1;
      this.flush().catch((): void => undefined);
    }, Math.max(0, delayMs));
  }

  /** 立即尝试发送队列（网络恢复 / 回前台时手动调用） */
  async flush(): Promise<void> {
    if (!this.ready || this.flushing) return;
    if (this.queue.length === 0) return;
    // 外部源下 playEventApi 会静默成功，直接发等于丢数据 —— 留在队列里等切回原生源
    if (isFnosSource() || isZspaceSource()) return;

    this.flushing = true;
    try {
      while (this.queue.length > 0) {
        const batch: PlayEventPayload[] = this.queue.slice(0, MAX_BATCH);
        // httpClient 已校验 body.code !== 200 会抛错 → 这里 catch 后走退避重试
        await playEventApi.report(batch);

        const sent: Set<string> = new Set<string>();
        for (let i = 0; i < batch.length; i++) {
          sent.add(batch[i].eventUuid);
        }
        const rest: PlayEventPayload[] = [];
        for (let i = 0; i < this.queue.length; i++) {
          if (!sent.has(this.queue[i].eventUuid)) {
            rest.push(this.queue[i]);
          }
        }
        this.queue = rest;
        this.statsSent += batch.length;
        await this.persistQueue();
        this.backoffMs = 0;
      }
    } catch (e) {
      this.statsFailed += 1;
      this.backoffMs = this.backoffMs === 0 ? 2000 : Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
      Logger.w(TAG, `flush failed, retry in ${this.backoffMs}ms: ${String(e)}`);
      this.scheduleFlush(this.backoffMs);
    } finally {
      this.flushing = false;
    }
  }
}

/** 全局单例 */
export const playEventRecorder: PlayEventRecorder = new PlayEventRecorder();
