import {
  PlayEventBatchResult,
  PlayEventPayload,
  reportPlayEvents,
} from "./playEvent";
import type { ISuccessResponse } from "./models";

/**
 * 播放段记录器 + 本地持久化上报队列。
 *
 * 解决的问题（2026 年 1-10 月历史全丢的根因）：
 * 1. 端上上报失败**不重试** → 这里做本地队列 + 指数退避重试；
 * 2. 只看 HTTP 200 不看 body.code → 这里强制校验 `code === 200`；
 * 3. deviceId 缺失导致整条写入失败 → 这里 deviceId 拿不到就传 null；
 * 4. 进程被杀丢最后一段 → 这里定期落盘草稿，重启后补记。
 *
 * 一个「播放段」= 起播/续播 → 切歌/暂停/播完/退出。
 * `playedMs` 用**墙钟增量**累计（播放中才计），position 只用于起止位置和播完判定，
 * 这样 seek / 循环 / 倍速都不会污染时长口径。
 *
 * ⚠️ ArkTS（harmony）不能直接复用本文件，需按同样规则单独实现一份。
 */

/** 端上持久化适配（AsyncStorage / localStorage / Taro storage 都能包一层） */
export interface PlayEventStorage {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
}

/** 记录进事件的曲目快照 */
export interface PlayEventTrackSnapshot {
  id?: number | string | null;
  name?: string | null;
  artist?: string | null;
  album?: string | null;
  albumId?: number | string | null;
  artistId?: number | string | null;
  type?: string | null;
  duration?: number | null;
  cover?: string | null;
}

export interface PlayEventContext {
  deviceId?: number | string | null;
  deviceName?: string | null;
  platform?: string | null;
  /** mobile / desktop / mini / harmony */
  clientType: string;
  source?: string;
  isSyncMode?: boolean;
}

export type PlayEventEndReason =
  | "track_change"
  | "pause"
  | "complete"
  | "background"
  | "exit"
  | "recover";

export interface PlayEventRecorderOptions {
  storage?: PlayEventStorage;
  /** 自定义发送函数，默认走 reportPlayEvents；返回体必须带 code */
  send?: (
    events: PlayEventPayload[],
  ) => Promise<ISuccessResponse<PlayEventBatchResult> | any>;
  context?: PlayEventContext;
}

