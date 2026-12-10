import { Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import {
  IErrorResponse,
  ISuccessResponse,
} from 'src/common/const';
import {
  PlayEventBatchResult,
  PlayEventInput,
  PlayEventService,
} from '../services/play-event';

/**
 * 播放事件上报（append-only，年度报告数据源）。
 *
 * 注意：全局 HttpExceptionFilter 会把所有异常包成 HTTP 200 + body code，
 * 所以**端上必须校验 body.code**，不能只看 HTTP 状态码。
 */
@Controller('play-events')
export class PlayEventController {
  constructor(private readonly playEventService: PlayEventService) {}

  /**
   * 批量上报播放事件。
   *
   * body: `{ events: PlayEventInput[] }`（也兼容直接传数组）。
   * userId 一律取 JWT，忽略 body 里的 userId。
   */
  @Post('batch')
  async createBatch(
    @Req() req: Request,
    @Body() body: { events?: PlayEventInput[] } | PlayEventInput[],
  ): Promise<ISuccessResponse<PlayEventBatchResult> | IErrorResponse> {
    try {
      const userId = Number((req.user as any)?.userId);
      if (!userId) {
        return { code: 500, message: 'unauthorized' };
      }

      const events = Array.isArray(body)
        ? body
        : Array.isArray(body?.events)
          ? body.events
          : [];

      const data = await this.playEventService.createBatch(userId, events);
      return {
        code: 200,
        message: 'success',
        data,
      };
    } catch (error) {
      this.playEventService.markBatchFailed();
      return {
        code: 500,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** 上报健康度自检（按天 / 端 / 设备聚合 + 进程内丢包计数） */
  @Get('stats')
  async stats(
    @Req() req: Request,
    @Query('days') days?: string,
  ): Promise<ISuccessResponse<any> | IErrorResponse> {
    try {
      const userId = Number((req.user as any)?.userId);
      if (!userId) {
        return { code: 500, message: 'unauthorized' };
      }
      const data = await this.playEventService.stats(
        userId,
        days ? Number(days) : 30,
      );
      return {
        code: 200,
        message: 'success',
        data,
      };
    } catch (error) {
      return {
        code: 500,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
