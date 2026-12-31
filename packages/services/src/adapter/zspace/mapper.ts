import { getServiceConfig } from "../../config";
import { Album, Artist, Playlist, Track, TrackType, User } from "../../models";
import type { ZspaceClient } from "./client";
import type {
  ZspaceAlbum,
  ZspaceArtist,
  ZspaceLoginData,
  ZspacePlaylist,
  ZspaceTrack,
} from "./types";

export const zspaceDurationToSeconds = (ms?: number | null): number => {
  if (!ms || ms <= 0) return 0;
  return Math.round(ms / 1000);
};

export const zspaceTimeToIso = (value?: number | string | null): string => {
  if (value !== undefined && value !== null && value !== "") {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber) && asNumber > 0) {
      const ms = asNumber > 1e12 ? asNumber : asNumber * 1000;
      const d = new Date(ms);
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    const d = new Date(String(value));
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
};

const pickYear = (value?: string | null): string | null => {
  if (!value) return null;
  const m = String(value).match(/\d{4}/);
  return m ? m[0] : String(value);
};

const currentUserId = (): string => String(getServiceConfig().userId || "zspace-user");

const artistNames = (raw: { artist?: string; artist_list?: { name?: string }[] }): string => {
  const names = (raw.artist_list || []).map((a) => a.name).filter(Boolean) as string[];
  if (names.length) return names.join(" / ");
  return raw.artist || "Unknown Artist";
};

export const mapZspaceTrack = (
  raw: ZspaceTrack,
  client: ZspaceClient,
): Track => {
  const userId = currentUserId();
  const artist = artistNames(raw);
  const firstArtist = raw.artist_list?.[0];
  const artistId = String(firstArtist?.artist_id ?? "") || undefined;
  const albumId = String(raw.album_id ?? "") || undefined;
  const cover = client.getCoverUrl(raw.song_cover);
  const id = String(raw.song_id);
  const likedByUsers =
    Number(raw.favorited) === 1
      ? [{ id: `${id}:favorite`, userId, trackId: id, createdAt: new Date().toISOString() }]
      : [];

  return {
    id,
    name: raw.song_title || raw.song_name || "未知歌曲",
    path: client.getCachedPlayUrl(raw.song_path) || "",
    artist,
    artistEntity: {
      id: artistId || artist,
      name: firstArtist?.name || artist,
      avatar: client.getCoverUrl(firstArtist?.profile),
      type: TrackType.MUSIC,
    },
    album: raw.album || "未知专辑",
    albumEntity: {
      id: albumId || raw.album || "",
      name: raw.album || "未知专辑",
      artist,
      cover,
      year: pickYear(raw.song_date),
      type: TrackType.MUSIC,
    },
    cover,
    duration: zspaceDurationToSeconds(raw.song_duration),
    lyrics: null,
    index: Number(raw.song_track) || null,
    type: TrackType.MUSIC,
    createdAt: raw.song_date ? zspaceTimeToIso(raw.song_date) : new Date().toISOString(),
    artistId,
    albumId,
    likedByUsers,
    listenedByUsers: [],
    likedAsAudiobookByUsers: [],
    listenedAsAudiobookByUsers: [],
    playlists: [],
    progress: 0,
  };
};

/** 批量异步映射：先并发 8 预解析 OP 播放直链，再同步映射 */
export const mapZspaceTracksWithPath = async (
  list: ZspaceTrack[],
  client: ZspaceClient,
): Promise<Track[]> => {
  const raws = list || [];
  await client.prefetchPlayUrls(raws.map((r) => r.song_path));
  return raws.map((raw) => mapZspaceTrack(raw, client));
};

export const mapZspaceAlbum = (raw: ZspaceAlbum, client: ZspaceClient): Album => {
  return {
    id: String(raw.album_id),
    name: raw.album || "未知专辑",
    artist: artistNames(raw),
    cover: client.getCoverUrl(raw.cover),
    year: pickYear(raw.date),
    type: TrackType.MUSIC,
    likedByUsers: Number(raw.favorited) === 1
      ? [{ id: `${raw.album_id}:favorite`, userId: currentUserId(), albumId: String(raw.album_id), createdAt: new Date().toISOString() }]
      : [],
    listenedByUsers: [],
    progress: 0,
    resumeTrackId: null,
    resumeProgress: null,
  };
};

export const mapZspaceAlbums = (list: ZspaceAlbum[], client: ZspaceClient): Album[] =>
  (list || []).map((raw) => mapZspaceAlbum(raw, client));

export const mapZspaceArtist = (raw: ZspaceArtist, client: ZspaceClient): Artist => ({
  id: String(raw.artist_id || raw.artist || ""),
  name: raw.artist || "未知歌手",
  avatar: client.getCoverUrl(raw.profile),
  type: TrackType.MUSIC,
  bg_cover: client.getCoverUrl(raw.backdrop),
  description: null,
});

export const mapZspaceArtists = (list: ZspaceArtist[], client: ZspaceClient): Artist[] =>
  (list || []).map((raw) => mapZspaceArtist(raw, client));

export const mapZspacePlaylist = (raw: ZspacePlaylist, client: ZspaceClient): Playlist => {
  const now = new Date().toISOString();
  const coverField = (raw.cover || raw.playlist_cover || raw.cover_url) as string | undefined;
  return {
    id: String(raw.playlist_id),
    name: raw.playlist_name || "未命名歌单",
    type: TrackType.MUSIC,
    createdAt: now,
    updatedAt: now,
    userId: String(raw.created_by ?? currentUserId()),
    cover: client.getCoverUrl(coverField),
    tracks: [],
    _count: { tracks: Number(raw.song_count) || 0 },
  } as Playlist;
};

export const mapZspacePlaylists = (list: ZspacePlaylist[], client: ZspaceClient): Playlist[] =>
  (list || []).map((raw) => mapZspacePlaylist(raw, client));

export const mapZspaceUser = (raw: ZspaceLoginData, client: ZspaceClient): User => ({
  id: String(raw.id ?? getServiceConfig().userId ?? raw.username ?? ""),
  username: raw.nickname || raw.username || getServiceConfig().username || "",
  avatar: client.getCoverUrl(raw.avatar),
  is_admin: Number(raw.is_master) === 1 || raw.role === "admin",
  createdAt: new Date().toISOString(),
});