export interface PlayEventLocalStats {
  enqueued: number;
  sent: number;
  dropped: number;
  failed: number;
  queueSize: number;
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

const QUEUE_KEY = "audiodock_play_event_queue";
const DRAFT_KEY = "audiodock_play_event_draft";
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

let uuidCounter = 0;

function createEventUuid(): string {
  uuidCounter += 1;
  const rand = Math.random().toString(36).slice(2, 10);
  return `pe_${Date.now().toString(36)}_${uuidCounter.toString(36)}_${rand}`;
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

class MemoryStorage implements PlayEventStorage {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

export class PlayEventRecorder {
  private storage: PlayEventStorage = new MemoryStorage();
  private send: (
    events: PlayEventPayload[],
  ) => Promise<ISuccessResponse<PlayEventBatchResult> | any> = reportPlayEvents;
  private context: PlayEventContext = { clientType: "unknown" };

  private queue: PlayEventPayload[] = [];
  private segment: ActiveSegment | null = null;
  private ready = false;
  private initPromise: Promise<void> | null = null;
  private flushing = false;
  private flushTimer: any = null;
  private backoffMs = 0;
  private stats = { enqueued: 0, sent: 0, dropped: 0, failed: 0 };

  /** 初始化：注入存储/发送函数，并恢复上次未发完的队列与草稿 */
  configure(options: PlayEventRecorderOptions): Promise<void> {
    if (options.storage) this.storage = options.storage;
    if (options.send) this.send = options.send;
    if (options.context) this.context = { ...this.context, ...options.context };
    if (!this.initPromise) {
      this.initPromise = this.init();
    }
    return this.initPromise;
  }

  /** 更新上下文（设备信息可能在登录后才拿到） */
  setContext(context: Partial<PlayEventContext>) {
    this.context = { ...this.context, ...context };
    if (this.segment) {
      this.segment.context = { ...this.segment.context, ...context };
    }
  }

  private async init() {
    try {
      const raw = await this.storage.getItem(QUEUE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.queue = parsed.filter(
            (item) => item && typeof item.eventUuid === "string",
          );
        }
      }
    } catch {
      this.queue = [];
    }

    try {
      const draftRaw = await this.storage.getItem(DRAFT_KEY);
      if (draftRaw) {
        const draft = JSON.parse(draftRaw) as DraftSegment;
        if (draft && typeof draft.eventUuid === "string") {
          // 进程被杀时没来得及结束的那一段，按最后一次 tick 时间补记
          this.enqueueFromDraft(draft);
        }
      }
    } catch {
      // 草稿损坏直接丢弃，不影响后续
    }

    try {
      await this.storage.setItem(DRAFT_KEY, "");
    } catch {
      // ignore
    }

    this.ready = true;
    this.scheduleFlush(0);
  }

  // ---------------------------------------------------------------- 播放段

  /** 起播 / 切歌。同一首且段未结束则续上，否则结束旧段开新段。 */
  start(track: PlayEventTrackSnapshot, positionSec = 0) {
    if (!track) return;
    const trackId = toNumberOrNull(track.id);
    const current = this.segment;
    if (
      current &&
      trackId !== null &&
      toNumberOrNull(current.track.id) === trackId
    ) {
      // 同一首：继续当前段
      this.resume(positionSec);
      return;
    }
    if (current) {
      this.end("track_change", positionSec);
    }

    const now = Date.now();
    this.segment = {
      eventUuid: createEventUuid(),
      track: { ...track },
      context: { ...this.context },
      startedAt: now,
      lastTickAt: now,
      playedMs: 0,
      progressStart: Math.max(0, Math.floor(positionSec || 0)),
      progressEnd: Math.max(0, Math.floor(positionSec || 0)),
      pausedAt: null,
      lastDraftAt: now,
    };
  }

  /** 播放中定时调用（建议 5-30s 一次）。isPlaying=false 时只更新位置，不计时长。 */
  tick(positionSec: number, isPlaying: boolean) {
    const segment = this.segment;
    if (!segment) return;

    const now = Date.now();
    const wallMs = now - segment.lastTickAt;
    segment.lastTickAt = now;
    segment.progressEnd = Math.max(0, Math.floor(positionSec || 0));

    if (isPlaying && wallMs > 0 && wallMs <= MAX_TICK_MS) {
      segment.playedMs += wallMs;
    }

    if (now - segment.lastDraftAt >= DRAFT_SAVE_INTERVAL_MS) {
      segment.lastDraftAt = now;
      void this.saveDraft();
    }
  }

  /** 暂停。不立即结算：30s 内恢复算同一遍，超过算新的一遍。 */
  pause(positionSec?: number) {
    const segment = this.segment;
    if (!segment) return;
    if (typeof positionSec === "number") {
      segment.progressEnd = Math.max(0, Math.floor(positionSec));
    }
    if (segment.pausedAt === null) {
      segment.pausedAt = Date.now();
      segment.lastTickAt = Date.now();
      void this.saveDraft();
    }
  }

  /** 恢复播放 */
  resume(positionSec?: number) {
    const segment = this.segment;
    if (!segment) return;
    const now = Date.now();
    if (typeof positionSec === "number") {
      segment.progressEnd = Math.max(0, Math.floor(positionSec));
    }

    if (segment.pausedAt !== null) {
      const pausedMs = now - segment.pausedAt;
      segment.pausedAt = null;
      if (pausedMs > RESUME_CONTINUE_MS) {
        // 暂停太久：结算旧段，另起一段（算新的一遍）
        this.end("pause", segment.progressEnd);
        this.start(segment.track, positionSec ?? segment.progressEnd);
        return;
      }
    }
    // 暂停期间不计入时长
    segment.lastTickAt = now;
  }

  /** 结束当前段并入队（切歌 / 播完 / 退后台 / 退出） */
  end(reason: PlayEventEndReason, positionSec?: number) {
    const segment = this.segment;
    if (!segment) return;
    this.segment = null;

    const now = Date.now();
    if (typeof positionSec === "number") {
      segment.progressEnd = Math.max(0, Math.floor(positionSec));
    }

    // 补上最后一次 tick 到结束之间的时长（仅当正在播放）
    if (segment.pausedAt === null) {
      const tail = now - segment.lastTickAt;
      if (tail > 0 && tail <= MAX_TICK_MS) {
        segment.playedMs += tail;
      }
    }

    const duration = toNumberOrNull(segment.track.duration);
    const completed =
      duration !== null && duration > 0
        ? segment.progressEnd >= duration * COMPLETION_RATIO
        : reason === "complete";

    const payload: PlayEventPayload = {
      eventUuid: segment.eventUuid,
      trackId: toNumberOrNull(segment.track.id),
      albumId: toNumberOrNull(segment.track.albumId),
      artistId: toNumberOrNull(segment.track.artistId),
      trackName: segment.track.name ?? "",
      artistName: segment.track.artist ?? null,
      albumName: segment.track.album ?? null,
      trackType: segment.track.type ?? "MUSIC",
      duration: duration !== null && duration > 0 ? duration : null,
      cover: segment.track.cover ?? null,
      playedMs: Math.max(0, Math.round(segment.playedMs)),
      startedAt: new Date(segment.startedAt).toISOString(),
      endedAt: new Date(now).toISOString(),
      progressStart: segment.progressStart,
      progressEnd: segment.progressEnd,
      completed,
      deviceId: toNumberOrNull(segment.context.deviceId),
      deviceName: segment.context.deviceName ?? null,
      platform: segment.context.platform ?? null,
      clientType: segment.context.clientType,
      source: segment.context.source ?? "audiodock",
      isSyncMode: segment.context.isSyncMode === true,
    };

    // 只上报真正播放过的段（切歌秒切 / 误触不产生噪音）
    if (payload.playedMs >= 1000) {
      this.enqueue(payload);
    }

    void this.clearDraft();
  }

  /** 当前是否有未结算的播放段 */
  hasActiveSegment() {
    return this.segment !== null;
  }

  getLocalStats(): PlayEventLocalStats {
    return { ...this.stats, queueSize: this.queue.length };
  }

  // ---------------------------------------------------------------- 队列

  private enqueue(payload: PlayEventPayload) {
    this.queue.push(payload);
    this.stats.enqueued += 1;

    while (this.queue.length > MAX_QUEUE) {
      this.queue.shift();
      this.stats.dropped += 1;
    }

    void this.persistQueue();
    this.scheduleFlush(FLUSH_DEBOUNCE_MS);
  }

  private enqueueFromDraft(draft: DraftSegment) {
    const endedAt = draft.lastTickAt || Date.now();
    const payload: PlayEventPayload = {
      eventUuid: draft.eventUuid,
      trackId: toNumberOrNull(draft.track?.id),
      albumId: toNumberOrNull(draft.track?.albumId),
      artistId: toNumberOrNull(draft.track?.artistId),
      trackName: draft.track?.name ?? "",
      artistName: draft.track?.artist ?? null,
      albumName: draft.track?.album ?? null,
      trackType: draft.track?.type ?? "MUSIC",
      duration: toNumberOrNull(draft.track?.duration),
      cover: draft.track?.cover ?? null,
      playedMs: Math.max(0, Math.round(draft.playedMs || 0)),
      startedAt: new Date(draft.startedAt || endedAt).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
      progressStart: draft.progressStart ?? 0,
      progressEnd: draft.progressEnd ?? 0,
      completed: false,
      deviceId: toNumberOrNull(draft.context?.deviceId),
      deviceName: draft.context?.deviceName ?? null,
      platform: draft.context?.platform ?? null,
      clientType: draft.context?.clientType ?? "unknown",
      source: draft.context?.source ?? "audiodock",
      isSyncMode: draft.context?.isSyncMode === true,
    };
    if (payload.playedMs >= 1000) {
      this.enqueue(payload);
    }
  }

  private async persistQueue() {
    try {
      await this.storage.setItem(QUEUE_KEY, JSON.stringify(this.queue));
    } catch {
      // 存不下就只保留内存队列，不影响播放
    }
  }

  private async saveDraft() {
    const segment = this.segment;
    if (!segment) return;
    const draft: DraftSegment = {
      eventUuid: segment.eventUuid,
      track: segment.track,
      context: segment.context,
      startedAt: segment.startedAt,
      lastTickAt: segment.lastTickAt,
      playedMs: segment.playedMs,
      progressStart: segment.progressStart,
      progressEnd: segment.progressEnd,
    };
    try {
      await this.storage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {
      // ignore
    }
  }

  private async clearDraft() {
    try {
      await this.storage.setItem(DRAFT_KEY, "");
    } catch {
      // ignore
    }
  }

  private scheduleFlush(delayMs: number) {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, Math.max(0, delayMs));
  }

  /** 立即尝试发送队列（网络恢复 / 回前台时手动调用） */
  async flush(): Promise<void> {
    if (!this.ready || this.flushing) return;
    if (this.queue.length === 0) return;

    this.flushing = true;
    try {
      while (this.queue.length > 0) {
        const batch = this.queue.slice(0, MAX_BATCH);
        const res = await this.send(batch);

        // ⚠️ 服务端异常会被包成 HTTP 200，必须校验 body.code
        if (!res || res.code !== 200) {
          throw new Error(
            `play-events batch failed: ${res?.code ?? "no response"} ${res?.message ?? ""}`,
          );
        }

        const sentUuids = new Set(batch.map((item) => item.eventUuid));
        this.queue = this.queue.filter((item) => !sentUuids.has(item.eventUuid));
        this.stats.sent += batch.length;
        await this.persistQueue();
        this.backoffMs = 0;
      }
    } catch {
      this.stats.failed += 1;
      this.backoffMs =
        this.backoffMs === 0
          ? 2000
          : Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
      this.scheduleFlush(this.backoffMs);
    } finally {
      this.flushing = false;
    }
  }
}

/** 全局单例：各端共用一个记录器即可 */
export const playEventRecorder = new PlayEventRecorder();
