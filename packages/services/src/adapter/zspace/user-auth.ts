import { getServiceConfig, setServiceConfig } from "../../config";
import type { Device, ILoadMoreData, ISuccessResponse, User } from "../../models";
import { getPlatformUserDevices, platformTransferSession } from "../../platform";
import type { DeviceLoginInfo, IAuthAdapter, IUserAdapter, TransferSessionPayload } from "../interface-user-auth";
import type { ZspaceClient } from "./client";
import { ZspaceApiError } from "./client";
import { mapZspaceTracksWithPath, mapZspaceUser, zspaceTimeToIso } from "./mapper";
import { fetchPageSlice } from "./query";
import type { ZspaceListPage, ZspaceTrack } from "./types";

export class ZspaceUserAdapter implements IUserAdapter {
  constructor(private client: ZspaceClient) {}

  private response<T>(data: T): ISuccessResponse<T> {
    return { code: 200, message: "success", data };
  }

  /** 极空间历史进度单位是毫秒；AudioDock 上层 progress 是秒 */
  async addToHistory(trackId: number | string, _userId?: number | string, progress?: number) {
    try {
      await this.client.musicPost("/history/record/add", {
        song_id: String(trackId),
        song_progress: Math.max(0, Math.round((progress || 0) * 1000)),
      });
    } catch (error) {
      console.warn("[Zspace] 上报播放历史失败", error);
    }
    return this.response(null);
  }

  private historyItem(raw: ZspaceTrack, track: import("../../models").Track, index: number, skip: number) {
    const progressMs = Number(raw.song_progress);
    return {
      id: `${track.id}-${skip + index}`,
      listenedAt: zspaceTimeToIso(raw.song_progress_update),
      track: Number.isFinite(progressMs) && progressMs > 0 ? { ...track, progress: progressMs / 1000 } : track,
    };
  }

  private async sliceSongHistory(skip: number, pageSize: number) {
    const safeSize = Math.max(1, pageSize || 20);
    const safeSkip = Math.max(0, skip || 0);
    const result = await fetchPageSlice(
      (page, size) =>
        this.client.musicGet<ZspaceListPage<ZspaceTrack>>("/history/song", {
          page,
          page_size: size,
        }),
      safeSkip,
      safeSize,
    );
    const tracks = await mapZspaceTracksWithPath(result.items, this.client);
    const list = tracks.map((track, i) => this.historyItem(result.items[i], track, i, safeSkip));
    return {
      pageSize: safeSize,
      loadCount: safeSkip + list.length,
      list,
      total: result.total,
      hasMore: result.hasMore,
    };
  }

  async getLatestHistory(_userId: number | string) {
    try {
      const page = await this.client.musicGet<ZspaceListPage<ZspaceTrack>>("/history/song", {
        page: 1,
        page_size: 1,
      });
      const raw = page?.list?.[0];
      if (!raw) return this.response(null);
      const [track] = await mapZspaceTracksWithPath([raw], this.client);
      if (!track) return this.response(null);
      return this.response(this.historyItem(raw, track, 0, 0));
    } catch (error) {
      console.warn("[Zspace] 获取最近播放失败", error);
      return this.response(null);
    }
  }

  async addAlbumToHistory() {
    return this.response(null);
  }

  async getAlbumHistory(_userId: number | string, loadCount: number, pageSize: number) {
    const safeSize = Math.max(1, pageSize || 20);
    const safeSkip = Math.max(0, loadCount || 0);
    try {
      const result = await fetchPageSlice(
        (page, size) =>
          this.client.musicGet<ZspaceListPage<{ album_id?: string }>>("/history/album", {
            page,
            page_size: size,
          }),
        safeSkip,
        safeSize,
      );
      // 专辑历史仅有 album_id，补齐专辑详情成本高；保持与绿联一致的兼容返回
      return this.response({
        pageSize: safeSize,
        loadCount: safeSkip,
        list: [] as any[],
        total: result.total,
        hasMore: false,
      });
    } catch {
      return this.response({ pageSize: safeSize, loadCount: 0, list: [] as any[], total: 0, hasMore: false });
    }
  }

  async getTrackHistory(_userId: number | string, loadCount: number, pageSize: number): Promise<ISuccessResponse<ILoadMoreData<any>>> {
    return this.response(await this.sliceSongHistory(loadCount, pageSize));
  }

  async getUserList() {
    const current = await this.getCurrentUser();
    return this.response(current.data ? [current.data] : []);
  }

  async getCurrentUser(): Promise<ISuccessResponse<User>> {
    const raw = this.client.getCurrentUserRaw();
    if (raw) return this.response(mapZspaceUser(raw, this.client));
    const token = this.client.getSessionToken();
    const username = this.client.getUsername();
    if (!token || !username) {
      return { code: 401, message: "极空间音乐未登录", data: null as unknown as User };
    }
    return this.response(
      mapZspaceUser({ id: getServiceConfig().userId || username, username }, this.client),
    );
  }

