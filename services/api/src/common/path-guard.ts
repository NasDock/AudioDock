import { realpathSync } from 'fs';
import { basename, dirname, resolve, sep } from 'path';

/**
 * 路径守卫：所有「用户可传入路径」的接口都必须经过这里。
 *
 * 依据 fnOS 开放平台 FAQ「有文件读写接口时要注意什么？」：
 *  - 只接受应用已获授权目录内的路径（fnOS 侧对应 /vol* 存储卷内的授权目录）
 *  - 先归一化路径再校验真实目标，避免 ../ 穿越、编码绕过、目录前缀伪装、符号链接逃逸
 *
 * 参考 BookDock 的同名实现（apps/server/src/common/utils/path-guard.ts），
 * 这里额外提供 fnOS 存储卷（/volN）判定。
 */
export class UnsafePathError extends Error {
  constructor(message = '非法的文件路径') {
    super(message);
    this.name = 'UnsafePathError';
  }
}

const MAX_DECODE_ROUNDS = 3;

/**
 * 与 HTTP 层一致地做 percent-decode，并且只要结果里仍有编码就继续解。
 *
 * 这样 `%252e%252e%252f`（双重编码）也会在第一次校验前变成 `../`，
 * 不会被「校验后再解码」绕过。
 */
export function decodePathFully(raw: string): string {
  let current = typeof raw === 'string' ? raw : '';
  for (let i = 0; i < MAX_DECODE_ROUNDS; i++) {
    if (!/%[0-9a-fA-F]{2}/.test(current)) break;
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      // 非法转义序列：保留原值，normalizeRelativePath 的分段校验会拦下可疑内容
      break;
    }
    if (decoded === current) break;
    current = decoded;
  }
  return current;
}

/**
 * 校验路径中是否藏有编码后的上级目录（`%2e%2e%2f`、`%252e%252e%252f` 等）。
 *
 * 只做拒绝、不做改写：文件名里出现 `%20` 这类字面量时不应该被误解码。
 * FAQ 要求“校验时应使用与实际文件操作一致的解码结果”，因此这里用解码后的
 * 结果做判断，但保留原串去做路径解析。
 */
export function assertNoEncodedTraversal(raw: string): void {
  const decoded = decodePathFully(raw ?? '');
  if (decoded.includes('\0')) {
    throw new UnsafePathError('路径包含非法字符');
  }
  const segments = decoded.split(/[\\/]+/);
  if (segments.some((segment) => segment === '..')) {
    throw new UnsafePathError('路径不能包含上级目录');
  }
}

/**
 * 归一化用户传入的相对路径：
 *  - 拒绝 NUL 字节
 *  - 拒绝任何 `..` 分段（多次 percent 解码之后判断）
 *  - `\` 视作分隔符，避免 Windows 风格载荷绕过
 *  - 丢弃 `.` 与空分段
 *
 * 返回值统一用 `/` 分隔且不带前导 `/`，可以安全拼到授权根目录下。
 */
export function normalizeRelativePath(raw: string): string {
  const decoded = decodePathFully(raw ?? '');
  if (decoded.includes('\0')) {
    throw new UnsafePathError('路径包含非法字符');
  }

  const segments = decoded.split(/[\\/]+/);
  const safe: string[] = [];
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      throw new UnsafePathError('路径不能包含上级目录');
    }
    safe.push(segment);
  }
  return safe.join('/');
}

/**
 * child 是否等于 parent 或位于 parent 之下。
 *
 * 按完整目录边界比较，所以 `/vol1/share` 不会匹配 `/vol1/share-other`。
 */
export function isPathInside(parent: string, child: string): boolean {
  if (child === parent) return true;
  const prefix = parent.endsWith(sep) ? parent : parent + sep;
  return child.startsWith(prefix);
}

/**
 * 尽可能解析符号链接。目标尚不存在时，解析最近的存在祖先再拼回剩余分段，
 * 这样「父目录是软链」的情况也能被发现。
 */
export function realPathBestEffort(target: string): string {
  let current = resolve(target);
  const tail: string[] = [];

  for (let i = 0; i < 64; i++) {
    try {
      const real = realpathSync(current);
      return tail.length ? resolve(real, ...tail) : real;
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(target);
      tail.unshift(basename(current));
      current = parent;
    }
  }
  return resolve(target);
}

/**
 * 把相对路径解析到 rootDir 内，并确认结果仍在 rootDir 内（同时校验符号链接后的真实路径）。
 *
 * @throws UnsafePathError 路径越界
 */
export function resolveWithinRoot(rootDir: string, relativePath: string): string {
  const base = resolve(rootDir);
  const relative = normalizeRelativePath(relativePath);
  const target = relative ? resolve(base, relative) : base;

  if (!isPathInside(base, target)) {
    throw new UnsafePathError('路径超出允许的目录范围');
  }

  // 软链检查：授权目录里的软链可能指向任意位置
  const realBase = realPathBestEffort(base);
  const realTarget = realPathBestEffort(target);
  if (!isPathInside(realBase, realTarget)) {
    throw new UnsafePathError('路径超出允许的目录范围');
  }

  return target;
}

/**
 * 校验一个「已经是绝对路径」的用户输入是否位于给定根目录之一内。
 *
 * @throws UnsafePathError 路径越界
 */
export function assertWithinRoots(absolutePath: string, roots: string[]): string {
  const target = resolve(absolutePath);
  const realTarget = realPathBestEffort(target);

  for (const root of roots) {
    const base = resolve(root);
    if (isPathInside(base, target) && isPathInside(realPathBestEffort(base), realTarget)) {
      return target;
    }
  }

  throw new UnsafePathError('路径超出允许的目录范围');
}

/**
 * 只保留文件名（去掉目录部分），并保证结果是普通文件名（无分隔符、无 `..`）。
 */
export function safeFileName(rawName: string): string {
  const name = basename(String(rawName ?? '').replace(/\\/g, '/'));
  const cleaned = name.replace(/[\0\r\n]/g, '').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new UnsafePathError('非法的文件名');
  }
  return cleaned;
}

/**
 * fnOS 存储卷判定：只认 `/volN`（N 为数字），且必须是完整路径边界。
 *
 * `/volume-fake/...` 这类路径不能通过（FAQ 特别点名了这个坑）。
 */
export const STORAGE_VOLUME_PATTERN = /^\/vol\d+(?:\/|$)/;

export function isStorageVolumePath(target: string): boolean {
  return STORAGE_VOLUME_PATTERN.test(resolve(target));
}

/**
 * 校验路径位于 fnOS 存储卷内。
 *
 * @throws UnsafePathError 不在存储卷内
 */
export function assertStorageVolumePath(target: string): string {
  const resolved = resolve(target);
  if (!isStorageVolumePath(resolved)) {
    throw new UnsafePathError('路径必须位于存储卷（/vol*）内');
  }
  return resolved;
}
