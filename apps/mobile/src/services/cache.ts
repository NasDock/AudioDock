import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { Track } from '../models';
import { getSourceKey } from '../https';

const CACHE_DIR = `${FileSystem.documentDirectory || ''}audio_cache/`;
const COVER_CACHE_DIR = `${FileSystem.documentDirectory || ''}cover_cache/`;
const OFFLINE_TRACKS_KEY = 'offline_tracks';
const coverDownloadPromises = new Map<string, Promise<string>>();
// 已确认存在的封面磁盘路径。只记录真实命中，避免 UI 首帧再发起远端请求。
const cachedCoverFiles = new Map<string, string>();

/**
 * 缓存文件名 key（多数据源隔离）。
 * 不同源同 track_id 是两首不同的歌，文件名必须带源前缀，否则互相覆盖/误命中（串歌）。
 * 格式：`{sourceKey}_{trackId}`，与内存索引 cachedTrackIds 的 key 一致。
 */
const cacheKey = (trackId: number | string): string => `${getSourceKey()}_${trackId}`;

/**
 * Ensure the cache directory exists
 */
export const ensureCacheDirExists = async () => {
  const dirInfo = await FileSystem.getInfoAsync(CACHE_DIR);
  if (!dirInfo.exists) {
    await FileSystem.makeDirectoryAsync(CACHE_DIR, { intermediates: true });
  }
};

/**
 * Ensure the cover cache directory exists
 */
export const ensureCoverCacheDirExists = async () => {
  const dirInfo = await FileSystem.getInfoAsync(COVER_CACHE_DIR);
  if (!dirInfo.exists) {
    await FileSystem.makeDirectoryAsync(COVER_CACHE_DIR, { intermediates: true });
  }
};

const hashString = (value: string): string => {
  let hash = 5381;
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 33) ^ value.charCodeAt(i);
  }
  return Math.abs(hash >>> 0).toString(36);
};

const getCoverExtension = (url: string): string => {
  const cleanUrl = url.split("?")[0];
  const ext = cleanUrl.split(".").pop()?.toLowerCase();
  if (!ext) return "jpg";
  if (ext === "jpeg" || ext === "jpg" || ext === "png" || ext === "webp") {
    return ext;
  }
  return "jpg";
};

export const getCoverLocalPath = (url: string): string => {
  const ext = getCoverExtension(url);
  return `${COVER_CACHE_DIR}${hashString(url)}.${ext}`;
};

export const getCachedCoverSync = (url: string): string | null => {
  return cachedCoverFiles.get(url) || null;
};

export const getCachedCover = async (url: string): Promise<string | null> => {
  try {
    const localPath = getCoverLocalPath(url);
    const info = await FileSystem.getInfoAsync(localPath);
    if (info.exists) {
      cachedCoverFiles.set(url, localPath);
      return localPath;
    }
    cachedCoverFiles.delete(url);
    return null;
  } catch {
    cachedCoverFiles.delete(url);
    return null;
  }
};

/**
 * 缓存封面到本地。
 *
 * `headers` 用于飞牛这类「媒体接口只认 Authorization 头」的数据源：
 * 不带头下载会 401（fnos 的 /static/cover 实测只认头）。
 */
export const cacheCover = async (
  url: string,
  headers?: Record<string, string>,
): Promise<string> => {
  if (!url) return url;
  if (!url.startsWith("http://") && !url.startsWith("https://")) return url;

  const existing = coverDownloadPromises.get(url);
  if (existing) return existing;

  const promise = (async () => {
    try {
      await ensureCoverCacheDirExists();

      const localPath = getCoverLocalPath(url);
      const exists = await FileSystem.getInfoAsync(localPath);
      if (exists.exists) {
        cachedCoverFiles.set(url, localPath);
        return localPath;
      }

      const tempPath = `${localPath}.tmp`;
      const result = await FileSystem.downloadAsync(url, tempPath, { headers });
      if (result.status === 200) {
        await FileSystem.moveAsync({ from: tempPath, to: localPath });
        cachedCoverFiles.set(url, localPath);
        return localPath;
      }

      await FileSystem.deleteAsync(tempPath, { idempotent: true });
      return url;
    } catch (e) {
      console.error("[Cache] Failed to cache cover", e);
      return url;
    } finally {
      coverDownloadPromises.delete(url);
    }
  })();

  coverDownloadPromises.set(url, promise);
  return promise;
};

/**
 * Get the local path for a track
 * 文件名带源前缀：{sourceKey}_{trackId}.{ext}，不同源同 track_id 物理隔离。
 */
