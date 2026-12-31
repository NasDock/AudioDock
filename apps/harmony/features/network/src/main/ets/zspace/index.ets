import { getSourceMode, setSourceMode } from '../sourceMode';
import {
  zspaceClient, ZspaceApiError, resolveZspaceServer, probeZspaceAddress, ZSPACE_CODES,
} from './client';
import type {
  ZspaceClient, ZspaceResolvedServer, ZspaceSessionInfo, ZspaceLoginDataWithToken,
} from './client';
import { zspaceAdapter } from './adapter';
import type { ZspaceAdapter } from './adapter';

export {
  ZspaceClient, zspaceClient, ZspaceApiError, ZSPACE_CODES, resolveZspaceServer,
  probeZspaceAddress,
};
export type { ZspaceResolvedServer, ZspaceSessionInfo, ZspaceLoginDataWithToken };
export { zspaceAdapter };
export type { ZspaceAdapter };

export interface ZspaceLoginOutcome {
  session: ZspaceSessionInfo;
  userId: string;
  username: string;
  nickname: string;
  avatar: string;
}

/** 当前是否处于极空间音乐数据源模式（各 API 实现的分发依据） */
export function isZspaceSource(): boolean {
  return getSourceMode() === 'zspace';
}

/** 打开极空间数据源开关并注入会话（登录成功 / 冷启动恢复时由 entry 调用） */
export function enableZspace(info: ZspaceSessionInfo): void {
  zspaceClient.setSession(
    info.origin,
    info.token,
    info.nasId,
    info.deviceId,
    info.userId,
    info.username,
  );
  setSourceMode('zspace');
}

/** 关闭极空间会话（退出登录 / 切换数据源时调用） */
export function disableZspace(): void {
  zspaceClient.reset();
  if (getSourceMode() === 'zspace') setSourceMode('audiodock');
}

/** 把用户输入的地址归一化（origin/host） */
export function resolveZspaceAddress(address: string): ZspaceResolvedServer {
  return resolveZspaceServer(address);
}

/**
 * 连通性探测：GET {origin}/key/pub?signme=1，
 * 拿到 data.key 或返回消息含 nas_id 即视为网关存活。
 */
export async function probeZspace(address: string, nasIdHint?: string): Promise<boolean> {
  try {
    const resolved: ZspaceResolvedServer = resolveZspaceServer(address);
    return await probeZspaceAddress(resolved.origin, nasIdHint);
  } catch (e) {
    return false;
  }
}

function applyLoginResult(data: ZspaceLoginDataWithToken): ZspaceLoginOutcome {
  const session: ZspaceSessionInfo = zspaceClient.getSession();
  enableZspace(session);
  const avatar: string = data.avatar.length > 0 ? zspaceClient.getCoverUrl(data.avatar) : '';
  const outcome: ZspaceLoginOutcome = {
    session: session,
    userId: data.userId,
    username: data.username,
    nickname: data.nickname.length > 0 ? data.nickname : data.username,
    avatar: avatar,
  };
  return outcome;
}

/**
 * 登录极空间音乐：
 * 归一化地址 → 云端发现 nas_id → NAS 公钥 → RSA 加密账号密码 POST /auth/login。
 * 新设备会抛 kind=device-verify 的 ZspaceApiError，此时客户端内部保留待验证上下文，
 * 接着调用 sendZspaceVerifyCode() / verifyZspaceAndLogin(code) 完成短信验证登录。
 * 成功后打开 zspace 分发开关并返回落盘所需的信息。
 */
export async function loginZspace(
  address: string,
  username: string,
  password: string,
  deviceId: string,
): Promise<ZspaceLoginOutcome> {
  zspaceClient.applyAddress(address);
  zspaceClient.resetAuthState();
  if (deviceId !== undefined && deviceId.length > 0) {
    zspaceClient.setDeviceId(deviceId);
  }
  const data: ZspaceLoginDataWithToken = await zspaceClient.login(username, password);
  return applyLoginResult(data);
}

/** 新设备安全验证：发送短信验证码（前置：loginZspace 已抛 device-verify） */
export function sendZspaceVerifyCode(): Promise<void> {
  return zspaceClient.sendVerifyCode();
}

/** 新设备安全验证：提交短信码完成登录 */
export async function verifyZspaceAndLogin(smsCode: string): Promise<ZspaceLoginOutcome> {
  const data: ZspaceLoginDataWithToken = await zspaceClient.verifyAndLogin(smsCode);
  return applyLoginResult(data);
}

/** 拉某首曲目的歌词（播放入口在解析队列时补一次） */
export function fetchZspaceLyrics(trackId: string): Promise<string> {
  return zspaceAdapter.lyrics(trackId);
}

/** 当前极空间会话（含 origin/token/nasId/deviceId/userId/username） */
export function getZspaceSession(): ZspaceSessionInfo {
  return zspaceClient.getSession();
}
