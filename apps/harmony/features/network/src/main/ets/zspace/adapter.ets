import { Logger } from 'audiodock_common';
import type { LoadMoreResp } from '../types';
import type { TrackDto, PlaybackQualityProfile, PlaybackQualityOption } from '../api/track';
import type { AlbumDto, AlbumTracksResp } from '../api/album';
import type { ArtistDto } from '../api/artist';
import type { PlaylistDto } from '../api/playlist';
import type { TrackLikeItem, AlbumLikeItem, TrackHistoryItem } from '../api/userData';
import { zspaceClient, ZspaceQuery, ZspaceForm } from './client';
import type { ZspaceClient } from './client';
import {
  mapZspaceAlbums, mapZspaceArtists, mapZspacePlaylist, mapZspacePlaylists, mapZspaceTracks,
  zspaceTimeToIso,
} from './mapper';
import {
  albumSortToZspace, fetchAllPages, fetchPageSlice, trackSortToZspace,
} from './query';
import type { ZspaceSort, ZspaceSlice } from './query';
import type {
  ZspaceAlbum, ZspaceArtist, ZspaceCreatedPlaylist, ZspaceLatestData, ZspaceLyricsData,
  ZspacePage, ZspacePlaylist, ZspaceTrack,
} from './types';

const TAG = 'ZspaceAdapter';
const NOT_SUPPORTED: string = '极空间音乐数据源不支持该操作';

interface SongSlice {
  list: TrackDto[];
  total: number;
  hasMore: boolean;
}

interface AlbumSlice {
  list: AlbumDto[];
  total: number;
  hasMore: boolean;
}

interface ArtistSlice {
  list: ArtistDto[];
  total: number;
  hasMore: boolean;
}

function pageList<T>(page: ZspacePage<T> | null | undefined): T[] {
  if (page === null || page === undefined) return [];
  if (page.list === undefined || page.list === null) return [];
  return page.list;
}

/**
 * 极空间音乐数据源适配器（hm 侧）。
 *
 * 方法签名对齐 features_network 里 trackApi / albumApi / artistApi / playlistApi /
 * userDataApi 的读接口，API 实现只要判一次数据源就能直接转调。
 *
 * 能力差异（对齐 packages/services）：
 * - 无 MV / 有声书 / 服务端搜索记录 / 专辑历史；上传封面、头像不支持；
 * - 有专辑收藏（/favorite/album/list）；
 * - 极空间没有服务端单曲详情接口，getById 复用列表阶段缓存（按调用点来自列表）。
 */
export class ZspaceAdapter {
  private client: ZspaceClient;
  /** trackById 兜底缓存：列表映射过的 DTO 直接复用（含已解析的 path） */
  private cache: Map<string, TrackDto> = new Map<string, TrackDto>();

  constructor(client: ZspaceClient) {
    this.client = client;
  }

  isReady(): boolean {
    return this.client.isReady();
  }

  getClient(): ZspaceClient {
    return this.client;
  }

  private userId(): string {
    const uid: string = this.client.getUserId();
    return uid.length > 0 ? uid : 'zspace-user';
  }

  private remember(list: TrackDto[]): TrackDto[] {
    for (let i = 0; i < list.length; i++) {
      this.cache.set(list[i].id, list[i]);
    }
    if (this.cache.size > 800) {
      const keys: string[] = [];
      this.cache.forEach((value: TrackDto, key: string): void => {
        keys.push(key);
      });
      const drop: number = keys.length - 600;
      for (let i = 0; i < drop; i++) this.cache.delete(keys[i]);
    }
    return list;
  }

  /** 先并发预解析 OP 播放直链，再同步映射（列表场景不逐个阻塞） */
  private async mapTracks(list: ZspaceTrack[]): Promise<TrackDto[]> {
    const paths: string[] = [];
    for (let i = 0; i < list.length; i++) {
      const p: string | undefined = list[i].song_path;
      if (p !== undefined && p !== null && p.length > 0) paths.push(p);
    }
    if (paths.length > 0) {
      await this.client.prefetchPlayUrls(paths);
    }
    return this.remember(mapZspaceTracks(list, this.client, this.userId()));
  }

