import { Injectable, Logger } from '@nestjs/common';
import { PrismaClient } from '@soundx/db';

/**
 * 年度收听报告聚合。
 *
 * 双数据源：
 * 1. **PlayEvent**（append-only 埋点）—— 有数据时优先使用，口径全部可信；
 * 2. **旧三张表**（UserAlbumHistory / UserTrackHistory / UserAudiobookHistory）——
 *    PlayEvent 无数据时降级，**必须带口径说明**，因为：
 *    - 专辑历史是 5s 心跳，时长只能按「相邻心跳 ≤30s 视为连续」推算（估算值）；
 *    - 单曲历史 2026 年 1-10 月因 deviceId 静默失败完全缺失；
 *    - 同曲 1 小时内 update 覆盖 → 行数 ≠ 遍数，单曲名次不可信（只能给无序列表）；
 *    - 有声书历史 listenedAt 是「最后一次」不是首次。
 *
 * 所有查询**必须按 userId 过滤**（多个 findAll/list 接口不过滤 userId，会串号）。
 */

/** 相邻心跳 ≤30s 视为连续收听 */
const HEARTBEAT_GAP_MS = 30 * 1000;
const COMPLETION_RATIO = 0.95;
const CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_TZ_OFFSET_MINUTES = 480; // UTC+8
const DEFAULT_TOP_LIMIT = 20;

export interface AnnualReportQuery {
  year: number;
  /** 用户时区偏移（分钟），默认 480 = UTC+8 */
  tzOffsetMinutes?: number;
  /** 旧表单曲统计要剔除的设备名（desktop 开发测试播放不能算真听歌） */
  excludeDeviceNames?: string[];
  topLimit?: number;
}

export interface AnnualReportCoverage {
  from: string | null;
  to: string | null;
  rows: number;
  activeDays: number;
}

export interface AnnualReportTrackItem {
  trackId: number | null;
  name: string;
  artist: string | null;
  album: string | null;
  cover: string | null;
  type: string;
  duration: number | null;
  /** 播放次数（PlayEvent 为段数；旧表为行数，**不等于遍数**） */
  plays: number;
  completedCount: number;
  listenMs: number | null;
  lastPlayedAt: string;
}

export interface AnnualReportAlbumItem {
  albumId: number | null;
  name: string;
  artist: string | null;
  cover: string | null;
  type: string;
  listenMs: number;
  plays: number;
  firstListenedAt: string;
  lastListenedAt: string;
}

export interface AnnualReportArtistItem {
  artistId: number | null;
  name: string;
  /** 艺人头像，来自 Artist.avatar（可能为空） */
  avatar: string | null;
  plays: number;
  completedCount: number;
  distinctTracks: number;
  listenMs: number | null;
}

export interface AnnualReport {
  year: number;
  generatedAt: string;
  timezoneOffsetMinutes: number;
  /**
   * 数据来源：
   * - playEvent：全年都由埋点覆盖（口径全可信）
   * - legacy：没有任何埋点，全部由旧表推算（带口径限制）
   * - mixed：埋点只覆盖部分日期，按天混合（有埋点的天用实测，其余用旧表推算）
   */
  dataSource: 'playEvent' | 'legacy' | 'mixed';
  /** 口径说明，UI 必须展示 */
  notes: string[];
  coverage: {
    listen: AnnualReportCoverage;
    track: AnnualReportCoverage;
  };
  totals: {
    listenMs: number;
    listenHours: number;
    /** 收听段数（心跳连续段 / PlayEvent 段数） */
    segments: number;
    activeDays: number;
    distinctAlbums: number;
    distinctArtists: number;
    distinctTracks: number;
    completedCount: number;
  };
  monthly: { month: number; listenMs: number; activeDays: number }[];
  hourly: { hour: number; listenMs: number }[];
  weekday: { weekday: number; listenMs: number; activeDays: number }[];
  topAlbums: AnnualReportAlbumItem[];
  topArtists: AnnualReportArtistItem[];
  /** 单曲：PlayEvent 下可排名；legacy 下为**无序列表**（unordered=true） */
  topTracks: AnnualReportTrackItem[];
  /** 年报背景音乐：从全年完整榜单选取的第一首可播放音乐 */
  bgmTrack: AnnualReportTrackItem | null;
  tracksUnordered: boolean;
  byType: { type: string; listenMs: number; plays: number }[];
  byDevice: { deviceName: string; plays: number; completedCount: number; listenMs: number | null }[];
  extremes: {
    firstAlbum: AnnualReportAlbumItem | null;
    latestNightTrack: AnnualReportTrackItem | null;
    earliestMorningTrack: AnnualReportTrackItem | null;
  };
}

