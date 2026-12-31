import type { ILoadMoreData, ISuccessResponse, Track } from "../../models";
import type { ITrackAdapter } from "../interface";
import type { ZspaceClient } from "./client";
import { mapZspaceTracksWithPath } from "./mapper";
import {
  fetchAllPages,
  fetchPageSlice,
  trackSortToZspace,
  type ZspaceSort,
} from "./query";
import type { ZspaceLatestData, ZspaceListPage, ZspaceTrack } from "./types";

const NOT_SUPPORTED = "极空间音乐数据源不支持该操作";

export class ZspaceTrackAdapter implements ITrackAdapter {
  constructor(private client: ZspaceClient) {}

  private response<T>(data: T): ISuccessResponse<T> {
    return { code: 200, message: "success", data };
  }

  private querySongs(
    params: {
      page: number;
      page_size: number;
      filter_type?: string;
      filter_value?: string;
    } & ZspaceSort,
  ): Promise<ZspaceListPage<ZspaceTrack>> {
    return this.client.musicPost<ZspaceListPage<ZspaceTrack>>("/song/list", {
      page: params.page,
      page_size: params.page_size,
      filter_type: params.filter_type ?? "",
      filter_value: params.filter_value ?? "",
      sort_field: params.sort_field,
      order: params.order,
    });
  }

  private async sliceSongs(
    skip: number,
    pageSize: number,
    filterType = "",
    filterValue = "",
    sort: ZspaceSort = trackSortToZspace(),
  ): Promise<{ list: Track[]; total: number; hasMore: boolean }> {
    const result = await fetchPageSlice(
      (page, size) =>
        this.querySongs({
          page,
          page_size: size,
          filter_type: filterType,
          filter_value: filterValue,
          ...sort,
        }),
      skip,
      pageSize,
    );
    return {
      list: await mapZspaceTracksWithPath(result.items, this.client),
      total: result.total,
      hasMore: result.hasMore,
    };
  }

  async getTrackList(): Promise<ISuccessResponse<Track[]>> {
    const page = await this.querySongs({
      page: 1,
      page_size: 200,
      filter_type: "",
      filter_value: "",
      ...trackSortToZspace(),
    });
    return this.response(await mapZspaceTracksWithPath(page?.list || [], this.client));
  }

  async getAllTracks(): Promise<ISuccessResponse<Track[]>> {
    const raws = await fetchAllPages((page, size) =>
      this.querySongs({
        page,
        page_size: size,
        filter_type: "",
        filter_value: "",
        ...trackSortToZspace(),
      }),
    );
    return this.response(await mapZspaceTracksWithPath(raws, this.client));
  }

  async getTrackTableList(params: { pageSize: number; current: number }) {
    const pageSize = Math.max(1, params.pageSize || 20);
    const current = Math.max(1, params.current || 1);
    const result = await fetchPageSlice(
      (page, size) => this.querySongs({ page, page_size: size, ...trackSortToZspace() }),
      (current - 1) * pageSize,
      pageSize,
    );
    const list = await mapZspaceTracksWithPath(result.items, this.client);
    return this.response({ pageSize, current, list, total: result.total });
  }

  async loadMoreTrack(params: {
    pageSize: number;
    loadCount: number;
    type?: string;
    sortBy?: string;
  }): Promise<ISuccessResponse<ILoadMoreData<Track>>> {
    const pageSize = Math.max(1, params.pageSize || 20);
    const skip = Math.max(0, params.loadCount || 0);
    const result = await this.sliceSongs(
      skip,
      pageSize,
      "",
      "",
      trackSortToZspace(params.sortBy),
    );
    return this.response({
      pageSize,
      loadCount: skip + result.list.length,
      list: result.list,
      total: result.total,
      hasMore: result.hasMore,
    });
  }

  async createTrack(): Promise<ISuccessResponse<Track>> {
    throw new Error(NOT_SUPPORTED);
  }
  async updateTrack(): Promise<ISuccessResponse<Track>> {
    throw new Error(NOT_SUPPORTED);
  }
  async deleteTrack(): Promise<ISuccessResponse<boolean>> {
    throw new Error(NOT_SUPPORTED);
  }
  async getDeletionImpact() {
    return this.response({ isLastTrackInAlbum: false, albumName: null });
  }
  async batchCreateTracks(): Promise<ISuccessResponse<boolean>> {
    throw new Error(NOT_SUPPORTED);
  }
  async batchDeleteTracks(): Promise<ISuccessResponse<boolean>> {
    throw new Error(NOT_SUPPORTED);
  }

  async getLatestTracks(_type?: string, random?: boolean, pageSize?: number, page?: number) {
    const size = Math.max(1, pageSize || 20);
    const pageNo = Math.max(1, page || 1);
    const data = await this.client
      .musicGet<ZspaceLatestData>("/song/latest")
      .catch(() => null);
    let raws = data?.song || [];
    if (!raws.length) {
      const pageData = await this.querySongs({
        page: pageNo,
        page_size: size,
        ...trackSortToZspace(),
      });
      raws = pageData?.list || [];
      const tracks = await mapZspaceTracksWithPath(raws, this.client);
      return this.response(tracks);
    }
    if (random) {
      raws = raws.slice();
      for (let i = raws.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = raws[i];
        raws[i] = raws[j];
        raws[j] = tmp;
      }
      raws = raws.slice(0, size);
    } else {
      raws = raws.slice((pageNo - 1) * size, pageNo * size);
    }
    return this.response(await mapZspaceTracksWithPath(raws, this.client));
  }

