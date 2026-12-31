import http from '@ohos.net.http';
import { Logger } from 'audiodock_common';
import { probeFnos, resolveFnosAddress, probeZspace, resolveZspaceAddress } from 'features_network';
import { kvStore } from 'features_storage';

const TAG = 'LoginDiag';

// ============ 数据源映射（对齐 mobile 端 packages/services） ============
// 'Feiniu' 是本端展示用的 key，映射到后端/适配器口径的 'fnos'（飞牛音乐 trim.music）
export const SOURCEMAP: Record<string, string> = {
  'AudioDock': 'audiodock',
  'Subsonic': 'subsonic',
  'Emby': 'emby',
  'Feiniu': 'fnos',
  'ZSpace': 'zspace',
};

export const SOURCETIPSMAP: Record<string, string> = {
  'AudioDock': '所有支持 AudioDock 官方服务端',
  'Subsonic': '所有支持 Subsonic 协议的服务端，例如：Navidrome、Gonic 等',
  'Emby': '所有支持 Emby 协议的服务端',
  'Feiniu': '飞牛 fnOS 自带的音乐应用（trim.music），填 FN Connect ID（如 mmdctjj）即可',
  'ZSpace': '极空间 NAS 音乐（支持 zconnect.cn 或内网 http://IP:5055），新设备首次登录需短信验证',
};

/** 数据源展示名（SOURCEMAP 的 key 是技术标识，这里负责本地化） */
export const SOURCE_LABELS: Record<string, string> = {
  'AudioDock': 'AudioDock',
  'Subsonic': 'Subsonic',
  'Emby': 'Emby',
  'Feiniu': '飞牛',
  'ZSpace': '极空间',
};

async function getSavedZspaceNasId(): Promise<string> {
  try {
    const raw: string | null = await kvStore.get('zspace_session');
    if (raw === null || raw.length === 0) return '';
    const parsed: Record<string, string> = JSON.parse(raw) as Record<string, string>;
    return parsed['nasId'] ?? '';
  } catch (e) {
    return '';
  }
}

// ============ 服务器连通性探测（对齐 mobile networkUtils.checkServerConnectivity） ============
export async function checkServerConnectivity(address: string, sourceType: string): Promise<boolean> {
  if (!address) {
    return false;
  }

  const mappedType: string = SOURCEMAP[sourceType] || 'audiodock';

  // 飞牛音乐：`/sys/config` 免登录且必定返回服务器身份，能拿到 serverGUID 即视为存活。
  // 先归一化地址：支持只填 FN Connect ID（mmdctjj → https://mmdctjj.fnos.net），
  // 同时补协议/端口、去 /music 尾巴；归一化在协议校验之前，裸 ID 才不会被挡掉。
  if (mappedType === 'fnos') {
    let normalized: string = address;
    try {
      normalized = resolveFnosAddress(address).origin;
    } catch (e) {
      Logger.w(TAG, `fnos normalize failed: ${String(e)}`);
      return false;
    }
    const alive: boolean = await probeFnos(normalized);
    Logger.i(TAG, `fnos probe url=${normalized} alive=${alive}`);
    return alive;
  }

  // 极空间音乐：GET {origin}/key/pub?signme=1，能拿到公钥（或提示缺 nas_id）即视为网关存活。
  if (mappedType === 'zspace') {
    let normalized: string = address;
    try {
      normalized = resolveZspaceAddress(address).origin;
    } catch (e) {
      Logger.w(TAG, `zspace normalize failed: ${String(e)}`);
      return false;
    }
    const nasId: string = await getSavedZspaceNasId();
    const alive: boolean = await probeZspace(normalized, nasId);
    Logger.i(TAG, `zspace probe url=${normalized} alive=${alive}`);
    return alive;
  }

  if (!address.startsWith('http://') && !address.startsWith('https://')) {
    return false;
  }

  const base: string = address.replace(/\/+$/, '');
  let pingUrl: string;
  if (mappedType === 'subsonic') {
    pingUrl = `${base}/rest/ping.view?v=1.16.1&c=SoundX&f=json`;
  } else if (mappedType === 'emby') {
    pingUrl = `${base}/emby/System/Info/Public`;
  } else {
    pingUrl = `${base}/hello`;
  }

  const httpRequest = http.createHttp();
  try {
    const opts: http.HttpRequestOptions = {
      method: http.RequestMethod.GET,
      readTimeout: 3000,
      connectTimeout: 3000,
    };
    const response: http.HttpResponse = await httpRequest.request(pingUrl, opts);
    Logger.i(TAG, `ping url=${pingUrl} code=${response.responseCode} alive=${response.responseCode >= 200 && response.responseCode < 300}`);
    if (response.responseCode >= 200 && response.responseCode < 300) {
      return true;
    }
    // Subsonic 协议未授权时返回 401，但说明服务存活
    if (mappedType === 'subsonic' && response.responseCode === 401) {
      return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    httpRequest.destroy();
  }
}

// ============ 选择最优服务器（对齐 mobile networkUtils.selectBestServer） ============
// 优先内网地址（局域网直连更快），不可达时回退到外网地址。
export async function selectBestServer(
  internalAddress: string,
  externalAddress: string,
  sourceType: string,
): Promise<string | null> {
  const mapped: string = SOURCEMAP[sourceType] || 'audiodock';
  if (internalAddress) {
    const internalAlive: boolean = await checkServerConnectivity(internalAddress, sourceType);
    if (internalAlive) {
      // 飞牛/极空间返回归一化后的地址（纯 ID → https://<id>.fnos.net、裸 IP → http://ip:5055），保证存储口径一致
      if (mapped === 'fnos') return resolveFnosAddress(internalAddress).origin;
      if (mapped === 'zspace') return resolveZspaceAddress(internalAddress).origin;
      return internalAddress;
    }
  }
  if (externalAddress) {
    const externalAlive: boolean = await checkServerConnectivity(externalAddress, sourceType);
    if (externalAlive) {
      if (mapped === 'fnos') return resolveFnosAddress(externalAddress).origin;
      if (mapped === 'zspace') return resolveZspaceAddress(externalAddress).origin;
      return externalAddress;
    }
  }
  return null;
}