export const getLocalPath = (trackId: number | string, originalPath: string): string => {
  const extension = originalPath.split('.').pop() || 'mp3';
  return `${CACHE_DIR}${cacheKey(trackId)}.${extension}`;
};

/**
 * Check if a track is cached locally
 */
export const isCached = async (trackId: number | string, originalPath: string): Promise<string | null> => {
  try {
    const localPath = getLocalPath(trackId, originalPath);
    const fileInfo = await FileSystem.getInfoAsync(localPath);
    return fileInfo.exists ? localPath : null;
  } catch {
    return null;
  }
};

/**
 * 秒播优化：音频缓存的同步内存索引。
 * 起播路径不能 await 任何 IO（FileSystem.getInfoAsync 也不行），
 * 否则「点击→出声」会被磁盘检查拖慢。这里用 Map 缓存已知命中的
 * cacheKey → 磁盘上的真实文件名（含扩展名），App 启动时从磁盘初始化一次，
 * 之后下载成功/删除时同步维护。
 *
 * ⚠️ 必须存真实文件名而不是查询时用 track.path 现推扩展名：
 * 下载时扩展名来自下载 URL，播放时 track.path 可能不同（如远端转码流
 * 无扩展名），现推会拼出磁盘上不存在的 file:// 路径，AVPlayer 加载后
 * isPlayable=false，直接抛 SwiftAudioEx itemWasUnplayable（error 4）。
 */
const cachedTrackFiles = new Map<string, string>();
let cacheIndexInitPromise: Promise<void> | null = null;

const ensureCacheIndex = (): Promise<void> => {
  if (cacheIndexInitPromise) return cacheIndexInitPromise;
  cacheIndexInitPromise = (async () => {
    try {
      await ensureCacheDirExists();
      const files = await FileSystem.readDirectoryAsync(CACHE_DIR);
      for (const f of files) {
        // 文件名格式：{sourceKey}_{trackId}.{ext}，跳过 .tmp 半成品
        // 整个「文件名去掉扩展名」就是缓存 key，已含源前缀，天然按源隔离
        if (f.endsWith('.tmp')) continue;
        const dot = f.lastIndexOf('.');
        if (dot > 0) cachedTrackFiles.set(f.substring(0, dot), f);
      }
      console.log(`[Cache] Audio cache index ready: ${cachedTrackFiles.size} entries`);
    } catch (e) {
      console.warn('[Cache] Failed to init audio cache index', e);
    }
  })();
  return cacheIndexInitPromise;
};

// 模块加载即开始预热索引（不阻塞 import）
ensureCacheIndex();

/**
 * 同步判断曲目是否已缓存。索引未初始化完成时返回 null（保守走远端，
 * 不阻塞起播）；初始化完成后命中则返回本地 file:// 路径。
 * key 含源前缀，仅命中当前源的缓存；返回索引记录的真实文件名，
 * 保证路径一定对应磁盘上存在的那个文件。
 */
export const getCachedTrackPathSync = (
  trackId: number | string,
  originalPath: string,
): string | null => {
  const file = cachedTrackFiles.get(cacheKey(trackId));
  if (!file) return null;
  // resolveLocalPath 确保 file:// 前缀（RNTP 要求本地文件必须带 scheme）
  return resolveLocalPath(`${CACHE_DIR}${file}`);
};

const markCached = (trackId: number | string, localPath: string): void => {
  const file = localPath.split('/').pop();
  if (file) cachedTrackFiles.set(cacheKey(trackId), file);
};

/**
 * 删除某曲目的本地缓存文件，并同步更新内存索引。
 */
export const removeCachedTrack = async (
  trackId: number | string,
  originalPath: string,
): Promise<void> => {
  try {
    await FileSystem.deleteAsync(getLocalPath(trackId, originalPath), { idempotent: true });
  } finally {
    cachedTrackFiles.delete(cacheKey(trackId));
  }
};

const downloadPromises = new Map<string, Promise<string | null>>();

/**
 * Download a track to the local cache and save metadata
 */
