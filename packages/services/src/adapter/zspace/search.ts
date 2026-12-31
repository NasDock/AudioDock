import type { Album, Artist, ISuccessResponse, Playlist, Track } from "../../models";
import type { ISearchAdapter } from "../interface";
import type { ZspaceClient } from "./client";
import {
  mapZspaceAlbums,
  mapZspaceArtists,
  mapZspacePlaylists,
  mapZspaceTracksWithPath,
} from "./mapper";
import type {
  ZspaceAlbum,
  ZspaceArtist,
  ZspaceListPage,
  ZspacePlaylist,
  ZspaceTrack,
} from "./types";

const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 500;

/** 极空间搜索走 filter_type=search_song / search_album / search_artist / search_playlist */
export class ZspaceSearchAdapter implements ISearchAdapter {
  constructor(private client: ZspaceClient) {}

  private response<T>(data: T): ISuccessResponse<T> {
    return { code: 200, message: "success", data };
  }

  private normalizeLimit(limit?: number): number {
    const size = Math.floor(Number(limit) || DEFAULT_LIMIT);
    return Math.min(MAX_LIMIT, Math.max(1, size));
  }

  async searchTracks(keyword: string, limit?: number, _type?: string): Promise<ISuccessResponse<Track[]>> {
    const q = String(keyword ?? "").trim();
    if (!q) return this.response([]);
    const page = await this.client.musicPost<ZspaceListPage<ZspaceTrack>>("/song/list", {
      page: 1,
      page_size: this.normalizeLimit(limit),
      filter_type: "search_song",
      filter_value: q,
      sort_field: "title",
      order: "asc",
    });
    return this.response(await mapZspaceTracksWithPath(page?.list || [], this.client));
  }

  async searchAlbums(keyword: string, limit?: number, _type?: string): Promise<ISuccessResponse<Album[]>> {
    const q = String(keyword ?? "").trim();
    if (!q) return this.response([]);
    const page = await this.client.musicGet<ZspaceListPage<ZspaceAlbum>>("/album/list", {
      page: 1,
      page_size: this.normalizeLimit(limit),
      filter_type: "search_album",
      filter_value: q,
      sort_field: "album",
      order: "asc",
    });
    return this.response(mapZspaceAlbums(page?.list || [], this.client));
  }

  async searchArtists(keyword: string, limit?: number, _type?: string): Promise<ISuccessResponse<Artist[]>> {
    const q = String(keyword ?? "").trim();
    if (!q) return this.response([]);
    const page = await this.client.musicGet<ZspaceListPage<ZspaceArtist>>("/artist/list", {
      page: 1,
      page_size: this.normalizeLimit(limit),
      filter_type: "search_artist",
      filter_value: q,
      sort_field: "artist_index",
      order: "asc",
    });
    return this.response(mapZspaceArtists(page?.list || [], this.client));
  }

  async searchPlaylists(keyword: string, limit?: number): Promise<ISuccessResponse<Playlist[]>> {
    const q = String(keyword ?? "").trim();
    if (!q) return this.response([]);
    const page = await this.client.musicGet<ZspaceListPage<ZspacePlaylist>>("/playlist/list", {
      page: 1,
      page_size: this.normalizeLimit(limit),
      filter_type: "search_playlist",
      filter_value: q,
    });
    return this.response(mapZspacePlaylists(page?.list || [], this.client));
  }
}