  private paged<T>(pageSize: number, loadCount: number, list: T[], total: number): LoadMoreResp<T> {
    const resp: LoadMoreResp<T> = {
      pageSize: pageSize,
      loadCount: loadCount,
      total: total,
      list: list,
    };
    return resp;
  }

  // -------------------------------------------------------------------- 查询

  private querySongs(
    page: number,
    pageSize: number,
    filterType: string,
    filterValue: string,
    sort: ZspaceSort,
  ): Promise<ZspacePage<ZspaceTrack>> {
    const form: ZspaceForm = new ZspaceForm()
      .set('page', page)
      .set('page_size', pageSize)
      .set('filter_type', filterType)
      .set('filter_value', filterValue)
      .set('sort_field', sort.sort_field)
      .set('order', sort.order);
    return this.client.musicPost<ZspacePage<ZspaceTrack>>('/song/list', form);
  }

  private queryAlbums(
    page: number,
    pageSize: number,
    filterType: string,
    filterValue: string,
    sort: ZspaceSort,
  ): Promise<ZspacePage<ZspaceAlbum>> {
    const query: ZspaceQuery = new ZspaceQuery()
      .set('page', page)
      .set('page_size', pageSize)
      .set('filter_type', filterType)
      .set('filter_value', filterValue)
      .set('sort_field', sort.sort_field)
      .set('order', sort.order);
    return this.client.musicGet<ZspacePage<ZspaceAlbum>>('/album/list', query);
  }

  private queryArtists(
    page: number,
    pageSize: number,
    filterType: string,
    filterValue: string,
  ): Promise<ZspacePage<ZspaceArtist>> {
    const query: ZspaceQuery = new ZspaceQuery()
      .set('page', page)
      .set('page_size', pageSize)
      .set('filter_type', filterType)
      .set('filter_value', filterValue)
      .set('sort_field', 'artist_index')
      .set('order', 'asc');
    return this.client.musicGet<ZspacePage<ZspaceArtist>>('/artist/list', query);
  }

  private async sliceSongs(
    skip: number,
    pageSize: number,
    filterType: string,
    filterValue: string,
    sort: ZspaceSort,
  ): Promise<SongSlice> {
    const result: ZspaceSlice<ZspaceTrack> = await fetchPageSlice<ZspaceTrack>(
      (page: number, size: number): Promise<ZspacePage<ZspaceTrack>> =>
        this.querySongs(page, size, filterType, filterValue, sort),
      skip,
      pageSize,
    );
    const list: TrackDto[] = await this.mapTracks(result.items);
    const slice: SongSlice = { list: list, total: result.total, hasMore: result.hasMore };
    return slice;
  }

  private async sliceAlbums(
    skip: number,
    pageSize: number,
    filterType: string,
    filterValue: string,
    sort: ZspaceSort,
  ): Promise<AlbumSlice> {
    const result: ZspaceSlice<ZspaceAlbum> = await fetchPageSlice<ZspaceAlbum>(
      (page: number, size: number): Promise<ZspacePage<ZspaceAlbum>> =>
        this.queryAlbums(page, size, filterType, filterValue, sort),
      skip,
      pageSize,
    );
    const list: AlbumDto[] = mapZspaceAlbums(result.items, this.client);
    const slice: AlbumSlice = { list: list, total: result.total, hasMore: result.hasMore };
    return slice;
  }

  private async sliceArtists(skip: number, pageSize: number): Promise<ArtistSlice> {
    const result: ZspaceSlice<ZspaceArtist> = await fetchPageSlice<ZspaceArtist>(
      (page: number, size: number): Promise<ZspacePage<ZspaceArtist>> =>
        this.queryArtists(page, size, '', ''),
      skip,
      pageSize,
    );
    const list: ArtistDto[] = mapZspaceArtists(result.items, this.client);
    const slice: ArtistSlice = { list: list, total: result.total, hasMore: result.hasMore };
    return slice;
  }

  // -------------------------------------------------------------------- 曲目