interface LocalParts {
  month: number;
  hour: number;
  weekday: number;
  dayKey: string;
  minutesOfDay: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function toLocalParts(date: Date, offsetMinutes: number): LocalParts {
  const shifted = new Date(date.getTime() + offsetMinutes * 60_000);
  return {
    month: shifted.getUTCMonth() + 1,
    hour: shifted.getUTCHours(),
    weekday: shifted.getUTCDay(),
    dayKey: shifted.toISOString().slice(0, 10),
    minutesOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

function emptyBuckets(size: number) {
  return Array.from({ length: size }, (_, index) => ({
    index,
    listenMs: 0,
    days: new Set<string>(),
  }));
}

@Injectable()
export class AnnualReportService {
  private readonly logger = new Logger(AnnualReportService.name);
  private prisma: PrismaClient;
  private cache = new Map<string, { at: number; data: AnnualReport }>();

  constructor() {
    this.prisma = new PrismaClient();
  }

  /** 批量取艺人头像：避免按 artistId 逐条查库 */
  private async loadArtistAvatars(
    ids: (number | null)[],
  ): Promise<Map<number, string | null>> {
    const uniqueIds = [...new Set(ids.filter((id): id is number => id !== null))];
    if (uniqueIds.length === 0) return new Map();
    const rows = await this.prisma.artist.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true, avatar: true },
    });
    return new Map(rows.map((row) => [row.id, row.avatar]));
  }

  async build(userId: number, query: AnnualReportQuery): Promise<AnnualReport> {
    const year = clamp(Math.trunc(query.year) || new Date().getFullYear(), 2000, 2100);
    const tzOffsetMinutes = clamp(
      Number.isFinite(query.tzOffsetMinutes as number)
        ? Math.trunc(query.tzOffsetMinutes as number)
        : DEFAULT_TZ_OFFSET_MINUTES,
      -720,
      840,
    );
    const topLimit = clamp(Math.trunc(query.topLimit ?? DEFAULT_TOP_LIMIT), 1, 100);
    const excludeDeviceNames = (query.excludeDeviceNames ?? [])
      .map((name) => String(name).trim())
      .filter((name) => name.length > 0);

    const cacheKey = [
      userId,
      year,
      tzOffsetMinutes,
      topLimit,
      excludeDeviceNames.join('|'),
    ].join(':');
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.data;
    }

    // 年份边界按用户时区切
    const startUtc = new Date(Date.UTC(year, 0, 1) - tzOffsetMinutes * 60_000);
    const endUtc = new Date(Date.UTC(year + 1, 0, 1) - tzOffsetMinutes * 60_000);

    const playEvents = await this.prisma.playEvent.findMany({
      where: { userId, startedAt: { gte: startUtc, lt: endUtc } },
      select: { startedAt: true },
      orderBy: { startedAt: 'asc' },
    });
    const playEventCount = playEvents.length;

    const legacyCtx = {
      year,
      tzOffsetMinutes,
      topLimit,
      excludeDeviceNames,
      startUtc,
      endUtc,
    };
    const playCtx = { year, tzOffsetMinutes, topLimit, startUtc, endUtc };

    let data: AnnualReport;
    if (playEventCount === 0) {
      // 没有任何埋点：全部走旧表
      data = await this.buildFromLegacy(userId, legacyCtx);
    } else {
      const playReport = await this.buildFromPlayEvents(userId, playCtx);
      const playDays = new Set(
        playEvents.map((event) => toLocalParts(event.startedAt, tzOffsetMinutes).dayKey),
      );
      const legacyCoverageFrom = await this.prisma.userAlbumHistory.findFirst({
        where: { userId, listenedAt: { gte: startUtc, lt: endUtc } },
        select: { listenedAt: true },
        orderBy: { listenedAt: 'asc' },
      });
      const legacyCoverageTo = await this.prisma.userAlbumHistory.findFirst({
        where: { userId, listenedAt: { gte: startUtc, lt: endUtc } },
        select: { listenedAt: true },
        orderBy: { listenedAt: 'desc' },
      });

      // 旧表全年区间完全落在埋点覆盖内 → 不需要 legacy
      const legacyStartDay = legacyCoverageFrom
        ? toLocalParts(legacyCoverageFrom.listenedAt, tzOffsetMinutes).dayKey
        : null;
      const legacyEndDay = legacyCoverageTo
        ? toLocalParts(legacyCoverageTo.listenedAt, tzOffsetMinutes).dayKey
        : null;
      const legacyFullyCovered =
        !!legacyStartDay && !!legacyEndDay && playDays.has(legacyStartDay) && playDays.has(legacyEndDay);

      if (legacyFullyCovered) {
        data = playReport;
      } else {
        const legacyReport = await this.buildFromLegacy(userId, legacyCtx, playDays);
        data = this.mergeReports(legacyReport, playReport, tzOffsetMinutes);
      }
    }

