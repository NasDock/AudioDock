import { AudiobookshelfConfig, AudiobookshelfMusicAdapter } from "./audiobookshelf";
import { EmbyConfig, EmbyMusicAdapter } from "./emby";
import { FnosMusicAdapter } from "./fnos";
import type { FnosConfig } from "./fnos";
import { resolveFnosServer } from "./fnos";
import { IMusicAdapter } from "./interface";
import { NativeMusicAdapter } from "./native";
import { SubsonicMusicAdapter } from "./subsonic";
import { SubsonicConfig } from "./subsonic/client";
import { UgreenMusicAdapter } from "./ugreen";
import type { UgreenConfig } from "./ugreen";
import { resolveUgreenServer } from "./ugreen";
import { ZspaceMusicAdapter } from "./zspace";
import type { ZspaceConfig } from "./zspace";
import { resolveZspaceServer } from "./zspace";

// 飞牛音乐的签名器/传输层注入点（第三方签名模块、Tauri 传输层挂这里）
export { getFnosSigner, setFnosSigner, setFnosAuthKeys, getFnosAuthKeys, hasFnosAuthKeys } from "./fnos";
export { setSearchRecordStorage } from "./fnos";
export type { FnosSigner, FnosSignInput, FnosSignature, FnosAuthKeys, SearchRecordStorage } from "./fnos";
export {
  normalizeFnosBaseUrl,
  normalizeFnosDeviceId,
  resolveFnosServer,
  FnosApiError,
  FNOS_CODES,
  FNOS_CODE_SESSION_EXPIRED,
  setFnosTransport,
  getFnosTransport,
  setFnosMediaProxy,
  getFnosMediaProxy,
} from "./fnos";
export type {
  FnosTransport,
  FnosTransportRequest,
  FnosTransportResponse,
  FnosErrorKind,
  FnosSystemConfig,
} from "./fnos";

// 绿联音乐（UGOS Pro com.ugreen.music）注入点
export {
  UgreenApiError,
  UGREEN_CODES,
  UGREEN_SORT,
  resolveUgreenServer,
  rsaEncryptBase64,
} from "./ugreen";
export type { UgreenResolvedServer, UgreenRawResponse, UgreenErrorKind } from "./ugreen";

// 极空间音乐（ZSpace）注入点
export {
  ZspaceApiError,
  ZSPACE_CODES,
  ZSPACE_MUSIC_PREFIX,
  ZSPACE_VERSION,
  resolveZspaceServer,
  serializeZspaceForm,
  setZspaceTransport,
  getZspaceTransport,
  ZspaceClient,
} from "./zspace";
export type {
  ZspaceMusicAdapter,
  ZspaceConfig,
  ZspaceErrorKind,
  ZspaceRequestOptions,
  ZspaceResolvedServer,
  ZspaceSessionInfo,
  ZspaceTransport,
  ZspaceTransportRequest,
  ZspaceTransportResponse,
} from "./zspace";

/**
 * 把用户在登录页填写的「地址」统一归一化成完整 URL（各端共用同一个口径）。
 *
 * 支持第三方 NAS 的简写：
 * - 飞牛（`fnos`）：只填 FN Connect ID（`mmdctjj`）→ `https://mmdctjj.fnos.net`
 * - 绿联（`ugreen`）：需填完整地址（uglink `xxx.cn22.ug.link` 或 NAS 地址），仅补 `https://` / 默认端口，不按 ID 推导域名
 * - 内网 IP / 域名（`192.168.1.10`）仍按各自默认端口补齐，行为不变
 * - 其他数据源原样返回（不做改动）
 *
 * 归一化失败时返回原值，交给上层「必须以 http 开头」的校验去报错。
 */
export const normalizeMusicSourceAddress = (mappedType: string, raw: string): string => {
  const value = String(raw || "").trim();
  if (!value) return "";
  try {
    if (mappedType === "fnos") return resolveFnosServer(value).origin;
    if (mappedType === "ugreen") return resolveUgreenServer(value).origin;
    if (mappedType === "zspace") return resolveZspaceServer(value).origin;
  } catch {
    // 地址不合法时原样返回，交给上层校验报错
  }
  return value;
};

let currentAdapter: IMusicAdapter = new NativeMusicAdapter();

export const getAdapter = (): IMusicAdapter => {
  // console.log("[Adapter Manager] getAdapter called, current type:", currentAdapter.constructor.name);
  return currentAdapter;
};

export const useNativeAdapter = () => {
  console.log("[Adapter Manager] Switching to Native Adapter");
  currentAdapter = new NativeMusicAdapter();
};

export const useSubsonicAdapter = (config?: SubsonicConfig) => {
  console.log("[Adapter Manager] Switching to Subsonic Adapter");
  currentAdapter = new SubsonicMusicAdapter(config);
};

export const useEmbyAdapter = (config?: EmbyConfig) => {
  console.log("[Adapter Manager] Switching to Emby Adapter");
  currentAdapter = new EmbyMusicAdapter(config);
};

export const useAudiobookshelfAdapter = (config?: AudiobookshelfConfig) => {
  console.log("[Adapter Manager] Switching to Audiobookshelf Adapter");
  currentAdapter = new AudiobookshelfMusicAdapter(config);
};

export const useFnosAdapter = (config?: FnosConfig) => {
  console.log("[Adapter Manager] Switching to Fnos (fnOS Music) Adapter");
  currentAdapter = new FnosMusicAdapter(config);
};

export const useUgreenAdapter = (config?: UgreenConfig) => {
  console.log("[Adapter Manager] Switching to Ugreen (UGOS Music) Adapter");
  currentAdapter = new UgreenMusicAdapter(config);
};

export const useZspaceAdapter = (config?: ZspaceConfig): ZspaceMusicAdapter => {
  console.log("[Adapter Manager] Switching to Zspace Music Adapter");
  const adapter = new ZspaceMusicAdapter(config);
  currentAdapter = adapter;
  return adapter;
};
