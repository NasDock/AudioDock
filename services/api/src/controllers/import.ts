import { BadRequestException, Body, Controller, Get, Logger, Param, Post } from '@nestjs/common';
import { LogMethod } from '../common/log-method.decorator';
import { assertAuthorizedPathList, getMediaRoots } from '../common/media-roots';
import { UnsafePathError } from '../common/path-guard';
import { ImportService } from '../services/import';

@Controller('import')
export class ImportController {
  private readonly logger = new Logger(ImportController.name);
  constructor(
    private readonly importService: ImportService,
  ) { }

  @Post('task')
  @LogMethod()
  async createTask(@Body() body: any) {
    let { musicPath, audiobookPath, mvPath, cachePath, mode } = body;

    // 所有接受用户路径的接口都必须校验路径：只允许落在应用已获授权的目录内
    // （fnOS 部署时对应安装向导填写的存储池目录），拒绝 /、/etc、越界与穿越。
    const roots = getMediaRoots();
    try {
      const musicPaths = assertAuthorizedPathList(musicPath, roots.music, '音乐目录');
      const audiobookPaths = assertAuthorizedPathList(audiobookPath, roots.audiobook, '有声书目录');
      const mvPaths = assertAuthorizedPathList(mvPath, roots.mv, 'MV 目录');
      const cachePaths = assertAuthorizedPathList(cachePath, roots.cache, '缓存目录');

      console.log('Received import task with musicPaths:', musicPaths);

      const id = await this.importService.createTask(
        musicPaths,
        audiobookPaths,
        mvPaths,
        cachePaths[0],
        mode || 'incremental'
      );
      return { code: 200, message: 'success', data: { id } };
    } catch (error) {
      if (error instanceof UnsafePathError) {
        this.logger.warn(`Reject import task with invalid path: ${error.message}`);
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  @Get('tasks')
  @LogMethod()
  async getAllTasks() {
    const tasks = await this.importService.getAllTasks();
    return { code: 200, message: 'success', data: tasks };
  }

  @Get('task/:id')
  @LogMethod()
  async getTask(@Param('id') id: string) {
    const task = await this.importService.getTask(id);
    if (!task) {
      return { code: 404, message: 'Task not found' };
    }
    return { code: 200, message: 'success', data: task };
  }

  @Get('current-task')
  @LogMethod()
  async getRunningTask() {
    const task = await this.importService.getRunningTask();
    if (!task) {
      return { code: 404, message: 'No running task found' };
    }
    return { code: 200, message: 'success', data: task };
  }
}
