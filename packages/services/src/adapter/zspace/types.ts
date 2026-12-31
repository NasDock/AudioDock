/**
 * 极空间音乐（ZSpace）接口原始类型。
 * 网关前缀 `/zmusic/api/v2`，统一信封 `{ code, msg, data }`；
 * code 为 200 / "200" / "S000200" 时成功，分页 data 为 `{ count, list }`。
 */

export interface ZspaceEnvelope<T> {
  code: number | string;
  msg?: string;
  message?: string;
  data: T;
}

export interface ZspaceListPage<T> {
  count?: number | string;
  list?: T[] | null;
  [key: string]: unknown;
}

export interface ZspaceArtistRef {
  artist_id?: string | number;
  name?: string;
  profile?: string;
  backdrop?: string;
}

export interface ZspaceTrack {
  song_id: string;
  song_name?: string;
  song_title?: string;
  artist?: string;
  artist_list?: ZspaceArtistRef[];
  album?: string;
  album_id?: string;
  album_artist?: string;
  song_cover?: string;
  song_date?: string;
  song_genre?: string;
  song_disc?: string;
  song_track?: string;
  song_size?: number | string;
  /** 毫秒 */
  song_duration?: number;
  song_path: string;
  song_encrypt_path?: string;
  /** 播放进度（毫秒，历史接口返回） */
  song_progress?: number;
  song_progress_update?: number | string;
  favorited?: number;
  play_count?: number;
  [key: string]: unknown;
}

export interface ZspaceAlbum {
  album_id: string;
  album?: string;
  artist?: string;
  artist_list?: ZspaceArtistRef[];
  cover?: string;
  date?: string;
  genre?: string;
  count?: number | string;
  /** 毫秒 */
  duration?: number;
  favorited?: number;
  [key: string]: unknown;
}

export interface ZspaceArtist {
  artist_id: string;
  artist?: string;
  artist_index?: string;
  profile?: string;
  backdrop?: string;
  song_count?: number | string;
  album_count?: number | string;
  favorited?: number;
  [key: string]: unknown;
}

export interface ZspacePlaylist {
  playlist_id: string | number;
  playlist_name: string;
  song_count?: number | string;
  duration?: number;
  playlist_shared?: number | boolean;
  favorited?: number;
  created_by?: string | number;
  [key: string]: unknown;
}

export interface ZspaceKeyPub {
  key_id?: string;
  key: string;
  name?: string;
  /** 新设备验证用的 nasid（服务端标识） */
  sign?: string;
  br?: string;
  [key: string]: unknown;
}

export interface ZspaceNasidDiscovery {
  username?: string;
  nasid: string;
  pubkey?: string;
  phone?: string;
  email?: string;
  lan?: string[];
  [key: string]: unknown;
}

export interface ZspaceLoginData {
  id?: string | number;
  username?: string;
  nickname?: string;
  is_master?: number;
  role?: string;
  avatar?: string;
  token?: string;
  nasid?: string;
  nas_id?: string;
  [key: string]: unknown;
}

export interface ZspacePlayInfo {
  uri: string;
  duration?: number;
  bitRate?: number | string;
  current_fmt?: string;
  [key: string]: unknown;
}

export interface ZspaceLatestData {
  album?: ZspaceAlbum[];
  artist?: ZspaceArtist[];
  song?: ZspaceTrack[];
}
