import { httpClient } from '../HarmonyHttpClient';

/**
 * 年度收听报告（ArkTS 版本，字段与 packages/services/src/annualReport.ts 对齐）。
 *
 * httpClient 内部校验 body.code，非 200 直接抛错，满足「HTTP 200 也可能失败」的坑。
 */

export interface AnnualReportCoverageDto {
  from: string | null;
  to: string | null;
  rows: number;
  activeDays: number;
}

export interface AnnualReportTrackDto {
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

export interface AnnualReportAlbumDto {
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

export interface AnnualReportArtistDto {
  artistId: number | null;
  name: string;
  avatar: string | null;
  plays: number;
  completedCount: number;
  distinctTracks: number;
  listenMs: number | null;
}

export interface AnnualReportTotalsDto {
  listenMs: number;
  listenHours: number;
  segments: number;
  activeDays: number;
  distinctAlbums: number;
  distinctArtists: number;
  distinctTracks: number;
  completedCount: number;
}

export interface AnnualReportMonthDto {
  month: number;
  listenMs: number;
  activeDays: number;
}

export interface AnnualReportHourDto {
  hour: number;
  listenMs: number;
}

export interface AnnualReportWeekdayDto {
  weekday: number;
  listenMs: number;
  activeDays: number;
}

export interface AnnualReportTypeDto {
  type: string;
  listenMs: number;
  plays: number;
}

export interface AnnualReportDeviceDto {
  deviceName: string;
  plays: number;
  completedCount: number;
  listenMs: number | null;
}

export interface AnnualReportCoverageGroupDto {
  listen: AnnualReportCoverageDto;
  track: AnnualReportCoverageDto;
}

export interface AnnualReportExtremesDto {
  firstAlbum: AnnualReportAlbumDto | null;
  latestNightTrack: AnnualReportTrackDto | null;
  earliestMorningTrack: AnnualReportTrackDto | null;
}

export interface AnnualReportDto {
  year: number;
  generatedAt: string;
  timezoneOffsetMinutes: number;
  dataSource: string;
  notes: string[];
  coverage: AnnualReportCoverageGroupDto;
  totals: AnnualReportTotalsDto;
  monthly: AnnualReportMonthDto[];
  hourly: AnnualReportHourDto[];
  weekday: AnnualReportWeekdayDto[];
  topAlbums: AnnualReportAlbumDto[];
  topArtists: AnnualReportArtistDto[];
  topTracks: AnnualReportTrackDto[];
  bgmTrack: AnnualReportTrackDto | null;
  tracksUnordered: boolean;
  byType: AnnualReportTypeDto[];
  byDevice: AnnualReportDeviceDto[];
  extremes: AnnualReportExtremesDto;
}

export interface AnnualReportApi {
  get(year: number, tzOffset: number): Promise<AnnualReportDto>;
}

class AnnualReportApiImpl implements AnnualReportApi {
  async get(year: number, tzOffset: number): Promise<AnnualReportDto> {
    const params: Record<string, string | number | boolean> = {};
    params['tzOffset'] = tzOffset;
    params['topLimit'] = 10;
    return httpClient.get<AnnualReportDto>(`/annual-report/${year}`, params);
  }
}

export const annualReportApi: AnnualReportApi = new AnnualReportApiImpl();