  async getRecommendedTracks(type?: string, pageSize?: number) {
    return this.getLatestTracks(type, false, pageSize, 1);
  }

  async getTracksByArtist(artist: string): Promise<ISuccessResponse<Track[]>>;
  async getTracksByArtist(
    artist: string,
    opts: { skip?: number; pageSize?: number },
  ): Promise<ISuccessResponse<ILoadMoreData<Track>>>;
  async getTracksByArtist(
    artist: string,
    opts?: { skip?: number; pageSize?: number },
  ): Promise<ISuccessResponse<Track[]> | ISuccessResponse<ILoadMoreData<Track>>> {
    const keyword = String(artist || "").trim();
    if (!keyword) {
      if (!opts) return this.response([] as Track[]);
      return this.response<ILoadMoreData<Track>>({
        pageSize: Math.max(1, opts.pageSize || 20),
        loadCount: 0,
        list: [] as Track[],
        total: 0,
        hasMore: false,
      });
    }
    if (!opts) {
      const raws = await fetchAllPages((page, size) =>
        this.querySongs({
          page,
          page_size: size,
          filter_type: "artist",
          filter_value: keyword,
          ...trackSortToZspace(),
        }),
      );
      return this.response(await mapZspaceTracksWithPath(raws, this.client));
    }
    const pageSize = Math.max(1, opts.pageSize || 50);
    const skip = Math.max(0, opts.skip || 0);
    const result = await this.sliceSongs(skip, pageSize, "artist", keyword, trackSortToZspace());
    return this.response({
      pageSize,
      loadCount: skip + result.list.length,
      list: result.list,
      total: result.total,
      hasMore: result.hasMore,
    });
  }

  async toggleLike(id: number | string) {
    await this.client.musicPost("/favorite/add", {
      favorite_type: "song",
      favorite_content: [String(id)],
    });
    return this.response(true);
  }

  async toggleUnLike(id: number | string) {
    await this.client.musicPost("/favorite/delete", {
      favorite_type: "song",
      favorite_content: [String(id)],
    });
    return this.response(true);
  }

  async getFavoriteTracks(
    _userId: number | string,
    loadCount: number,
    pageSize: number,
    _type?: string,
  ): Promise<ISuccessResponse<ILoadMoreData<{ track: Track; createdAt: string | Date }>>> {
    const safeSize = Math.max(1, pageSize || 20);
    const skip = Math.max(0, loadCount || 0);
    const result = await fetchPageSlice(
      (page, size) =>
        this.client.musicGet<ZspaceListPage<ZspaceTrack>>("/favorite/song/list", {
          page,
          page_size: size,
          source: 2,
        }),
      skip,
      safeSize,
    );
    const tracks = await mapZspaceTracksWithPath(result.items, this.client);
    return this.response({
      pageSize: safeSize,
      loadCount: skip + tracks.length,
      list: tracks.map((track) => ({ track, createdAt: track.createdAt })),
      total: result.total,
      hasMore: result.hasMore,
    });
  }

  async getLyrics(id: number | string): Promise<ISuccessResponse<string | null>> {
    try {
      const data = await this.client.musicGet<{ song_lyrics?: string }>("/song/info/lyrics", {
        song_id: String(id),
      });
      const text = data?.song_lyrics;
      return this.response(text && String(text).trim() ? String(text) : null);
    } catch (error) {
      console.warn("[Zspace] 获取歌词失败", id, error);
      return this.response(null);
    }
  }

  /** 专辑内曲目：song/list 不支持轨道号排序，拉全专辑后按 碟号+音轨号 本地排序切片 */
  async getAlbumTracks(params: {
    albumId: string;
    pageSize: number;
    skip: number;
    sort?: "asc" | "desc";
    sortBy?: string;
    keyword?: string;
  }): Promise<{ list: Track[]; total: number }> {
    const pageSize = Math.max(1, params.pageSize || 50);
    const skip = Math.max(0, params.skip || 0);
    const raws = await fetchAllPages((page, size) =>
      this.querySongs({
        page,
        page_size: size,
        filter_type: "album",
        filter_value: params.albumId,
        sort_field: "title",
        order: "asc",
      }),
    );

    let filtered = raws;
    const keyword = String(params.keyword || "").trim().toLowerCase();
    if (keyword) {
      filtered = filtered.filter(
        (item) =>
          String(item.song_title || "").toLowerCase().includes(keyword) ||
          String(item.song_name || "").toLowerCase().includes(keyword),
      );
    }

    const dir = params.sort === "desc" ? -1 : 1;
    const byTitle = params.sortBy && params.sortBy !== "index" && params.sortBy !== "id" &&
      params.sortBy !== "episodeNumber" && params.sortBy !== "track";
    const sorted = filtered.slice().sort((a, b) => {
      if (byTitle) {
        return dir * String(a.song_title || "").localeCompare(String(b.song_title || ""));
      }
      const discDiff = (Number(a.song_disc) || 1) - (Number(b.song_disc) || 1);
      if (discDiff !== 0) return dir * discDiff;
      return dir * ((Number(a.song_track) || 0) - (Number(b.song_track) || 0));
    });

    const slice = sorted.slice(skip, skip + pageSize);
    return {
      list: await mapZspaceTracksWithPath(slice, this.client),
      total: sorted.length,
    };
  }
}
