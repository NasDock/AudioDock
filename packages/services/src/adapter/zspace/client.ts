import { getServiceConfig, setServiceConfig } from "../../config";
import { getBaseURL } from "../../request";
import { rsaEncryptBase64 } from "../ugreen/rsa";
import { ZSPACE_MUSIC_PREFIX, ZSPACE_VERSION } from "./query";
import type {
  ZspaceEnvelope,
  ZspaceKeyPub,
  ZspaceListPage,
  ZspaceLoginData,
  ZspaceNasidDiscovery,
  ZspacePlayInfo,
} from "./types";

export interface ZspaceConfig {
  /** 极空间地址，如 https://www.zconnect.cn 或 http://192.168.1.10:5055 */
  baseUrl?: string;
  username?: string;
  password?: string;
  token?: string;
  /** 极空间设备序列号 ID（形如 Z0410103G0Z7W）；不传时按 username 云端自动发现 */
  nasId?: string;
  /** 32 位 hex 设备标识；同一设备持久化复用可避免反复触发新设备验证 */
  deviceId?: string;
}

export type ZspaceErrorKind =
  | "unauthorized"
  | "login"
  | "device-verify"
  | "not-found"
  | "http"
  | "unknown";

export class ZspaceApiError extends Error {
  code: string | number;
  kind: ZspaceErrorKind;

  constructor(code: string | number, message: string, kind: ZspaceErrorKind = "unknown") {
    super(message);
    this.name = "ZspaceApiError";
    this.code = code;
    this.kind = kind;
  }

  get isUnauthorized() {
    return this.kind === "unauthorized";
  }
}

export const ZSPACE_CODES = {
  OK: 200,
  DEVICE_VERIFY: "N001414",
  UNAUTHORIZED_CODES: ["N001207", "N001208", "N001100", "N001413", "N001001", "N001209"],
} as const;

