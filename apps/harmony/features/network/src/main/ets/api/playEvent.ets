import { httpClient } from '../HarmonyHttpClient';
import { isFnosSource } from '../fnos';
import { isZspaceSource } from '../zspace';

/**
 * 播放事件上报（PlayEvent，append-only，年度报告唯一可信数据源）。
 *
 * ⚠️ 规则必须与 `packages/services/src/playEvent.ts` + `playEventRecorder.ts` 对齐：
 * 一个「播放段」= 起播/续播 → 切歌/暂停/播完/退出；
 * playedMs 用墙钟增量累计（暂停不计、seek 回退不计）；eventUuid 端上生成用于幂等。
 *
 * httpClient 内部已经校验 `env.code !== 200` 会抛 HttpError，
 * 所以这里天然满足「不能只看 HTTP 200」这条铁律（1-10 月历史全丢的教训）。
 */

/** 单条播放事件。字段全部对齐后端 PlayEventInput，服务端会再做一次归一化兜底。 */
export interface PlayEventPayload {
  /** 端上生成的事件唯一 ID，用于幂等去重（弱网重试 / 重复 flush） */
  eventUuid: string;
  trackId?: string;
  /** 曲目快照：曲目被删 / 改名后报告仍然可读 */
  trackName?: string;
  artistName?: string;
  albumName?: string;
  trackType?: string;
  duration?: number;
  cover?: string;
  /** 本次播放段实际播放时长（毫秒），端上累计，暂停不计 */
  playedMs: number;
  /** ISO 字符串，UTC */
  startedAt: string;
  endedAt: string;
  progressStart?: number;
  progressEnd?: number;
  completed?: boolean;
  /** 服务端设备 ID（数字）。拿不到就不传，绝不能因为缺设备丢事件 */
  deviceId?: number;
  deviceName?: string;
  platform?: string;
  clientType?: string;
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

interface PlayEventBatchPayload {
  events: PlayEventPayload[];
}

export interface PlayEventApi {
  report(events: PlayEventPayload[]): Promise<PlayEventBatchResult>;
}

function emptyResult(): PlayEventBatchResult {
  const result: PlayEventBatchResult = {
    accepted: 0,
    duplicated: 0,
    rejected: 0,
    deviceDowngraded: 0,
    errors: [],
  };
  return result;
}

class PlayEventApiImpl implements PlayEventApi {
  async report(events: PlayEventPayload[]): Promise<PlayEventBatchResult> {
    // 外部源（飞牛音乐 / 极空间音乐）没有 PlayEvent 语义，静默成功
    if (isFnosSource() || isZspaceSource()) return emptyResult();
    if (events.length === 0) return emptyResult();
    const payload: PlayEventBatchPayload = { events: events };
    return httpClient.post<PlayEventBatchResult>('/play-events/batch', payload);
  }
}

export const playEventApi: PlayEventApi = new PlayEventApiImpl();
