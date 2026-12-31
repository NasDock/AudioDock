import type { ZspaceListPage } from "./types";

export const ZSPACE_MUSIC_PREFIX = "/zmusic/api/v2";
export const ZSPACE_VERSION = "2.3.2026112701";
export const ZSPACE_ALL_PAGE_SIZE = 200;

export const skipToPage = (skip: number, pageSize: number): number => {
  const safeSize = Math.max(1, pageSize || 1);
  const safeSkip = Math.max(0, skip || 0);
  return Math.floor(safeSkip / safeSize) + 1;
};

export const pageTotal = (
  page: Pick<ZspaceListPage<unknown>, "count"> | null | undefined,
  fallback = 0,
): number => {
  const value = Number(page?.count);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};

/**
 * 通用任意 skip 切片：AudioDock 的 loadCount 不一定是 pageSize 整数倍，
 * 从首个覆盖页开始拉，直到覆盖 [skip, skip + pageSize) 或末页。
 */
export const fetchPageSlice = async <T>(
  fetchPage: (page: number, pageSize: number) => Promise<ZspaceListPage<T>>,
  skip: number,
  pageSize: number,
  serverPageSize?: number,
): Promise<{ items: T[]; total: number; hasMore: boolean }> => {
  const safeSize = Math.max(1, pageSize || 1);
  const safeSkip = Math.max(0, skip || 0);
  const batchSize = Math.max(safeSize, serverPageSize || safeSize, 1);
  const firstPage = Math.floor(safeSkip / batchSize) + 1;
  const baseOffset = (firstPage - 1) * batchSize;
  const targetEnd = safeSkip + safeSize;

  const collected: T[] = [];
  let total = 0;
  let pageNo = firstPage;

  for (let guard = 0; guard < 500; guard++, pageNo++) {
    const page = await fetchPage(pageNo, batchSize);
    const list = page?.list || [];
    total = pageTotal(page, baseOffset + collected.length + list.length);
    collected.push(...list);
    const covered = baseOffset + collected.length;
    if (list.length < batchSize || covered >= total || covered >= targetEnd) break;
  }

  const offsetInBatch = Math.max(0, safeSkip - baseOffset);
  const items = collected.slice(offsetInBatch, offsetInBatch + safeSize);
  return {
    items,
    total: Math.max(total, baseOffset + collected.length),
    hasMore: safeSkip + items.length < Math.max(total, baseOffset + collected.length),
  };
};

export const fetchAllPages = async <T>(
  fetchPage: (page: number, pageSize: number) => Promise<ZspaceListPage<T>>,
  pageSize: number = ZSPACE_ALL_PAGE_SIZE,
  maxItems = 20000,
): Promise<T[]> => {
  const size = Math.max(1, pageSize);
  const out: T[] = [];
  for (let pageNo = 1; pageNo <= 200; pageNo++) {
    const page = await fetchPage(pageNo, size);
    const list = page?.list || [];
    out.push(...list);
    const total = pageTotal(page, out.length);
    if (list.length < size || out.length >= total || out.length >= maxItems) break;
  }
  return out;
};

export interface ZspaceSort {
  sort_field: string;
  order: "asc" | "desc";
}

export const trackSortToZspace = (
  sortBy?: string,
  sort?: "asc" | "desc",
): ZspaceSort => {
  let field = "title";
  if (sortBy === "artist" || sortBy === "artistName") field = "artist";
  else if (sortBy === "album" || sortBy === "albumName") field = "album";
  else if (sortBy === "size" || sortBy === "fileSize") field = "size";
  return { sort_field: field, order: sort || "asc" };
};

export const albumSortToZspace = (sortBy?: string): ZspaceSort => {
  if (sortBy === "artist") return { sort_field: "artist", order: "asc" };
  if (sortBy === "createdAt" || sortBy === "year" || sortBy === "date") {
    return { sort_field: "date", order: "desc" };
  }
  return { sort_field: "album", order: "asc" };
};
