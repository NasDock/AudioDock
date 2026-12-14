/**
 * 曲目节奏包络接口（动感光晕皮肤）。
 *
 * GET 永远立即返回，绝不在请求里做解码：
 * - ready：直接带缓存数据；
 * - pending：服务端正在后台生成（仅 audiodock 源），端上稍后再拉；
 * - unsupported：服务端无法生成（第三方源），等 desktop 回传。
 */
import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Public } from '../common/public.decorator';
import { RhythmService } from '../services/rhythm';

interface RhythmSaveBody {
  key?: string;
  intervalMs?: number;
  bands?: number;
  durationMs?: number;
  frames?: string;
}

@Controller()
export class RhythmController {
  constructor(private readonly rhythmService: RhythmService) {}

  /** 包络是非敏感派生数据（公开读，与 /track/stream 同级）；写入走 JWT。 */
  @Public()
  @Get('/track/rhythm')
  async query(@Query('key') key: string) {
    if (!key) {
      return { code: 400, message: 'key is required' };
    }
    try {
      const data = await this.rhythmService.query(key);
      return { code: 200, message: 'success', data };
    } catch (error) {
      return { code: 500, message: String(error) };
    }
  }

  @Post('/track/rhythm')
  async save(@Body() body: RhythmSaveBody) {
    try {
      await this.rhythmService.save(
        String(body.key || ''),
        Number(body.intervalMs),
        Number(body.bands),
        Number(body.durationMs) || 0,
        String(body.frames || ''),
      );
      return { code: 200, message: 'success' };
    } catch (error) {
      return { code: 400, message: String(error) };
    }
  }
}
