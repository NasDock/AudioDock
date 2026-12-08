import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { Track, TrackType } from '@soundx/db';
import { spawn } from 'child_process';
import { Request, Response } from 'express';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import {
  IErrorResponse,
  ILoadMoreData,
  INotFoundResponse,
  ISuccessResponse,
  ITableData,
} from 'src/common/const';
import { Public } from 'src/common/public.decorator';
import { allMediaRoots, getAppRuntimeRoots, getMediaRoots } from 'src/common/media-roots';
import { assertWithinRoots, UnsafePathError } from 'src/common/path-guard';
import { TrackPlaybackQuality, TrackService } from '../services/track';

@Controller()
export class TrackController {
  constructor(private readonly trackService: TrackService) { }

  @Get('/track/list')
  async getTrackList(): Promise<ISuccessResponse<Track[]> | IErrorResponse> {
    try {
      const trackList = await this.trackService.getTrackList();
      return {
        code: 200,
        message: 'success',
        data: trackList,
      };
    } catch (error) {
      return {
        code: 500,
        message: error,
      };
    }
  }

  @Get('/table-list')
  async getTrackTableList(
    @Query('pageSize') pageSize: any,
    @Query('current') current: any,
    @Query('type') type?: TrackType,
  ): Promise<ISuccessResponse<ITableData<Track[]>> | IErrorResponse> {
    try {
      const size = Number(pageSize);
      const cur = Number(current);
      const trackList = await this.trackService.getTrackTableList(
        size,
        cur,
      );
      const total = await this.trackService.trackCount(type);
      return {
        code: 200,
        message: 'success',
        data: {
          pageSize: size,
          current: cur,
          list: trackList,
          total,
        },
      };
    } catch (error) {
      return {
        code: 500,
        message: error,
      };
    }
  }

  @Get('/load-more')
  async loadMoreTrack(
    @Req() req: Request,
    @Query('pageSize') pageSize: any,
    @Query('loadCount') loadCount: any,
    @Query('type') type?: TrackType,
    @Query('sortBy') sortBy?: string,
  ): Promise<ISuccessResponse<ILoadMoreData<Track[]>> | IErrorResponse> {
    try {
      const userId = Number((req.user as any)?.userId);
      const size = Number(pageSize);
      const count = Number(loadCount);
      const trackList = await this.trackService.loadMoreTrack(
        size,
        count,
        type,
        userId,
        sortBy,
      );
      const total = await this.trackService.trackCount(type);
      return {
        code: 200,
        message: 'success',
        data: {
          pageSize: size,
          loadCount: count,
          list: trackList,
          total,
        },
      };
    } catch (error) {
      return {
        code: 500,
        message: error,
      };
    }
  }

  // 元数据写入需要凭证（JWT 或 access token），不允许匿名创建
  @Post('/track')
  async createTrack(
    @Body() track: Omit<Track, 'id'>,
  ): Promise<ISuccessResponse<Track> | IErrorResponse> {
    try {
      const trackInfo = await this.trackService.createTrack(track);
      return {
        code: 200,
        message: 'success',
        data: trackInfo,
      };
    } catch (error) {
      return {
        code: 500,
        message: error,
      };
    }
  }

  @Put('/track/:id')
  async updateTrack(
    @Param('id') id: string,
    @Body() track: Partial<Track>,
  ): Promise<ISuccessResponse<Track> | IErrorResponse> {
    try {
      const trackInfo = await this.trackService.updateTrack(
        parseInt(id),
        track,
      );
      return {
        code: 200,
        message: 'success',
        data: trackInfo,
      };
    } catch (error) {
      return {
        code: 500,
        message: error,
      };
    }
  }

  @Delete('/track/:id')
  async deleteTrack(
    @Param('id') id: string,
    @Query('deleteAlbum') deleteAlbum?: string,
  ): Promise<ISuccessResponse<boolean> | IErrorResponse> {
    try {
      const isSuccess = await this.trackService.deleteTrack(
        parseInt(id)
      );
      return {
        code: 200,
        message: 'success',
        data: isSuccess,
      };
    } catch (error) {
      return {
        code: 500,
        message: error,
      };
    }
  }