  async trackList(): Promise<TrackDto[]> {
    const page: ZspacePage<ZspaceTrack> = await this.querySongs(1, 200, '', '', trackSortToZspace());
    return this.mapTracks(pageList<ZspaceTrack>(page));
  }

  async trackLoadMore(pageSize: number, loadCount: number, sortBy: string): Promise<LoadMoreResp<TrackDto>> {
    const size: number = Math.max(1, pageSize > 0 ? pageSize : 1);
    const skip: number = Math.max(0, loadCount > 0 ? loadCount : 0);
    const slice: SongSlice = await this.sliceSongs(skip, size, '', '', trackSortToZspace(sortBy));
    return this.paged<TrackDto>(size, skip + slice.list.length, slice.list, slice.total);
  }

  /**
   * 单曲：极空间没有单曲详情接口，命中列表缓存直接返回；
   * 缓存未命中时尝试用搜索接口按 ID 兜底一次，仍失败则抛可读错误。
   */
  async trackById(id: string): Promise<TrackDto> {
    const hit: TrackDto | undefined = this.cache.get(id);
    if (hit !== undefined) return hit;
    try {
      const form: ZspaceForm = new ZspaceForm()
        .set('page', 1)
        .set('page_size', 50)
        .set('filter_type', 'search_song')
        .set('filter_value', id)
        .set('sort_field', 'title')
        .set('order', 'asc');
      const page: ZspacePage<ZspaceTrack> = await this.client.musicPost<ZspacePage<ZspaceTrack>>('/song/list', form);
      const list: ZspaceTrack[] = pageList<ZspaceTrack>(page);
      for (let i = 0; i < list.length; i++) {
        if (`${list[i].song_id}` === id) {
          const mapped: TrackDto[] = await this.mapTracks([list[i]]);
          if (mapped.length > 0) return mapped[0];
        }
      }
    } catch (e) {
      Logger.w(TAG, `trackById fallback failed id=${id}: ${String(e)}`);
    }
    throw new Error('极空间音乐中找不到该曲目');
  }

  async trackLatest(pageSize: number, random?: boolean): Promise<TrackDto[]> {
    const size: number = Math.max(1, pageSize > 0 ? pageSize : 20);
    let raws: ZspaceTrack[] = [];
    try {
      const data: ZspaceLatestData = await this.client.musicGet<ZspaceLatestData>('/song/latest');
      if (data !== null && data !== undefined && data.song !== undefined && data.song !== null) {
        raws = data.song;
      }
    } catch (e) {
      raws = [];
    }
    if (raws.length === 0) {
      const page: ZspacePage<ZspaceTrack> = await this.querySongs(1, size, '', '', trackSortToZspace());
      return this.mapTracks(pageList<ZspaceTrack>(page));
    }
    const copy: ZspaceTrack[] = raws.slice();
    if (random === true) {
      for (let i = copy.length - 1; i > 0; i--) {
        const j: number = Math.floor(Math.random() * (i + 1));
        const tmp: ZspaceTrack = copy[i];
        copy[i] = copy[j];
        copy[j] = tmp;
      }
    }
    const slice: ZspaceTrack[] = copy.slice(0, size);
    return this.mapTracks(slice);
  }

  async trackSearch(keyword: string, limit: number): Promise<TrackDto[]> {
    const q: string = (keyword || '').trim();
    if (q.length === 0) return [];
    const size: number = Math.min(500, Math.max(1, limit));
    const form: ZspaceForm = new ZspaceForm()
      .set('page', 1)
      .set('page_size', size)
      .set('filter_type', 'search_song')
      .set('filter_value', q)
      .set('sort_field', 'title')
      .set('order', 'asc');
    const page: ZspacePage<ZspaceTrack> = await this.client.musicPost<ZspacePage<ZspaceTrack>>('/song/list', form);
    return this.mapTracks(pageList<ZspaceTrack>(page));
  }