    data = {
      ...data,
      bgmTrack:
        data.topTracks.find(
          (track) => track.type === 'MUSIC' && track.trackId !== null,
        ) ?? null,
      topTracks: data.topTracks.slice(0, topLimit),
    };
    this.cache.set(cacheKey, { at: Date.now(), data });
    return data;
  }

  /**
   * 按天混合：旧表负责未被埋点覆盖的日期，埋点负责覆盖的日期。
   * 两份报告的天互斥，因此 listenMs / activeDays 可直接相加；
   * 榜单按实体 key 合并（同一专辑/艺人在两个数据源都出现时累加）。
   */
  private mergeReports(
    legacy: AnnualReport,
    play: AnnualReport,
    tzOffsetMinutes: number,
  ): AnnualReport {
    const sumNullable = (a: number | null, b: number | null): number | null =>
      a === null && b === null ? null : (a ?? 0) + (b ?? 0);

    const mergeCoverage = (a: AnnualReportCoverage, b: AnnualReportCoverage): AnnualReportCoverage => ({
      from:
        a.from && b.from
          ? a.from < b.from
            ? a.from
            : b.from
          : a.from ?? b.from,
      to: a.to && b.to ? (a.to > b.to ? a.to : b.to) : a.to ?? b.to,
      rows: a.rows + b.rows,
      activeDays: a.activeDays + b.activeDays,
    });

    const sumBuckets = <T extends { listenMs: number; activeDays: number }>(a: T[], b: T[]): T[] =>
      a.map((bucket, index) => ({
        ...bucket,
        listenMs: bucket.listenMs + (b[index]?.listenMs ?? 0),
        activeDays: bucket.activeDays + (b[index]?.activeDays ?? 0),
      }));

    const mergeAlbums = (): AnnualReportAlbumItem[] => {
      const map = new Map<string, AnnualReportAlbumItem>();
      for (const album of [...legacy.topAlbums, ...play.topAlbums]) {
        const key = album.albumId !== null ? `id:${album.albumId}` : `name:${album.name}`;
        const existing = map.get(key);
        if (!existing) {
          map.set(key, { ...album });
          continue;
        }
        existing.listenMs += album.listenMs;
        existing.plays += album.plays;
        if (album.firstListenedAt < existing.firstListenedAt) {
          existing.firstListenedAt = album.firstListenedAt;
        }
        if (album.lastListenedAt > existing.lastListenedAt) {
          existing.lastListenedAt = album.lastListenedAt;
        }
      }
      return [...map.values()].sort((x, y) => y.listenMs - x.listenMs);
    };

    const mergedAlbums = mergeAlbums();

    const mergeArtists = (): AnnualReportArtistItem[] => {
      const map = new Map<string, AnnualReportArtistItem>();
      for (const artist of [...legacy.topArtists, ...play.topArtists]) {
        const key = artist.name;
        const existing = map.get(key);
        if (!existing) {
          map.set(key, { ...artist });
          continue;
        }
        existing.plays += artist.plays;
        existing.completedCount += artist.completedCount;
        existing.distinctTracks += artist.distinctTracks;
        existing.listenMs = sumNullable(existing.listenMs, artist.listenMs);
        if (!existing.avatar && artist.avatar) existing.avatar = artist.avatar;
      }
      return [...map.values()].sort((x, y) => (y.listenMs ?? 0) - (x.listenMs ?? 0));
    };

    const mergeTracks = (): AnnualReportTrackItem[] => {
      const map = new Map<string, AnnualReportTrackItem>();
      for (const track of [...legacy.topTracks, ...play.topTracks]) {
        const key = track.trackId !== null ? `id:${track.trackId}` : `name:${track.name}`;
        const existing = map.get(key);
        if (!existing) {
          map.set(key, { ...track });
          continue;
        }
        existing.plays += track.plays;
        existing.completedCount += track.completedCount;
        existing.listenMs = sumNullable(existing.listenMs, track.listenMs);
        if (track.lastPlayedAt > existing.lastPlayedAt) {
          existing.lastPlayedAt = track.lastPlayedAt;
        }
      }
      // 混合模式下 legacy 部分不可排名，但整体按实测优先排序：
      // 有 listenMs 的（埋点）排前面，其余按 plays 兜底
      return [...map.values()].sort(
        (x, y) => (y.listenMs ?? 0) - (x.listenMs ?? 0) || y.plays - x.plays,
      );
    };

    const mergeTypes = (): AnnualReport['byType'] => {
      const map = new Map<string, { type: string; listenMs: number; plays: number }>();
      for (const item of [...legacy.byType, ...play.byType]) {
        const existing = map.get(item.type);
        if (!existing) {
          map.set(item.type, { ...item });
          continue;
        }
        existing.listenMs += item.listenMs;
        existing.plays += item.plays;
      }
      return [...map.values()].sort((a, b) => b.listenMs - a.listenMs);
    };

    const mergeDevices = (): AnnualReport['byDevice'] => {
      const map = new Map<string, AnnualReport['byDevice'][number]>();
      for (const item of [...legacy.byDevice, ...play.byDevice]) {
        const existing = map.get(item.deviceName);
        if (!existing) {
          map.set(item.deviceName, { ...item });
          continue;
        }
        existing.plays += item.plays;
        existing.completedCount += item.completedCount;
        existing.listenMs = sumNullable(existing.listenMs, item.listenMs);
      }
      return [...map.values()].sort((a, b) => b.plays - a.plays);
    };

    const mergedTracks = mergeTracks();
    const listenMs = legacy.totals.listenMs + play.totals.listenMs;

    const notes = [
      '本年度数据按天合并：有播放事件埋点的日期使用端上实测时长，其余日期使用旧表心跳推算（相邻心跳 ≤30 秒视为连续）。',
      '仅统计 AudioDock 原生曲库，第三方数据源不计入。',
      ...legacy.notes.filter((note) => note.includes('单曲 / 艺人') || note.includes('单曲为')),
      '埋点覆盖日期内的单曲 / 艺人次数为实测；覆盖前的数据源不可排名。',
    ];

    const firstAlbum =
      legacy.extremes.firstAlbum && play.extremes.firstAlbum
        ? legacy.extremes.firstAlbum.firstListenedAt < play.extremes.firstAlbum.firstListenedAt
          ? legacy.extremes.firstAlbum
          : play.extremes.firstAlbum
        : legacy.extremes.firstAlbum ?? play.extremes.firstAlbum;

    return {
      year: play.year,
      generatedAt: new Date().toISOString(),
      timezoneOffsetMinutes: tzOffsetMinutes,
      dataSource: 'mixed',
      notes,
      coverage: {
        listen: mergeCoverage(legacy.coverage.listen, play.coverage.listen),
        track: mergeCoverage(legacy.coverage.track, play.coverage.track),
      },
      totals: {
        listenMs,
        listenHours: Number((listenMs / 3_600_000).toFixed(2)),
        segments: legacy.totals.segments + play.totals.segments,
        activeDays: legacy.totals.activeDays + play.totals.activeDays,
        distinctAlbums: mergedAlbums.length,
        distinctArtists: mergeArtists().length,
        distinctTracks: mergedTracks.length,
        completedCount: legacy.totals.completedCount + play.totals.completedCount,
      },
      monthly: sumBuckets(legacy.monthly, play.monthly),
      hourly: legacy.hourly.map((bucket, index) => ({
        hour: bucket.hour,
        listenMs: bucket.listenMs + (play.hourly[index]?.listenMs ?? 0),
      })),
      weekday: sumBuckets(legacy.weekday, play.weekday),
      topAlbums: mergedAlbums.slice(0, Math.max(legacy.topAlbums.length, play.topAlbums.length)),
      topArtists: mergeArtists().slice(0, Math.max(legacy.topArtists.length, play.topArtists.length)),
      topTracks: mergedTracks,
      bgmTrack: null,
      tracksUnordered: true,
      byType: mergeTypes(),
      byDevice: mergeDevices(),
      extremes: {
        firstAlbum,
        latestNightTrack: play.extremes.latestNightTrack ?? legacy.extremes.latestNightTrack,
        earliestMorningTrack: play.extremes.earliestMorningTrack ?? legacy.extremes.earliestMorningTrack,
      },
    };
  }

  // ---------------------------------------------------------------- PlayEvent

  private async buildFromPlayEvents(
    userId: number,
    ctx: {
      year: number;
      tzOffsetMinutes: number;
      topLimit: number;
      startUtc: Date;
      endUtc: Date;
    },
  ): Promise<AnnualReport> {
    const events = await this.prisma.playEvent.findMany({
      where: {
        userId,
        startedAt: { gte: ctx.startUtc, lt: ctx.endUtc },
      },
      select: {
        startedAt: true,
        playedMs: true,
        trackId: true,
        albumId: true,
        artistId: true,
        trackName: true,
        artistName: true,
        albumName: true,
        trackType: true,
        duration: true,
        cover: true,
        completed: true,
        deviceName: true,
        clientType: true,
      },
      orderBy: { startedAt: 'asc' },
    });

    const artistAvatars = await this.loadArtistAvatars(events.map((e) => e.artistId));

    const monthly = emptyBuckets(12);
    const hourly = emptyBuckets(24);
    const weekday = emptyBuckets(7);
    const activeDays = new Set<string>();
    const albumMap = new Map<string, AnnualReportAlbumItem>();
    const artistMap = new Map<string, AnnualReportArtistItem & { trackIds: Set<number | null> }>();
    const trackMap = new Map<string, AnnualReportTrackItem>();
    const typeMap = new Map<string, { listenMs: number; plays: number }>();
    const deviceMap = new Map<
      string,
      { plays: number; completedCount: number; listenMs: number }
    >();

    let totalListenMs = 0;
    let completedCount = 0;
    let latestNight: { item: AnnualReportTrackItem; minutes: number } | null = null;
    let earliestMorning: { item: AnnualReportTrackItem; minutes: number } | null = null;

    for (const event of events) {
      const local = toLocalParts(event.startedAt, ctx.tzOffsetMinutes);
      totalListenMs += event.playedMs;
      if (event.completed) completedCount += 1;
      activeDays.add(local.dayKey);

      monthly[local.month - 1].listenMs += event.playedMs;
      monthly[local.month - 1].days.add(local.dayKey);
      hourly[local.hour].listenMs += event.playedMs;
      weekday[local.weekday].listenMs += event.playedMs;
      weekday[local.weekday].days.add(local.dayKey);

      const typeKey = event.trackType ?? 'MUSIC';
      const typeBucket = typeMap.get(typeKey) ?? { listenMs: 0, plays: 0 };
      typeBucket.listenMs += event.playedMs;
      typeBucket.plays += 1;
      typeMap.set(typeKey, typeBucket);

      const deviceKey = event.deviceName ?? event.clientType ?? 'unknown';
      const deviceBucket = deviceMap.get(deviceKey) ?? {
        plays: 0,
        completedCount: 0,
        listenMs: 0,
      };
      deviceBucket.plays += 1;
      deviceBucket.listenMs += event.playedMs;
      if (event.completed) deviceBucket.completedCount += 1;
      deviceMap.set(deviceKey, deviceBucket);

      const albumKey = event.albumId !== null ? `id:${event.albumId}` : `name:${event.albumName ?? ''}`;
      const album = albumMap.get(albumKey);
      const iso = event.startedAt.toISOString();
      if (album) {
        album.listenMs += event.playedMs;
        album.plays += 1;
        if (iso < album.firstListenedAt) album.firstListenedAt = iso;
        if (iso > album.lastListenedAt) album.lastListenedAt = iso;
      } else {
        albumMap.set(albumKey, {
          albumId: event.albumId,
          name: event.albumName ?? '',
          artist: event.artistName ?? null,
          cover: event.cover ?? null,
          type: typeKey,
          listenMs: event.playedMs,
          plays: 1,
          firstListenedAt: iso,
          lastListenedAt: iso,
        });
      }

      const artistKey =
        event.artistId !== null ? `id:${event.artistId}` : `name:${event.artistName ?? ''}`;
      const artist = artistMap.get(artistKey);
      if (artist) {
        artist.plays += 1;
        artist.listenMs = (artist.listenMs ?? 0) + event.playedMs;
        if (event.completed) artist.completedCount += 1;
        artist.trackIds.add(event.trackId);
        artist.distinctTracks = artist.trackIds.size;
      } else {
        const trackIds = new Set<number | null>([event.trackId]);
        artistMap.set(artistKey, {
          artistId: event.artistId,
          name: event.artistName ?? '',
          avatar: event.artistId !== null ? artistAvatars.get(event.artistId) ?? null : null,
          plays: 1,
          completedCount: event.completed ? 1 : 0,
          distinctTracks: trackIds.size,
          listenMs: event.playedMs,
          trackIds,
        });
      }

      const trackKey =
        event.trackId !== null
          ? `id:${event.trackId}`
          : `name:${event.trackName}|${event.artistName ?? ''}`;
      let track = trackMap.get(trackKey);
      if (!track) {
        track = {
          trackId: event.trackId,
          name: event.trackName,
          artist: event.artistName ?? null,
          album: event.albumName ?? null,
          cover: event.cover ?? null,
          type: typeKey,
          duration: event.duration ?? null,
          plays: 0,
          completedCount: 0,
          listenMs: 0,
          lastPlayedAt: iso,
        };
        trackMap.set(trackKey, track);
      }
      track.plays += 1;
      track.listenMs = (track.listenMs ?? 0) + event.playedMs;
      if (event.completed) track.completedCount += 1;
      if (iso > track.lastPlayedAt) track.lastPlayedAt = iso;

      // 年度之最（仅音乐）
      if (typeKey === 'MUSIC') {
        if (local.hour < 6) {
          if (!latestNight || local.minutesOfDay > latestNight.minutes) {
            latestNight = { item: track, minutes: local.minutesOfDay };
          }
        } else if (!earliestMorning || local.minutesOfDay < earliestMorning.minutes) {
          earliestMorning = { item: track, minutes: local.minutesOfDay };
        }
      }
    }

    const firstAlbum =
      [...albumMap.values()].sort((a, b) =>
        a.firstListenedAt.localeCompare(b.firstListenedAt),
      )[0] ?? null;

    return {
      year: ctx.year,
      generatedAt: new Date().toISOString(),
      timezoneOffsetMinutes: ctx.tzOffsetMinutes,
      dataSource: 'playEvent',
      notes: [
        '数据来源：播放事件埋点（append-only），时长为端上实际播放累计，暂停不计。',
        '仅统计 AudioDock 原生曲库，第三方数据源（飞牛 / 绿联 / Emby / Subsonic 等）不计入。',
      ],
      coverage: {
        listen: {
          from: events.length ? events[0].startedAt.toISOString() : null,
          to: events.length ? events[events.length - 1].startedAt.toISOString() : null,
          rows: events.length,
          activeDays: activeDays.size,
        },
        track: {
          from: events.length ? events[0].startedAt.toISOString() : null,
          to: events.length ? events[events.length - 1].startedAt.toISOString() : null,
          rows: events.length,
          activeDays: activeDays.size,
        },
      },
      totals: {
        listenMs: totalListenMs,
        listenHours: Number((totalListenMs / 3_600_000).toFixed(2)),
        segments: events.length,
        activeDays: activeDays.size,
        distinctAlbums: albumMap.size,
        distinctArtists: artistMap.size,
        distinctTracks: trackMap.size,
        completedCount,
      },
      monthly: monthly.map((bucket) => ({
        month: bucket.index + 1,
        listenMs: bucket.listenMs,
        activeDays: bucket.days.size,
      })),
      hourly: hourly.map((bucket) => ({
        hour: bucket.index,
        listenMs: bucket.listenMs,
      })),
      weekday: weekday.map((bucket) => ({
        weekday: bucket.index,
        listenMs: bucket.listenMs,
        activeDays: bucket.days.size,
      })),
      topAlbums: [...albumMap.values()]
        .sort((a, b) => b.listenMs - a.listenMs)
        .slice(0, ctx.topLimit),
      topArtists: [...artistMap.values()]
        .map(({ trackIds: _trackIds, ...rest }) => rest)
        .sort((a, b) => (b.listenMs ?? 0) - (a.listenMs ?? 0))
        .slice(0, ctx.topLimit),
      topTracks: [...trackMap.values()].sort((a, b) => (b.listenMs ?? 0) - (a.listenMs ?? 0)),
      bgmTrack: null,
      tracksUnordered: false,
      byType: [...typeMap.entries()].map(([type, value]) => ({
        type,
        listenMs: value.listenMs,
        plays: value.plays,
      })),
      byDevice: [...deviceMap.entries()]
        .map(([deviceName, value]) => ({
          deviceName,
          plays: value.plays,
          completedCount: value.completedCount,
          listenMs: value.listenMs,
        }))
        .sort((a, b) => b.plays - a.plays),
      extremes: {
        firstAlbum,
        latestNightTrack: latestNight?.item ?? null,
        earliestMorningTrack: earliestMorning?.item ?? null,
      },
    };
  }

  // ---------------------------------------------------------------- 旧表降级

  private async buildFromLegacy(
    userId: number,
    ctx: {
      year: number;
      tzOffsetMinutes: number;
      topLimit: number;
      excludeDeviceNames: string[];
      startUtc: Date;
      endUtc: Date;
    },
    /** 这些日期已有 PlayEvent 实测数据，旧表心跳不再重复计入 */
    excludedDays?: Set<string>,
  ): Promise<AnnualReport> {
    const allAlbumRows = await this.prisma.userAlbumHistory.findMany({
      where: { userId, listenedAt: { gte: ctx.startUtc, lt: ctx.endUtc } },
      select: { albumId: true, listenedAt: true },
      orderBy: { listenedAt: 'asc' },
    });
    const albumRows = excludedDays?.size
      ? allAlbumRows.filter(
          (row) => !excludedDays.has(toLocalParts(row.listenedAt, ctx.tzOffsetMinutes).dayKey),
        )
      : allAlbumRows;

    const albumIds = [...new Set(albumRows.map((row) => row.albumId))];
    const albums = albumIds.length
      ? await this.prisma.album.findMany({
          where: { id: { in: albumIds } },
          select: { id: true, name: true, artist: true, cover: true, type: true },
        })
      : [];
    const albumInfo = new Map(albums.map((album) => [album.id, album]));

    const monthly = emptyBuckets(12);
    const hourly = emptyBuckets(24);
    const weekday = emptyBuckets(7);
    const activeDays = new Set<string>();
    const albumStats = new Map<
      number,
      { listenMs: number; plays: number; first: string; last: string }
    >();

    let totalListenMs = 0;
    let segments = 0;
    let firstAlbumId: number | null = null;
    let firstAlbumAt: string | null = null;

    let prev: { albumId: number; listenedAt: Date } | null = null;
    for (const row of albumRows) {
      const iso = row.listenedAt.toISOString();
      const local = toLocalParts(row.listenedAt, ctx.tzOffsetMinutes);
      activeDays.add(local.dayKey);

      if (!firstAlbumAt || iso < firstAlbumAt) {
        firstAlbumAt = iso;
        firstAlbumId = row.albumId;
      }

      const stat = albumStats.get(row.albumId);
      if (stat) {
        stat.plays += 1;
        if (iso < stat.first) stat.first = iso;
        if (iso > stat.last) stat.last = iso;
      } else {
        albumStats.set(row.albumId, {
          listenMs: 0,
          plays: 1,
          first: iso,
          last: iso,
        });
      }

      if (prev) {
        const gap = row.listenedAt.getTime() - prev.listenedAt.getTime();
        if (gap >= 0 && gap <= HEARTBEAT_GAP_MS) {
          // 连续收听：这段时长记在上一条心跳所属专辑上
          totalListenMs += gap;
          const prevLocal = toLocalParts(prev.listenedAt, ctx.tzOffsetMinutes);
          monthly[prevLocal.month - 1].listenMs += gap;
          monthly[prevLocal.month - 1].days.add(prevLocal.dayKey);
          hourly[prevLocal.hour].listenMs += gap;
          weekday[prevLocal.weekday].listenMs += gap;
          weekday[prevLocal.weekday].days.add(prevLocal.dayKey);
          const prevStat = albumStats.get(prev.albumId);
          if (prevStat) prevStat.listenMs += gap;
        } else {
          segments += 1;
        }
      } else {
        segments += 1;
      }
      prev = { albumId: row.albumId, listenedAt: row.listenedAt };
    }

    const topAlbums: AnnualReportAlbumItem[] = [...albumStats.entries()]
      .map(([albumId, stat]) => {
        const info = albumInfo.get(albumId);
        return {
          albumId,
          name: info?.name ?? `专辑 #${albumId}`,
          artist: info?.artist ?? null,
          cover: info?.cover ?? null,
          type: info?.type ?? 'MUSIC',
          listenMs: stat.listenMs,
          plays: stat.plays,
          firstListenedAt: stat.first,
          lastListenedAt: stat.last,
        };
      })
      .sort((a, b) => b.listenMs - a.listenMs);

    // 音乐 / 有声书占比：只能用专辑心跳的时长（track 历史没有时长口径）
    const typeListen = new Map<string, { listenMs: number; plays: number }>();
    for (const [albumId, stat] of albumStats.entries()) {
      const info = albumInfo.get(albumId);
      const type = info?.type ?? 'MUSIC';
      const bucket = typeListen.get(type) ?? { listenMs: 0, plays: 0 };
      bucket.listenMs += stat.listenMs;
      bucket.plays += stat.plays;
      typeListen.set(type, bucket);
    }

    // ---- 单曲 / 艺人：只有 track 历史窗口内可信 ----
    const trackRows = await this.prisma.userTrackHistory.findMany({
      where: { userId, listenedAt: { gte: ctx.startUtc, lt: ctx.endUtc } },
      select: {
        trackId: true,
        listenedAt: true,
        progress: true,
        deviceName: true,
      },
      orderBy: { listenedAt: 'asc' },
    });

    let filteredTrackRows = ctx.excludeDeviceNames.length
      ? trackRows.filter(
          (row) =>
            !ctx.excludeDeviceNames.some((name) =>
              (row.deviceName ?? '').toLowerCase().includes(name.toLowerCase()),
            ),
        )
      : trackRows;
    if (excludedDays?.size) {
      filteredTrackRows = filteredTrackRows.filter(
        (row) => !excludedDays.has(toLocalParts(row.listenedAt, ctx.tzOffsetMinutes).dayKey),
      );
    }

    const trackIds = [...new Set(filteredTrackRows.map((row) => row.trackId))];
    const tracks = trackIds.length
      ? await this.prisma.track.findMany({
          where: { id: { in: trackIds } },
          select: {
            id: true,
            name: true,
            artist: true,
            album: true,
            cover: true,
            duration: true,
            type: true,
            artistId: true,
            albumId: true,
          },
        })
      : [];
    const trackInfo = new Map(tracks.map((track) => [track.id, track]));
    const artistAvatars = await this.loadArtistAvatars(
      [...trackInfo.values()].map((track) => track.artistId),
    );

    const trackStats = new Map<number, AnnualReportTrackItem>();
    const artistStats = new Map<string, AnnualReportArtistItem & { trackIds: Set<number> }>();
    const deviceStats = new Map<string, { plays: number; completedCount: number }>();

    let trackCompletedCount = 0;
    let latestNight: { item: AnnualReportTrackItem; minutes: number } | null = null;
    let earliestMorning: { item: AnnualReportTrackItem; minutes: number } | null = null;

    for (const row of filteredTrackRows) {
      const info = trackInfo.get(row.trackId);
      const iso = row.listenedAt.toISOString();
      const type = info?.type ?? 'MUSIC';
      const duration = info?.duration ?? null;
      const completed =
        duration !== null && duration > 0
          ? row.progress >= duration * COMPLETION_RATIO
          : false;
      if (completed) trackCompletedCount += 1;

      const deviceKey = row.deviceName ?? 'unknown';
      const deviceBucket = deviceStats.get(deviceKey) ?? { plays: 0, completedCount: 0 };
      deviceBucket.plays += 1;
      if (completed) deviceBucket.completedCount += 1;
      deviceStats.set(deviceKey, deviceBucket);

      let track = trackStats.get(row.trackId);
      if (!track) {
        track = {
          trackId: row.trackId,
          name: info?.name ?? `曲目 #${row.trackId}`,
          artist: info?.artist ?? null,
          album: info?.album ?? null,
          cover: info?.cover ?? null,
          type,
          duration,
          plays: 0,
          completedCount: 0,
          listenMs: null,
          lastPlayedAt: iso,
        };
        trackStats.set(row.trackId, track);
      }
      track.plays += 1;
      if (completed) track.completedCount += 1;
      if (iso > track.lastPlayedAt) track.lastPlayedAt = iso;

      const artistKey = info?.artist ?? '未知艺人';
      const artist = artistStats.get(artistKey);
      if (artist) {
        artist.plays += 1;
        if (completed) artist.completedCount += 1;
        artist.trackIds.add(row.trackId);
        artist.distinctTracks = artist.trackIds.size;
      } else {
        const ids = new Set<number>([row.trackId]);
        const artistId = info?.artistId ?? null;
        artistStats.set(artistKey, {
          artistId,
          name: artistKey,
          avatar: artistId !== null ? artistAvatars.get(artistId) ?? null : null,
          plays: 1,
          completedCount: completed ? 1 : 0,
          distinctTracks: ids.size,
          listenMs: null,
          trackIds: ids,
        });
      }

      if (type === 'MUSIC') {
        const local = toLocalParts(row.listenedAt, ctx.tzOffsetMinutes);
        if (local.hour < 6) {
          if (!latestNight || local.minutesOfDay > latestNight.minutes) {
            latestNight = { item: track, minutes: local.minutesOfDay };
          }
        } else if (!earliestMorning || local.minutesOfDay < earliestMorning.minutes) {
          earliestMorning = { item: track, minutes: local.minutesOfDay };
        }
      }
    }

    const trackFrom = filteredTrackRows.length
      ? filteredTrackRows[0].listenedAt.toISOString()
      : null;
    const trackTo = filteredTrackRows.length
      ? filteredTrackRows[filteredTrackRows.length - 1].listenedAt.toISOString()
      : null;
    const trackActiveDays = new Set(
      filteredTrackRows.map(
        (row) => toLocalParts(row.listenedAt, ctx.tzOffsetMinutes).dayKey,
      ),
    );

    const audiobookRows = await this.prisma.userAudiobookHistory.count({
      where: { userId, listenedAt: { gte: ctx.startUtc, lt: ctx.endUtc } },
    });

    const notes = [
      '时长为**估算值**：专辑历史是 5 秒心跳，按「相邻心跳 ≤30 秒视为连续」累加得出。',
      '仅统计 AudioDock 原生曲库，第三方数据源不计入。',
    ];
    if (trackFrom && trackTo) {
      notes.push(
        `单曲 / 艺人维度仅覆盖 ${trackFrom.slice(0, 10)} ~ ${trackTo.slice(0, 10)}，此前的单曲历史因上报失败缺失。`,
      );
    } else {
      notes.push('本年度没有任何单曲历史，单曲 / 艺人维度为空。');
    }
    notes.push(
      '单曲为**无序列表**：旧表同曲 1 小时内会覆盖同一行，行数不等于播放遍数，不可排名。',
    );
    if (audiobookRows > 0) {
      notes.push('有声书历史的 listenedAt 是「最后一次收听」，不能用于判断首听。');
    }

    const firstAlbum =
      firstAlbumId !== null
        ? topAlbums.find((album) => album.albumId === firstAlbumId) ?? null
        : null;

    return {
      year: ctx.year,
      generatedAt: new Date().toISOString(),
      timezoneOffsetMinutes: ctx.tzOffsetMinutes,
      dataSource: 'legacy',
      notes,
      coverage: {
        listen: {
          from: albumRows.length ? albumRows[0].listenedAt.toISOString() : null,
          to: albumRows.length
            ? albumRows[albumRows.length - 1].listenedAt.toISOString()
            : null,
          rows: albumRows.length,
          activeDays: activeDays.size,
        },
        track: {
          from: trackFrom,
          to: trackTo,
          rows: filteredTrackRows.length,
          activeDays: trackActiveDays.size,
        },
      },
      totals: {
        listenMs: totalListenMs,
        listenHours: Number((totalListenMs / 3_600_000).toFixed(2)),
        segments,
        activeDays: activeDays.size,
        distinctAlbums: albumStats.size,
        distinctArtists: new Set(albums.map((album) => album.artist)).size,
        distinctTracks: trackStats.size,
        completedCount: trackCompletedCount,
      },
      monthly: monthly.map((bucket) => ({
        month: bucket.index + 1,
        listenMs: bucket.listenMs,
        activeDays: bucket.days.size,
      })),
      hourly: hourly.map((bucket) => ({
        hour: bucket.index,
        listenMs: bucket.listenMs,
      })),
      weekday: weekday.map((bucket) => ({
        weekday: bucket.index,
        listenMs: bucket.listenMs,
        activeDays: bucket.days.size,
      })),
      topAlbums: topAlbums.slice(0, ctx.topLimit),
      topArtists: [...artistStats.values()]
        .map(({ trackIds: _ids, ...rest }) => rest)
        .sort((a, b) => b.completedCount - a.completedCount || b.plays - a.plays)
        .slice(0, ctx.topLimit),
      topTracks: [...trackStats.values()].sort(
        (a, b) => b.completedCount - a.completedCount || b.plays - a.plays,
      ),
      bgmTrack: null,
      tracksUnordered: true,
      byType: [...typeListen.entries()].map(([type, value]) => ({
        type,
        listenMs: value.listenMs,
        plays: value.plays,
      })),
      byDevice: [...deviceStats.entries()]
        .map(([deviceName, value]) => ({
          deviceName,
          plays: value.plays,
          completedCount: value.completedCount,
          listenMs: null,
        }))
        .sort((a, b) => b.plays - a.plays),
      extremes: {
        firstAlbum,
        latestNightTrack: latestNight?.item ?? null,
        earliestMorningTrack: earliestMorning?.item ?? null,
      },
    };
  }
}
