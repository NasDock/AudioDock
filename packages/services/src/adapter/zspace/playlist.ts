import type { ILoadMoreData, ISuccessResponse, Playlist, Track } from "../../models";
import type { IPlaylistAdapter } from "../interface";
import type { ZspaceClient } from "./client";
import { mapZspacePlaylist, mapZspacePlaylists, mapZspaceTracksWithPath } from "./mapper";
import { fetchAllPages, fetchPageSlice } from "./query";
import type { ZspaceListPage, ZspacePlaylist, ZspaceTrack } from "./types";

/**
 * 极空间歌单契约（均已实测）：
 * - add     POST /playlist/add    { playlist_name } → { playlist_id }
 * - update  POST /playlist/update { playlist_id, playlist_name }
 * - delete  POST /playlist/delete { playlist_id: [id] }（必须数组，标量假成功）
 * - add rec POST /playlist/record/add    { playlist_id, add_type:"song", add_value:[id] }
 * - del rec POST /playlist/record/remove { playlist_id, remove_type:"song", remove_value:[id] }
 */
export class ZspacePlaylistAdapter implements IPlaylistAdapter {
  constructor(private client: ZspaceClient) {}

  private response<T>(data: T): ISuccessResponse<T> {
    return { code: 200, message: "success", data };
  }

  async createPlaylist(name: string, _type: "MUSIC" | "AUDIOBOOK", _userId: number | string) {
    const data = await this.client.musicPost<{ playlist_id?: string | number }>("/playlist/add", {
      playlist_name: String(name || "").trim(),
    });
    const playlistId = data?.playlist_id ?? `tmp-${Date.now()}`;
    return this.response(
      mapZspacePlaylist(
        { playlist_id: playlistId, playlist_name: String(name || "").trim(), song_count: 0 },
        this.client,
      ),
    );
  }

  async getPlaylists(_type?: "MUSIC" | "AUDIOBOOK", _userId?: number | string) {
    const raws = await fetchAllPages((page, size) =>
      this.client.musicGet<ZspaceListPage<ZspacePlaylist>>("/playlist/list", {
        page,
        page_size: size,
      }),
    );
    return this.response(mapZspacePlaylists(raws, this.client));
  }

  async getPlaylistById(id: number | string) {
    const detail = await this.client.musicGet<ZspacePlaylist>("/playlist/info", {
      playlist_id: String(id),
    });
    if (!detail) {
      return this.response(mapZspacePlaylist({ playlist_id: id, playlist_name: "歌单" }, this.client));
    }
    return this.response(mapZspacePlaylist({ ...detail, playlist_id: detail.playlist_id ?? id }, this.client));
  }

  async getPlaylistTracksPaged(
    id: number | string,
    skip: number,
    pageSize: number,
  ): Promise<ISuccessResponse<ILoadMoreData<Track>>> {
    const safeSize = Math.max(1, pageSize || 50);
    const safeSkip = Math.max(0, skip || 0);
    const result = await fetchPageSlice(
      (page, size) =>
        this.client.musicGet<ZspaceListPage<ZspaceTrack>>("/playlist/record/list", {
          playlist_id: String(id),
          page,
          page_size: size,
        }),
      safeSkip,
      safeSize,
    );
    const list = await mapZspaceTracksWithPath(result.items, this.client);
    return this.response({
      pageSize: safeSize,
      loadCount: safeSkip + list.length,
      list,
      total: result.total,
      hasMore: result.hasMore,
    });
  }

  async updatePlaylist(id: number | string, name: string) {
    await this.client.musicPost("/playlist/update", {
      playlist_id: String(id),
      playlist_name: String(name || "").trim(),
    });
    return this.getPlaylistById(id);
  }

  async deletePlaylist(id: number | string) {
    await this.client.musicPost("/playlist/delete", {
      playlist_id: [String(id)],
    });
    return this.response(true);
  }

  async addTrackToPlaylist(playlistId: number | string, trackId: number | string) {
    return this.addTracksToPlaylist(playlistId, [trackId]);
  }

  async addTracksToPlaylist(playlistId: number | string, trackIds: (number | string)[]) {
    const ids = (trackIds || []).map((id) => String(id)).filter(Boolean);
    if (!ids.length) return this.response(true);
    await this.client.musicPost("/playlist/record/add", {
      playlist_id: String(playlistId),
      add_type: "song",
      add_value: ids,
    });
    return this.response(true);
  }

  async removeTrackFromPlaylist(playlistId: number | string, trackId: number | string) {
    await this.client.musicPost("/playlist/record/remove", {
      playlist_id: String(playlistId),
      remove_type: "song",
      remove_value: [String(trackId)],
    });
    return this.response(true);
  }
}