  @Get('/track/:id/deletion-impact')
  async getDeletionImpact(
    @Param('id') id: string,
  ): Promise<ISuccessResponse<{ isLastTrackInAlbum: boolean; albumName: string | null }> | IErrorResponse> {
    try {
      const impact = await this.trackService.checkDeletionImpact(parseInt(id));
      return {
        code: 200,
        message: 'success',
        data: impact,
      };
    } catch (error) {
      return {
        code: 500,
        message: error,
      };
    }
  }

  @Post('/track/batch-create')
  async createTracks(
    @Body() tracks: Omit<Track, 'id'>[],
  ): Promise<ISuccessResponse<boolean> | IErrorResponse> {
    try {
      const trackInfo = await this.trackService.createTracks(tracks);
      if (trackInfo) {
        return {
          code: 200,
          message: 'success',
          data: trackInfo,
        };
      } else {
        return {
          code: 500,
          message: '批量新增失败',
        };
      }
    } catch (error) {
      return {
        code: 500,
        message: error,
      };
    }
  }

  @Delete('/track/batch-delete')
  async deleteTracks(
    @Body() ids: number[],
  ): Promise<ISuccessResponse<boolean> | IErrorResponse> {
    try {
      const result = await this.trackService.deleteTracks(ids);
      if (result) {
        return {
          code: 200,
          message: 'success',
          data: result,
        };
      } else {
        return {
          code: 500,
          message: '批量删除失败',
        };
      }
    } catch (error) {
      return {
        code: 500,
        message: error,
      };
    }
  }