export const downloadTrack = async (
  track: Track,
  url: string,
  headers?: Record<string, string>,
): Promise<string | null> => {
  // 下载去重 key 按源隔离（不同源同 track_id 是两场独立下载）
  const dlKey = cacheKey(track.id);
  if (downloadPromises.has(dlKey)) {
    return downloadPromises.get(dlKey)!;
  }

  const downloadPromise = (async () => {
    try {
      if (!url) return null;

      await ensureCacheDirExists();
      const localPath = getLocalPath(track.id, url);
      const tempPath = `${localPath}.tmp`;

      // Check if already exists to avoid redownloading
      const fileInfo = await FileSystem.getInfoAsync(localPath);
      if (fileInfo.exists) {
        await saveTrackMetadata(track, localPath);
        markCached(track.id, localPath);
        return localPath;
      }

      console.log(`[Cache] Starting download for track ${track.id}: ${url} to temp path`);
      const downloadRes = await FileSystem.downloadAsync(url, tempPath, { headers });

      if (downloadRes.status === 200) {
        // Atomic move to final destination
        await FileSystem.moveAsync({
          from: tempPath,
          to: localPath
        });

        console.log(`[Cache] Successfully downloaded and verified track ${track.id}`);
        await saveTrackMetadata(track, localPath);
        markCached(track.id, localPath);
        return localPath;
      } else {
        // Cleanup temp file if download failed
        await FileSystem.deleteAsync(tempPath, { idempotent: true });
        return null;
      }
    } catch (e) {
      console.error(`[Cache] Failed to download track ${track.id}`, e);
      return null;
    } finally {
      downloadPromises.delete(dlKey);
    }
  })();

  downloadPromises.set(dlKey, downloadPromise);
  return downloadPromise;
};

/**
 * Save track metadata to AsyncStorage
 * 给记录打上 sourceKey，离线列表按源隔离（不同源同 track_id 不互相覆盖）。
 */
const saveTrackMetadata = async (track: Track, localPath: string) => {
  try {
    const stored = await AsyncStorage.getItem(OFFLINE_TRACKS_KEY);
    const tracks: Track[] = stored ? JSON.parse(stored) : [];
    const src = getSourceKey();

    // 仅匹配「同 track_id 且同 sourceKey」的记录，不同源的同名 id 不动
    const existingIndex = tracks.findIndex(
      (t: any) => t.id === track.id && (t.sourceKey ?? '') === src
    );
    // Overwrite path with local path for offline playback; 记录所属源
    const trackWithLocalPath = { ...track, path: localPath, sourceKey: src } as Track;

    if (existingIndex > -1) {
      tracks[existingIndex] = trackWithLocalPath;
    } else {
      tracks.push(trackWithLocalPath);
    }

    await AsyncStorage.setItem(OFFLINE_TRACKS_KEY, JSON.stringify(tracks));
  } catch (e) {
    console.error("Failed to save track metadata", e);
  }
}

/**
 * Get all downloaded tracks（仅当前数据源）。
 * 旧记录（无 sourceKey）不归属任何源，为保证离线可用性仍列出，但提示后续可按源清理。
 */
export const getDownloadedTracks = async (): Promise<Track[]> => {
  try {
    const stored = await AsyncStorage.getItem(OFFLINE_TRACKS_KEY);
    if (!stored) return [];

    const tracks: Track[] = JSON.parse(stored);
    const src = getSourceKey();

    // 只保留当前源的记录（无 sourceKey 的旧记录也列出，避免升级后已下载内容凭空消失）
    const scoped = tracks.filter((t: any) => !t.sourceKey || t.sourceKey === src);

    // Optional: Verify file existence and clean up
    const validTracks: Track[] = [];
    let hasChanges = false;

    for (const track of scoped) {
      if (track.path && await isCached(track.id, track.path)) {
        validTracks.push(track);
      } else {
        hasChanges = true;
      }
    }

    // 注意：hasChanges 时只更新当前源命中的部分，不能整表覆盖（会误删其它源的记录）。
    // 这里保守处理：不自动整表回写，留给 clearSpecificCache / removeDownloadedTrack 维护。

    return validTracks;
  } catch (e) {
    console.error("Failed to get downloaded tracks", e);
    return [];
  }
};

/**
 * Remove a downloaded track
 */
export const removeDownloadedTrack = async (trackId: number | string, url?: string) => {
    try {
        const src = getSourceKey();
        // Remove file
        if (url) {
            const localPath = getLocalPath(trackId, url);
            await FileSystem.deleteAsync(localPath, { idempotent: true });
        } else {
             // Try to find path from metadata（仅当前源）
              const stored = await AsyncStorage.getItem(OFFLINE_TRACKS_KEY);
              if (stored) {
                  const tracks: Track[] = JSON.parse(stored);
                  const track = tracks.find((t: any) => t.id === trackId && (t.sourceKey ?? '') === src);
                  if (track && track.path) {
                       await FileSystem.deleteAsync(track.path, { idempotent: true });
                  }
              }
        }

        // Remove from metadata（仅删当前源的该曲目，其它源的同名 id 保留）
        const stored = await AsyncStorage.getItem(OFFLINE_TRACKS_KEY);
        if (stored) {
            const tracks: Track[] = JSON.parse(stored);
            const newTracks = tracks.filter(
              (t: any) => !(t.id === trackId && (t.sourceKey ?? '') === src)
            );
            await AsyncStorage.setItem(OFFLINE_TRACKS_KEY, JSON.stringify(newTracks));
        }
    } catch (e) {
        console.error("Failed to remove downloaded track", e);
    }
}

