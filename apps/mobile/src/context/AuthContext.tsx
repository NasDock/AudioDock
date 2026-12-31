import AsyncStorage from "@react-native-async-storage/async-storage";
import {
    getCurrentUser,
    login as loginApi,
    removePlusToken as removePlusServiceToken,
    register as registerApi,
    setPlusToken as setPlusServiceToken,
    setPlusUnauthorizedHandler,
    setServiceConfig,
    SOURCEMAP,
    useAudiobookshelfAdapter as activateAudiobookshelfAdapter,
    useEmbyAdapter as activateEmbyAdapter,
    useFnosAdapter as activateFnosAdapter,
    useNativeAdapter as activateNativeAdapter,
    useSubsonicAdapter as activateSubsonicAdapter,
    useUgreenAdapter as activateUgreenAdapter,
    useZspaceAdapter as activateZspaceAdapter,
    type ZspaceMusicAdapter
} from "@soundx/services";
import * as Device from 'expo-device';
import { addNetworkStateListener } from 'expo-network';
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { getBaseURL, getCurrentSourceType, initBaseURL, setBaseURL, setCurrentSourceType } from "../https";
import { refreshNetworkMode } from "../utils/networkMode";
import { syncPlatformConfig } from "../utils/platformServer";
import { User } from "../models";
import { selectBestServer } from "../utils/networkUtils";
import { getDevicePlatform, getOrCreateDeviceId } from "../utils/platform";

const ZSPACE_DEVICE_ID_KEY = "zspace_device_id_v1";
const ZSPACE_LAST_NAS_KEY = "zspace_last_nas_id";
const ZSPACE_META_PREFIX = "zspace_meta_";

const isHex32 = (value?: string | null): value is string =>
  /^[0-9a-f]{32}$/i.test(String(value || ""));

/** 极空间要求 32 位 hex 设备标识；跨内外网切换保持不变，避免反复触发新设备短信验证 */
const getZspaceStableDeviceId = async (): Promise<string> => {
  const saved = await AsyncStorage.getItem(ZSPACE_DEVICE_ID_KEY);
  if (isHex32(saved)) return saved;
  const bytes = new Uint8Array(16);
  const cryptoObj = (globalThis as { crypto?: { getRandomValues?: (v: Uint8Array) => void } }).crypto;
  if (cryptoObj?.getRandomValues) cryptoObj.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  const generated = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  await AsyncStorage.setItem(ZSPACE_DEVICE_ID_KEY, generated);
  return generated;
};

