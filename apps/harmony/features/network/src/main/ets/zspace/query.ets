import type { ZspacePage } from './types';

/**
 * 极空间分页与排序辅助（对齐 packages/services/src/adapter/zspace/query.ts）。
 *
 * 极空间用 page（1 起）+ page_size，AudioDock 的 load-more 用 skip + pageSize，
 * 且 loadCount 不一定是 pageSize 的整数倍，因此需要把首个覆盖页开始的内容拼起来再切片。
 */

export const ZSPACE_ALL_PAGE_SIZE: number = 200;

export interface ZspaceSort {
  sort_field: string;
  order: string;
}

export interface ZspaceSlice<T> {
  items: T[];
  total: number;
  hasMore: boolean;
}

function pageTotal<T>(page: ZspacePage<T> | null | undefined, fallback: number): number {
  if (page === null || page === undefined) return fallback;
  const raw: number = Number(page.count);
  if (!isNaN(raw) && raw >= 0) return raw;
  return fallback;
}

function pageList<T>(page: ZspacePage<T> | null | undefined): T[] {
  if (page === null || page === undefined) return [];
  if (page.list === undefined || page.list === null) return [];
  return page.list;
}

/** 任意 skip 切片：从首个覆盖页开始拉，直到覆盖 [skip, skip + pageSize) 或末页 */
export async function fetchPageSlice<T>(
  fetchPage: (page: number, pageSize: number) => Promise<ZspacePage<T>>,
  skip: number,
  pageSize: number,
): Promise<ZspaceSlice<T>> {
  const safeSize: number = Math.max(1, pageSize > 0 ? pageSize : 1);
  const safeSkip: number = Math.max(0, skip > 0 ? skip : 0);
  const batchSize: number = safeSize;
  const firstPage: number = Math.floor(safeSkip / batchSize) + 1;
  const baseOffset: number = (firstPage - 1) * batchSize;
  const targetEnd: number = safeSkip + safeSize;

  const collected: T[] = [];
  let total: number = 0;
  let pageNo: number = firstPage;

  for (let guard = 0; guard < 500; guard++) {
    const page: ZspacePage<T> | null = await fetchPage(pageNo, batchSize);
    const list: T[] = pageList<T>(page);
    total = pageTotal<T>(page, baseOffset + collected.length + list.length);
    for (let i = 0; i < list.length; i++) collected.push(list[i]);
    const covered: number = baseOffset + collected.length;
    if (list.length < batchSize || covered >= total || covered >= targetEnd) break;
    pageNo += 1;
  }

  const offsetInBatch: number = Math.max(0, safeSkip - baseOffset);
  const items: T[] = [];
  for (let i = offsetInBatch; i < collected.length && items.length < safeSize; i++) {
    items.push(collected[i]);
  }
  const resolvedTotal: number = Math.max(total, baseOffset + collected.length);
  const slice: ZspaceSlice<T> = {
    items: items,
    total: resolvedTotal,
    hasMore: safeSkip + items.length < resolvedTotal,
  };
  return slice;
}

/** 拉全量（最多 200 页 / maxItems 条） */
export async function fetchAllPages<T>(
  fetchPage: (page: number, pageSize: number) => Promise<ZspacePage<T>>,
  pageSize: number = ZSPACE_ALL_PAGE_SIZE,
  maxItems: number = 20000,
): Promise<T[]> {
  const size: number = Math.max(1, pageSize > 0 ? pageSize : 1);
  const out: T[] = [];
  for (let pageNo = 1; pageNo <= 200; pageNo++) {
    const page: ZspacePage<T> | null = await fetchPage(pageNo, size);
    const list: T[] = pageList<T>(page);
    for (let i = 0; i < list.length; i++) out.push(list[i]);
    const total: number = pageTotal<T>(page, out.length);
    if (list.length < size || out.length >= total || out.length >= maxItems) break;
  }
  return out;
}

export function trackSortToZspace(sortBy?: string): ZspaceSort {
  let field: string = 'title';
  if (sortBy === 'artist' || sortBy === 'artistName') {
    field = 'artist';
  } else if (sortBy === 'album' || sortBy === 'albumName') {
    field = 'album';
  } else if (sortBy === 'size' || sortBy === 'fileSize') {
    field = 'size';
  }
  const sort: ZspaceSort = { sort_field: field, order: 'asc' };
  return sort;
}

export function albumSortToZspace(sortBy?: string): ZspaceSort {
  if (sortBy === 'artist') {
    const byArtist: ZspaceSort = { sort_field: 'artist', order: 'asc' };
    return byArtist;
  }
  if (sortBy === 'createdAt' || sortBy === 'year' || sortBy === 'date') {
    const byDate: ZspaceSort = { sort_field: 'date', order: 'desc' };
    return byDate;
  }
  const byAlbum: ZspaceSort = { sort_field: 'album', order: 'asc' };
  return byAlbum;
}