export interface ZspaceTransportRequest {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface ZspaceTransportResponse {
  status: number;
  data: string;
  contentType?: string;
}

export type ZspaceTransport = (
  req: ZspaceTransportRequest,
) => Promise<ZspaceTransportResponse>;

let customTransport: ZspaceTransport | undefined;

export const setZspaceTransport = (transport?: ZspaceTransport) => {
  customTransport = transport;
};

export const getZspaceTransport = (): ZspaceTransport | undefined => customTransport;

export interface ZspaceResolvedServer {
  origin: string;
  host: string;
}

const CLOUD_ORIGIN = "https://api.zenithspace.net";
const DEFAULT_DEVICE_NAME = "PC (Chrome/159.0.0.0)";
const HTTPS_HOST_PATTERN = /(^|\.)(zconnect\.cn|zenithspace\.net)$/i;

/**
 * 归一化极空间地址（手写解析，兼容 RN Hermes 的残缺 URL）：
 * - zconnect.cn / zenithspace.net 默认 https，内网裸 IP 默认 http://host:5055
 * - 接口都挂在 origin 根路径下，因此忽略用户误粘的 /home、/music 等 path
 */
export const resolveZspaceServer = (raw: string): ZspaceResolvedServer => {
  const value = String(raw || "").trim();
  if (!value) throw new Error("极空间未配置服务器地址");

  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(value);
  const explicitScheme = schemeMatch?.[1]?.toLowerCase();
  if (explicitScheme && explicitScheme !== "http" && explicitScheme !== "https") {
    throw new Error(`不支持的协议：${explicitScheme}://，极空间只支持 http/https`);
  }

  const rest = explicitScheme ? value.slice(schemeMatch![0].length) : value;
  const slashIndex = rest.indexOf("/");
  const authority = (slashIndex >= 0 ? rest.slice(0, slashIndex) : rest)
    .split(/[?#]/)[0]
    .trim();
  if (!authority) throw new Error("极空间服务器地址格式不正确");

  const atIndex = authority.lastIndexOf("@");
  const hostPort = atIndex >= 0 ? authority.slice(atIndex + 1) : authority;
  if (!hostPort) throw new Error("极空间服务器地址缺少主机名");

  let hostname = "";
  let port = "";
  if (hostPort.startsWith("[")) {
    const closeIndex = hostPort.indexOf("]");
    if (closeIndex < 0) throw new Error("极空间服务器地址格式不正确");
    hostname = hostPort.slice(0, closeIndex + 1);
    const tail = hostPort.slice(closeIndex + 1);
    if (tail.startsWith(":")) port = tail.slice(1);
    else if (tail) throw new Error("极空间服务器地址格式不正确");
  } else {
    const colonIndex = hostPort.lastIndexOf(":");
    if (colonIndex >= 0) {
      hostname = hostPort.slice(0, colonIndex);
      port = hostPort.slice(colonIndex + 1);
    } else {
      hostname = hostPort;
    }
  }
  if (!hostname) throw new Error("极空间服务器地址缺少主机名");
  if (port && (!/^\d{1,5}$/.test(port) || Number(port) > 65535)) {
    throw new Error("极空间服务器地址格式不正确");
  }

  const bareHost = hostname.replace(/^\[|\]$/g, "");
  const isCloudHost = HTTPS_HOST_PATTERN.test(bareHost);
  const isIpv4OrLocal = /^\d{1,3}(\.\d{1,3}){3}$/.test(bareHost) || bareHost === "localhost";
  let scheme = explicitScheme || "http";
  if (!explicitScheme && isCloudHost) scheme = "https";
  if (!explicitScheme && !port && !isCloudHost && isIpv4OrLocal) port = "5055";
  if ((scheme === "http" && port === "80") || (scheme === "https" && port === "443")) {
    port = "";
  }

  const host = port ? `${hostname}:${port}` : hostname;
  return { origin: `${scheme}://${host}`, host };
};

export const serializeZspaceForm = (data?: Record<string, unknown>): string => {
  if (!data) return "";
  const parts: string[] = [];
  Object.keys(data).forEach((key) => {
    const value = data[key];
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      value.forEach((item) => {
        if (item === undefined || item === null) return;
        parts.push(`${encodeURIComponent(`${key}[]`)}=${encodeURIComponent(String(item))}`);
      });
      return;
    }
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  });
  return parts.join("&");
};

const appendQuery = (url: string, params?: Record<string, unknown>): string => {
  if (!params) return url;
  const pairs: string[] = [];
  Object.keys(params).forEach((key) => {
    const value = params[key];
    if (value === undefined || value === null || value === "") return;
    if (Array.isArray(value)) {
      value.forEach((item) => {
        if (item !== undefined && item !== null) {
          pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(item))}`);
        }
      });
    } else {
      pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  });
  if (!pairs.length) return url;
  return `${url}${url.includes("?") ? "&" : "?"}${pairs.join("&")}`;
};

const randomHex32 = (): string => {
  const out = new Uint8Array(16);
  const cryptoObj = (globalThis as { crypto?: { getRandomValues?: (v: Uint8Array) => void } }).crypto;
  if (cryptoObj?.getRandomValues) cryptoObj.getRandomValues(out);
  else for (let i = 0; i < out.length; i++) out[i] = Math.floor(Math.random() * 256);
  return Array.from(out, (b) => b.toString(16).padStart(2, "0")).join("");
};

const isSuccessCode = (code: unknown): boolean =>
  code === 200 || code === "200" || code === "S000200";

const codeKind = (code: unknown): ZspaceErrorKind => {
  const text = String(code);
  if (text === ZSPACE_CODES.DEVICE_VERIFY) return "device-verify";
  if ((ZSPACE_CODES.UNAUTHORIZED_CODES as readonly string[]).includes(text)) return "unauthorized";
  return "unknown";
};

export interface ZspaceRequestOptions {
  skipAuth?: boolean;
  loginFlow?: boolean;
  skipNasCookie?: boolean;
  skipNasQuery?: boolean;
}

interface PendingVerifyContext {
  username: string;
  password: string;
  nasId: string;
  verificationNasId: string;
}

export interface ZspaceSessionInfo {
  token: string;
  nasId: string;
  deviceId: string;
}

export class ZspaceClient {
  private config: ZspaceConfig;
  private sessionToken?: string;
  private nasIdValue?: string;
  private deviceIdValue: string;
  private currentUserRaw?: ZspaceLoginData;
  private pendingVerify?: PendingVerifyContext;
  private playUrlCache = new Map<string, { url: string; expiresAt: number }>();
  private nasKeyCache?: { key: string; sign?: string; expiresAt: number };
  private static readonly PLAY_CACHE_TTL = 15 * 60 * 1000;

  constructor(config?: ZspaceConfig) {
    this.config = config || {};
    if (this.config.token) this.sessionToken = this.config.token;
    if (this.config.nasId) this.nasIdValue = this.config.nasId;
    this.deviceIdValue =
      this.config.deviceId || String(getServiceConfig().deviceId || "") || randomHex32();
  }

  public getOrigin(): string {
    const raw =
      this.config.baseUrl || getServiceConfig().baseUrl || getBaseURL() || "";
    return resolveZspaceServer(raw).origin;
  }

  public getDeviceId(): string {
    return this.deviceIdValue;
  }

  public setDeviceId(deviceId?: string) {
    const next = String(deviceId || "").trim();
    if (next) this.deviceIdValue = next;
  }

  public getNasId(): string | undefined {
    return this.nasIdValue;
  }

  public setSessionToken(token?: string) {
    this.sessionToken = token || undefined;
  }

  public getSessionToken(): string {
    // 只认本客户端自己的会话：config.token 由构造 / 登录流程注入。
    // 不能回退到全局 getServiceConfig().token —— 切换数据源或登录页复用全局配置时，
    // 这里会拿到别的源（或上一次）残留的 token，发送不带 nas_id 的请求被网关 400
    // 「nas_id not found」拒绝，表现为极空间无法登录。
    return this.sessionToken || "";
  }

  public setNasId(nasId?: string) {
    this.nasIdValue = nasId || undefined;
  }

  public getSession(): ZspaceSessionInfo {
    return {
      token: this.getSessionToken(),
      nasId: this.nasIdValue || "",
      deviceId: this.deviceIdValue,
    };
  }

  public getCurrentUserRaw(): ZspaceLoginData | undefined {
    return this.currentUserRaw;
  }

  public getUsername(): string {
    return String(this.config.username || getServiceConfig().username || "");
  }

  // -------------------------------------------------------------- 底层传输

  private async rawSend(
    method: "GET" | "POST",
    url: string,
    headers: Record<string, string>,
    body?: string,
  ): Promise<ZspaceTransportResponse> {
    const transport = getZspaceTransport();
    if (transport) return transport({ method, url, headers, body });

    const fetchImpl = (globalThis as {
      fetch?: (
        input: string,
        init?: {
          method: string;
          headers: Record<string, string>;
          body?: string;
          credentials?: "omit" | "same-origin" | "include";
          redirect?: "follow" | "manual" | "error";
        },
      ) => Promise<{
        status: number;
        text: () => Promise<string>;
        headers?: { get?: (name: string) => string | null };
      }>;
    }).fetch;
    if (!fetchImpl) throw new ZspaceApiError(-3, "当前环境不支持 fetch 请求", "http");

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const requestPromise = fetchImpl(url, {
        method,
        headers,
        body: method === "POST" ? body || "" : undefined,
        credentials: "omit",
        redirect: "follow",
      });
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ZspaceApiError(-2, `极空间请求超时：${url.split("?")[0]}`, "http")),
          20000,
        );
      });
      const res = await Promise.race([requestPromise, timeoutPromise]);
      return {
        status: res.status,
        data: await res.text(),
        contentType: res.headers?.get ? res.headers.get("content-type") || "" : "",
      };
    } catch (error) {
      if (error instanceof ZspaceApiError) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      throw new ZspaceApiError(-3, `无法连接极空间服务：${detail}`, "http");
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private buildCookie(withToken: boolean): string {
    const token = withToken ? this.getSessionToken() : "";
    const parts = [
      token ? `token=${token}` : "",
      token ? `zenithtoken=${token}` : "",
      this.nasIdValue ? `nas_id=${this.nasIdValue}` : "",
      `version=${ZSPACE_VERSION}`,
      "plat=web",
      `device=${encodeURIComponent(DEFAULT_DEVICE_NAME)}`,
      `device_id=${this.deviceIdValue}`,
    ].filter(Boolean);
    return parts.join("; ");
  }

  private parseEnvelope<T>(
    response: ZspaceTransportResponse,
    options?: ZspaceRequestOptions,
  ): T {
    const text = String(response.data ?? "").trim();
    if (response.status === 401 || response.status === 403 || text.startsWith("<")) {
      throw new ZspaceApiError(
        response.status || -1,
        response.status === 401 || response.status === 403
          ? "极空间登录已失效，请重新登录"
          : "极空间返回了非预期页面（请检查服务器地址）",
        response.status === 401 || response.status === 403 ? "unauthorized" : "http",
      );
    }
    if (!text) throw new ZspaceApiError(-1, "极空间返回了空响应", "http");

    let payload: ZspaceEnvelope<T>;
    try {
      payload = JSON.parse(text) as ZspaceEnvelope<T>;
    } catch {
      throw new ZspaceApiError(-1, "极空间返回内容无法解析为 JSON", "http");
    }
    if (!payload || typeof payload !== "object" || payload.code === undefined || payload.code === null) {
      throw new ZspaceApiError(-1, "极空间响应格式异常", "unknown");
    }
    if (isSuccessCode(payload.code)) return payload.data as T;

    const msg = payload.msg || payload.message || "";
    const kind = options?.loginFlow
      ? String(payload.code) === ZSPACE_CODES.DEVICE_VERIFY
        ? "device-verify"
        : "login"
      : codeKind(payload.code);
    if (kind === "unauthorized") {
      throw new ZspaceApiError(payload.code, msg || "极空间登录已失效，请重新登录", kind);
    }
    throw new ZspaceApiError(
      payload.code,
      msg || `极空间接口错误（code=${payload.code}）`,
      kind,
    );
  }

  private async request<T>(
    method: "GET" | "POST",
    fullUrlWithoutCommonQuery: string,
    params: Record<string, unknown> | undefined,
    body: Record<string, unknown> | undefined,
    options?: ZspaceRequestOptions & {
      absoluteBaseUrl?: string;
      skipCommonBody?: boolean;
      nasRetried?: boolean;
    },
  ): Promise<T> {
    const query: Record<string, unknown> = {
      webagent: "v2",
      rnd: Date.now(),
      ...(options?.skipNasQuery ? {} : this.nasIdValue ? { nas_id: this.nasIdValue } : {}),
      ...(params || {}),
    };
    let url = appendQuery(fullUrlWithoutCommonQuery, query);
    const headers: Record<string, string> = {
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "zh-CN",
    };
    const isNasRequest = !options?.absoluteBaseUrl;
    if (isNasRequest && !options?.skipNasCookie) {
      headers.Cookie = this.buildCookie(!options?.skipAuth);
    }

    let bodyText: string | undefined;
    if (method === "POST") {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      const mergedBody =
        isNasRequest && !options?.skipCommonBody && !options?.skipAuth
          ? {
              token: this.getSessionToken() || undefined,
              nasid: this.nasIdValue,
              plat: "web",
              version: ZSPACE_VERSION,
              device_id: this.deviceIdValue,
              device: DEFAULT_DEVICE_NAME,
              _l: "zh_cn",
              ...(body || {}),
            }
          : { ...(body || {}) };
      bodyText = serializeZspaceForm(mergedBody);
    }

    const response = await this.rawSend(method, url, headers, bodyText);
    if (response.status >= 400 && response.status !== 401 && response.status !== 403) {
      const text = String(response.data || "").trim();
      const nasMissing = /nas_id not found/i.test(text);
      const nasRetried = Boolean(options?.nasRetried);
      // nas_id 缺失/失效（常见于旧会话恢复时本地未存下 nas_id）：有账号就云端重新发现并重试一次
      if (
        nasMissing &&
        !nasRetried &&
        !options?.absoluteBaseUrl &&
        !options?.skipAuth &&
        !options?.loginFlow
      ) {
        const username = this.getUsername();
        if (username) {
          this.nasIdValue = undefined;
          try {
            await this.discoverNasId(username);
          } catch {
            // 发现失败则按原错误抛出
          }
          if (this.nasIdValue) {
            return this.request(method, fullUrlWithoutCommonQuery, params, body, {
              ...options,
              nasRetried: true,
            });
          }
        }
      }
      if (options?.loginFlow || nasMissing) {
        throw new ZspaceApiError(
          response.status,
          nasMissing
            ? "nas_id not found（极空间未识别设备，请检查账号或重新登录）"
            : text.slice(0, 200) || `HTTP ${response.status}`,
          "http",
        );
      }
      if (response.status === 502 || response.status === 503 || response.status === 504) {
        throw new ZspaceApiError(
          response.status,
          `极空间网关超时（HTTP ${response.status}）：NAS 可能离线或远程访问未就绪`,
          "http",
        );
      }
      throw new ZspaceApiError(response.status, `极空间请求失败：HTTP ${response.status}`, "http");
    }
    return this.parseEnvelope<T>(response, options);
  }

  public musicGet<T>(path: string, params?: Record<string, unknown>, options?: ZspaceRequestOptions) {
    return this.request<T>("GET", `${this.getOrigin()}${ZSPACE_MUSIC_PREFIX}${path}`, params, undefined, options);
  }

  public musicPost<T>(path: string, body?: Record<string, unknown>, options?: ZspaceRequestOptions) {
    return this.request<T>("POST", `${this.getOrigin()}${ZSPACE_MUSIC_PREFIX}${path}`, undefined, body, options);
  }

  public rootGet<T>(path: string, params?: Record<string, unknown>, options?: ZspaceRequestOptions) {
    return this.request<T>("GET", `${this.getOrigin()}${path}`, params, undefined, options);
  }

  public rootPost<T>(path: string, body?: Record<string, unknown>, options?: ZspaceRequestOptions) {
    return this.request<T>("POST", `${this.getOrigin()}${path}`, undefined, body, options);
  }

  private cloudGet<T>(path: string, params?: Record<string, unknown>): Promise<T> {
    return this.request<T>("GET", `${CLOUD_ORIGIN}${path}`, params, undefined, {
      skipAuth: true,
      skipNasQuery: true,
      skipNasCookie: true,
      absoluteBaseUrl: CLOUD_ORIGIN,
    });
  }

  private cloudPost<T>(path: string, body?: Record<string, unknown>): Promise<T> {
    return this.request<T>("POST", `${CLOUD_ORIGIN}${path}`, undefined, body, {
      skipAuth: true,
      skipNasQuery: true,
      skipNasCookie: true,
      skipCommonBody: true,
      absoluteBaseUrl: CLOUD_ORIGIN,
    });
  }

  // ------------------------------------------------------------ nas_id 与登录

  public async fetchCloudPublicKey(): Promise<ZspaceKeyPub> {
    return this.cloudGet<ZspaceKeyPub>("/key/pub", { signme: 1 });
  }

  public async discoverNasId(username: string): Promise<string> {
    const pub = await this.fetchCloudPublicKey();
    if (!pub?.key || !pub?.key_id) {
      throw new ZspaceApiError(-1, "极空间云端未返回 RSA 公钥", "http");
    }
    const data = await this.cloudPost<ZspaceNasidDiscovery>("/quick/nasid", {
      username: rsaEncryptBase64(pub.key, username),
      key_id: pub.key_id,
      plat: "web",
    });
    if (!data?.nasid) {
      throw new ZspaceApiError(-1, "未查询到该账号绑定的极空间设备（nas_id）", "not-found");
    }
    this.nasIdValue = String(data.nasid);
    return this.nasIdValue;
  }

  public async ensureNasId(usernameHint?: string): Promise<string> {
    if (this.nasIdValue) return this.nasIdValue;
    const username = String(usernameHint || this.getUsername() || "").trim();
    if (!username) {
      throw new ZspaceApiError(
        "NAS_ID_REQUIRED",
        "首次登录极空间需要账号用于自动获取 nas_id，请填写账号和密码",
        "http",
      );
    }
    return this.discoverNasId(username);
  }

  public async fetchNasPublicKey(forceRefresh = false): Promise<ZspaceKeyPub> {
    const now = Date.now();
    if (!forceRefresh && this.nasKeyCache && this.nasKeyCache.expiresAt > now) {
      return { key: this.nasKeyCache.key, sign: this.nasKeyCache.sign };
    }
    await this.ensureNasId();
    const pub = await this.rootGet<ZspaceKeyPub>("/key/pub", { signme: 1 }, {
      skipAuth: true,
      skipNasCookie: true,
    });
    if (!pub?.key) throw new ZspaceApiError(-1, "极空间 NAS 未返回 RSA 公钥", "http");
    this.nasKeyCache = { key: pub.key, sign: pub.sign, expiresAt: now + 60_000 };
    return pub;
  }

  private applyLoginData(username: string, password: string, data: ZspaceLoginData): ZspaceSessionInfo {
    if (!data?.token) {
      throw new ZspaceApiError(-1, "极空间登录未返回 token", "unknown");
    }
    const nasId = String(data.nasid || data.nas_id || this.nasIdValue || "");
    if (nasId) this.nasIdValue = nasId;
    this.sessionToken = String(data.token);
    this.currentUserRaw = data;
    this.pendingVerify = undefined;
    this.nasKeyCache = undefined;
    this.config.username = username;
    this.config.password = password;
    this.config.token = this.sessionToken;
    setServiceConfig({
      username,
      password,
      token: this.sessionToken,
      userId: String(data.id ?? username),
      baseUrl: this.getOrigin(),
      deviceId: this.deviceIdValue,
    });
    return this.getSession();
  }

  public async login(
    usernameRaw: string,
    passwordRaw: string,
  ): Promise<{ session: ZspaceSessionInfo; data: ZspaceLoginData }> {
    const username = String(usernameRaw || "").trim();
    const password = String(passwordRaw || "");
    if (!username || !password) throw new Error("请填写极空间账号和密码");

    this.nasIdValue = undefined;
    this.nasKeyCache = undefined;
    await this.ensureNasId(username);
    let pub: ZspaceKeyPub;
    try {
      pub = await this.fetchNasPublicKey(true);
    } catch (error) {
      if (error instanceof ZspaceApiError && /nas_id not found/i.test(error.message)) {
        this.nasIdValue = undefined;
        await this.ensureNasId(username);
        pub = await this.fetchNasPublicKey(true);
      } else {
        throw error;
      }
    }

    const submit = async (smsProof?: string): Promise<ZspaceLoginData> => {
      const freshPub = await this.fetchNasPublicKey(true);
      return this.rootPost<ZspaceLoginData>(
        "/auth/login",
        {
          username: rsaEncryptBase64(freshPub.key, username),
          password: rsaEncryptBase64(freshPub.key, password),
          plat: "web",
          version: ZSPACE_VERSION,
          device_id: this.deviceIdValue,
          device: DEFAULT_DEVICE_NAME,
          _l: "zh_cn",
          nasid: this.nasIdValue,
          ...(smsProof ? { sms_proof: smsProof } : {}),
        },
        { skipAuth: true, loginFlow: true },
      );
    };

    try {
      const data = await submit();
      const session = this.applyLoginData(username, password, data);
      return { session, data };
    } catch (error) {
      if (error instanceof ZspaceApiError && (error.kind === "device-verify" || String(error.code) === ZSPACE_CODES.DEVICE_VERIFY)) {
        this.pendingVerify = {
          username,
          password,
          nasId: this.nasIdValue || "",
          verificationNasId: pub.sign || this.nasIdValue || "",
        };
      }
      throw error;
    }
  }

  /** 新设备安全验证：发送短信验证码 */
  public async sendVerifyCode(): Promise<void> {
    const ctx = this.pendingVerify;
    if (!ctx) throw new Error("当前没有待验证的新设备登录请求，请先重新登录");
    const pub = await this.fetchCloudPublicKey();
    await this.cloudPost<unknown>("/sms/usend", {
      key_id: pub.key_id,
      nasid: ctx.verificationNasId,
      username: rsaEncryptBase64(pub.key, ctx.username),
      type: "new_device",
    });
  }

  /** 新设备安全验证：校验短信码并完成登录 */
  public async verifyAndLogin(
    smsCode: string,
  ): Promise<{ session: ZspaceSessionInfo; data: ZspaceLoginData }> {
    const ctx = this.pendingVerify;
    const code = String(smsCode || "").trim();
    if (!ctx || !code) throw new Error("请输入短信验证码");
    const pub = await this.fetchCloudPublicKey();
    const checkData = await this.cloudPost<{ sms_proof?: string; email_proof?: string }>(
      "/sms/ucheck",
      {
        key_id: pub.key_id,
        nasid: ctx.verificationNasId,
        username: rsaEncryptBase64(pub.key, ctx.username),
        sms_code: code,
      },
    );
    const proof = checkData?.sms_proof || checkData?.email_proof;
    if (!proof) throw new Error("验证码校验未返回 sms_proof");

    const freshNasPub = await this.fetchNasPublicKey(true);
    const data = await this.rootPost<ZspaceLoginData>(
      "/auth/login",
      {
        username: rsaEncryptBase64(freshNasPub.key, ctx.username),
        password: rsaEncryptBase64(freshNasPub.key, ctx.password),
        plat: "web",
        version: ZSPACE_VERSION,
        device_id: this.deviceIdValue,
        device: DEFAULT_DEVICE_NAME,
        _l: "zh_cn",
        nasid: ctx.nasId,
        sms_proof: proof,
      },
      { skipAuth: true, loginFlow: true },
    );
    this.nasIdValue = ctx.nasId;
    const session = this.applyLoginData(ctx.username, ctx.password, data);
    return { session, data };
  }

  // ---------------------------------------------------------- 封面与音频直链

  /** 封面/头像相对路径拼 origin + ?nas_id=，免 Cookie 直接展示 */
  public getCoverUrl(path?: string | null): string | null {
    const value = String(path || "").trim();
    if (!value) return null;
    if (/^https?:\/\//i.test(value)) return value;
    const origin = this.getOrigin();
    const full = `${origin}${value.startsWith("/") ? "" : "/"}${value}`;
    return this.nasIdValue
      ? appendQuery(full, { nas_id: this.nasIdValue })
      : full;
  }

  /** 把 /splay/.../中文名.mp3 转成可播绝对 URL（仅文件名段 encode，追加 nas_id） */
  public buildStreamUrl(uri: string): string {
    const rawUri = String(uri || "").trim();
    if (!rawUri) return "";
    if (/^https?:\/\//i.test(rawUri)) {
      return this.nasIdValue && !/[?&]nas_id=/.test(rawUri)
        ? appendQuery(rawUri, { nas_id: this.nasIdValue })
        : rawUri;
    }
    const queryIndex = rawUri.indexOf("?");
    const pathPart = queryIndex >= 0 ? rawUri.slice(0, queryIndex) : rawUri;
    const queryPart = queryIndex >= 0 ? rawUri.slice(queryIndex) : "";
    const lastSlash = pathPart.lastIndexOf("/");
    const encodedPath =
      lastSlash >= 0
        ? `${pathPart.slice(0, lastSlash + 1)}${encodeURIComponent(pathPart.slice(lastSlash + 1))}`
        : encodeURIComponent(pathPart);
    const full = `${this.getOrigin()}${encodedPath.startsWith("/") ? "" : "/"}${encodedPath}${queryPart}`;
    return this.nasIdValue && !/[?&]nas_id=/.test(full)
      ? appendQuery(full, { nas_id: this.nasIdValue })
      : full;
  }

  public getCachedPlayUrl(songPath: string, destFmt = "OP"): string | undefined {
    const entry = this.playUrlCache.get(`${destFmt}:${songPath}`);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.playUrlCache.delete(`${destFmt}:${songPath}`);
      return undefined;
    }
    return entry.url;
  }

  /** 解析 /transcode/audio/play 的 OP（无损原流）直链，结果缓存 15 分钟 */
  public async resolvePlayUrl(songPath: string, destFmt = "OP"): Promise<string> {
    const path = String(songPath || "").trim();
    if (!path) return "";
    const cached = this.getCachedPlayUrl(path, destFmt);
    if (cached) return cached;
    const info = await this.rootGet<ZspacePlayInfo>("/transcode/audio/play", {
      file_path: path,
      dest_fmt: destFmt,
      app: "music",
    });
    if (!info?.uri) throw new ZspaceApiError(-1, "极空间未返回播放地址 uri", "unknown");
    const url = this.buildStreamUrl(info.uri);
    this.playUrlCache.set(`${destFmt}:${path}`, {
      url,
      expiresAt: Date.now() + ZspaceClient.PLAY_CACHE_TTL,
    });
    return url;
  }

  /** 并发 8 预解析播放地址；单曲失败不阻塞整页 */
  public async prefetchPlayUrls(songPaths: string[], destFmt = "OP"): Promise<void> {
    const unique = Array.from(new Set((songPaths || []).map((p) => String(p || "").trim()).filter(Boolean)))
      .filter((p) => !this.getCachedPlayUrl(p, destFmt));
    if (!unique.length) return;
    let cursor = 0;
    const worker = async () => {
      while (cursor < unique.length) {
        const current = unique[cursor++];
        try {
          await this.resolvePlayUrl(current, destFmt);
        } catch (error) {
          console.warn("[Zspace] 解析播放地址失败", error instanceof Error ? error.message : error);
        }
      }
    };
    const workers: Promise<void>[] = [];
    for (let i = 0; i < Math.min(8, unique.length); i++) workers.push(worker());
    await Promise.all(workers);
  }
}
