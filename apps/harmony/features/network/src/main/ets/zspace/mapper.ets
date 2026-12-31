import type { TrackDto, LikedByUser } from '../api/track';
import type { AlbumDto } from '../api/album';
import type { ArtistDto } from '../api/artist';
import type { PlaylistDto } from '../api/playlist';
import type { ZspaceClient } from './client';
import type {
  ZspaceAlbum, ZspaceArtist, ZspaceArtistRef, ZspacePlaylist, ZspaceTrack,
} from './types';

/**
 * 极空间 VO → hm DTO 的映射（对齐 packages/services/src/adapter/zspace/mapper.ts）。
 *
 * hm 侧数据结构比 services 的 Track 模型扁平：
 * - TrackDto: id / name / artist / album / cover / path / duration / index / type / likedByUsers
 * - 封面与播放直链都由 ZspaceClient 拼接绝对地址（带 nas_id），这里只是同步取值
 */

export function zspaceDurationToSeconds(ms?: number): number {
  if (ms === undefined || ms === null || ms <= 0) return 0;
  return Math.round(ms / 1000);
}

export function zspaceTimeToIso(value?: number | string): string {
  if (value !== undefined && value !== null && `${value}`.length > 0) {
    const asNumber: number = Number(value);
    if (!isNaN(asNumber) && asNumber > 0) {
      const ms: number = asNumber > 1e12 ? asNumber : asNumber * 1000;
      const fromNumber: Date = new Date(ms);
      if (!isNaN(fromNumber.getTime())) return fromNumber.toISOString();
    }
    const fromText: Date = new Date(`${value}`);
    if (!isNaN(fromText.getTime())) return fromText.toISOString();
  }
  return new Date().toISOString();
}

function pickYear(value?: string): string {
  if (value === undefined || value === null || value.length === 0) return '';
  const matched: RegExpMatchArray | null = value.match(/\d{4}/);
  if (matched !== null) return matched[0];
  return value;
}

function artistNames(artist: string | undefined, list: ZspaceArtistRef[] | undefined): string {
  const names: string[] = [];
  const refs: ZspaceArtistRef[] = list === undefined || list === null ? [] : list;
  for (let i = 0; i < refs.length; i++) {
    const name: string | undefined = refs[i].name;
    if (name !== undefined && name !== null && name.length > 0) names.push(name);
  }
  if (names.length > 0) return names.join(' / ');
  if (artist !== undefined && artist !== null && artist.length > 0) return artist;
  return 'Unknown Artist';
}

export function mapZspaceTrack(raw: ZspaceTrack, client: ZspaceClient, userId: string): TrackDto {
  const id: string = `${raw.song_id}`;
  const name: string = raw.song_title !== undefined && raw.song_title.length > 0
    ? raw.song_title
    : (raw.song_name !== undefined && raw.song_name.length > 0 ? raw.song_name : '未知歌曲');
  const artist: string = artistNames(raw.artist, raw.artist_list);
  const album: string = raw.album !== undefined && raw.album.length > 0 ? raw.album : '未知专辑';
  const cover: string = client.getCoverUrl(raw.song_cover);
  const path: string = client.getCachedPlayUrl(raw.song_path !== undefined ? raw.song_path : '');

  const dto: TrackDto = {
    id: id,
    name: name,
    artist: artist,
    album: album,
    cover: cover,
    path: path,
    duration: zspaceDurationToSeconds(raw.song_duration),
    type: 'MUSIC',
  };

  const index: number = Number(raw.song_track);
  if (!isNaN(index) && index > 0) dto.index = index;

  const liked: LikedByUser[] = [];
  if (Number(raw.favorited) === 1) {
    const item: LikedByUser = { userId: userId };
    liked.push(item);
  }
  if (liked.length > 0) dto.likedByUsers = liked;

  return dto;
}

export function mapZspaceTracks(list: ZspaceTrack[], client: ZspaceClient, userId: string): TrackDto[] {
  const out: TrackDto[] = [];
  for (let i = 0; i < list.length; i++) {
    out.push(mapZspaceTrack(list[i], client, userId));
  }
  return out;
}

export function mapZspaceAlbum(raw: ZspaceAlbum, client: ZspaceClient): AlbumDto {
  const dto: AlbumDto = {
    id: `${raw.album_id}`,
    name: raw.album !== undefined && raw.album.length > 0 ? raw.album : '未知专辑',
    artist: artistNames(raw.artist, raw.artist_list),
    cover: client.getCoverUrl(raw.cover),
    type: 'MUSIC',
  };
  const year: string = pickYear(raw.date);
  if (year.length > 0) dto.year = year;
  return dto;
}

export function mapZspaceAlbums(list: ZspaceAlbum[], client: ZspaceClient): AlbumDto[] {
  const out: AlbumDto[] = [];
  for (let i = 0; i < list.length; i++) out.push(mapZspaceAlbum(list[i], client));
  return out;
}

export function mapZspaceArtist(raw: ZspaceArtist, client: ZspaceClient): ArtistDto {
  const id: string = raw.artist_id !== undefined && `${raw.artist_id}`.length > 0
    ? `${raw.artist_id}`
    : (raw.artist !== undefined ? raw.artist : '');
  const dto: ArtistDto = {
    id: id,
    name: raw.artist !== undefined && raw.artist.length > 0 ? raw.artist : '未知歌手',
    avatar: client.getCoverUrl(raw.profile),
    type: 'MUSIC',
  };
  const backdrop: string = client.getCoverUrl(raw.backdrop);
  if (backdrop.length > 0) dto.bg_cover = backdrop;
  return dto;
}

export function mapZspaceArtists(list: ZspaceArtist[], client: ZspaceClient): ArtistDto[] {
  const out: ArtistDto[] = [];
  for (let i = 0; i < list.length; i++) out.push(mapZspaceArtist(list[i], client));
  return out;
}

export function mapZspacePlaylist(raw: ZspacePlaylist, client: ZspaceClient): PlaylistDto {
  const count: number = Number(raw.song_count);
  const trackCount: number = !isNaN(count) && count > 0 ? count : 0;
  const dto: PlaylistDto = {
    id: `${raw.playlist_id}`,
    name: raw.playlist_name !== undefined && raw.playlist_name.length > 0
      ? raw.playlist_name
      : '未命名歌单',
    type: 'MUSIC',
    createdAt: new Date().toISOString(),
    _count: { tracks: trackCount },
    trackCount: trackCount,
  };
  const coverField: string = raw.cover !== undefined && raw.cover.length > 0
    ? raw.cover
    : (raw.playlist_cover !== undefined && raw.playlist_cover.length > 0
      ? raw.playlist_cover
      : (raw.cover_url !== undefined ? raw.cover_url : ''));
  const cover: string = client.getCoverUrl(coverField);
  if (cover.length > 0) dto.cover = cover;
  return dto;
}

export function mapZspacePlaylists(list: ZspacePlaylist[], client: ZspaceClient): PlaylistDto[] {
  const out: PlaylistDto[] = [];
  for (let i = 0; i < list.length; i++) out.push(mapZspacePlaylist(list[i], client));
  return out;
}
