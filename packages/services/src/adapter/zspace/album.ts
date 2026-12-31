import type { Album, ISuccessResponse } from "../../models";
import type { IAlbumAdapter } from "../interface";
import type { ZspaceClient } from "./client";
import { mapZspaceAlbum, mapZspaceAlbums } from "./mapper";
import { albumSortToZspace, fetchAllPages, fetchPageSlice, type ZspaceSort } from "./query";
import type { ZspaceTrackAdapter } from "./track";
import type { ZspaceAlbum, ZspaceListPage } from "./types";

const NOT_SUPPORTED = "极空间音乐数据源不支持该操作";

export class ZspaceAlbumAdapter implements IAlbumAdapter {
  constructor(
    private client: ZspaceClient,
    private trackAdapter: ZspaceTrackAdapter,
  ) {}

  private response<T>(data: T): ISuccessResponse<T> {
    return { code: 200, message: "success", data };
  }

  private queryAlbums(
    params: {
      page: number;
      page_size: number;
      filter_type?: string;
      filter_value?: string;
    } & ZspaceSort,
  ): Promise<ZspaceListPage<ZspaceAlbum>> {
    return this.client.musicGet<ZspaceListPage<ZspaceAlbum>>("/album/list", {
      page: params.page,
      page_size: params.page_size,
      filter_type: params.filter_type ?? "",
      filter_value: params.filter_value ?? "",
      sort_field: params.sort_field,
      order: params.order,
    });
  }

  private async sliceAlbums(
    skip: number,
    pageSize: number,
    filterType = "",
    filterValue = "",
    sort: ZspaceSort = albumSortToZspace(),
  ) {
    const result = await fetchPageSlice(
      (page, size) =>
        this.queryAlbums({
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
      list: mapZspaceAlbums(result.items, this.client),
      total: result.total,
      hasMore: result.hasMore,
    };
  }

  async getAlbumList() {
    const page = await this.queryAlbums({
      page: 1,
      page_size: 200,
      ...albumSortToZspace(),
    });
    return this.response(mapZspaceAlbums(page?.list || [], this.client));
  }

  async getAlbumTableList(params: { pageSize: number; current: number }) {
    const pageSize = Math.max(1, params.pageSize || 20);
    const current = Math.max(1, params.current || 1);
    const { list, total } = await this.sliceAlbums((current - 1) * pageSize, pageSize);
    return this.response({ pageSize, current, list, total });
  }

  async loadMoreAlbum(params: {
    pageSize: number;
    loadCount: number;
    type?: string;
    sortBy?: string;
  }) {
    const pageSize = Math.max(1, params.pageSize || 20);
    const skip = Math.max(0, params.loadCount || 0);
    const { list, total, hasMore } = await this.sliceAlbums(
      skip,
      pageSize,
      "",
      "",
      albumSortToZspace(params.sortBy),
    );
    return this.response({ pageSize, loadCount: skip + list.length, list, total, hasMore });
  }

  async createAlbum(): Promise<ISuccessResponse<Album>> {
    throw new Error(NOT_SUPPORTED);
  }
  async updateAlbum(): Promise<ISuccessResponse<Album>> {
    throw new Error(NOT_SUPPORTED);
  }
  async deleteAlbum(): Promise<ISuccessResponse<boolean>> {
    throw new Error(NOT_SUPPORTED);
  }
  async batchCreateAlbums(): Promise<ISuccessResponse<boolean>> {
    throw new Error(NOT_SUPPORTED);
  }
  async batchDeleteAlbums(): Promise<ISuccessResponse<boolean>> {
    throw new Error(NOT_SUPPORTED);
  }

  /** 极空间没有独立推荐接口，用按发行日期倒序的专辑模拟（与飞牛/绿联一致） */
  async getRecommendedAlbums(
    _type?: string,
    random?: boolean,
    pageSize?: number,
    _likeRatio?: number,
    page?: number,
  ) {
    const size = Math.max(1, pageSize || 10);
    const sort: ZspaceSort = { sort_field: "date", order: "desc" };
    const { list } = await this.sliceAlbums(
      random ? Math.floor(Math.random() * 30) * size : (Math.max(1, page || 1) - 1) * size,
      size,
      "",
      "",
      sort,
    );
    return this.response(list);
  }

  async getRecentAlbums(type?: string, random?: boolean, pageSize?: number, page?: number) {
    return this.getRecommendedAlbums(type, random, pageSize, undefined, page);
  }

  async getAlbumById(id: number | string) {
    const detail = await this.client.musicGet<ZspaceAlbum | null>("/album/info", {
      album_id: String(id),
    });
    return this.response(detail?.album_id ? mapZspaceAlbum(detail, this.client) : undefined as unknown as Album);
  }

  async getAlbumTracks(
    id: number | string,
    pageSize: number,
    skip: number,
    sort: "asc" | "desc" = "asc",
    keyword?: string,
    _userId?: number | string,
    sortBy?: string,
  ) {
    const { list, total } = await this.trackAdapter.getAlbumTracks({
      albumId: String(id),
      pageSize,
      skip,
      sort,
      sortBy,
      keyword,
    });
    return this.response({ list, total });
  }

  async getAlbumsByArtist(artist: string) {
    const keyword = String(artist || "").trim();
    if (!keyword) return this.response([]);
    // filter_type=artist 按歌手名过滤；若上层传的是 artist_id，则用 artist_id 再试一次
    let raws = await fetchAllPages((page, size) =>
      this.queryAlbums({
        page,
        page_size: size,
        filter_type: "artist",
        filter_value: keyword,
        ...albumSortToZspace(),
      }),
    );
    if (!raws.length) {
      raws = await fetchAllPages((page, size) =>
        this.queryAlbums({
          page,
          page_size: size,
          filter_type: "artist_id",
          filter_value: keyword,
          ...albumSortToZspace(),
        }),
      ).catch(() => []);
    }
    return this.response(mapZspaceAlbums(raws, this.client));
  }

  async getCollaborativeAlbumsByArtist(artist: string) {
    return this.getAlbumsByArtist(artist);
  }

  async uploadAlbumCover() {
    return {
      code: 501,
      message: "极空间音乐数据源不支持上传专辑封面",
      data: null as unknown as Album,
    };
  }

  async toggleLike(id: number | string) {
    await this.client.musicPost("/favorite/add", {
      favorite_type: "album",
      favorite_content: [String(id)],
    });
    return this.response(true);
  }

  async toggleUnLike(id: number | string) {
    await this.client.musicPost("/favorite/delete", {
      favorite_type: "album",
      favorite_content: [String(id)],
    });
    return this.response(true);
  }

  async getFavoriteAlbums(_userId: number | string, loadCount: number, pageSize: number) {
    const safeSize = Math.max(1, pageSize || 20);
    const skip = Math.max(0, loadCount || 0);
    const result = await fetchPageSlice(
      (page, size) =>
        this.client.musicGet<ZspaceListPage<ZspaceAlbum>>("/favorite/album/list", {
          page,
          page_size: size,
          source: 2,
        }),
      skip,
      safeSize,
    );
    const albums = mapZspaceAlbums(result.items, this.client);
    return this.response({
      pageSize: safeSize,
      loadCount: skip + albums.length,
      list: albums.map((album) => ({ album, createdAt: new Date().toISOString() })),
      total: result.total,
      hasMore: result.hasMore,
    });
  }
}