  async getUserDevices(): Promise<ISuccessResponse<Device[]>> {
    const platformRes = await getPlatformUserDevices();
    if (platformRes) return platformRes;
    return { code: 200, message: "success", data: [] };
  }

  async transferSession(payload: TransferSessionPayload): Promise<ISuccessResponse<{ delivered: boolean }>> {
    const platformRes = await platformTransferSession(payload);
    if (platformRes) return platformRes;
    return { code: 500, message: "极空间音乐数据源不支持播放流转", data: { delivered: false } };
  }

  async uploadUserAvatar() {
    return {
      code: 501,
      message: "极空间音乐数据源不支持修改头像",
      data: null,
    };
  }
}

export class ZspaceAuthAdapter implements IAuthAdapter {
  constructor(private client: ZspaceClient) {}

  private response<T>(data: T): ISuccessResponse<T> {
    return { code: 200, message: "success", data };
  }

  private toLoginResponse(data: import("./types").ZspaceLoginData, fallbackUsername: string) {
    const session = this.client.getSession();
    const username = data?.username || fallbackUsername;
    const userId = String(data?.id ?? username);
    setServiceConfig({ userId });
    const device: Device = {
      id: 1,
      name: "极空间音乐",
      userId,
      isOnline: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as Device;
    return {
      id: userId,
      username,
      nickname: data?.nickname,
      is_admin: Number(data?.is_master) === 1 || data?.role === "admin",
      avatar: data?.avatar ? this.client.getCoverUrl(data.avatar) : null,
      token: session.token,
      nasId: session.nasId,
      deviceId: session.deviceId,
      device,
      user: mapZspaceUser({ ...data, id: userId, username }, this.client),
    };
  }

  async login(user: Partial<User> & DeviceLoginInfo) {
    const username = String(user.username || "").trim();
    const password = String(user.password || "");
    if (user.deviceId) this.client.setDeviceId(user.deviceId);
    const { data } = await this.client.login(username, password);
    return this.response(this.toLoginResponse(data, username));
  }

  /** 新设备验证：发送短信验证码（前置：login 已抛出 code=N001414） */
  async sendVerifyCode(): Promise<void> {
    return this.client.sendVerifyCode();
  }

  /** 新设备验证：提交短信码完成登录 */
  async verifyAndLogin(smsCode: string) {
    const { data } = await this.client.verifyAndLogin(smsCode);
    return this.response(this.toLoginResponse(data, data?.username || this.client.getUsername()));
  }

  getSession() {
    return this.client.getSession();
  }

  getClient() {
    return this.client;
  }

  async register(): Promise<ISuccessResponse<any>> {
    throw new Error("极空间账号请在极空间客户端/系统中创建，不能在这里注册");
  }

  async check(): Promise<ISuccessResponse<boolean>> {
    try {
      const token = this.client.getSessionToken();
      const username = this.client.getUsername();
      if (token) {
        // /song/overview 必须带 nas_id；会话恢复时 nas_id 可能丢失，
        // 先按账号自动发现补齐，避免发一个必然 400「nas_id not found」的请求
        if (!this.client.getNasId()) {
          if (!username) {
            throw new ZspaceApiError(
              401,
              "极空间登录信息不完整，请重新登录",
              "unauthorized",
            );
          }
          await this.client.ensureNasId(username);
        }
        await this.client.musicGet("/song/overview");
        return this.response(true);
      }
      if (username) {
        await this.client.ensureNasId(username);
        await this.client.fetchNasPublicKey(true);
        return this.response(true);
      }
      // 未填账号时探测极空间云端公钥接口，至少确认域名/网络可达
      await this.client.fetchCloudPublicKey();
      return this.response(true);
    } catch (error) {
      console.warn("[Zspace] 连通性探测失败", error);
      const unauthorized =
        error instanceof ZspaceApiError && error.kind === "unauthorized";
      return {
        code: unauthorized ? 401 : 500,
        message: error instanceof Error ? error.message : "极空间音乐连接失败",
        data: false,
      };
    }
  }

  async hello() {
    return this.response("Hello from Zspace Music Adapter");
  }

  async verifyDevice(_username: string, smsCodeOrDeviceName: string): Promise<ISuccessResponse<boolean>> {
    if (smsCodeOrDeviceName) {
      await this.client.verifyAndLogin(smsCodeOrDeviceName);
      return this.response(true);
    }
    await this.client.sendVerifyCode();
    return this.response(true);
  }

  async resetPassword() {
    return { code: 501, message: "极空间音乐数据源不支持在应用内重置密码", data: null };
  }
}
