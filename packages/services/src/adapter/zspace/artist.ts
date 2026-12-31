import type { Artist, ISuccessResponse } from "../../models";
import type { IArtistAdapter } from "../interface";
import type { ZspaceClient } from "./client";
import { mapZspaceArtist, mapZspaceArtists } from "./mapper";
import { fetchAllPages, fetchPageSlice } from "./query";
import type { ZspaceArtist, ZspaceListPage } from "./types";

const NOT_SUPPORTED = "极空间音乐数据源不支持该操作";

export class ZspaceArtistAdapter implements IArtistAdapter {
  constructor(private client: ZspaceClient) {}

  private response<T>(data: T): ISuccessResponse<T> {
    return { code: 200, message: "success", data };
  }

  private queryArtists(page: number, pageSize: number, filterType?: string, filterValue?: string) {
    return this.client.musicGet<ZspaceListPage<ZspaceArtist>>("/artist/list", {
      page,
      page_size: pageSize,
      filter_type: filterType,
      filter_value: filterValue,
      sort_field: "artist_index",
      order: "asc",
    });
  }

  private async sliceArtists(skip: number, pageSize: number) {
    const result = await fetchPageSlice(
      (page, size) => this.queryArtists(page, size),
      skip,
      pageSize,
    );
    return {
      list: mapZspaceArtists(result.items, this.client),
      total: result.total,
      hasMore: result.hasMore,
    };
  }

  async getArtistList(pageSize: number, loadCount: number, _type?: string, _sortBy?: string) {
    const safeSize = Math.max(1, pageSize || 20);
    const skip = Math.max(0, loadCount || 0);
    const { list, total, hasMore } = await this.sliceArtists(skip, safeSize);
    return this.response({ pageSize: safeSize, loadCount: skip + list.length, list, total, hasMore });
  }

  async getArtistTableList(params: { pageSize: number; current: number }) {
    const pageSize = Math.max(1, params.pageSize || 20);
    const current = Math.max(1, params.current || 1);
    const { list, total } = await this.sliceArtists((current - 1) * pageSize, pageSize);
    return this.response({ pageSize, current, list, total });
  }

  async loadMoreArtist(params: { pageSize: number; loadCount: number }) {
    return this.getArtistList(params.pageSize, params.loadCount);
  }

  async createArtist(): Promise<ISuccessResponse<Artist>> {
    throw new Error(NOT_SUPPORTED);
  }
  async updateArtist(): Promise<ISuccessResponse<Artist>> {
    throw new Error(NOT_SUPPORTED);
  }
  async deleteArtist(): Promise<ISuccessResponse<boolean>> {
    throw new Error(NOT_SUPPORTED);
  }
  async batchCreateArtists(): Promise<ISuccessResponse<boolean>> {
    throw new Error(NOT_SUPPORTED);
  }
  async batchDeleteArtists(): Promise<ISuccessResponse<boolean>> {
    throw new Error(NOT_SUPPORTED);
  }

  async getArtistById(id: number | string) {
    const detail = await this.client.musicGet<ZspaceArtist>("/artist/info", {
      artist_id: String(id),
    });
    return this.response(detail ? mapZspaceArtist(detail, this.client) : undefined as unknown as Artist);
  }

  async getLatestArtists(_type: string, random?: boolean, pageSize?: number, page?: number) {
    if (pageSize && pageSize > 0) {
      const size = Math.max(1, pageSize);
      const { list } = await this.sliceArtists((Math.max(1, page || 1) - 1) * size, size);
      if (!random) return this.response(list);
      const all = mapZspaceArtists(
        await fetchAllPages((p, s) => this.queryArtists(p, s)),
        this.client,
      );
      for (let i = all.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = all[i];
        all[i] = all[j];
        all[j] = tmp;
      }
      return this.response(all.slice(0, size));
    }
    const raws = await fetchAllPages((p, s) => this.queryArtists(p, s));
    return this.response(mapZspaceArtists(raws, this.client));
  }

  async uploadArtistAvatar() {
    return {
      code: 501,
      message: "极空间音乐数据源不支持上传歌手头像",
      data: null as unknown as Artist,
    };
  }
}
