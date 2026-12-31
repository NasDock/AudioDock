import {
  setZspaceTransport,
  type ZspaceTransport,
} from "@soundx/services";
import { invoke } from "@tauri-apps/api/core";
import { isWeb } from "../utils/platform";

/**
 * 极空间音乐（ZSpace）HTTP 传输层。
 *
 * 极空间云端接口（`api.zenithspace.net`，公钥/`/quick/nasid`/短信验证）自带
 * `Access-Control-Allow-Origin: *`，直接走浏览器 `fetch` 即可（不要走代理，
 * 也不要带 NAS Cookie）。
 *
 * NAS 业务接口要求 `Cookie` 请求头：
 * - Tauri：走 `zspace_request` Rust 命令，Cookie 原样透传（`src-tauri/src/zspace_http.rs`）。
 * - web dev：走 vite `/__zspace` 中间件把 `x-zspace-cookie` 转成 `Cookie` 头。
 *
 * 播放直链 `/splay/...?nas_id=` 与封面 `?nas_id=` 已实测免 Cookie 200，不经此通道。
 */

interface ZspaceRustResponse {
  status: number;
  body: string;
  contentType?: string;
  location?: string | null;
}

const isCloudUrl = (url: string): boolean => {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "zenithspace.net" || host.endsWith(".zenithspace.net");
  } catch {
    return false;
  }
};

const directFetchTransport: ZspaceTransport = async (request) => {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    credentials: "omit",
  });
  return {
    status: response.status,
    data: await response.text(),
    contentType: response.headers.get("content-type") || "",
  };
};

const tauriTransport: ZspaceTransport = async (request) => {
  const response = await invoke<ZspaceRustResponse>("zspace_request", {
    method: request.method,
    url: request.url,
    headers: request.headers,
    body: request.body ?? null,
  });
  return {
    status: response.status,
    data: response.body,
    contentType: response.contentType || "",
  };
};

const proxyTransport: ZspaceTransport = async (request) => {
  // 云端接口 CORS 开放，直连即可
  if (isCloudUrl(request.url)) return directFetchTransport(request);

  const target = new URL(request.url);
  const headers: Record<string, string> = {
    "x-zspace-base": target.origin,
    Accept: request.headers.Accept || request.headers.accept || "*/*",
  };
  const contentType = request.headers["Content-Type"] || request.headers["content-type"];
  if (contentType) headers["Content-Type"] = contentType;
  const cookie = request.headers.Cookie || request.headers.cookie;
  if (cookie) headers["x-zspace-cookie"] = cookie;

  const response = await fetch(`/__zspace${target.pathname}${target.search}`, {
    method: request.method,
    headers,
    body: request.body,
    credentials: "omit",
  });
  return {
    status: response.status,
    data: await response.text(),
    contentType: response.headers.get("content-type") || "",
  };
};

export interface ZspaceStoredMeta {
  nasId?: string;
  deviceId?: string;
}

const metaKey = (address: string) => {
  try {
    const origin = new URL(address).origin;
    return `zspace_meta_${origin}`;
  } catch {
    return `zspace_meta_${address}`;
  }
};

export const loadZspaceMeta = (address: string): ZspaceStoredMeta => {
  try {
    const raw = localStorage.getItem(metaKey(address));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as ZspaceStoredMeta;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

export const saveZspaceMeta = (address: string, meta: ZspaceStoredMeta) => {
  try {
    localStorage.setItem(
      metaKey(address),
      JSON.stringify({
        nasId: meta.nasId || undefined,
        deviceId: meta.deviceId || undefined,
      }),
    );
  } catch (error) {
    console.warn("[Zspace] 保存设备元信息失败", error);
  }
};

let registered = false;

/** 在 App 启动时调用一次（`https/index.ts` 模块加载时） */
export const registerZspaceTransport = () => {
  if (registered) return;
  if (isWeb()) {
    if (import.meta.env.DEV) {
      setZspaceTransport(proxyTransport);
      registered = true;
      console.log("[Zspace] 已注入 dev 代理传输层（/__zspace）");
      return;
    }
    console.log("[Zspace] web 生产构建不做传输层注入（需反向代理）；跨域 Cookie 请求可能受限");
    return;
  }
  // Tauri 下云端接口直连 fetch 更快，NAS 请求统一走 Rust；包一层自动分流
  const dispatchingTransport: ZspaceTransport = async (request) => {
    if (isCloudUrl(request.url)) return directFetchTransport(request);
    return tauriTransport(request);
  };
  setZspaceTransport(dispatchingTransport);
  registered = true;
  console.log("[Zspace] 已注入 Rust 传输层（zspace_request）");
};