/**
 * Format local path for TrackPlayer (ensuring file:// prefix)
 */
export const resolveLocalPath = (path: string): string => {
  if (path.startsWith('file://')) return path;
  if (path.startsWith('/')) return `file://${path}`;
  return path;
};

/**
 * Get cache size in bytes for a specific directory
 */
export const getDirectorySize = async (dirPath: string): Promise<number> => {
  try {
    const dirInfo = await FileSystem.getInfoAsync(dirPath);
    if (!dirInfo.exists) return 0;
    if (!dirInfo.isDirectory) return dirInfo.size || 0;

    const files = await FileSystem.readDirectoryAsync(dirPath);
    let totalSize = 0;
    for (const file of files) {
      const fileInfo = await FileSystem.getInfoAsync(`${dirPath}${file}`);
      if (fileInfo.exists) {
        if (fileInfo.isDirectory) {
          totalSize += await getDirectorySize(`${dirPath}${file}/`);
        } else {
          totalSize += fileInfo.size || 0;
        }
      }
    }
    return totalSize;
  } catch {
    return 0;
  }
};

export interface DetailedCacheSize {
  covers: number;
  music: number;
  audiobooks: number;
}

/**
 * Get detailed cache size dimensions
 */
export const getDetailedCacheSize = async (): Promise<DetailedCacheSize> => {
  const result: DetailedCacheSize = {
    covers: 0,
    music: 0,
    audiobooks: 0,
  };

  try {
    // 1. Music & Audiobooks (in CACHE_DIR)
    const stored = await AsyncStorage.getItem(OFFLINE_TRACKS_KEY);
    if (stored) {
      const tracks: Track[] = JSON.parse(stored);
      for (const track of tracks) {
        if (track.path) {
          const info = await FileSystem.getInfoAsync(track.path);
          if (info.exists) {
            if (track.type === 'AUDIOBOOK') {
               result.audiobooks += info.size || 0;
            } else {
               result.music += info.size || 0;
            }
          }
        }
      }
    }

    // 2. Covers (project persistent directory)
    result.covers = await getDirectorySize(COVER_CACHE_DIR);

  } catch (e) {
    console.error("Failed to get detailed cache size", e);
  }

  return result;
};

/**
 * Clear specific cache category
 */
export const clearSpecificCache = async (category: keyof DetailedCacheSize) => {
  try {
    switch (category) {
      case 'covers':
        cachedCoverFiles.clear();
        await FileSystem.deleteAsync(COVER_CACHE_DIR, { idempotent: true });
        await ensureCoverCacheDirExists();
        break;

      case 'music':
      case 'audiobooks':
        const type = category === 'music' ? 'MUSIC' : 'AUDIOBOOK';
        const stored = await AsyncStorage.getItem(OFFLINE_TRACKS_KEY);
        if (stored) {
          const tracks: Track[] = JSON.parse(stored);
          const tracksToClear = tracks.filter(t => t.type === type);
          const tracksToKeep = tracks.filter(t => t.type !== type);
          
          for (const track of tracksToClear) {
            if (track.path) {
              await FileSystem.deleteAsync(track.path, { idempotent: true });
            }
          }
          await AsyncStorage.setItem(OFFLINE_TRACKS_KEY, JSON.stringify(tracksToKeep));
        }
        break;
    }
  } catch (e) {
    console.error(`Failed to clear ${category} cache`, e);
  }
};

/**
 * Clear all cached audio files (Deprecated in favor of clearSpecificCache)
 */
export const clearCache = async () => {
  try {
    await FileSystem.deleteAsync(CACHE_DIR, { idempotent: true });
    await ensureCacheDirExists();
    await AsyncStorage.removeItem(OFFLINE_TRACKS_KEY);
    // Also clear covers for full clear
    await clearSpecificCache('covers');
  } catch (e) {
    console.error('Failed to clear cache', e);
  }
};

/**
 * Get total cache size in bytes
 */
export const getCacheSize = async (): Promise<number> => {
  const detailed = await getDetailedCacheSize();
  return detailed.music + detailed.audiobooks + detailed.covers;
};