  async tracksByArtist(artist: string, skip: number, pageSize: number): Promise<LoadMoreResp<TrackDto>> {
    const keyword: string = (artist || '').trim();
    const size: number = Math.max(1, pageSize > 0 ? pageSize : 1);
    const safeSkip: number = Math.max(0, skip > 0 ? skip : 0);
    if (keyword.length === 0) {
      return this.paged<TrackDto>(size, 0, [], 0);
    }
    const slice: SongSlice = await this.sliceSongs(
      safeSkip,
      size,
      'artist',
      keyword,
      trackSortToZspace(),
    );
    return this.paged<TrackDto>(size, safeSkip + slice.list.length, slice.list, slice.total);
  }

  /** 专辑内曲目：拉全专辑后按碟号+音轨号（或标题）本地排序切片 */
  async albumTracks(
    albumId: string,
    pageSize: number,
    skip: number,
    sort: string,
    sortBy: string,
  ): Promise<AlbumTracksResp> {
    const size: number = Math.max(1, pageSize > 0 ? pageSize : 1);
    const safeSkip: number = Math.max(0, skip > 0 ? skip : 0);
    const raws: ZspaceTrack[] = await fetchAllPages<ZspaceTrack>(
      (page: number, pageSizeIn: number): Promise<ZspacePage<ZspaceTrack>> =>
        this.querySongs(page, pageSizeIn, 'album', albumId, { sort_field: 'title', order: 'asc' }),
    );
    const dir: number = sort === 'desc' ? -1 : 1;
    const byTitle: boolean = sortBy.length > 0 &&
      sortBy !== 'index' && sortBy !== 'id' && sortBy !== 'episodeNumber' && sortBy !== 'track';
    const sorted: ZspaceTrack[] = raws.slice();
    sorted.sort((a: ZspaceTrack, b: ZspaceTrack): number => {
      if (byTitle) {
        const ta: string = a.song_title !== undefined ? a.song_title : '';
        const tb: string = b.song_title !== undefined ? b.song_title : '';
        return dir * ta.localeCompare(tb);
      }
      const discA: number = Number(a.song_disc) || 1;
      const discB: number = Number(b.song_disc) || 1;
      if (discA !== discB) return dir * (discA - discB);
      return dir * ((Number(a.song_track) || 0) - (Number(b.song_track) || 0));
    });
    const slice: ZspaceTrack[] = sorted.slice(safeSkip, safeSkip + size);
    const list: TrackDto[] = await this.mapTracks(slice);
    const resp: AlbumTracksResp = { list: list, total: sorted.length };
    return resp;
  }

  async playlistTracks(playlistId: string, skip: number, pageSize: number): Promise<LoadMoreResp<TrackDto>> {
    const size: number = Math.max(1, pageSize > 0 ? pageSize : 1);
    const safeSkip: number = Math.max(0, skip > 0 ? skip : 0);
    const result: ZspaceSlice<ZspaceTrack> = await fetchPageSlice<ZspaceTrack>(
      (page: number, pageSizeIn: number): Promise<ZspacePage<ZspaceTrack>> =>
        this.client.musicGet<ZspacePage<ZspaceTrack>>(
          '/playlist/record/list',
          new ZspaceQuery()
            .set('playlist_id', playlistId)
            .set('page', page)
            .set('page_size', pageSizeIn),
        ),
      safeSkip,
      size,
    );
    const list: TrackDto[] = await this.mapTracks(result.items);
    return this.paged<TrackDto>(size, safeSkip + list.length, list, result.total);
  }

  /** 音质档位：极空间直接给 OP 无损原流，只展示「原音质」一项 */
  playbackQualities(): PlaybackQualityProfile {
    const option: PlaybackQualityOption = {
      quality: 'lossless',
      label: '原音质',
      codec: '',
      bitrate: '',
    };
    const profile: PlaybackQualityProfile = {
      defaultQuality: 'lossless',
      options: [option],
    };
    return profile;
  }

  /** 同步兜底：返回列表阶段预解析并缓存的直链（正常路径走 track.path，不会调到这里） */
  streamUrl(id: string): string {
    const hit: TrackDto | undefined = this.cache.get(id);
    if (hit !== undefined && hit.path !== undefined) return hit.path;
    return '';
  }

