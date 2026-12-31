import type {
  AudiobookCollection,
  AudiobookCollectionAlbum,
  ISuccessResponse,
} from "../../models";
import type { IAudioCollectionAdapter } from "../interface";

/** 极空间音乐没有有声书模式，有声书收藏统一返回不支持 */
const notSupported = <T>(): ISuccessResponse<T> => ({
  code: 500,
  message: "极空间音乐数据源不支持有声书收藏",
  data: [] as unknown as T,
});

export class ZspaceCollectionAdapter implements IAudioCollectionAdapter {
  async createCollection(): Promise<ISuccessResponse<AudiobookCollection>> {
    return notSupported();
  }
  async getCollections(): Promise<ISuccessResponse<AudiobookCollection[]>> {
    return notSupported();
  }
  async getCollectionById(): Promise<ISuccessResponse<AudiobookCollection>> {
    return notSupported();
  }
  async updateCollection(): Promise<ISuccessResponse<AudiobookCollection>> {
    return notSupported();
  }
  async uploadCollectionCover(): Promise<ISuccessResponse<AudiobookCollection>> {
    return notSupported();
  }
  async deleteCollection(): Promise<ISuccessResponse<boolean>> {
    return notSupported();
  }
  async addAlbumToCollection(): Promise<ISuccessResponse<AudiobookCollectionAlbum | boolean>> {
    return notSupported();
  }
  async removeAlbumFromCollection(): Promise<ISuccessResponse<boolean>> {
    return notSupported();
  }
  async reorderCollection(): Promise<ISuccessResponse<boolean>> {
    return notSupported();
  }
  async getCollectionMembership(): Promise<ISuccessResponse<number[]>> {
    return notSupported();
  }
}
