import { setZspaceTransport } from '@soundx/services';
import Taro from '@tarojs/taro';

const ZSPACE_DEVICE_ID_KEY = 'zspace_device_id_v1';
const ZSPACE_META_PREFIX = 'zspace_meta_';
const ZSPACE_LAST_NAS_ID_KEY = 'zspace_last_nas_id';

export interface ZspaceStoredMeta {
  nasId?: string;
  deviceId?: string;
}

const randomHex32 = (): string => {
  let out = '';
  for (let i = 0; i < 32; i++) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out;
};

/** 极空间要求 32 位 hex 设备标识；持久化复用可避免每次冷启动都触发新设备短信验证 */
export const getZspaceStableDeviceId = (): string => {
  try {
    const existing = String(Taro.getStorageSync(ZSPACE_DEVICE_ID_KEY) || '').trim();
    if (/^[0-9a-f]{32}$/i.test(existing)) return existing.toLowerCase();
    const next = randomHex32();
    Taro.setStorageSync(ZSPACE_DEVICE_ID_KEY, next);
    return next;
  } catch {
    return randomHex32();
  }
};

export const loadZspaceMeta = (origin: string): ZspaceStoredMeta | null => {
  try {
    const raw = Taro.getStorageSync(`${ZSPACE_META_PREFIX}${origin}`);
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (parsed && typeof parsed === 'object') return parsed as ZspaceStoredMeta;
    return null;
  } catch {
    return null;
  }
};

export const saveZspaceMeta = (origin: string, meta: ZspaceStoredMeta) => {
  try {
    Taro.setStorageSync(`${ZSPACE_META_PREFIX}${origin}`, JSON.stringify(meta));
    if (meta.nasId) Taro.setStorageSync(ZSPACE_LAST_NAS_ID_KEY, meta.nasId);
  } catch {
    // storage 写满不影响当次会话
  }
};

export const getZspaceLastNasId = (origin?: string): string => {
  if (origin) {
    const meta = loadZspaceMeta(origin);
    if (meta?.nasId) return String(meta.nasId);
  }
  try {
    return String(Taro.getStorageSync(ZSPACE_LAST_NAS_ID_KEY) || '').trim();
  } catch {
    return '';
  }
};

let registered = false;

/**
 * 小程序 transport：直接用 Taro.request，不能用 axios taroAdapter
 * （后者会 JSON.parse 字符串 body，且 axios 适配层对自定义 Cookie 头处理不一致）。
 * Cookie 必须原样透传（业务 /zmusic/api/v2/* 依赖 client 拼好的 7 项 Cookie）。
 */
export const registerZspaceTransport = () => {
  if (registered) return;
  registered = true;
  setZspaceTransport(async (req) => {
    const header: Record<string, string> = { ...req.headers };
    if (req.method === 'POST') {
      const hasContentType = Object.keys(header).some((k) => k.toLowerCase() === 'content-type');
      if (!hasContentType) header['content-type'] = 'application/x-www-form-urlencoded';
    }

    const res = await Taro.request({
      url: req.url,
      method: req.method,
      header,
      data: req.method === 'POST' ? (req.body ?? '') : undefined,
      timeout: 25000,
    });

    const data =
      typeof res.data === 'string'
        ? res.data
        : res.data === undefined || res.data === null
          ? ''
          : JSON.stringify(res.data);
    const headers = (res.header || {}) as Record<string, string>;
    const contentType = headers['content-type'] || headers['Content-Type'] || '';

    return {
      status: res.statusCode,
      data,
      contentType,
    };
  });
};
