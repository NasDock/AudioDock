/**
 * 封面主题色提取（mini）。
 *
 * mini 端没有 canvas / 本地解码能力（RN 的 Image.prefetch 与 offscreen canvas 都不可用），
 * 直接复用服务端公开端点 `GET /image/dominant-color?src=/covers/xxx.jpg` → { r, g, b }。
 * 该端点 @Public 免鉴权、磁盘缓存 + 长缓存头；仅接受 /covers/ 白名单，外链封面返回 404，
 * 调用方据此回退主题色即可（与 mobile/hm 外链取色失败回退一致）。
 *
 * 注意：全局 HttpExceptionFilter 把异常包成 HTTP 200 + body code，所以不能只看 res.ok，
 * 必须校验 r/g/b 都是 number 才算成功（对齐 hm dominantColor.ets 的校验）。
 */
import request from './request';

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** 只认 AudioDock 站内封面（外链会被服务端 allowlist 拒绝，直接跳过请求） */
function normalizeCover(cover?: string | null): string | null {
  if (!cover) return null;
  if (/^https?:\/\//i.test(cover)) return null;
  const clean = cover.startsWith('/') ? cover.substring(1) : cover;
  if (!clean.startsWith('covers/')) return null;
  return `/${clean}`;
}

/** 内存缓存 + in-flight 去重，避免页面反复进出于同一封面重复请求 */
const cache = new Map<string, Rgb | null>();
const inflight = new Map<string, Promise<Rgb | null>>();

export function getCachedDominantColor(cover?: string | null): Rgb | null {
  const key = normalizeCover(cover);
  if (key === null) return null;
  return cache.get(key) ?? null;
}

/** 按封面路径取主题色；失败/外链返回 null（调用方回退主题色） */
export function fetchDominantColor(cover?: string | null): Promise<Rgb | null> {
  const key = normalizeCover(cover);
  if (key === null) return Promise.resolve(null);
  if (cache.has(key)) return Promise.resolve(cache.get(key) ?? null);
  const pending = inflight.get(key);
  if (pending) return pending;

  const task = (async (): Promise<Rgb | null> => {
    let color: Rgb | null = null;
    try {
      const data: any = await request.get('/image/dominant-color', { params: { src: key } });
      if (
        data &&
        typeof data.r === 'number' &&
        typeof data.g === 'number' &&
        typeof data.b === 'number'
      ) {
        color = { r: data.r, g: data.g, b: data.b };
      }
    } catch {
      // 取色失败/外链/网络异常：回退主题色
    }
    cache.set(key, color);
    inflight.delete(key);
    return color;
  })();

  inflight.set(key, task);
  return task;
}

/** #RRGGBB（供 style 内联 backgroundColor 使用） */
export function rgbToHex(c: Rgb): string {
  const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${hex(c.r)}${hex(c.g)}${hex(c.b)}`;
}
