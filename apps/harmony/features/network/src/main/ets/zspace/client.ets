import http from '@ohos.net.http';
import { Logger } from 'audiodock_common';
import { rsaEncryptBase64 } from './rsa';
import type {
  ZspaceEnvelope, ZspaceKeyPub, ZspaceLoginData, ZspaceNasidDiscovery, ZspacePlayInfo,
  ZspaceSmsProofData,
} from './types';

const TAG = 'ZspaceClient';

// ---------------------------------------------------------------- 错误与状态码

/**
 * 极空间网关状态码（对齐官方 Web 端 / packages/services/src/adapter/zspace/client.ts）：
 * - code 为 200 / "200" / "S000200" 时成功
 * - N001414：新设备登录需要短信验证
 * - N001207 / N001208 / N001100 / N001413 / N001001 / N001209：未登录 / 会话失效
 */
export interface ZspaceCodes {
  OK: number;
  DEVICE_VERIFY: string;
  UNAUTHORIZED_CODES: string[];
}

export const ZSPACE_CODES: ZspaceCodes = {
  OK: 200,
  DEVICE_VERIFY: 'N001414',
  UNAUTHORIZED_CODES: ['N001207', 'N001208', 'N001100', 'N001413', 'N001001', 'N001209'],
};

export type ZspaceErrorKind =
  'unauthorized' | 'login' | 'device-verify' | 'not-found' | 'http' | 'unknown';

const KIND_LABELS: Record<string, string> = {
  'unauthorized': '极空间登录已失效，请重新登录',
  'login': '极空间登录失败，请检查账号或密码',
  'device-verify': '极空间需要新设备安全验证',
  'not-found': '极空间音乐中找不到该资源',
  'http': '极空间请求失败',
  'unknown': '极空间接口错误',
};

function isSuccessCode(code: string | number): boolean {
  return code === 200 || code === '200' || code === 'S000200';
}

function codeKind(code: string | number): ZspaceErrorKind {
  const text: string = `${code}`;
  if (text === ZSPACE_CODES.DEVICE_VERIFY) return 'device-verify';
  if (ZSPACE_CODES.UNAUTHORIZED_CODES.indexOf(text) >= 0) return 'unauthorized';
  return 'unknown';
}

/** 极空间接口错误：kind 便于上层区分未登录 / 新设备验证 / 普通错误 */
export class ZspaceApiError extends Error {
  code: string | number;
  kind: ZspaceErrorKind;

  constructor(code: string | number, message: string, kind: ZspaceErrorKind = 'unknown') {
    super(message);
    this.name = 'ZspaceApiError';
    this.code = code;
    this.kind = kind;
  }

  isUnauthorized(): boolean {
    return this.kind === 'unauthorized';
  }
}

// ------------------------------------------------------------------ 地址归一化

export interface ZspaceResolvedServer {
  /** 协议 + host + 端口，无路径，如 http://192.168.1.10:5055 或 https://www.zconnect.cn */
  origin: string;
  host: string;
}

const HTTPS_HOST_PATTERN: RegExp = /(^|\.)(zconnect\.cn|zenithspace\.net)$/i;
const IPV4_PATTERN: RegExp = /^\d{1,3}(\.\d{1,3}){3}$/;
const ZSPACE_DEFAULT_HTTP_PORT: string = '5055';

function firstIndexOfAny(value: string, chars: string[]): number {
  let found: number = -1;
  for (let i = 0; i < chars.length; i++) {
    const idx: number = value.indexOf(chars[i]);
    if (idx >= 0 && (found < 0 || idx < found)) found = idx;
  }
  return found;
}

/**
 * 归一化极空间地址（与 packages/services 的 resolveZspaceServer 同口径）：
 * - zconnect.cn / zenithspace.net 默认 https，内网裸 IP / localhost 默认 http://host:5055
 * - 接口都挂在 origin 根路径下，忽略用户误粘的 /home、/music 等 path
 * - 只支持 http / https；显式端口非法时报错
 */
