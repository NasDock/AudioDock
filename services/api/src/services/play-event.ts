import { Injectable, Logger } from '@nestjs/common';
import { Prisma, PrismaClient, TrackType } from '@soundx/db';

/** 端上上报的原始事件（全部字段都可能是脏的，服务端必须自己兜底） */
export interface PlayEventInput {
  eventUuid?: unknown;
  trackId?: unknown;
  albumId?: unknown;
  artistId?: unknown;
  trackName?: unknown;
  artistName?: unknown;
  albumName?: unknown;
  trackType?: unknown;
  duration?: unknown;
  cover?: unknown;
  playedMs?: unknown;
  startedAt?: unknown;
  endedAt?: unknown;
  progressStart?: unknown;
  progressEnd?: unknown;
  completed?: unknown;
  deviceId?: unknown;
  deviceName?: unknown;
  platform?: unknown;
  clientType?: unknown;
  source?: unknown;
  isSyncMode?: unknown;
}

export interface PlayEventBatchResult {
  /** 本次真正新增的行数 */
  accepted: number;
  /** 幂等命中（之前已落库）被跳过的行数 */
  duplicated: number;
  /** 单条事件不合法被丢弃的行数（不影响同批其它事件） */
  rejected: number;
  /** deviceId 不属于该用户，被降级为 null 的行数 */
  deviceDowngraded: number;
  /** 截断后的错误说明，便于端上日志排查 */
  errors: string[];
}

/** 单次批量上报的上限，防止打爆 SQLite 变量数与请求体 */
export const PLAY_EVENT_BATCH_LIMIT = 200;
/** playedMs 上限：24 小时，超过视为脏数据 */
const MAX_PLAYED_MS = 24 * 60 * 60 * 1000;
/** 播完判定阈值：progressEnd >= duration * 0.95 */
const COMPLETION_RATIO = 0.95;

/**
 * 播放事件服务。
 *
 * 铁律：**任何单条脏数据都不能让整批失败**。宁可降级（deviceId 写 null、
 * trackType 兜底 MUSIC）也不能像 2026 年 1-10 月那样整条静默丢失。
 */
@Injectable()
export class PlayEventService {
  private readonly logger = new Logger(PlayEventService.name);
  private prisma: PrismaClient;

  /** 进程内自检计数（重启清零），配合 GET /play-events/stats 观察丢包 */
  private counters = {
    received: 0,
    accepted: 0,
    duplicated: 0,
    rejected: 0,
    deviceDowngraded: 0,
    failedBatches: 0,
  };

  constructor() {
    this.prisma = new PrismaClient();
  }

  // ---------------------------------------------------------------- 归一化

