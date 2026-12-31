import { FnosSearchRecordAdapter } from "../fnos/search-record";
import type { IMusicAdapter } from "../interface";
import { ZspaceAlbumAdapter } from "./album";
import { ZspaceArtistAdapter } from "./artist";
import { ZspaceClient, type ZspaceConfig } from "./client";
import { ZspaceCollectionAdapter } from "./collection";
import { ZspaceMvAdapter } from "./mv";
import { ZspacePlaylistAdapter } from "./playlist";
import { ZspaceSearchAdapter } from "./search";
import { ZspaceTrackAdapter } from "./track";
import { ZspaceAuthAdapter, ZspaceUserAdapter } from "./user-auth";

/**
 * 极空间音乐（ZSpace，zconnect.cn）数据源适配器。
 *
 * 特性与接入要点：
 * - 登录：云端 `/quick/nasid` 自动发现 nas_id → NAS `/key/pub` RSA 加密账密 → `/auth/login`；
 *   新设备返回 `N001414`（`ZspaceApiError.kind === "device-verify"`），调用
 *   `adapter.auth.sendVerifyCode()` + `adapter.auth.verifyAndLogin(code)` 完成验证。
 * - 业务接口：`/zmusic/api/v2/*` 需 `Cookie`（token/zenithtoken/nas_id 等 7 项），
 *   浏览器 Web 端禁设 Cookie 头，需要 desktop 注册 Tauri / Vite 代理 transport。
 * - 媒体直链：`/transcode/audio/play`（dest_fmt=OP）解析出的 `/splay/...` 拼 `?nas_id=` 后
 *   **免 Cookie 可直接播放**且支持 Range；封面拼 `?nas_id=` 也可直接展示。
 * - 能力差异：无有声书模式、无 MV、无服务端搜索历史（端侧实现）、无独立推荐接口。
 */
export class ZspaceMusicAdapter implements IMusicAdapter {
  track: ZspaceTrackAdapter;
  album: ZspaceAlbumAdapter;
  artist: ZspaceArtistAdapter;
  playlist: ZspacePlaylistAdapter;
  collection: ZspaceCollectionAdapter;
  user: ZspaceUserAdapter;
  auth: ZspaceAuthAdapter;
  mv: ZspaceMvAdapter;
  search: ZspaceSearchAdapter;
  searchRecord: FnosSearchRecordAdapter;
  client: ZspaceClient;

  constructor(config?: ZspaceConfig) {
    this.client = new ZspaceClient(config);
    this.track = new ZspaceTrackAdapter(this.client);
    this.album = new ZspaceAlbumAdapter(this.client, this.track);
    this.artist = new ZspaceArtistAdapter(this.client);
    this.playlist = new ZspacePlaylistAdapter(this.client);
    this.collection = new ZspaceCollectionAdapter();
    this.user = new ZspaceUserAdapter(this.client);
    this.auth = new ZspaceAuthAdapter(this.client);
    this.mv = new ZspaceMvAdapter();
    this.search = new ZspaceSearchAdapter(this.client);
    this.searchRecord = new FnosSearchRecordAdapter("zspace");
  }
}

export {
  ZspaceClient,
  ZspaceApiError,
  ZSPACE_CODES,
  resolveZspaceServer,
  serializeZspaceForm,
  setZspaceTransport,
  getZspaceTransport,
} from "./client";
export type {
  ZspaceConfig,
  ZspaceErrorKind,
  ZspaceRequestOptions,
  ZspaceResolvedServer,
  ZspaceSessionInfo,
  ZspaceTransport,
  ZspaceTransportRequest,
  ZspaceTransportResponse,
} from "./client";
export { ZSPACE_MUSIC_PREFIX, ZSPACE_VERSION, ZSPACE_ALL_PAGE_SIZE } from "./query";
export type * from "./types";