export function resolveZspaceServer(raw: string): ZspaceResolvedServer {
  const value: string = (raw || '').trim();
  if (value.length === 0) {
    throw new Error('极空间未配置服务器地址');
  }

  const schemeMatch: RegExpMatchArray | null = value.match(/^([A-Za-z][A-Za-z0-9+.-]*):\/\//);
  let explicitScheme: string = '';
  if (schemeMatch !== null) {
    explicitScheme = schemeMatch[1].toLowerCase();
    if (explicitScheme !== 'http' && explicitScheme !== 'https') {
      throw new Error(`不支持的协议：${explicitScheme}://，极空间只支持 http/https`);
    }
  }

  const rest: string = schemeMatch !== null ? value.substring(schemeMatch[0].length) : value;
  const slashIndex: number = rest.indexOf('/');
  let authority: string = slashIndex >= 0 ? rest.substring(0, slashIndex) : rest;
  const stop: number = firstIndexOfAny(authority, ['?', '#']);
  if (stop >= 0) authority = authority.substring(0, stop);
  authority = authority.trim();
  if (authority.length === 0) {
    throw new Error('极空间服务器地址格式不正确');
  }

  const atIndex: number = authority.lastIndexOf('@');
  const hostPort: string = atIndex >= 0 ? authority.substring(atIndex + 1) : authority;
  if (hostPort.length === 0) {
    throw new Error('极空间服务器地址缺少主机名');
  }

  let hostname: string = '';
  let port: string = '';
  if (hostPort.startsWith('[')) {
    const closeIndex: number = hostPort.indexOf(']');
    if (closeIndex < 0) throw new Error('极空间服务器地址格式不正确');
    hostname = hostPort.substring(0, closeIndex + 1);
    const tail: string = hostPort.substring(closeIndex + 1);
    if (tail.startsWith(':')) {
      port = tail.substring(1);
    } else if (tail.length > 0) {
      throw new Error('极空间服务器地址格式不正确');
    }
  } else {
    const colonIndex: number = hostPort.lastIndexOf(':');
    if (colonIndex >= 0) {
      hostname = hostPort.substring(0, colonIndex);
      port = hostPort.substring(colonIndex + 1);
    } else {
      hostname = hostPort;
    }
  }
  if (hostname.length === 0) throw new Error('极空间服务器地址缺少主机名');
  if (port.length > 0) {
    if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) {
      throw new Error('极空间服务器地址格式不正确');
    }
  }

  let bareHost: string = hostname;
  if (bareHost.startsWith('[') && bareHost.endsWith(']')) {
    bareHost = bareHost.substring(1, bareHost.length - 1);
  }
  const isCloudHost: boolean = HTTPS_HOST_PATTERN.test(bareHost);
  const isIpv4OrLocal: boolean = IPV4_PATTERN.test(bareHost) || bareHost.toLowerCase() === 'localhost';
  let scheme: string = explicitScheme.length > 0 ? explicitScheme : 'http';
  if (explicitScheme.length === 0 && isCloudHost) scheme = 'https';
  if (explicitScheme.length === 0 && port.length === 0 && !isCloudHost && isIpv4OrLocal) {
    port = ZSPACE_DEFAULT_HTTP_PORT;
  }
  if ((scheme === 'http' && port === '80') || (scheme === 'https' && port === '443')) {
    port = '';
  }

  const host: string = port.length > 0 ? `${hostname}:${port}` : hostname;
  return { origin: `${scheme}://${host}`, host: host };
}

// -------------------------------------------------------------------- 参数构造

export type ZspaceParamValue = string | number | boolean;

/**
 * query 构造器。
 * ArkTS 禁止无类型对象字面量 / 索引签名，统一用链式构造器拼参数。
 */
export class ZspaceQuery {
  private pairs: string[] = [];

  set(key: string, value: ZspaceParamValue | undefined | null): ZspaceQuery {
    if (value === undefined || value === null) return this;
    const text: string = `${value}`;
    if (text.length === 0) return this;
    this.pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(text)}`);
    return this;
  }

  build(): string {
    return this.pairs.join('&');
  }
}

/**
 * `application/x-www-form-urlencoded` 表单构造器。
 * 数组字段按极空间约定序列化为 `key[]=v1&key[]=v2`（如 favorite_content、playlist_id）。
 */
export class ZspaceForm {
  private pairs: string[] = [];

  set(key: string, value: ZspaceParamValue | undefined | null): ZspaceForm {
    if (value === undefined || value === null) return this;
    this.pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(`${value}`)}`);
    return this;
  }

  setArray(key: string, values: string[]): ZspaceForm {
    const arrayKey: string = encodeURIComponent(`${key}[]`);
    for (let i = 0; i < values.length; i++) {
      const item: string = values[i];
      if (item === undefined || item === null) continue;
      this.pairs.push(`${arrayKey}=${encodeURIComponent(item)}`);
    }
    return this;
  }

  build(): string {
    return this.pairs.join('&');
  }
}

// -------------------------------------------------------------------- 请求层

export interface ZspaceRequestOptions {
  /** 不附带 token（登录 / 公钥 / 云端接口） */
  skipAuth?: boolean;
  /** 登录流程：错误码统一归为 login / device-verify，便于上层弹短信验证 */
  loginFlow?: boolean;
  /** 不附带 NAS Cookie 头 */
  skipNasCookie?: boolean;
  /** query 不带 nas_id */
  skipNasQuery?: boolean;
  /** POST 不带通用字段（云端接口） */
  skipCommonBody?: boolean;
  /** 请求发往云端接口（不带 NAS Cookie / 通用表单，但仍带 webagent/rnd） */
  cloud?: boolean;
}

export interface ZspaceSessionInfo {
  origin: string;
  token: string;
  nasId: string;
  deviceId: string;
  userId: string;
  username: string;
}

