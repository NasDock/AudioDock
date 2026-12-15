import { getAdapter } from "./adapter/manager";
import { EmbyMusicAdapter } from "./adapter/emby";
import { IMusicAdapter } from "./adapter/interface";
import { NativeMusicAdapter } from "./adapter/native";
import { IPagedResult, toPagedResult } from "./loadMore";
import {
  Album,
  Artist,
  ILoadMoreData,
  ISuccessResponse,
  Mv,
  Track,
} from "./models";

export interface ILibraryPageParams {
  pageSize: number;
  /** 已加载条数；调用方无需关心具体 adapter 使用页码还是 offset。 */
  skip: number;
  type?: string;
  sortBy?: string;
}

type LibraryResource = "tracks" | "albums" | "artists";

const normalizePageParams = (params: ILibraryPageParams) => {
  const pageSize = Math.floor(params.pageSize);
  const skip = Math.floor(params.skip);
  if (!Number.isFinite(pageSize) || pageSize <= 0) {
    throw new RangeError("pageSize must be a positive integer");
  }
  if (!Number.isFinite(skip) || skip < 0) {
    throw new RangeError("skip must be a non-negative integer");
  }
  return { pageSize, skip };
};

const toLoadCount = (
  adapter: IMusicAdapter,
  resource: LibraryResource,
  pageSize: number,
  skip: number,
) => {
  const usesPageIndex =
    adapter instanceof NativeMusicAdapter ||
    (adapter instanceof EmbyMusicAdapter && resource !== "tracks");
  if (!usesPageIndex) return skip;
  if (skip % pageSize !== 0) {
    throw new RangeError(
      `skip must be aligned to pageSize for ${resource} on this data source`,
    );
  }
  return skip / pageSize;
};

const unwrapPage = <T>(
  response: ISuccessResponse<ILoadMoreData<T>>,
  pageSize: number,
): IPagedResult<T> => {
  if (response.code !== 200) {
    throw new Error(response.message || `Failed to load library page (${response.code})`);
  }
  return toPagedResult(response.data, pageSize);
};

export const loadLibraryTracks = async (
  params: ILibraryPageParams,
): Promise<IPagedResult<Track>> => {
  const { pageSize, skip } = normalizePageParams(params);
  const adapter = getAdapter();
  const response = await adapter.track.loadMoreTrack({
    pageSize,
    loadCount: toLoadCount(adapter, "tracks", pageSize, skip),
    type: params.type,
    sortBy: params.sortBy,
  });
  return unwrapPage(response, pageSize);
};

export const loadLibraryAlbums = async (
  params: ILibraryPageParams,
): Promise<IPagedResult<Album>> => {
  const { pageSize, skip } = normalizePageParams(params);
  const adapter = getAdapter();
  const response = await adapter.album.loadMoreAlbum({
    pageSize,
    loadCount: toLoadCount(adapter, "albums", pageSize, skip),
    type: params.type,
    sortBy: params.sortBy,
  });
  return unwrapPage(response, pageSize);
};

export const loadLibraryArtists = async (
  params: ILibraryPageParams,
): Promise<IPagedResult<Artist>> => {
  const { pageSize, skip } = normalizePageParams(params);
  const adapter = getAdapter();
  const response = await adapter.artist.getArtistList(
    pageSize,
    toLoadCount(adapter, "artists", pageSize, skip),
    params.type,
    params.sortBy,
  );
  return unwrapPage(response, pageSize);
};

export const loadLibraryMvs = async (
  params: ILibraryPageParams,
): Promise<IPagedResult<Mv>> => {
  const { pageSize, skip } = normalizePageParams(params);
  const { list, total } = await getAdapter().mv.getMvList(pageSize, skip);
  return {
    list,
    total,
    hasMore: skip + list.length < total,
  };
};