  async lyrics(id: string): Promise<string> {
    try {
      const data: ZspaceLyricsData = await this.client.musicGet<ZspaceLyricsData>(
        '/song/info/lyrics',
        new ZspaceQuery().set('song_id', id),
      );
      const text: string | undefined = data !== null && data !== undefined ? data.song_lyrics : undefined;
      return text !== undefined && text !== null && text.trim().length > 0 ? text : '';
    } catch (e) {
      Logger.w(TAG, `获取歌词失败 id=${id}: ${String(e)}`);
      return '';
    }
  }

  // ---------------------------------------------------------------- 收藏/历史

  async likeTrack(id: string): Promise<void> {
    const form: ZspaceForm = new ZspaceForm()
      .set('favorite_type', 'song')
      .setArray('favorite_content', [id]);
    await this.client.musicPost<Object>('/favorite/add', form);
  }

  async unlikeTrack(id: string): Promise<void> {
    const form: ZspaceForm = new ZspaceForm()
      .set('favorite_type', 'song')
      .setArray('favorite_content', [id]);
    await this.client.musicPost<Object>('/favorite/delete', form);
  }

  async favoriteTracks(loadCount: number, pageSize: number): Promise<LoadMoreResp<TrackLikeItem>> {
    const size: number = Math.max(1, pageSize > 0 ? pageSize : 1);
    const skip: number = Math.max(0, loadCount > 0 ? loadCount : 0);
    const result: ZspaceSlice<ZspaceTrack> = await fetchPageSlice<ZspaceTrack>(
      (page: number, pageSizeIn: number): Promise<ZspacePage<ZspaceTrack>> =>
        this.client.musicGet<ZspacePage<ZspaceTrack>>(
          '/favorite/song/list',
          new ZspaceQuery().set('page', page).set('page_size', pageSizeIn).set('source', 2),
        ),
      skip,
      size,
    );
    const tracks: TrackDto[] = await this.mapTracks(result.items);
    const items: TrackLikeItem[] = [];
    for (let i = 0; i < tracks.length; i++) {
      const item: TrackLikeItem = {
        id: `${tracks[i].id}:favorite`,
        trackId: tracks[i].id,
        createdAt: new Date().toISOString(),
        track: tracks[i],
      };
      items.push(item);
    }
    return this.paged<TrackLikeItem>(size, skip + items.length, items, result.total);
  }

  async likeAlbum(id: string): Promise<void> {
    const form: ZspaceForm = new ZspaceForm()
      .set('favorite_type', 'album')
      .setArray('favorite_content', [id]);
    await this.client.musicPost<Object>('/favorite/add', form);
  }

  async unlikeAlbum(id: string): Promise<void> {
    const form: ZspaceForm = new ZspaceForm()
      .set('favorite_type', 'album')
      .setArray('favorite_content', [id]);
    await this.client.musicPost<Object>('/favorite/delete', form);
  }

  async favoriteAlbums(loadCount: number, pageSize: number): Promise<LoadMoreResp<AlbumLikeItem>> {
    const size: number = Math.max(1, pageSize > 0 ? pageSize : 1);
    const skip: number = Math.max(0, loadCount > 0 ? loadCount : 0);
    const result: ZspaceSlice<ZspaceAlbum> = await fetchPageSlice<ZspaceAlbum>(
      (page: number, pageSizeIn: number): Promise<ZspacePage<ZspaceAlbum>> =>
        this.client.musicGet<ZspacePage<ZspaceAlbum>>(
          '/favorite/album/list',
          new ZspaceQuery().set('page', page).set('page_size', pageSizeIn).set('source', 2),
        ),
      skip,
      size,
    );
    const albums: AlbumDto[] = mapZspaceAlbums(result.items, this.client);
    const items: AlbumLikeItem[] = [];
    for (let i = 0; i < albums.length; i++) {
      const item: AlbumLikeItem = {
        id: `${albums[i].id}:favorite`,
        albumId: albums[i].id,
        createdAt: new Date().toISOString(),
        album: albums[i],
      };
      items.push(item);
    }
    return this.paged<AlbumLikeItem>(size, skip + items.length, items, result.total);
  }

