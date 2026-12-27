import { AnnualReportService } from './annual-report';

interface PlayEventFixture {
  startedAt: Date;
  playedMs: number;
  trackId: number | null;
  albumId: number | null;
  artistId: number | null;
  trackName: string;
  artistName: string | null;
  albumName: string | null;
  trackType: string;
  duration: number | null;
  cover: string | null;
  completed: boolean;
  deviceName: string;
  clientType: string;
}

function createPlayEvent(
  trackId: number | null,
  trackType: string,
  playedMs: number,
  startedAt: string,
): PlayEventFixture {
  return {
    startedAt: new Date(startedAt),
    playedMs,
    trackId,
    albumId: null,
    artistId: null,
    trackName: `曲目 ${trackId ?? '无 ID'}`,
    artistName: '测试艺人',
    albumName: '测试专辑',
    trackType,
    duration: 180,
    cover: null,
    completed: false,
    deviceName: 'Jest',
    clientType: 'test',
  };
}

function createPlayEventService(
  events: PlayEventFixture[],
): AnnualReportService {
  const service = new AnnualReportService();
  (service as any).prisma = {
    playEvent: {
      findMany: jest.fn().mockResolvedValue(events),
    },
    userAlbumHistory: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ listenedAt: events[0].startedAt }),
    },
  };
  return service;
}

describe('AnnualReportService BGM', () => {
  it('从榜单截取范围之外选择年度音乐，且保持公开榜单不变', async () => {
    const service = createPlayEventService([
      createPlayEvent(101, 'AUDIOBOOK', 9_000, '2026-06-01T10:00:00.000Z'),
      createPlayEvent(null, 'MUSIC', 8_500, '2026-06-01T10:10:00.000Z'),
      createPlayEvent(202, 'MUSIC', 8_000, '2026-06-01T10:20:00.000Z'),
      createPlayEvent(303, 'MUSIC', 7_000, '2026-06-01T10:30:00.000Z'),
    ]);

    const report = await service.build(7, {
      year: 2026,
      tzOffsetMinutes: 0,
      topLimit: 1,
    });

    expect(report.topTracks).toHaveLength(1);
    expect(report.topTracks[0]).toMatchObject({
      trackId: 101,
      type: 'AUDIOBOOK',
    });
    expect(report).toHaveProperty('bgmTrack.trackId', 202);
    expect(report).toHaveProperty('bgmTrack.type', 'MUSIC');
  });

  it('旧表数据源同样从完整单曲集合选择音乐', async () => {
    const service = new AnnualReportService();
    const listenedAt = (hour: number) =>
      new Date(`2026-06-01T0${hour}:00:00.000Z`);
    const trackRow = (trackId: number, hour: number) => ({
      trackId,
      listenedAt: listenedAt(hour),
      progress: 0,
      deviceName: 'Jest',
    });
    const trackInfo = (id: number, type: string) => ({
      id,
      name: `曲目 ${id}`,
      artist: '测试艺人',
      album: '测试专辑',
      cover: null,
      duration: 180,
      type,
      artistId: null,
      albumId: null,
    });
    (service as any).prisma = {
      playEvent: { findMany: jest.fn().mockResolvedValue([]) },
      userAlbumHistory: { findMany: jest.fn().mockResolvedValue([]) },
      userTrackHistory: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            trackRow(101, 1),
            trackRow(101, 2),
            trackRow(202, 3),
          ]),
      },
      track: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            trackInfo(101, 'AUDIOBOOK'),
            trackInfo(202, 'MUSIC'),
          ]),
      },
      userAudiobookHistory: { count: jest.fn().mockResolvedValue(0) },
    };

    const report = await service.build(7, {
      year: 2026,
      tzOffsetMinutes: 0,
      topLimit: 1,
    });

    expect(report.topTracks).toHaveLength(1);
    expect(report.topTracks[0]).toMatchObject({
      trackId: 101,
      type: 'AUDIOBOOK',
    });
    expect(report).toHaveProperty('bgmTrack.trackId', 202);
    expect(report).toHaveProperty('bgmTrack.type', 'MUSIC');
  });

  it('全年只有有声书时返回空 BGM', async () => {
    const service = createPlayEventService([
      createPlayEvent(101, 'AUDIOBOOK', 9_000, '2026-06-01T10:00:00.000Z'),
    ]);

    const report = await service.build(7, {
      year: 2026,
      tzOffsetMinutes: 0,
      topLimit: 1,
    });

    expect(report.topTracks[0]).toMatchObject({
      trackId: 101,
      type: 'AUDIOBOOK',
    });
    expect(report).toHaveProperty('bgmTrack', null);
  });
});
