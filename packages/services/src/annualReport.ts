import type { ISuccessResponse } from "./models";
import request from "./request";

/**
 * 年度收听报告。
 *
 * 服务端会自动选择数据源：
 * - `dataSource === 'playEvent'`：口径可信（端上累计时长、播完判定、幂等去重）
 * - `dataSource === 'legacy'`：旧三张表推算，**必须把 `notes` 展示给用户**
 */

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
  dataSource: "playEvent" | "legacy" | "mixed";
  notes: string[];
  coverage: {
    listen: AnnualReportCoverage;
    track: AnnualReportCoverage;
  };
  totals: {
    listenMs: number;
    listenHours: number;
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
  topTracks: AnnualReportTrackItem[];
  /** 年报背景音乐：从全年完整榜单选取的第一首可播放音乐 */
  bgmTrack: AnnualReportTrackItem | null;
  /** legacy 模式下单曲不可排名，UI 应展示为无序列表 */
  tracksUnordered: boolean;
  byType: { type: string; listenMs: number; plays: number }[];
  byDevice: {
    deviceName: string;
    plays: number;
    completedCount: number;
    listenMs: number | null;
  }[];
  extremes: {
    firstAlbum: AnnualReportAlbumItem | null;
    latestNightTrack: AnnualReportTrackItem | null;
    earliestMorningTrack: AnnualReportTrackItem | null;
  };
}

export interface AnnualReportParams {
  /** 用户时区偏移（分钟），默认 480（UTC+8） */
  tzOffset?: number;
  /** legacy 模式下要剔除的设备名（desktop 开发测试播放） */
  excludeDeviceNames?: string[];
  topLimit?: number;
}

export const getAnnualReport = (year: number, params?: AnnualReportParams) =>
  request.get<any, ISuccessResponse<AnnualReport>>(`/annual-report/${year}`, {
    params: {
      tzOffset: params?.tzOffset,
      excludeDeviceNames: params?.excludeDeviceNames?.join(","),
      topLimit: params?.topLimit,
    },
  });