interface PendingVerifyContext {
  username: string;
  password: string;
  nasId: string;
  verificationNasId: string;
}

interface ZspacePlayCacheEntry {
  url: string;
  expiresAt: number;
}

interface ZspaceNasKeyCacheEntry {
  key: string;
  sign: string;
  expiresAt: number;
}

export interface ZspaceLoginDataWithToken {
  token: string;
  nasId: string;
  userId: string;
  username: string;
  nickname: string;
  avatar: string;
  raw: ZspaceLoginData;
}

const CLOUD_ORIGIN: string = 'https://api.zenithspace.net';
const DEFAULT_DEVICE_NAME: string = 'PC (Chrome/159.0.0.0)';
export const ZSPACE_VERSION: string = '2.3.2026112701';
export const ZSPACE_MUSIC_PREFIX: string = '/zmusic/api/v2';
const PLAY_CACHE_TTL: number = 15 * 60 * 1000;

function randomHex32(): string {
  const HEX: string = '0123456789abcdef';
  let out: string = '';
  for (let i = 0; i < 32; i++) {
    out += HEX.charAt(Math.floor(Math.random() * 16));
  }
  return out;
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/**
 * 极空间音乐客户端（ArkTS 版）。
 *
 * 与 packages/services/src/adapter/zspace/client.ts 同协议：
 * - 网关 `/zmusic/api/v2`，信封 `{ code, msg, data }`；
 * - 鉴权靠 Cookie（token/zenithtoken/nas_id/version/plat/device/device_id）；
 * - 云端接口（公钥、nas_id 发现、短信）走 https://api.zenithspace.net；
 * - 媒体直链（转码 OP 原流 / 封面）带 nas_id 查询参数，免 Cookie 可直接播放与展示。
 *
 * 会话持久化由 entry 层（AuthStore）负责，客户端只持内存会话。
 */
export class ZspaceClient {
  private origin: string = '';
  private token: string = '';
  private nasId: string = '';
  private deviceId: string = '';
  private username: string = '';
  private userId: string = '';
  private currentUserRaw: ZspaceLoginData | undefined = undefined;
  private pendingVerify: PendingVerifyContext | undefined = undefined;
  private nasKeyCache: ZspaceNasKeyCacheEntry | undefined = undefined;
  private playUrlCache: Map<string, ZspacePlayCacheEntry> = new Map<string, ZspacePlayCacheEntry>();

  // ------------------------------------------------------------------ 会话

  /** 用用户输入的地址初始化（归一化 origin，凭据另行注入） */
  applyAddress(raw: string): ZspaceResolvedServer {
    const resolved: ZspaceResolvedServer = resolveZspaceServer(raw);
    this.origin = resolved.origin;
    return resolved;
  }

  /** 恢复已登录会话（冷启动 / 重新登录后注入） */
  setSession(
    origin: string,
    token: string,
    nasId: string,
    deviceId: string,
    userId: string,
    username: string,
  ): void {
    this.origin = origin;
    this.token = token;
    this.nasId = nasId;
    if (deviceId !== undefined && deviceId !== null && deviceId.length > 0) {
      this.deviceId = deviceId;
    }
    this.userId = userId;
    this.username = username;
  }

  setToken(token: string): void {
    this.token = token;
  }

  setNasId(nasId: string): void {
    this.nasId = nasId;
  }

  setDeviceId(deviceId: string): void {
    const next: string = (deviceId || '').trim();
    if (next.length > 0) this.deviceId = next;
  }

  setIdentity(userId: string, username: string): void {
    this.userId = userId;
    this.username = username;
  }

  isReady(): boolean {
    return this.origin.length > 0;
  }

  getOrigin(): string {
    return this.origin;
  }

  getToken(): string {
    return this.token;
  }

  getNasId(): string {
    return this.nasId;
  }

  getDeviceId(): string {
    if (this.deviceId.length === 0) {
      this.deviceId = randomHex32();
    }
    return this.deviceId;
  }

  getUserId(): string {
    return this.userId;
  }

  getUsername(): string {
    return this.username;
  }

  getCurrentUserRaw(): ZspaceLoginData | undefined {
    return this.currentUserRaw;
  }

  getSession(): ZspaceSessionInfo {
    const session: ZspaceSessionInfo = {
      origin: this.origin,
      token: this.token,
      nasId: this.nasId,
      deviceId: this.getDeviceId(),
      userId: this.userId,
      username: this.username,
    };
    return session;
  }

  reset(): void {
    this.origin = '';
    this.token = '';
    this.nasId = '';
    this.deviceId = '';
    this.username = '';
    this.userId = '';
    this.currentUserRaw = undefined;
    this.pendingVerify = undefined;
    this.nasKeyCache = undefined;
    this.playUrlCache.clear();
  }

  /** 清掉旧的登录态与待验证上下文（保留 origin/deviceId），登录失败后仍可继续 verify */
  resetAuthState(): void {
    this.token = '';
    this.nasId = '';
    this.userId = '';
    this.currentUserRaw = undefined;
    this.pendingVerify = undefined;
    this.nasKeyCache = undefined;
  }

  // -------------------------------------------------------------- 底层传输

  private buildCookie(withToken: boolean): string {
    const parts: string[] = [];
    if (withToken && this.token.length > 0) {
      parts.push(`token=${this.token}`);
      parts.push(`zenithtoken=${this.token}`);
    }
    if (this.nasId.length > 0) parts.push(`nas_id=${this.nasId}`);
    parts.push(`version=${ZSPACE_VERSION}`);
    parts.push('plat=web');
    parts.push(`device=${encodeURIComponent(DEFAULT_DEVICE_NAME)}`);
    parts.push(`device_id=${this.getDeviceId()}`);
    return parts.join('; ');
  }

  private parseEnvelope<T>(status: number, text: string, options: ZspaceRequestOptions): T {
    const trimmed: string = (text || '').trim();
    if (status === 401 || status === 403 || trimmed.startsWith('<')) {
      throw new ZspaceApiError(
        status > 0 ? status : -1,
        status === 401 || status === 403
          ? KIND_LABELS['unauthorized']
          : '极空间返回了非预期页面（请检查服务器地址）',
        status === 401 || status === 403 ? 'unauthorized' : 'http',
      );
    }
    if (trimmed.length === 0) {
      throw new ZspaceApiError(-1, '极空间返回了空响应', 'http');
    }

    let payload: ZspaceEnvelope<T>;
    try {
      payload = JSON.parse(trimmed) as ZspaceEnvelope<T>;
    } catch (e) {
      throw new ZspaceApiError(-1, '极空间返回内容无法解析为 JSON', 'http');
    }
    if (payload === null || payload === undefined || payload.code === undefined || payload.code === null) {
      throw new ZspaceApiError(-1, '极空间响应格式异常', 'unknown');
    }
    if (isSuccessCode(payload.code)) {
      return payload.data;
    }

    const msg: string = payload.msg !== undefined && payload.msg.length > 0
      ? payload.msg
      : (payload.message !== undefined ? payload.message : '');
    const loginFlow: boolean = options.loginFlow === true;
    const kind: ZspaceErrorKind = loginFlow
      ? (`${payload.code}` === ZSPACE_CODES.DEVICE_VERIFY ? 'device-verify' : 'login')
      : codeKind(payload.code);
    const message: string = msg.length > 0
      ? msg
      : (kind === 'unauthorized'
        ? KIND_LABELS['unauthorized']
        : `极空间接口错误（code=${payload.code}）`);
    throw new ZspaceApiError(payload.code, message, kind);
  }

  private async request<T>(
    method: string,
    baseUrl: string,
    path: string,
    query: ZspaceQuery | undefined,
    form: ZspaceForm | undefined,
    options?: ZspaceRequestOptions,
  ): Promise<T> {
    if (baseUrl.length === 0) {
      throw new ZspaceApiError(-1, '极空间未配置服务器地址', 'http');
    }
    const opt: ZspaceRequestOptions = options === undefined ? {} : options;
    const isCloud: boolean = opt.cloud === true;
    const isNasRequest: boolean = !isCloud;

    const queryParts: string[] = ['webagent=v2', `rnd=${Date.now()}`];
    if (!isCloud && opt.skipNasQuery !== true && this.nasId.length > 0) {
      queryParts.push(`nas_id=${encodeURIComponent(this.nasId)}`);
    }
    if (query !== undefined) {
      const extra: string = query.build();
      if (extra.length > 0) queryParts.push(extra);
    }
    const url: string = `${baseUrl}${path}?${queryParts.join('&')}`;

    const headers: Record<string, string> = {
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN',
    };
    if (isNasRequest && opt.skipNasCookie !== true) {
      headers['Cookie'] = this.buildCookie(opt.skipAuth !== true);
    }

    const isPost: boolean = method === 'POST';
    let bodyText: string = '';
    if (isPost) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      const bodyParts: string[] = [];
      if (isNasRequest && opt.skipCommonBody !== true && opt.skipAuth !== true) {
        if (this.token.length > 0) bodyParts.push(`token=${encodeURIComponent(this.token)}`);
        if (this.nasId.length > 0) bodyParts.push(`nasid=${encodeURIComponent(this.nasId)}`);
        bodyParts.push('plat=web');
        bodyParts.push(`version=${encodeURIComponent(ZSPACE_VERSION)}`);
        bodyParts.push(`device_id=${encodeURIComponent(this.getDeviceId())}`);
        bodyParts.push(`device=${encodeURIComponent(DEFAULT_DEVICE_NAME)}`);
        bodyParts.push('_l=zh_cn');
      }
      if (form !== undefined) {
        const extraForm: string = form.build();
        if (extraForm.length > 0) bodyParts.push(extraForm);
      }
      bodyText = bodyParts.join('&');
    }

    const request: http.HttpRequest = http.createHttp();
    try {
      const requestOptions: http.HttpRequestOptions = {
        method: isPost ? http.RequestMethod.POST : http.RequestMethod.GET,
        header: headers,
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 10000,
        readTimeout: 20000,
      };
      if (isPost) requestOptions.extraData = bodyText;
      const response: http.HttpResponse = await request.request(url, requestOptions);
      const status: number = response.responseCode;
      const text: string = typeof response.result === 'string'
        ? response.result
        : JSON.stringify(response.result);

      if (status >= 400 && status !== 401 && status !== 403) {
        const bodyTrimmed: string = (text || '').trim();
        const nasMissing: boolean = /nas_id not found/i.test(bodyTrimmed);
        if (opt.loginFlow === true || nasMissing) {
          throw new ZspaceApiError(
            status,
            nasMissing ? 'nas_id not found' : (bodyTrimmed.length > 0 ? bodyTrimmed.substring(0, 200) : `HTTP ${status}`),
            'http',
          );
        }
        throw new ZspaceApiError(status, `极空间请求失败：HTTP ${status}`, 'http');
      }
      return this.parseEnvelope<T>(status, text, opt);
    } catch (e) {
      if (e instanceof ZspaceApiError) throw e;
      const detail: string = e instanceof Error ? e.message : String(e);
      Logger.w(TAG, `✗ ${method} ${url} ${detail}`);
      throw new ZspaceApiError(-3, `无法连接极空间服务：${detail}`, 'http');
    } finally {
      request.destroy();
    }
  }

  musicGet<T>(
    path: string,
    query?: ZspaceQuery,
    options?: ZspaceRequestOptions,
  ): Promise<T> {
    return this.request<T>('GET', this.origin, `${ZSPACE_MUSIC_PREFIX}${path}`, query, undefined, options);
  }

  musicPost<T>(
    path: string,
    form?: ZspaceForm,
    options?: ZspaceRequestOptions,
  ): Promise<T> {
    return this.request<T>('POST', this.origin, `${ZSPACE_MUSIC_PREFIX}${path}`, undefined, form, options);
  }

  rootGet<T>(
    path: string,
    query?: ZspaceQuery,
    options?: ZspaceRequestOptions,
  ): Promise<T> {
    return this.request<T>('GET', this.origin, path, query, undefined, options);
  }

  rootPost<T>(
    path: string,
    form?: ZspaceForm,
    options?: ZspaceRequestOptions,
  ): Promise<T> {
    return this.request<T>('POST', this.origin, path, undefined, form, options);
  }

  private cloudGet<T>(path: string, query?: ZspaceQuery): Promise<T> {
    return this.request<T>('GET', CLOUD_ORIGIN, path, query, undefined, {
      skipAuth: true,
      skipNasQuery: true,
      skipNasCookie: true,
      cloud: true,
    });
  }

  private cloudPost<T>(path: string, form?: ZspaceForm): Promise<T> {
    return this.request<T>('POST', CLOUD_ORIGIN, path, undefined, form, {
      skipAuth: true,
      skipNasQuery: true,
      skipNasCookie: true,
      skipCommonBody: true,
      cloud: true,
    });
  }

  // ------------------------------------------------------------ nas_id 与登录

  fetchCloudPublicKey(): Promise<ZspaceKeyPub> {
    return this.cloudGet<ZspaceKeyPub>('/key/pub', new ZspaceQuery().set('signme', 1));
  }

  async discoverNasId(username: string): Promise<string> {
    const pub: ZspaceKeyPub = await this.fetchCloudPublicKey();
    if (pub === null || pub === undefined || pub.key === undefined || pub.key.length === 0) {
      throw new ZspaceApiError(-1, '极空间云端未返回 RSA 公钥', 'http');
    }
    const form: ZspaceForm = new ZspaceForm()
      .set('username', rsaEncryptBase64(pub.key, username))
      .set('key_id', pub.key_id)
      .set('plat', 'web');
    const data: ZspaceNasidDiscovery = await this.cloudPost<ZspaceNasidDiscovery>('/quick/nasid', form);
    if (data === null || data === undefined || data.nasid === undefined || `${data.nasid}`.length === 0) {
      throw new ZspaceApiError(-1, '未查询到该账号绑定的极空间设备（nas_id）', 'not-found');
    }
    this.nasId = `${data.nasid}`;
    return this.nasId;
  }

  async ensureNasId(usernameHint?: string): Promise<string> {
    if (this.nasId.length > 0) return this.nasId;
    const username: string = (usernameHint !== undefined ? usernameHint : this.username).trim();
    if (username.length === 0) {
      throw new ZspaceApiError(
        'NAS_ID_REQUIRED',
        '首次登录极空间需要账号用于自动获取 nas_id，请填写账号和密码',
        'http',
      );
    }
    return this.discoverNasId(username);
  }

  async fetchNasPublicKey(forceRefresh: boolean = false): Promise<ZspaceKeyPub> {
    const now: number = Date.now();
    if (!forceRefresh && this.nasKeyCache !== undefined && this.nasKeyCache.expiresAt > now) {
      const cached: ZspaceKeyPub = { key: this.nasKeyCache.key, sign: this.nasKeyCache.sign };
      return cached;
    }
    await this.ensureNasId();
    const pub: ZspaceKeyPub = await this.rootGet<ZspaceKeyPub>(
      '/key/pub',
      new ZspaceQuery().set('signme', 1),
      { skipAuth: true, skipNasCookie: true },
    );
    if (pub === null || pub === undefined || pub.key === undefined || pub.key.length === 0) {
      throw new ZspaceApiError(-1, '极空间 NAS 未返回 RSA 公钥', 'http');
    }
    const sign: string = pub.sign !== undefined ? pub.sign : '';
    this.nasKeyCache = { key: pub.key, sign: sign, expiresAt: now + 60000 };
    return pub;
  }

  private applyLoginData(username: string, data: ZspaceLoginData): ZspaceLoginDataWithToken {
    if (data === null || data === undefined || data.token === undefined || data.token.length === 0) {
      throw new ZspaceApiError(-1, '极空间登录未返回 token', 'unknown');
    }
    const nasId: string = data.nasid !== undefined && data.nasid.length > 0
      ? data.nasid
      : (data.nas_id !== undefined && data.nas_id.length > 0 ? data.nas_id : this.nasId);
    if (nasId.length > 0) this.nasId = nasId;
    this.token = data.token;
    this.currentUserRaw = data;
    this.pendingVerify = undefined;
    this.nasKeyCache = undefined;
    this.username = data.username !== undefined && data.username.length > 0 ? data.username : username;
    this.userId = data.id !== undefined && `${data.id}`.length > 0 ? `${data.id}` : username;
    const result: ZspaceLoginDataWithToken = {
      token: this.token,
      nasId: this.nasId,
      userId: this.userId,
      username: this.username,
      nickname: data.nickname !== undefined ? data.nickname : '',
      avatar: data.avatar !== undefined ? data.avatar : '',
      raw: data,
    };
    return result;
  }

  private async submitLogin(username: string, password: string, nasId: string, smsProof: string): Promise<ZspaceLoginData> {
    const freshPub: ZspaceKeyPub = await this.fetchNasPublicKey(true);
    const form: ZspaceForm = new ZspaceForm()
      .set('username', rsaEncryptBase64(freshPub.key, username))
      .set('password', rsaEncryptBase64(freshPub.key, password))
      .set('plat', 'web')
      .set('version', ZSPACE_VERSION)
      .set('device_id', this.getDeviceId())
      .set('device', DEFAULT_DEVICE_NAME)
      .set('_l', 'zh_cn')
      .set('nasid', nasId);
    if (smsProof.length > 0) form.set('sms_proof', smsProof);
    return this.rootPost<ZspaceLoginData>('/auth/login', form, { skipAuth: true, loginFlow: true });
  }

  /** 账号密码登录（新设备会抛 kind=device-verify，再走 sendVerifyCode / verifyAndLogin） */
  async login(usernameRaw: string, passwordRaw: string): Promise<ZspaceLoginDataWithToken> {
    const username: string = (usernameRaw || '').trim();
    const password: string = passwordRaw || '';
    if (username.length === 0 || password.length === 0) {
      throw new Error('请填写极空间账号和密码');
    }
    this.pendingVerify = undefined;
    this.nasId = '';
    this.nasKeyCache = undefined;
    await this.ensureNasId(username);
    let pub: ZspaceKeyPub;
    try {
      pub = await this.fetchNasPublicKey(true);
    } catch (e) {
      if (e instanceof ZspaceApiError && /nas_id not found/i.test(e.message)) {
        this.nasId = '';
        await this.ensureNasId(username);
        pub = await this.fetchNasPublicKey(true);
      } else {
        throw e;
      }
    }

    try {
      const data: ZspaceLoginData = await this.submitLogin(username, password, this.nasId, '');
      return this.applyLoginData(username, data);
    } catch (e) {
      if (e instanceof ZspaceApiError &&
        (e.kind === 'device-verify' || `${e.code}` === ZSPACE_CODES.DEVICE_VERIFY)) {
        const ctx: PendingVerifyContext = {
          username: username,
          password: password,
          nasId: this.nasId,
          verificationNasId: pub.sign !== undefined && pub.sign.length > 0 ? pub.sign : this.nasId,
        };
        this.pendingVerify = ctx;
      }
      throw e;
    }
  }

  /** 新设备安全验证：发送短信验证码 */
  async sendVerifyCode(): Promise<void> {
    const ctx: PendingVerifyContext | undefined = this.pendingVerify;
    if (ctx === undefined) {
      throw new Error('当前没有待验证的新设备登录请求，请先重新登录');
    }
    const pub: ZspaceKeyPub = await this.fetchCloudPublicKey();
    if (pub === null || pub === undefined || pub.key === undefined || pub.key.length === 0) {
      throw new ZspaceApiError(-1, '极空间云端未返回 RSA 公钥', 'http');
    }
    const form: ZspaceForm = new ZspaceForm()
      .set('key_id', pub.key_id)
      .set('nasid', ctx.verificationNasId)
      .set('username', rsaEncryptBase64(pub.key, ctx.username))
      .set('type', 'new_device');
    await this.cloudPost<Object>('/sms/usend', form);
  }

  /** 新设备安全验证：校验短信码并完成登录 */
  async verifyAndLogin(smsCode: string): Promise<ZspaceLoginDataWithToken> {
    const ctx: PendingVerifyContext | undefined = this.pendingVerify;
    const code: string = (smsCode || '').trim();
    if (ctx === undefined) {
      throw new Error('当前没有待验证的新设备登录请求，请先重新登录');
    }
    if (code.length === 0) {
      throw new Error('请输入短信验证码');
    }
    const pub: ZspaceKeyPub = await this.fetchCloudPublicKey();
    if (pub === null || pub === undefined || pub.key === undefined || pub.key.length === 0) {
      throw new ZspaceApiError(-1, '极空间云端未返回 RSA 公钥', 'http');
    }
    const checkForm: ZspaceForm = new ZspaceForm()
      .set('key_id', pub.key_id)
      .set('nasid', ctx.verificationNasId)
      .set('username', rsaEncryptBase64(pub.key, ctx.username))
      .set('sms_code', code);
    const checkData: ZspaceSmsProofData = await this.cloudPost<ZspaceSmsProofData>('/sms/ucheck', checkForm);
    const proof: string = checkData !== null && checkData !== undefined
      ? (checkData.sms_proof !== undefined && checkData.sms_proof.length > 0
        ? checkData.sms_proof
        : (checkData.email_proof !== undefined ? checkData.email_proof : ''))
      : '';
    if (proof.length === 0) {
      throw new Error('验证码校验未返回 sms_proof');
    }

    this.nasId = ctx.nasId;
    const data: ZspaceLoginData = await this.submitLogin(ctx.username, ctx.password, ctx.nasId, proof);
    this.nasId = ctx.nasId;
    return this.applyLoginData(ctx.username, data);
  }

  // ---------------------------------------------------------- 封面与音频直链

  /** 封面/头像相对路径拼 origin + ?nas_id=，免 Cookie 直接展示；空值返回空串 */
  getCoverUrl(path?: string): string {
    const value: string = (path === undefined || path === null ? '' : path).trim();
    if (value.length === 0) return '';
    if (isHttpUrl(value)) return value;
    const full: string = `${this.origin}${value.startsWith('/') ? '' : '/'}${value}`;
    return this.nasId.length > 0 ? `${full}${full.indexOf('?') >= 0 ? '&' : '?'}nas_id=${encodeURIComponent(this.nasId)}` : full;
  }

  /** 把 /splay/.../中文名.mp3 转成可播绝对 URL（仅文件名段 encode，追加 nas_id） */
  buildStreamUrl(uri: string): string {
    const rawUri: string = (uri || '').trim();
    if (rawUri.length === 0) return '';
    if (isHttpUrl(rawUri)) {
      if (this.nasId.length > 0 && !/[?&]nas_id=/.test(rawUri)) {
        return `${rawUri}${rawUri.indexOf('?') >= 0 ? '&' : '?'}nas_id=${encodeURIComponent(this.nasId)}`;
      }
      return rawUri;
    }
    const queryIndex: number = rawUri.indexOf('?');
    const pathPart: string = queryIndex >= 0 ? rawUri.substring(0, queryIndex) : rawUri;
    const queryPart: string = queryIndex >= 0 ? rawUri.substring(queryIndex) : '';
    const lastSlash: number = pathPart.lastIndexOf('/');
    const encodedPath: string = lastSlash >= 0
      ? `${pathPart.substring(0, lastSlash + 1)}${encodeURIComponent(pathPart.substring(lastSlash + 1))}`
      : encodeURIComponent(pathPart);
    let full: string = `${this.origin}${encodedPath.startsWith('/') ? '' : '/'}${encodedPath}${queryPart}`;
    if (this.nasId.length > 0 && !/[?&]nas_id=/.test(full)) {
      full = `${full}${full.indexOf('?') >= 0 ? '&' : '?'}nas_id=${encodeURIComponent(this.nasId)}`;
    }
    return full;
  }

  getCachedPlayUrl(songPath: string, destFmt: string = 'OP'): string {
    const path: string = (songPath || '').trim();
    if (path.length === 0) return '';
    const key: string = `${destFmt}:${path}`;
    const entry: ZspacePlayCacheEntry | undefined = this.playUrlCache.get(key);
    if (entry === undefined) return '';
    if (entry.expiresAt <= Date.now()) {
      this.playUrlCache.delete(key);
      return '';
    }
    return entry.url;
  }

  /** 解析 /transcode/audio/play 的 OP（无损原流）直链，结果缓存 15 分钟 */
  async resolvePlayUrl(songPath: string, destFmt: string = 'OP'): Promise<string> {
    const path: string = (songPath || '').trim();
    if (path.length === 0) return '';
    const cached: string = this.getCachedPlayUrl(path, destFmt);
    if (cached.length > 0) return cached;
    const query: ZspaceQuery = new ZspaceQuery()
      .set('file_path', path)
      .set('dest_fmt', destFmt)
      .set('app', 'music');
    const info: ZspacePlayInfo = await this.rootGet<ZspacePlayInfo>('/transcode/audio/play', query);
    if (info === null || info === undefined || info.uri === undefined || info.uri.length === 0) {
      throw new ZspaceApiError(-1, '极空间未返回播放地址 uri', 'unknown');
    }
    const url: string = this.buildStreamUrl(info.uri);
    const entry: ZspacePlayCacheEntry = { url: url, expiresAt: Date.now() + PLAY_CACHE_TTL };
    this.playUrlCache.set(`${destFmt}:${path}`, entry);
    return url;
  }

  /** 并发 8 预解析播放地址；单曲失败不阻塞整页 */
  async prefetchPlayUrls(songPaths: string[], destFmt: string = 'OP'): Promise<void> {
    const unique: string[] = [];
    for (let i = 0; i < songPaths.length; i++) {
      const p: string = (songPaths[i] || '').trim();
      if (p.length === 0) continue;
      if (unique.indexOf(p) >= 0) continue;
      if (this.getCachedPlayUrl(p, destFmt).length > 0) continue;
      unique.push(p);
    }
    if (unique.length === 0) return;
    let cursor: number = 0;
    const worker = async (): Promise<void> => {
      while (cursor < unique.length) {
        const current: string = unique[cursor];
        cursor += 1;
        try {
          await this.resolvePlayUrl(current, destFmt);
        } catch (e) {
          Logger.w(TAG, `解析播放地址失败 ${current}: ${String(e)}`);
        }
      }
    };
    const workers: Promise<void>[] = [];
    const count: number = Math.min(8, unique.length);
    for (let i = 0; i < count; i++) workers.push(worker());
    await Promise.all(workers);
  }
}

