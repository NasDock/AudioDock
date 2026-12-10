import type { ISuccessResponse } from "./models";
import request from "./request";

/**
 * 播放事件（append-only，年度报告唯一可信数据源）。
 *
 * 服务端 `POST /play-events/batch` 会做归一化与幂等去重，
 * 端上**必须校验 body.code**（全局异常过滤器会把错误包成 HTTP 200）。
 */

export type PlayEventTrackType = "MUSIC" | "AUDIOBOOK";

export interface PlayEventPayload {
  /** 端上生成的事件唯一 ID，用于幂等去重（弱网重试 / 重复 flush） */
  eventUuid: string;
  trackId?: number | string | null;
  albumId?: number | string | null;
  artistId?: number | string | null;
  /** 曲目快照：曲目被删 / 改名 / 转码后报告仍然可读 */
  trackName?: string;
  artistName?: string | null;
  albumName?: string | null;
  trackType?: PlayEventTrackType | string;
  duration?: number | null;
  cover?: string | null;
  /** 本次播放段实际播放时长（毫秒），端上累计，暂停不计 */
  playedMs: number;
  /** ISO 字符串，UTC */
  startedAt: string;
  endedAt: string;
  progressStart?: number;
  progressEnd?: number;
  completed?: boolean;
  /** 拿不到就传 null，服务端不会因为缺设备而丢弃事件 */
  deviceId?: number | string | null;
  deviceName?: string | null;
  platform?: string | null;
  clientType?: string | null;
  source?: string;
  isSyncMode?: boolean;
}

export interface PlayEventBatchResult {
  accepted: number;
  duplicated: number;
  rejected: number;
  deviceDowngraded: number;
  errors: string[];
}

export const reportPlayEvents = (events: PlayEventPayload[]) =>
  request.post<any, ISuccessResponse<PlayEventBatchResult>>(
    "/play-events/batch",
    { events },
  );

export const getPlayEventStats = (days?: number) =>
  request.get<any, ISuccessResponse<any>>("/play-events/stats", {
    params: { days },
  });