const readZspaceMeta = async (origin: string): Promise<{ nasId?: string; deviceId?: string } | null> => {
  try {
    const raw = await AsyncStorage.getItem(`${ZSPACE_META_PREFIX}${origin}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const resolveZspaceNasId = async (origin: string): Promise<string | undefined> => {
  const meta = await readZspaceMeta(origin);
  if (meta?.nasId) return meta.nasId;
  return (await AsyncStorage.getItem(ZSPACE_LAST_NAS_KEY)) || undefined;
};

interface AuthContextType {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  login: (user: Partial<User>) => Promise<void>;
  sendZspaceVerifyCode: () => Promise<void>;
  verifyZspaceAndLogin: (smsCode: string) => Promise<void>;
  register: (user: Partial<User>) => Promise<void>;
  logout: () => Promise<void>;
  device: any | null;
  sourceType: string;
  setSourceType: (type: string) => void;
  switchServer: (url: string, type?: string, skipToken?: boolean) => Promise<void>;
  plusToken: string | null;
  setPlusToken: (token: string | null) => Promise<void>;
  updateUser: (user: User) => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  token: null,
  isLoading: true,
  login: async () => {},
  sendZspaceVerifyCode: async () => {},
  verifyZspaceAndLogin: async () => {},
  register: async () => {},
  logout: async () => {},
  device: null,
  sourceType: "AudioDock",
  setSourceType: () => {},
  switchServer: async () => {},
  plusToken: null,
  setPlusToken: async () => {},
  updateUser: async () => {},
});

export const useAuth = () => useContext(AuthContext);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [device, setDevice] = useState<any | null>(null);
  const [sourceType, setSourceTypeDirectly] = useState<string>("AudioDock");
  const [plusToken, setPlusTokenState] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // 新设备短信验证期间必须复用同一个 adapter/client（内存里保存了待验证密码上下文）
  const zspaceLoginAdapterRef = useRef<ZspaceMusicAdapter | null>(null);

  const setSourceType = (type: string) => {
    setSourceTypeDirectly(type);
  };

  const normalizeUserPayload = (payload: any): User | null => {
    if (!payload) return null;
    if (payload.user?.id) return payload.user as User;
    if (payload.id) return payload as User;
    return null;
  };

  const getUserId = (payload: any): string | undefined => {
    const user = normalizeUserPayload(payload);
    if (!user?.id) return undefined;
    const id = String(user.id).trim();
    return id && id !== "undefined" ? id : undefined;
  };

  const refreshCurrentUser = async (savedAddress: string, currentToken?: string | null) => {
    try {
      const res = await getCurrentUser();
      if (res.code !== 200 || !res.data) return;
      const normalizedUser = normalizeUserPayload(res.data);
      if (!normalizedUser) return;

      setUser(normalizedUser);
      await AsyncStorage.setItem(`user_${savedAddress}`, JSON.stringify(normalizedUser));
      setServiceConfig({
        token: currentToken || undefined,
        userId: getUserId(normalizedUser),
        baseUrl: savedAddress,
        clientName: "SoundX Mobile",
      });
    } catch (error) {
      console.warn("Failed to refresh current user:", error);
    }
  };

  const persistZspaceLogin = async (
    payload: any,
    adapter: ZspaceMusicAdapter,
    address: string,
  ) => {
    const session = adapter.auth.getSession();
    const newToken = session.token || payload?.token;
    const normalizedUser = normalizeUserPayload(payload);
    if (!newToken || !normalizedUser) {
      throw new Error("极空间登录响应缺少用户或 token 信息");
    }
    const nasId = session.nasId || payload?.nasId || "";
    const deviceId = session.deviceId || (await getZspaceStableDeviceId());
    const deviceData = payload?.device || { id: deviceId, name: Device.modelName || "Mobile Device" };

    setToken(newToken);
    setUser(normalizedUser);
    setDevice(deviceData);
    setServiceConfig({
      token: newToken,
      userId: getUserId(normalizedUser),
      baseUrl: address,
      clientName: "SoundX Mobile",
      deviceId,
    });

    await AsyncStorage.setItem(`token_${address}`, newToken);
    await AsyncStorage.setItem(`user_${address}`, JSON.stringify(normalizedUser));
    await AsyncStorage.setItem(`device_${address}`, JSON.stringify(deviceData));
    await AsyncStorage.setItem(ZSPACE_DEVICE_ID_KEY, deviceId);
    await AsyncStorage.setItem(`${ZSPACE_META_PREFIX}${address}`, JSON.stringify({ nasId, deviceId }));
    if (nasId) await AsyncStorage.setItem(ZSPACE_LAST_NAS_KEY, nasId);
  };

  const sendZspaceVerifyCode = async () => {
    const adapter = zspaceLoginAdapterRef.current;
    if (!adapter) throw new Error("请先提交账号密码触发新设备验证");
    await adapter.auth.sendVerifyCode();
  };

  const verifyZspaceAndLogin = async (smsCode: string) => {
    const adapter = zspaceLoginAdapterRef.current;
    if (!adapter) throw new Error("请先提交账号密码触发新设备验证");
    const res = await adapter.auth.verifyAndLogin(smsCode);
    if (res.code !== 200 || !res.data) {
      throw new Error(res.message || "验证码校验失败");
    }
    const address = getBaseURL();
    await persistZspaceLogin(res.data, adapter, address);
    await syncPlatformConfig();
  };

  const autoSwitchServer = async () => {
    try {
      const savedAddress = getBaseURL();
      const savedType = await AsyncStorage.getItem("selectedSourceType") || "AudioDock";
      const configKey = `sourceConfig_${savedType}`;
      const configStr = await AsyncStorage.getItem(configKey);
      if (!configStr) return;

      const parsed = JSON.parse(configStr);
      const configList = Array.isArray(parsed) ? parsed : [parsed];
      const matchedConfig = configList.find(
        (c: any) => c.internal === savedAddress || c.external === savedAddress
      ) || configList[0];

      if (!matchedConfig || (!matchedConfig.internal && !matchedConfig.external)) return;

      const bestAddress = await selectBestServer(
        matchedConfig.internal || "",
        matchedConfig.external || "",
        savedType
      );
      if (!bestAddress || bestAddress === savedAddress) return;

      console.log(`[AutoSwitch] Switching from ${savedAddress} to ${bestAddress}`);

      const oldToken = await AsyncStorage.getItem(`token_${savedAddress}`);
      const oldUser = await AsyncStorage.getItem(`user_${savedAddress}`);
      const oldDevice = await AsyncStorage.getItem(`device_${savedAddress}`);
      const oldCreds = await AsyncStorage.getItem(`creds_${savedType}_${savedAddress}`);

      const newToken = await AsyncStorage.getItem(`token_${bestAddress}`);
      if (!newToken && oldToken) {
        await AsyncStorage.setItem(`token_${bestAddress}`, oldToken);
        if (oldUser) await AsyncStorage.setItem(`user_${bestAddress}`, oldUser);
        if (oldDevice) await AsyncStorage.setItem(`device_${bestAddress}`, oldDevice);
        if (oldCreds) await AsyncStorage.setItem(`creds_${savedType}_${bestAddress}`, oldCreds);
      }

      setBaseURL(bestAddress);
      await AsyncStorage.setItem("serverAddress", bestAddress);
      await AsyncStorage.setItem(`serverAddress_${savedType}`, bestAddress);
      // 切了服务器就重新判定内网/外网，否则封面会继续用旧网络环境下的 URL
      await refreshNetworkMode();

      // ZspaceClient 的 origin 取自创建时的 config.baseUrl，切内外网后需重建并带上 token
      if (SOURCEMAP[savedType as keyof typeof SOURCEMAP] === "zspace") {
        const nextToken = await AsyncStorage.getItem(`token_${bestAddress}`);
        const nextCredsRaw = await AsyncStorage.getItem(`creds_${savedType}_${bestAddress}`);
        const nextCreds = nextCredsRaw ? JSON.parse(nextCredsRaw) : {};
        activateZspaceAdapter({
          baseUrl: bestAddress,
          username: nextCreds.username,
          password: nextCreds.password,
          token: nextToken || undefined,
          nasId: (await resolveZspaceNasId(bestAddress)),
          deviceId: await getZspaceStableDeviceId(),
        });
        setServiceConfig({
          token: nextToken || undefined,
          baseUrl: bestAddress,
          clientName: "SoundX Mobile",
        });
      }
    } catch (e) {
      console.warn("[AutoSwitch] Failed:", e);
    }
  };

  useEffect(() => {
    loadAuthData();
  }, []);

  // 监听 App 从后台切回前台，自动切换内网/外网
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextAppState) => {
      if (nextAppState === "active") {
        console.log("[AutoSwitch] App became active, checking network...");
        autoSwitchServer();
      }
    });
    return () => subscription.remove();
  }, []);

  // 监听 WiFi/流量 切换，自动切换内网/外网
  useEffect(() => {
    const networkSubscription = addNetworkStateListener((state) => {
      console.log("[AutoSwitch] Network changed:", state.type, state.isConnected);
      autoSwitchServer();
    });
    return () => networkSubscription.remove();
  }, []);

  useEffect(() => {
    setPlusUnauthorizedHandler(() => {
      void setPlusToken(null);
    });

    return () => {
      setPlusUnauthorizedHandler(null);
    };
  }, []);

  const loadAuthData = async () => {
    try {
      await initBaseURL(); // Initialize base URL first
      let savedAddress = getBaseURL();
      const savedType = (await AsyncStorage.getItem("selectedSourceType")) || "AudioDock";
      setSourceTypeDirectly(savedType);
      setCurrentSourceType(savedType);

      // --- Auto Switch Data Source (Internal/External) on Startup ---
      await autoSwitchServer();
      savedAddress = getBaseURL();
      // --------------------------------------------------------------

      // 启动即判定一次内网/外网（autoSwitchServer 可能没发生切换，但地址已由 initBaseURL 确定）
      await refreshNetworkMode();

      const savedToken = await AsyncStorage.getItem(`token_${savedAddress}`);
      const savedUser = await AsyncStorage.getItem(`user_${savedAddress}`);
      const parsedSavedUser = savedUser ? normalizeUserPayload(JSON.parse(savedUser)) : null;

      if (savedToken) {
        setToken(savedToken);
      }
      if (parsedSavedUser) {
        setUser(parsedSavedUser);
      }
      const savedDevice = await AsyncStorage.getItem(`device_${savedAddress}`);
      if (savedDevice) {
        setDevice(JSON.parse(savedDevice));
      }
      const savedPlusToken = await AsyncStorage.getItem("plus_token");
      if (savedPlusToken) {
        setPlusTokenState(savedPlusToken);
        setPlusServiceToken(savedPlusToken);
      }

      // Configure adapter on load
      const mappedType = SOURCEMAP[savedType as keyof typeof SOURCEMAP] || "audiodock";
      const credsKey = `creds_${savedType}_${savedAddress}`;
      const savedCreds = await AsyncStorage.getItem(credsKey);
      let username = undefined;
      let password = undefined;
      if (savedCreds) {
        const creds = JSON.parse(savedCreds);
        username = creds.username;
        password = creds.password;
      }
      setServiceConfig({
        username,
        password,
        token: savedToken || undefined,
        userId: parsedSavedUser?.id ? String(parsedSavedUser.id) : undefined,
        clientName: "SoundX Mobile",
        baseUrl: savedAddress,
      });

      if (mappedType === "subsonic") {
        activateSubsonicAdapter();
      } else if (mappedType === "audiobookshelf") {
        activateAudiobookshelfAdapter({ baseUrl: savedAddress, token: savedToken || undefined });
      } else if (mappedType === "emby") {
        activateEmbyAdapter();
      } else if (mappedType === "fnos") {
        // 飞牛：地址 + 账号 + 会话 token（登录返回的 userToken）
        activateFnosAdapter({
          baseUrl: savedAddress,
          username,
          password,
          token: savedToken || undefined,
        });
      } else if (mappedType === "ugreen") {
        activateUgreenAdapter({
          baseUrl: savedAddress,
          username,
          password,
          token: savedToken || undefined,
        });
      } else if (mappedType === "zspace") {
        activateZspaceAdapter({
          baseUrl: savedAddress,
          username,
          password,
          token: savedToken || undefined,
          nasId: await resolveZspaceNasId(savedAddress),
          deviceId: await getZspaceStableDeviceId(),
        });
      } else {
        activateNativeAdapter();
      }

      // 第三方音乐源下，设备列表/播放流转走 AudioDock 平台服务（最近一次 AudioDock 源登录态）
      await syncPlatformConfig();

      if (savedToken) {
        await refreshCurrentUser(savedAddress, savedToken);
      }
    } catch (error) {
      console.error("Failed to load auth data:", error);
    } finally {
      setIsLoading(false);
    }
  };

  const login = async (credentials: Partial<User>) => {
    // 极空间：绝不传 AudioDock 的 deviceId（格式非 32hex 会被极空间拒绝），走独立 RSA 登录链路
    const currentMapped = SOURCEMAP[getCurrentSourceType() as keyof typeof SOURCEMAP] || "audiodock";
    if (currentMapped === "zspace") {
      const savedAddress = getBaseURL();
      const stableDeviceId = await getZspaceStableDeviceId();
      const adapter = activateZspaceAdapter({
        baseUrl: savedAddress,
        username: credentials.username,
        password: credentials.password,
        nasId: await resolveZspaceNasId(savedAddress),
        deviceId: stableDeviceId,
      });
      zspaceLoginAdapterRef.current = adapter;
      const res = await adapter.auth.login({
        username: credentials.username || "",
        password: credentials.password || "",
      });
      if (res.code !== 200 || !res.data) {
        throw new Error(res.message || "极空间登录失败");
      }
      await persistZspaceLogin(res.data, adapter, savedAddress);
      await syncPlatformConfig();
      return;
    }

    try {
      const deviceName = Device.modelName || 'Mobile Device';
      const deviceId = await getOrCreateDeviceId();
      const platform = getDevicePlatform();
      console.log("credentials", credentials);
      console.log("deviceName", deviceName);
      const res = await loginApi({ ...credentials, deviceName, deviceId, platform });
      if (res.code === 200 && res.data) {
        const { token: newToken, device } = res.data;
        const normalizedUser = normalizeUserPayload(res.data);
        if (!normalizedUser) {
          throw new Error("Invalid user payload from server");
        }
        const savedAddress = getBaseURL();
        
        setToken(newToken);
        setUser(normalizedUser);
        setServiceConfig({
          token: newToken,
          userId: getUserId(normalizedUser),
          baseUrl: savedAddress,
          clientName: "SoundX Mobile",
        });
        await AsyncStorage.setItem(`token_${savedAddress}`, newToken);
        await AsyncStorage.setItem(`user_${savedAddress}`, JSON.stringify(normalizedUser));
        if (device) {
          setDevice(device);
          await AsyncStorage.setItem(`device_${savedAddress}`, JSON.stringify(device));
        }
      } else {
        throw new Error(res.message || "Login failed");
      }
    } catch (error) {
      throw error;
    }
  };

  const register = async (credentials: Partial<User>) => {
    try {
      const deviceName = Device.modelName || 'Mobile Device';
      const deviceId = await getOrCreateDeviceId();
      const platform = getDevicePlatform();
      const res = await registerApi({ ...credentials, deviceName, deviceId, platform });
      if (res.code === 200 && res.data) {
        const { token: newToken, device } = res.data;
        const normalizedUser = normalizeUserPayload(res.data);
        if (!normalizedUser) {
          throw new Error("Invalid user payload from server");
        }
        const savedAddress = getBaseURL();

        setToken(newToken);
        setUser(normalizedUser);
        setServiceConfig({
          token: newToken,
          userId: getUserId(normalizedUser),
          baseUrl: savedAddress,
          clientName: "SoundX Mobile",
        });
        await AsyncStorage.setItem(`token_${savedAddress}`, newToken);
        await AsyncStorage.setItem(`user_${savedAddress}`, JSON.stringify(normalizedUser));
        if (device) {
          setDevice(device);
          await AsyncStorage.setItem(`device_${savedAddress}`, JSON.stringify(device));
        }
      } else {
        throw new Error(res.message || "Registration failed");
      }
    } catch (error) {
      throw error;
    }
  };

  const logout = async () => {
    try {
      const savedAddress = getBaseURL();
      setToken(null);
      setUser(null);
      setDevice(null);
      await AsyncStorage.removeItem(`token_${savedAddress}`);
      await AsyncStorage.removeItem(`user_${savedAddress}`);
      await AsyncStorage.removeItem(`device_${savedAddress}`);
    } catch (error) {
      console.error("Failed to logout:", error);
    }
  };

  const switchServer = async (url: string, type?: string, skipToken: boolean = false) => {
    try {
      setIsLoading(true);
      const targetType = type || sourceType;
      const mappedType = SOURCEMAP[targetType as keyof typeof SOURCEMAP] || "audiodock";

      // IMPORTANT: Update baseURL first so subsequent calls use the correct endpoint
      setBaseURL(url);
      await AsyncStorage.setItem("serverAddress", url);
      await AsyncStorage.setItem(`serverAddress_${targetType}`, url);
      await AsyncStorage.setItem("selectedSourceType", targetType);
      setSourceTypeDirectly(targetType);
      setCurrentSourceType(targetType);
      // 手动切换服务器也要重新判定内网/外网
      await refreshNetworkMode();

      // Configure adapter for the new server
      const credsKey = `creds_${targetType}_${url}`;
      const savedCreds = await AsyncStorage.getItem(credsKey);
      let username = undefined;
      let password = undefined;
      if (savedCreds) {
        const creds = JSON.parse(savedCreds);
        username = creds.username;
        password = creds.password;
      }

      // Ensure baseUrl is passed to ServiceConfig for Subsonic etc.
      // token 显式置空：换源时上一源的 token 不能带过去
      // （飞牛只认自己的 userToken，带错会直接 401）。
      setServiceConfig({
        username,
        password,
        token: undefined,
        clientName: "SoundX Mobile",
        baseUrl: url,
      });
      if (mappedType === "subsonic") {
        activateSubsonicAdapter();
      } else if (mappedType === "audiobookshelf") {
        activateAudiobookshelfAdapter({ baseUrl: url });
      } else if (mappedType === "emby") {
        activateEmbyAdapter();
      } else if (mappedType === "fnos") {
        activateFnosAdapter({ baseUrl: url, username, password });
      } else if (mappedType === "ugreen") {
        activateUgreenAdapter({ baseUrl: url, username, password });
      } else if (mappedType === "zspace") {
        const existingToken = skipToken ? undefined : (await AsyncStorage.getItem(`token_${url}`)) || undefined;
        activateZspaceAdapter({
          baseUrl: url,
          username,
          password,
          token: existingToken,
          nasId: await resolveZspaceNasId(url),
          deviceId: await getZspaceStableDeviceId(),
        });
      } else {
        activateNativeAdapter();
      }

      // 第三方音乐源下，设备列表/播放流转走 AudioDock 平台服务（最近一次 AudioDock 源登录态）
      await syncPlatformConfig();

      if (skipToken) {
        setToken(null);
        setUser(null);
        setDevice(null);
        return;
      }

      const savedToken = await AsyncStorage.getItem(`token_${url}`);
      const savedUser = await AsyncStorage.getItem(`user_${url}`);
      const savedDevice = await AsyncStorage.getItem(`device_${url}`);
      const parsedSavedUser = savedUser ? normalizeUserPayload(JSON.parse(savedUser)) : null;

      setToken(savedToken || null);
      setUser(parsedSavedUser);
      setDevice(savedDevice ? JSON.parse(savedDevice) : null);
      setServiceConfig({
        token: savedToken || undefined,
        userId: parsedSavedUser?.id ? String(parsedSavedUser.id) : undefined,
        baseUrl: url,
        clientName: "SoundX Mobile",
      });
      if (savedToken) {
        await refreshCurrentUser(url, savedToken);
      }
    } catch (error) {
      console.error("Failed to switch server:", error);
    } finally {
      setIsLoading(false);
    }
  };

  const setPlusToken = async (pToken: string | null) => {
    setPlusTokenState(pToken);
    if (pToken) {
      setPlusServiceToken(pToken);
      await AsyncStorage.setItem("plus_token", pToken);
    } else {
      removePlusServiceToken();
      await AsyncStorage.removeItem("plus_token");
      await AsyncStorage.removeItem("plus_vip_status");
      await AsyncStorage.removeItem("plus_vip_data");
      await AsyncStorage.removeItem("plus_vip_updated_at");
      await AsyncStorage.removeItem("plus_user_id");
    }
  };

  const updateUser = async (newUser: User) => {
    setUser(newUser);
    const savedAddress = getBaseURL();
    await AsyncStorage.setItem(`user_${savedAddress}`, JSON.stringify(newUser));
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isLoading,
        login,
        sendZspaceVerifyCode,
        verifyZspaceAndLogin,
        register,
        logout,
        device,
        sourceType,
        setSourceType,
        switchServer,
        plusToken,
        setPlusToken,
        updateUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