// ------------------------------------------------------------------ 连通性探测

interface ProbeEnvelope {
  code?: string | number;
  msg?: string;
  message?: string;
  data?: ProbeKeyData;
}

interface ProbeKeyData {
  key?: string;
}

/**
 * 连通性探测：GET {origin}/key/pub?signme=1（带上次的 nas_id）。
 * 能拿到 data.key，或返回消息包含 `nas_id`（说明网关活着只是缺设备号），都算可达。
 * 与 mini `checkServerConnectivity` 的 zspace 分支保持同一判据。
 */
export async function probeZspaceAddress(origin: string, nasId?: string): Promise<boolean> {
  const trimmedOrigin: string = (origin || '').trim().replace(/\/+$/, '');
  if (trimmedOrigin.length === 0) return false;
  const nasPart: string = nasId !== undefined && nasId.length > 0
    ? `&nas_id=${encodeURIComponent(nasId)}`
    : '';
  const url: string = `${trimmedOrigin}/key/pub?signme=1&webagent=v2&rnd=${Date.now()}${nasPart}`;
  const request: http.HttpRequest = http.createHttp();
  try {
    const options: http.HttpRequestOptions = {
      method: http.RequestMethod.GET,
      expectDataType: http.HttpDataType.STRING,
      connectTimeout: 4000,
      readTimeout: 4000,
    };
    const response: http.HttpResponse = await request.request(url, options);
    const text: string = typeof response.result === 'string'
      ? response.result.trim()
      : JSON.stringify(response.result);
    if (text.length === 0 || text.startsWith('<')) return false;
    const body: ProbeEnvelope = JSON.parse(text) as ProbeEnvelope;
    if (body === null || body === undefined || body.code === undefined || body.code === null) return false;
    if (body.data !== undefined && body.data !== null &&
      body.data.key !== undefined && body.data.key.length > 0) {
      return true;
    }
    const msg: string = body.msg !== undefined ? body.msg : (body.message !== undefined ? body.message : '');
    return msg.indexOf('nas_id') >= 0;
  } catch (e) {
    Logger.w(TAG, `probe failed origin=${trimmedOrigin}: ${String(e)}`);
    return false;
  } finally {
    request.destroy();
  }
}

/** 全局单例：整个 App 只有一个极空间会话 */
export const zspaceClient: ZspaceClient = new ZspaceClient();