  @Get('/track/search')
  async searchTracks(
    @Query('keyword') keyword: string,
    @Query('type') type?: TrackType,
    @Query('limit') limit?: string,
  ): Promise<ISuccessResponse<Track[]> | IErrorResponse> {
    try {
      const limitNum = limit ? parseInt(limit, 10) : 10;
      const tracks = await this.trackService.searchTracks(keyword, type, limitNum);
      return {
        code: 200,
        message: 'success',
        data: tracks,
      };
    } catch (error) {
      return {
        code: 500,
        message: error,
      };
    }
  }
  @Get('/track/latest')
  async getLatestTracks(
    @Query('type') type?: TrackType,
    @Query('random') random?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<ISuccessResponse<Track[]> | IErrorResponse> {
    try {
      const isRandom = random === 'true';
      const limit = pageSize ? parseInt(pageSize, 10) : 8;
      const tracks = isRandom
        ? await this.trackService.getRandomTracks(type, limit)
        : await this.trackService.getLatestTracks(type, limit);
      return {
        code: 200,
        message: 'success',
        data: tracks,
      };
    } catch (error) {
      return {
        code: 500,
        message: error,
      };
    }
  }

  @Get('/track/recommend')
  async getRecommendedTracks(
    @Req() req: Request,
    @Query('type') type?: TrackType,
    @Query('pageSize') pageSize?: string,
    @Query('likeRatio') likeRatio?: string,
  ): Promise<ISuccessResponse<Track[]> | IErrorResponse> {
    try {
      const userId = (req.user as any)?.userId;
      const limit = pageSize ? parseInt(pageSize, 10) : 8;
      const ratio = likeRatio ? parseInt(likeRatio, 10) : 50;
      const tracks = await this.trackService.getRecommendedTracks(
        userId ? Number(userId) : null,
        type,
        limit,
        ratio,
      );
      return {
        code: 200,
        message: 'success',
        data: tracks,
      };
    } catch (error) {
      return {
        code: 500,
        message: error,
      };
    }
  }

  @Get('/track/artist')
  async getTracksByArtist(
    @Query('artist') artist: string,
    @Query('skip') skip?: string,
    @Query('pageSize') pageSize?: string,
    @Query('loadCount') loadCount?: string,
  ): Promise<ISuccessResponse<Track[] | { list: Track[]; total: number; hasMore: boolean; pageSize: number; loadCount: number }> | IErrorResponse> {
    try {
      const ps = Math.min(Math.max(1, Number(pageSize) || 100), 500);
      const skRaw = skip !== undefined ? Number(skip) : (Number(loadCount) || 0) * ps;
      const sk = Math.max(0, Number.isFinite(skRaw) ? skRaw : 0);
      const usePage = skip !== undefined || loadCount !== undefined;
      const result = await this.trackService.getTracksByArtist(artist, usePage ? sk : undefined, usePage ? ps : undefined);
      if (usePage) {
        const paged = result as { list: Track[]; total: number; hasMore: boolean };
        return {
          code: 200,
          message: 'success',
          data: {
            pageSize: ps,
            loadCount: Math.floor(sk / ps),
            list: paged.list,
            total: paged.total,
            hasMore: paged.hasMore,
          },
        };
      }
      return {
        code: 200,
        message: 'success',
        data: (result as { list: Track[] }).list,
      };
    } catch (error) {
      return {
        code: 500,
        message: error,
      };
    }
  }

  @Public()
  @Get('/track/:id/playback-qualities')
  async getPlaybackQualities(@Param('id') id: string): Promise<ISuccessResponse<any> | IErrorResponse | INotFoundResponse> {
    try {
      const track = await this.trackService.findById(parseInt(id));
      if (!track) {
        return { code: 404, message: 'Track not found' };
      }

      const profile = await this.trackService.getTrackPlaybackProfile(track);
      return {
        code: 200,
        message: 'success',
        data: profile,
      };
    } catch (error) {
      return {
        code: 500,
        message: error,
      };
    }
  }

  @Public()
  @Get('/track/stream/:id')
  async streamTrack(
    @Param('id') id: string,
    @Query('quality') quality: TrackPlaybackQuality | undefined,
    @Res() res: Response,
    @Req() req: Request,
  ) {
    try {
      const track = await this.trackService.findById(parseInt(id));
      if (!track) {
        return res.status(HttpStatus.NOT_FOUND).send('Track not found');
      }

      // Handle .strm (URL) tracks - Proxy instead of Redirect to bypass CORS/ATS issues
      if (track.path.startsWith('http')) {
        return this.proxyStream(track.path, req, res);
      }

      const playbackProfile = await this.trackService.getTrackPlaybackProfile(track);
      const requestedQuality = quality && playbackProfile.options.some(option => option.quality === quality)
        ? quality
        : playbackProfile.defaultQuality;

      const playbackFile = await this.trackService.resolvePlaybackFile(track, requestedQuality);
      let filePath = playbackFile.filePath;
      
      // Fallback for .strm files that were incorrectly saved as local paths
      if ((!filePath || !fs.existsSync(filePath)) && track.path.includes('.strm')) {
          // If the DB path is a local URL like /music/..., get the actual disk path
          const resolvedFilePath = await this.trackService.getFilePath(track.path);
          if (resolvedFilePath) {
            filePath = resolvedFilePath;
          }
      }

      if (!filePath || !fs.existsSync(filePath)) {
        console.warn(`[Stream] File not found: ${track.path} (Resolved: ${filePath})`);
        return res.status(HttpStatus.NOT_FOUND).send('File not found');
      }

      // 播放前确认文件落在应用已获授权的目录内（媒体目录 + 应用自有缓存目录），
      // 防止库里的路径被篡改后读取到授权范围之外的文件。
      try {
        assertWithinRoots(
          filePath,
          [...allMediaRoots(getMediaRoots()), ...getAppRuntimeRoots()],
        );
      } catch (error) {
        if (error instanceof UnsafePathError) {
          console.warn(`[Stream] Reject path outside authorized roots: ${filePath}`);
          return res.status(HttpStatus.FORBIDDEN).send('Path not allowed');
        }
        throw error;
      }

      const ext = path.extname(filePath).toLowerCase();

      if (playbackFile.contentType) {
        res.setHeader('Content-Type', playbackFile.contentType);
      }

      // If it's a .strm file stored as a local path, read it and proxy
      if (ext === '.strm') {
          const url = fs.readFileSync(filePath, 'utf-8').trim();
          if (url.startsWith('http')) {
              console.log(`[Stream] Re-routing local .strm file to proxy: ${url}`);
              return this.proxyStream(url, req, res);
          } else if (url.startsWith('/')) {
              // Potential relative path or Alist path
              console.warn(`[Stream] .strm file contains relative path "${url}". .strm files should ideally contain full http(s) URLs.`);
              // If it's an Alist path, maybe it can be resolved if Alist is on same host
              // For now, return error as we don't know the base URL
              return res.status(HttpStatus.BAD_REQUEST).send('Invalid .strm content: full URL required');
          }
      }
      
      // If it's a video file or problematic format, use ffmpeg to extract audio
      if (ext === '.mp4' || ext === '.mkv' || ext === '.avi') {
         res.setHeader('Content-Type', 'audio/mpeg');
         const ffmpeg = spawn('ffmpeg', [
           '-i', filePath,
           '-vn',              // No video
           '-acodec', 'libmp3lame', // Transcode to mp3
           '-ab', '128k',      // 128kbps is enough for preview/audio
           '-f', 'mp3',
           'pipe:1'            // Output to stdout
         ]);

         ffmpeg.stdout.pipe(res);

         ffmpeg.on('error', (err) => {
           console.error('FFmpeg error:', err);
           if (!res.headersSent) res.status(500).send('Streaming failed');
         });

         res.on('close', () => {
           ffmpeg.kill();
         });
         return;
      }

      // Normal audio file: provide range support via express
      // Use root option for absolute paths to ensure Express handles it correctly
      // 秒播优化：音频文件内容不可变（同一 track.id 对应同一文件），
      // 加 Cache-Control 让浏览器/播放器做 HTTP 层缓存，二次播放直接命中。
      // max-age=86400（1天）足够覆盖正常听歌周期，同时避免永久缓存导致文件更新后客户端拿旧版。
      // 注意：仅普通音频文件加此头；ffmpeg 实时转码路径（上方）和 STRM 代理路径（proxyStream）不加，
      // 前者内容每次重新生成，后者缓存策略由上游决定。
      res.setHeader('Cache-Control', 'public, max-age=86400');
      const rootPath = path.isAbsolute(filePath) ? '/' : undefined;
      return res.sendFile(filePath, { root: rootPath });
      
    } catch (error) {
      console.error('Stream error:', error);
      if (!res.headersSent) res.status(500).send('Internal server error');
    }
  }

  private proxyStream(url: string, req: Request, res: Response, redirectCount = 0) {
    if (redirectCount > 5) {
        console.error('[Stream] Too many redirects for:', url);
        return res.status(500).send('Too many redirects');
    }

    const client = url.startsWith('https') ? https : http;
    
    const headers: any = {};
    if (req.headers.range) {
      headers['range'] = req.headers.range;
    }
    if (req.headers['user-agent']) {
      headers['user-agent'] = req.headers['user-agent'];
    }

    const proxyReq = client.get(url, { headers }, (proxyRes) => {
      // Handle Redirects
      if (proxyRes.statusCode && proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && proxyRes.headers.location) {
          let location = proxyRes.headers.location;
          if (!location.startsWith('http')) {
              const parsed = new URL(url);
              location = `${parsed.protocol}//${parsed.host}${location}`;
          }
          console.log(`[Stream] Following redirect: ${url} -> ${location}`);
          return this.proxyStream(location, req, res, redirectCount + 1);
      }

      // Pass back headers from target to client
      const headersToPass = [
        'content-type',
        'content-length',
        'accept-ranges',
        'content-range',
        'cache-control'
      ];

      let hasContentType = false;
      headersToPass.forEach(h => {
        if (proxyRes.headers[h]) {
          res.setHeader(h, proxyRes.headers[h] as string);
          if (h === 'content-type') hasContentType = true;
        }
      });

      // Force a content type if missing to help player
      if (!hasContentType) {
          res.setHeader('Content-Type', 'audio/mpeg');
      }

      res.writeHead(proxyRes.statusCode || 200);
      proxyRes.pipe(res);
    });

    proxyReq.on('error', (err) => {
      console.error('STRM Proxy error:', err);
      if (!res.headersSent) res.status(500).send('Streaming failed');
    });

    res.on('close', () => {
      proxyReq.destroy();
    });
  }
}
