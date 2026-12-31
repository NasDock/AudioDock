/**
 * 极空间音乐（ZSpace）接口原始类型（ArkTS 版）。
 *
 * 网关前缀 `/zmusic/api/v2`，统一信封 `{ code, msg, data }`；
 * code 为 200 / "200" / "S000200" 时成功，分页 data 为 `{ count, list }`。
 * 字段口径对齐 packages/services/src/adapter/zspace/types.ts。
 *
 * ArkTS 不允许索引签名，这里只声明适配器真正用到的字段。
 */

export interface ZspaceEnvelope<T> {
  code: string | number;
  msg?: string;
  message?: string;
  data: T;
}

export interface ZspacePage<T> {
  count?: number | string;
  list?: T[];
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
  song_cover?: string;
  song_date?: string;
  song_disc?: string;
  /** 音轨号（字符串形式返回） */
  song_track?: string | number;
  /** 毫秒 */
  song_duration?: number;
  song_path?: string;
  /** 播放进度（毫秒，历史接口返回） */
  song_progress?: number;
  song_progress_update?: number | string;
  favorited?: number;
}

export interface ZspaceAlbum {
  album_id: string;
  album?: string;
  artist?: string;
  artist_list?: ZspaceArtistRef[];
  cover?: string;
  date?: string;
  favorited?: number;
}

export interface ZspaceArtist {
  artist_id?: string | number;
  artist?: string;
  profile?: string;
  backdrop?: string;
}

export interface ZspacePlaylist {
  playlist_id: string | number;
  playlist_name?: string;
  song_count?: number | string;
  cover?: string;
  playlist_cover?: string;
  cover_url?: string;
  created_by?: string | number;
}

export interface ZspaceKeyPub {
  key_id?: string;
  key: string;
  /** 新设备验证用的 nasid（服务端标识） */
  sign?: string;
}

export interface ZspaceNasidDiscovery {
  nasid: string;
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
}

export interface ZspacePlayInfo {
  uri: string;
}

export interface ZspaceLatestData {
  song?: ZspaceTrack[];
}

export interface ZspaceLyricsData {
  song_lyrics?: string;
}

export interface ZspaceSmsProofData {
  sms_proof?: string;
  email_proof?: string;
}

export interface ZspaceCreatedPlaylist {
  playlist_id?: string | number;
}