  /** 播放上报：极空间历史进度单位是毫秒（hm 侧 progress 也是毫秒，直接透传） */
  async reportPlay(trackId: string, progress: number): Promise<void> {
    try {
      const form: ZspaceForm = new ZspaceForm()
        .set('song_id', trackId)
        .set('song_progress', Math.max(0, Math.round(progress > 0 ? progress : 0)));
      await this.client.musicPost<Object>('/history/record/add', form);
    } catch (e) {
      // 历史写入失败不影响播放
      Logger.w(TAG, `上报播放历史失败: ${String(e)}`);
    }
  }

  async trackHistory(loadCount: number, pageSize: number): Promise<LoadMoreResp<TrackHistoryItem>> {
    const size: number = Math.max(1, pageSize > 0 ? pageSize : 1);
    const skip: number = Math.max(0, loadCount > 0 ? loadCount : 0);
    const result: ZspaceSlice<ZspaceTrack> = await fetchPageSlice<ZspaceTrack>(
      (page: number, pageSizeIn: number): Promise<ZspacePage<ZspaceTrack>> =>
        this.client.musicGet<ZspacePage<ZspaceTrack>>(
          '/history/song',
          new ZspaceQuery().set('page', page).set('page_size', pageSizeIn),
        ),
      skip,
      size,
    );
    const tracks: TrackDto[] = await this.mapTracks(result.items);
    const items: TrackHistoryItem[] = [];
    for (let i = 0; i < tracks.length; i++) {
      const raw: ZspaceTrack | undefined = result.items[i];
      const item: TrackHistoryItem = {
        id: `${tracks[i].id}-${skip + i}`,
        trackId: tracks[i].id,
        listenedAt: raw !== undefined ? zspaceTimeToIso(raw.song_progress_update) : undefined,
        track: tracks[i],
      };
      const progressMs: number = raw !== undefined ? Number(raw.song_progress) : 0;
      if (!isNaN(progressMs) && progressMs > 0) {
        item.progress = Math.round(progressMs / 1000);
      }
      items.push(item);
    }
    return this.paged<TrackHistoryItem>(size, skip + items.length, items, result.total);
  }

  async latestHistory(): Promise<TrackHistoryItem | null> {
    try {
      const page: ZspacePage<ZspaceTrack> = await this.client.musicGet<ZspacePage<ZspaceTrack>>(
        '/history/song',
        new ZspaceQuery().set('page', 1).set('page_size', 1),
      );
      const raws: ZspaceTrack[] = pageList<ZspaceTrack>(page);
      if (raws.length === 0) return null;
      const tracks: TrackDto[] = await this.mapTracks([raws[0]]);
      if (tracks.length === 0) return null;
      const item: TrackHistoryItem = {
        id: `${tracks[0].id}-latest`,
        trackId: tracks[0].id,
        listenedAt: zspaceTimeToIso(raws[0].song_progress_update),
        track: tracks[0],
      };
      const progressMs: number = Number(raws[0].song_progress);
      if (!isNaN(progressMs) && progressMs > 0) {
        item.progress = Math.round(progressMs / 1000);
      }
      return item;
    } catch (e) {
      Logger.w(TAG, `获取最近播放失败: ${String(e)}`);
      return null;
    }
  }

  // -------------------------------------------------------------------- 专辑

  async albumLoadMore(pageSize: number, loadCount: number, sortBy: string): Promise<LoadMoreResp<AlbumDto>> {
    const size: number = Math.max(1, pageSize > 0 ? pageSize : 1);
    const skip: number = Math.max(0, loadCount > 0 ? loadCount : 0);
    const slice: AlbumSlice = await this.sliceAlbums(
      skip, size, '', '', albumSortToZspace(sortBy),
    );
    return this.paged<AlbumDto>(size, skip + slice.list.length, slice.list, slice.total);
  }

  async albumList(): Promise<AlbumDto[]> {
    const page: ZspacePage<ZspaceAlbum> = await this.queryAlbums(1, 200, '', '', albumSortToZspace());
    return mapZspaceAlbums(pageList<ZspaceAlbum>(page), this.client);
  }

