import * as path from 'path';
import {
  DEFAULT_AUDIOBOOK_DIR,
  DEFAULT_CACHE_DIR,
  DEFAULT_MUSIC_DIR,
  DEFAULT_MV_DIR,
  DEFAULT_TXT_DIR,
} from './media-paths';
import { assertNoEncodedTraversal, assertWithinRoots, UnsafePathError } from './path-guard';
import { resolvePathList, splitPathList } from './path-list';

/**
 * 应用已获授权的媒体根目录。
 *
 * 这些目录来自环境变量（fnOS 部署时由安装向导填写并挂载进容器）：
 *  - MUSIC_BASE_DIR / AUDIO_BOOK_DIR / MV_BASE_DIR：媒体库目录
 *  - CACHE_DIR：封面、转码缓存等应用自有数据
 *  - TXT_BASE_DIR：TTS 使用的 txt 目录
 *
 * 用户接口传入的路径必须落在这些目录之内，容器里的 /etc、/proc 等一律拒绝。
 */
export interface MediaRoots {
  music: string[];
  audiobook: string[];
  mv: string[];
  cache: string[];
  txt: string[];
}

export const getMediaRoots = (): MediaRoots => ({
  music: resolvePathList(process.env.MUSIC_BASE_DIR, DEFAULT_MUSIC_DIR),
  audiobook: resolvePathList(process.env.AUDIO_BOOK_DIR, DEFAULT_AUDIOBOOK_DIR),
  mv: resolvePathList(process.env.MV_BASE_DIR, DEFAULT_MV_DIR),
  cache: [path.resolve(process.env.CACHE_DIR || DEFAULT_CACHE_DIR)],
  txt: resolvePathList(process.env.TXT_BASE_DIR, DEFAULT_TXT_DIR),
});

/** 全部授权根目录（用于「文件只能落在授权目录内」这类粗粒度校验） */
export const allMediaRoots = (roots: MediaRoots): string[] => [
  ...roots.music,
  ...roots.audiobook,
  ...roots.mv,
  ...roots.cache,
  ...roots.txt,
];

/**
 * 应用运行时自有的目录（转码缓存等）。
 *
 * 这些目录不在用户填写的媒体目录里，但属于应用自己的数据，播放时必须允许访问。
 */
export const getAppRuntimeRoots = (): string[] => {
  const cacheDir = path.resolve(process.env.CACHE_DIR || DEFAULT_CACHE_DIR);
  const cwd = process.cwd();
  const roots = [
    path.join(cacheDir, 'transcoded-audio'),
    path.join(cacheDir, 'transcoded-mv'),
    path.resolve(cwd, 'music', 'transcoded-audio'),
    path.resolve(cwd, 'music', 'transcoded-mv'),
  ];
  if (process.env.TRANSCODE_CACHE_DIR) {
    roots.push(path.resolve(process.env.TRANSCODE_CACHE_DIR));
  }
  return roots;
};

/**
 * 校验用户传入的一组路径（字符串或字符串数组，支持 `;` / `,` 分隔），
 * 要求每一项都落在给定的授权根目录内。
 *
 * - 传空 / 未传：回退到授权根目录本身（即服务端默认目录）
 * - 传了但不在授权目录内：抛 UnsafePathError，由上层转成 400
 */
export const assertAuthorizedPathList = (
  raw: string | string[] | undefined,
  roots: string[],
  label: string,
): string[] => {
  const candidates: string[] = [];

  if (Array.isArray(raw)) {
    for (const item of raw) {
      candidates.push(...splitPathList(item));
    }
  } else if (typeof raw === 'string') {
    candidates.push(...splitPathList(raw));
  }

  if (candidates.length === 0) {
    return [...roots];
  }

  const resolved: string[] = [];
  for (const candidate of candidates) {
    try {
      // 编码绕过：%2e%2e%2f / %252e%252e%252f 一律拒绝
      assertNoEncodedTraversal(candidate);
      const target = assertWithinRoots(path.resolve(candidate), roots);
      resolved.push(target);
    } catch (error) {
      if (error instanceof UnsafePathError) {
        throw new UnsafePathError(`${label}超出允许的目录范围：${candidate}`);
      }
      throw error;
    }
  }

  return Array.from(new Set(resolved));
};
