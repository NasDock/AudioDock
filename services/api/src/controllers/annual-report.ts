import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { IErrorResponse, ISuccessResponse } from 'src/common/const';
import { AnnualReport, AnnualReportService } from '../services/annual-report';

/**
 * 年度收听报告。
 *
 * 数据源自动选择：当年有 PlayEvent 埋点 → 用埋点（口径可信）；
 * 否则降级到旧三张表，并在 `notes` 里返回必须展示的口径限制。
 */
@Controller('annual-report')
export class AnnualReportController {
  constructor(private readonly annualReportService: AnnualReportService) {}

  /**
   * GET /annual-report/:year?tzOffset=480&excludeDeviceNames=Windows,Mac&topLimit=20
   *
   * - tzOffset：用户时区偏移（分钟），默认 480（UTC+8）
   * - excludeDeviceNames：降级模式下要剔除的设备名（desktop 开发测试播放）
   * - topLimit：各 Top 榜长度，默认 20
   */
  @Get(':year')
  async getReport(
    @Req() req: Request,
    @Param('year') year: string,
    @Query('tzOffset') tzOffset?: string,
    @Query('excludeDeviceNames') excludeDeviceNames?: string,
    @Query('topLimit') topLimit?: string,
  ): Promise<ISuccessResponse<AnnualReport> | IErrorResponse> {
    try {
      const userId = Number((req.user as any)?.userId);
      if (!userId) {
        return { code: 500, message: 'unauthorized' };
      }

      const data = await this.annualReportService.build(userId, {
        year: Number(year),
        tzOffsetMinutes: tzOffset !== undefined ? Number(tzOffset) : undefined,
        excludeDeviceNames: excludeDeviceNames
          ? excludeDeviceNames.split(',')
          : undefined,
        topLimit: topLimit !== undefined ? Number(topLimit) : undefined,
      });

      return { code: 200, message: 'success', data };
    } catch (error) {
      return {
        code: 500,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