  async albumById(id: string): Promise<AlbumDto> {
    const raw: ZspaceAlbum = await this.client.musicGet<ZspaceAlbum>(
      '/album/info',
      new ZspaceQuery().set('album_id', id),
    );
    if (raw === null || raw === undefined || raw.album_id === undefined) {
      throw new Error('极空间音乐中找不到该专辑');
    }
    return mapZspaceAlbums([raw], this.client)[0];
  }

  async albumsByArtist(artist: string): Promise<AlbumDto[]> {
    const keyword: string = (artist || '').trim();
    if (keyword.length === 0) return [];
    let raws: ZspaceAlbum[] = await fetchAllPages<ZspaceAlbum>(
      (page: number, pageSize: number): Promise<ZspacePage<ZspaceAlbum>> =>
        this.queryAlbums(page, pageSize, 'artist', keyword, albumSortToZspace()),
    );
    if (raws.length === 0) {
      try {
        raws = await fetchAllPages<ZspaceAlbum>(
          (page: number, pageSize: number): Promise<ZspacePage<ZspaceAlbum>> =>
            this.queryAlbums(page, pageSize, 'artist_id', keyword, albumSortToZspace()),
        );
      } catch (e) {
        raws = [];
      }
    }
    return mapZspaceAlbums(raws, this.client);
  }

  async albumLatest(pageSize: number): Promise<AlbumDto[]> {
    const size: number = Math.max(1, pageSize > 0 ? pageSize : 20);
    const sort: ZspaceSort = { sort_field: 'date', order: 'desc' };
    const page: ZspacePage<ZspaceAlbum> = await this.queryAlbums(1, size, '', '', sort);
    return mapZspaceAlbums(pageList<ZspaceAlbum>(page), this.client);
  }

  async albumSearch(keyword: string, limit: number): Promise<AlbumDto[]> {
    const q: string = (keyword || '').trim();
    if (q.length === 0) return [];
    const size: number = Math.min(500, Math.max(1, limit));
    const page: ZspacePage<ZspaceAlbum> = await this.client.musicGet<ZspacePage<ZspaceAlbum>>(
      '/album/list',
      new ZspaceQuery()
        .set('page', 1)
        .set('page_size', size)
        .set('filter_type', 'search_album')
        .set('filter_value', q)
        .set('sort_field', 'album')
        .set('order', 'asc'),
    );
    return mapZspaceAlbums(pageList<ZspaceAlbum>(page), this.client);
  }

  // -------------------------------------------------------------------- 歌手

  async artistLoadMore(pageSize: number, loadCount: number, sortBy: string): Promise<LoadMoreResp<ArtistDto>> {
    const size: number = Math.max(1, pageSize > 0 ? pageSize : 1);
    const skip: number = Math.max(0, loadCount > 0 ? loadCount : 0);
    const slice: ArtistSlice = await this.sliceArtists(skip, size);
    return this.paged<ArtistDto>(size, skip + slice.list.length, slice.list, slice.total);
  }

  async artistList(): Promise<ArtistDto[]> {
    const raws: ZspaceArtist[] = await fetchAllPages<ZspaceArtist>(
      (page: number, pageSize: number): Promise<ZspacePage<ZspaceArtist>> =>
        this.queryArtists(page, pageSize, '', ''),
    );
    return mapZspaceArtists(raws, this.client);
  }

  async artistById(id: string): Promise<ArtistDto> {
    const raw: ZspaceArtist = await this.client.musicGet<ZspaceArtist>(
      '/artist/info',
      new ZspaceQuery().set('artist_id', id),
    );
    if (raw === null || raw === undefined) {
      throw new Error('极空间音乐中找不到该歌手');
    }
    return mapZspaceArtists([raw], this.client)[0];
  }

  async artistLatest(pageSize: number): Promise<ArtistDto[]> {
    if (pageSize > 0) {
      const slice: ArtistSlice = await this.sliceArtists(0, pageSize);
      return slice.list;
    }
    const raws: ZspaceArtist[] = await fetchAllPages<ZspaceArtist>(
      (page: number, size: number): Promise<ZspacePage<ZspaceArtist>> =>
        this.queryArtists(page, size, '', ''),
    );
    return mapZspaceArtists(raws, this.client);
  }