  private toInt(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(num)) return null;
    return Math.trunc(num);
  }

  private toNonNegativeInt(value: unknown, fallback = 0): number {
    const num = this.toInt(value);
    if (num === null || num < 0) return fallback;
    return num;
  }

  private toStringOrNull(value: unknown, maxLength = 512): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
  }

  private toDate(value: unknown): Date | null {
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      // 兼容秒 / 毫秒时间戳
      const ms = value < 1e11 ? value * 1000 : value;
      const date = new Date(ms);
      return Number.isNaN(date.getTime()) ? null : date;
    }
    if (typeof value === 'string' && value.trim()) {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? null : date;
    }
    return null;
  }

  private toTrackType(value: unknown): TrackType {
    return value === TrackType.AUDIOBOOK ? TrackType.AUDIOBOOK : TrackType.MUSIC;
  }

  // ---------------------------------------------------------------- 批量写入

  /**
   * 批量写入播放事件。
   *
   * - userId 一律取 JWT，忽略 body 里的 userId（防串号）。
   * - eventUuid 缺失的单条直接丢弃并计数（没有它无法幂等），但不影响同批其它事件。
   * - deviceId 不属于该用户时降级为 null，**不报错**。
   * - completed 由服务端按 duration 重算，端上传什么都不影响口径。
   */
  async createBatch(
    userId: number,
    inputs: PlayEventInput[],
  ): Promise<PlayEventBatchResult> {
    const result: PlayEventBatchResult = {
      accepted: 0,
      duplicated: 0,
      rejected: 0,
      deviceDowngraded: 0,
      errors: [],
    };

    if (!Array.isArray(inputs) || inputs.length === 0) {
      return result;
    }

    const batch = inputs.slice(0, PLAY_EVENT_BATCH_LIMIT);
    if (inputs.length > batch.length) {
      result.errors.push(
        `batch truncated: ${inputs.length} -> ${batch.length} (limit ${PLAY_EVENT_BATCH_LIMIT})`,
      );
    }

    this.counters.received += batch.length;

    // 1) 取出该用户的设备白名单，用于校验 deviceId
    const deviceIds = new Set<number>();
    try {
      const devices = await this.prisma.device.findMany({
        where: { userId },
        select: { id: true },
      });
      for (const device of devices) deviceIds.add(device.id);
    } catch (error) {
      // 查不到设备不阻塞写入：全部降级为 null
      this.logger.warn(`查询设备列表失败，本批 deviceId 全部降级为 null: ${error}`);
    }

    // 2) 归一化 + 过滤
    const now = new Date();
    const rows: Prisma.PlayEventUncheckedCreateInput[] = [];
    const seenInBatch = new Set<string>();

    for (const raw of batch) {
      if (!raw || typeof raw !== 'object') {
        result.rejected += 1;
        result.errors.push('event is not an object');
        continue;
      }

      const eventUuid = this.toStringOrNull(raw.eventUuid, 64);
      if (!eventUuid) {
        result.rejected += 1;
        result.errors.push('eventUuid is required');
        continue;
      }

      // 同一批内重复的 uuid 只保留第一条
      if (seenInBatch.has(eventUuid)) {
        result.duplicated += 1;
        continue;
      }
      seenInBatch.add(eventUuid);

      const startedAt = this.toDate(raw.startedAt) ?? now;
      let endedAt = this.toDate(raw.endedAt) ?? startedAt;
      if (endedAt.getTime() < startedAt.getTime()) {
        // 端上时钟回拨等异常：夹到起播时间，避免负时长
        endedAt = startedAt;
      }

      const duration = this.toInt(raw.duration);
      const progressStart = this.toNonNegativeInt(raw.progressStart);
      const progressEnd = this.toNonNegativeInt(raw.progressEnd);
      const playedMs = Math.min(
        this.toNonNegativeInt(raw.playedMs),
        MAX_PLAYED_MS,
      );

      let deviceId = this.toInt(raw.deviceId);
      if (deviceId !== null && !deviceIds.has(deviceId)) {
        deviceId = null;
        result.deviceDowngraded += 1;
      }

      const completed =
        duration !== null && duration > 0
          ? progressEnd >= duration * COMPLETION_RATIO
          : raw.completed === true;

      rows.push({
        userId,
        eventUuid,
        trackId: this.toInt(raw.trackId),
        albumId: this.toInt(raw.albumId),
        artistId: this.toInt(raw.artistId),
        trackName: this.toStringOrNull(raw.trackName, 512) ?? '',
        artistName: this.toStringOrNull(raw.artistName, 512),
        albumName: this.toStringOrNull(raw.albumName, 512),
        trackType: this.toTrackType(raw.trackType),
        duration: duration !== null && duration > 0 ? duration : null,
        cover: this.toStringOrNull(raw.cover, 1024),
        playedMs,
        startedAt,
        endedAt,
        progressStart,
        progressEnd,
        completed,
        deviceId,
        deviceName: this.toStringOrNull(raw.deviceName, 255),
        platform: this.toStringOrNull(raw.platform, 64),
        clientType: this.toStringOrNull(raw.clientType, 64),
        source: this.toStringOrNull(raw.source, 32) ?? 'audiodock',
        isSyncMode: raw.isSyncMode === true,
      });
    }

    if (rows.length === 0) {
      this.counters.rejected += result.rejected;
      this.counters.duplicated += result.duplicated;
      this.counters.deviceDowngraded += result.deviceDowngraded;
      return result;
    }

    // 3) 先查已存在的 uuid（幂等），只写新行
    const uuids = rows.map((row) => row.eventUuid as string);
    let existing = new Set<string>();
    try {
      const found = await this.prisma.playEvent.findMany({
        where: { userId, eventUuid: { in: uuids } },
        select: { eventUuid: true },
      });
      existing = new Set(found.map((item) => item.eventUuid));
    } catch (error) {
      this.logger.warn(`查询已存在事件失败，退回逐条写入: ${error}`);
    }

    const fresh = rows.filter((row) => !existing.has(row.eventUuid as string));
    result.duplicated += rows.length - fresh.length;

    if (fresh.length === 0) {
      this.counters.duplicated += result.duplicated;
      this.counters.rejected += result.rejected;
      this.counters.deviceDowngraded += result.deviceDowngraded;
      return result;
    }

    // 4) 事务批量写入；遇到唯一键冲突（并发重复上报）退回逐条写，逐条冲突按幂等处理
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.playEvent.createMany({ data: fresh });
      });
      result.accepted += fresh.length;
    } catch (error) {
      this.logger.warn(`批量写入失败，退回逐条写入: ${error}`);
      for (const row of fresh) {
        try {
          await this.prisma.playEvent.create({ data: row });
          result.accepted += 1;
        } catch (rowError) {
          if (
            rowError instanceof Prisma.PrismaClientKnownRequestError &&
            rowError.code === 'P2002'
          ) {
            result.duplicated += 1;
            continue;
          }
          result.rejected += 1;
          if (result.errors.length < 10) {
            result.errors.push(
              `${row.eventUuid}: ${rowError instanceof Error ? rowError.message : String(rowError)}`,
            );
          }
          this.logger.error(
            `写入播放事件失败 uuid=${row.eventUuid} trackId=${row.trackId}: ${rowError}`,
          );
        }
      }
    }

    this.counters.accepted += result.accepted;
    this.counters.duplicated += result.duplicated;
    this.counters.rejected += result.rejected;
    this.counters.deviceDowngraded += result.deviceDowngraded;

    if (result.errors.length > 10) {
      result.errors.length = 10;
    }

    return result;
  }

  // ---------------------------------------------------------------- 自检统计

  /**
   * 上报健康度自检。
   *
   * 用途：上线后用「PlayEvent 时长」对比「UserAlbumHistory 心跳时长」，
   * 覆盖率应 ≥ 98%；byDay / byClient 用于定位丢段的端和时间段。
   */
  async stats(userId: number, days = 30) {
    const safeDays = Math.min(Math.max(this.toNonNegativeInt(days, 30), 1), 366);
    const since = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);

    const rows = await this.prisma.playEvent.findMany({
      where: { userId, startedAt: { gte: since } },
      select: {
        startedAt: true,
        playedMs: true,
        trackId: true,
        completed: true,
        clientType: true,
        deviceId: true,
        deviceName: true,
      },
      orderBy: { startedAt: 'asc' },
    });

    const byDay = new Map<string, { events: number; playedMs: number }>();
    const byClient = new Map<string, { events: number; playedMs: number }>();
    const byDevice = new Map<string, { events: number; playedMs: number }>();
    const trackIds = new Set<number>();

    let totalPlayedMs = 0;
    let completedCount = 0;

    for (const row of rows) {
      totalPlayedMs += row.playedMs;
      if (row.completed) completedCount += 1;
      if (row.trackId !== null) trackIds.add(row.trackId);

      const day = row.startedAt.toISOString().slice(0, 10);
      const dayBucket = byDay.get(day) ?? { events: 0, playedMs: 0 };
      dayBucket.events += 1;
      dayBucket.playedMs += row.playedMs;
      byDay.set(day, dayBucket);

      const client = row.clientType ?? 'unknown';
      const clientBucket = byClient.get(client) ?? { events: 0, playedMs: 0 };
      clientBucket.events += 1;
      clientBucket.playedMs += row.playedMs;
      byClient.set(client, clientBucket);

      const deviceKey = `${row.deviceId ?? 'null'}|${row.deviceName ?? 'unknown'}`;
      const deviceBucket = byDevice.get(deviceKey) ?? { events: 0, playedMs: 0 };
      deviceBucket.events += 1;
      deviceBucket.playedMs += row.playedMs;
      byDevice.set(deviceKey, deviceBucket);
    }

    return {
      windowDays: safeDays,
      since: since.toISOString(),
      totalEvents: rows.length,
      totalPlayedMs,
      totalPlayedHours: Number((totalPlayedMs / 3600000).toFixed(2)),
      distinctTracks: trackIds.size,
      completedCount,
      firstStartedAt: rows.length ? rows[0].startedAt.toISOString() : null,
      lastStartedAt: rows.length
        ? rows[rows.length - 1].startedAt.toISOString()
        : null,
      byDay: Array.from(byDay.entries()).map(([day, value]) => ({
        day,
        ...value,
      })),
      byClient: Array.from(byClient.entries()).map(([clientType, value]) => ({
        clientType,
        ...value,
      })),
      byDevice: Array.from(byDevice.entries()).map(([key, value]) => {
        const [deviceId, deviceName] = key.split('|');
        return {
          deviceId: deviceId === 'null' ? null : Number(deviceId),
          deviceName,
          ...value,
        };
      }),
      /** 进程内计数，重启清零 */
      processCounters: { ...this.counters },
    };
  }

  /** 记录一次整批失败，供 stats 观察 */
  markBatchFailed() {
    this.counters.failedBatches += 1;
  }
}