  async artistSearch(keyword: string, limit: number): Promise<ArtistDto[]> {
    const q: string = (keyword || '').trim();
    if (q.length === 0) return [];
    const size: number = Math.min(500, Math.max(1, limit));
    const page: ZspacePage<ZspaceArtist> = await this.client.musicGet<ZspacePage<ZspaceArtist>>(
      '/artist/list',
      new ZspaceQuery()
        .set('page', 1)
        .set('page_size', size)
        .set('filter_type', 'search_artist')
        .set('filter_value', q)
        .set('sort_field', 'artist_index')
        .set('order', 'asc'),
    );
    return mapZspaceArtists(pageList<ZspaceArtist>(page), this.client);
  }

  // -------------------------------------------------------------------- 歌单

  async playlists(): Promise<PlaylistDto[]> {
    const raws: ZspacePlaylist[] = await fetchAllPages<ZspacePlaylist>(
      (page: number, pageSize: number): Promise<ZspacePage<ZspacePlaylist>> =>
        this.client.musicGet<ZspacePage<ZspacePlaylist>>(
          '/playlist/list',
          new ZspaceQuery().set('page', page).set('page_size', pageSize),
        ),
    );
    return mapZspacePlaylists(raws, this.client);
  }

  async playlistById(id: string): Promise<PlaylistDto> {
    const raw: ZspacePlaylist = await this.client.musicGet<ZspacePlaylist>(
      '/playlist/info',
      new ZspaceQuery().set('playlist_id', id),
    );
    if (raw === null || raw === undefined || raw.playlist_id === undefined) {
      const fallback: ZspacePlaylist = { playlist_id: id, playlist_name: '歌单' };
      return mapZspacePlaylist(fallback, this.client);
    }
    return mapZspacePlaylist(raw, this.client);
  }

  async createPlaylist(name: string): Promise<PlaylistDto> {
    const trimmed: string = (name || '').trim();
    const form: ZspaceForm = new ZspaceForm().set('playlist_name', trimmed);
    const data: ZspaceCreatedPlaylist = await this.client.musicPost<ZspaceCreatedPlaylist>('/playlist/add', form);
    const playlistId: string | number = data !== null && data !== undefined && data.playlist_id !== undefined
      ? data.playlist_id
      : `tmp-${Date.now()}`;
    const raw: ZspacePlaylist = {
      playlist_id: playlistId,
      playlist_name: trimmed,
      song_count: 0,
    };
    return mapZspacePlaylist(raw, this.client);
  }

  async renamePlaylist(id: string, name: string): Promise<PlaylistDto> {
    const form: ZspaceForm = new ZspaceForm()
      .set('playlist_id', id)
      .set('playlist_name', (name || '').trim());
    await this.client.musicPost<Object>('/playlist/update', form);
    return this.playlistById(id);
  }

  async removePlaylist(id: string): Promise<void> {
    // playlist_id 必须传数组，标量会假成功
    const form: ZspaceForm = new ZspaceForm().setArray('playlist_id', [id]);
    await this.client.musicPost<Object>('/playlist/delete', form);
  }

  async addTracks(playlistId: string, trackIds: string[]): Promise<void> {
    const ids: string[] = [];
    for (let i = 0; i < trackIds.length; i++) {
      if (trackIds[i] !== undefined && trackIds[i].length > 0) ids.push(trackIds[i]);
    }
    if (ids.length === 0) return;
    const form: ZspaceForm = new ZspaceForm()
      .set('playlist_id', playlistId)
      .set('add_type', 'song')
      .setArray('add_value', ids);
    await this.client.musicPost<Object>('/playlist/record/add', form);
  }

  async removeTrack(playlistId: string, trackId: string): Promise<void> {
    const form: ZspaceForm = new ZspaceForm()
      .set('playlist_id', playlistId)
      .set('remove_type', 'song')
      .setArray('remove_value', [trackId]);
    await this.client.musicPost<Object>('/playlist/record/remove', form);
  }
}

/** 全局单例 */
export const zspaceAdapter: ZspaceAdapter = new ZspaceAdapter(zspaceClient);
