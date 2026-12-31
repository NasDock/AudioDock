import {
  CloseOutlined,
  HddOutlined,
  LeftOutlined,
  LockOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import {
  useAudiobookshelfAdapter as activateAudiobookshelfAdapter,
  useEmbyAdapter as activateEmbyAdapter,
  useFnosAdapter as activateFnosAdapter,
  useNativeAdapter as activateNativeAdapter,
  useSubsonicAdapter as activateSubsonicAdapter,
  useUgreenAdapter as activateUgreenAdapter,
  useZspaceAdapter as activateZspaceAdapter,
  ZspaceApiError,
  type ZspaceMusicAdapter,
  check,
  consumeScanLoginSession,
  createScanLoginSession,
  getScanLoginSession,
  login,
  normalizeMusicSourceAddress,
  register,
  reportScanLoginResult,
  reportScanLoginResultViaSocket,
  type ScanLoginSession,
  type ScanLoginSessionStatus,
  setServiceConfig,
  subscribeScanLoginSession,
} from "@soundx/services";
import {
  AutoComplete,
  Button,
  Checkbox,
  Flex,
  Form,
  Input,
  message,
  Modal,
  QRCode,
  Typography,
} from "antd";
import React, { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import emby from "../../assets/emby.png";
import logo from "../../assets/logo.png";
import subsonic from "../../assets/subsonic.png";
import { AUDIOBOOKSHELF_LOGO, FNOS_LOGO, SOURCE_LABELS, SOURCEMAP, SOURCETIPSMAP, UGREEN_LOGO, ZSPACE_LOGO } from "../../constants/sources";
import { loadZspaceMeta, saveZspaceMeta } from "../../services/zspaceTransport";
import { useTheme } from "../../context/ThemeContext";
import { useAuthStore } from "../../store/auth";
import { trackEvent } from "../../services/tracking";
import { isWeb, tauriGetDeviceName, getDevicePlatform, computeStableDeviceId } from "../../utils/platform";
import { applyDesktopScanLoginResult } from "../../utils/scanLogin";
import { enforceSourcePlayMode } from "../../utils/playMode";
import styles from "./index.module.less";

const { Title, Text } = Typography;
type ServerHistoryItem = { value: string };
type SavedSourceConfig = {
  id: string;
  internal: string;
  external: string;
  name: string;
};
type LoginFormValues = {
  internalAddress?: string;
  externalAddress?: string;
  username?: string;
  password?: string;
  confirmPassword?: string;
};

const Login: React.FC = () => {
  const { t } = useTranslation();
  const { mode } = useTheme();
  const navigate = useNavigate();
  const [messageApi, contextHolder] = message.useMessage();
  const location = useLocation();
  const { login: setLogin, user, device } = useAuthStore();

  const [isLogin, setIsLogin] = useState(true);
  const [loading, setLoading] = useState(false);
  const [scanSession, setScanSession] = useState<ScanLoginSession | null>(null);
  const [scanStatus, setScanStatus] = useState<ScanLoginSessionStatus | null>(null);
  const [loginForm] = Form.useForm();

  const queryParams = new URLSearchParams(location.search);
  const paramSourceType = queryParams.get("type");
  const stateSourceType = location.state?.type;

  const [sourceType] = useState<string>(
    paramSourceType ||
      stateSourceType ||
      localStorage.getItem("selectedSourceType") ||
      "AudioDock",
  );

  const [serverHistory, setServerHistory] = useState<ServerHistoryItem[]>([]);
  const [rememberMe, setRememberMe] = useState(false);

  // 飞牛音乐：没有扫码登录、也不能自助注册（账号在 fnOS 里建）
  const mappedSourceType = SOURCEMAP[sourceType as keyof typeof SOURCEMAP] || "audiodock";
  const isFnos = mappedSourceType === "fnos";
  // 绿联音乐：同样没有扫码登录、账号在 UGOS 系统里创建
  const isUgreen = mappedSourceType === "ugreen";
  const isZspace = mappedSourceType === "zspace";
  const isAudiobookshelf = mappedSourceType === "audiobookshelf";
  const supportsScanLogin = mappedSourceType === "audiodock";

  const [zspaceAdapter, setZspaceAdapter] = useState<ZspaceMusicAdapter | null>(null);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [smsCode, setSmsCode] = useState("");
  const [sendingCode, setSendingCode] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [pendingZspaceAddress, setPendingZspaceAddress] = useState("");

  const isZspaceDeviceVerify = (error: unknown) =>
    (error instanceof ZspaceApiError &&
      (error.kind === "device-verify" || String(error.code) === "N001414")) ||
    String((error as { code?: unknown } | null)?.code ?? "") === "N001414";

  const normalizeLoginUser = (payload: Record<string, unknown> | null | undefined) => {
    if (payload?.user && typeof payload.user === "object" && "id" in payload.user) {
      return payload.user;
    }
    const rest = { ...(payload || {}) };
    delete rest.token;
    delete rest.device;
    return rest;
  };

  // Server response shape: { code, message, data }. Treat any non-200 code as failure
  // so the outer catch handler can surface the message to the user via messageApi.error.
  // Declared as a function (not a const arrow) so the `asserts` signature is recognized
  // at call sites - arrow consts with asserts trip TS2775 in .tsx builds.
  function ensureSuccess<T extends { code?: number; message?: string }>(
    res: T,
  ): asserts res is T & { code: 200; message: string } {
    if (res?.code !== 200) {
      throw new Error(res?.message || t("common.operationFailed"));
    }
  }

  const getSourceHistoryKey = (type: string) => `serverHistory_${type}`;
  const getSourceAddressKey = (type: string) => `serverAddress_${type}`;

  const getLogo = (key: string) => {
    switch (key) {
      case "Emby":
        return emby;
      case "Subsonic":
        return subsonic;
      case "Feiniu":
        return FNOS_LOGO;
      case "UGreen":
        return UGREEN_LOGO;
      case "ZSpace":
        return ZSPACE_LOGO;
      case "Audiobookshelf":
        return AUDIOBOOKSHELF_LOGO;
      default:
        return logo;
    }
  };

  const refreshScanStatus = async (session: ScanLoginSession) => {
    const res = await getScanLoginSession(session.sessionId, session.secret);
    setScanStatus(res.data);
    return res.data;
  };

  const createTargetSession = async () => {
    try {
      trackEvent({
        feature: "scan_login",
        eventName: "scan_login_qr_refresh",
        userId: user?.id ? String(user.id) : undefined,
        deviceId: device?.id ? String(device.id) : undefined,
      });
      const res = await createScanLoginSession({
        role: "target",
        deviceKind: "desktop",
      });
      setScanSession(res.data);
      setScanStatus({
        sessionId: res.data.sessionId,
        role: res.data.role,
        deviceKind: res.data.deviceKind,
        expiresAt: res.data.expiresAt,
        status: "waiting_scan",
        sourceBundles: [],
        hasNativeAuth: false,
        hasPlusAuth: false,
      });
    } catch (error) {
      console.error(error);
      messageApi.error(t("login.scanSessionCreateFailed"));
    }
  };

  useEffect(() => {
    if (!supportsScanLogin) return;
    createTargetSession();
  }, []);

  useEffect(() => {
    if (!scanSession) return;

    refreshScanStatus(scanSession).catch((error) => console.error(error));
    const unsubscribe = subscribeScanLoginSession(
      scanSession.sessionId,
      scanSession.secret,
      (status) => setScanStatus(status),
    );

    return () => {
      unsubscribe();
    };
  }, [scanSession]);

  // 二维码会话 TTL 只有 5 分钟，到期前自动刷新，避免扫到已过期二维码
  useEffect(() => {
    if (!scanSession) return;
    const ms = scanSession.expiresAt - Date.now() - 10000;
    const timer = setTimeout(() => {
      createTargetSession();
    }, Math.max(ms, 5000));
    return () => clearTimeout(timer);
  }, [scanSession]);

  useEffect(() => {
    if (!scanSession || scanStatus?.status !== "confirmed") return;

    const consumeConfirmedScan = async () => {
      try {
        const res = await consumeScanLoginSession(scanSession.sessionId, {
          secret: scanSession.secret,
        });

        try {
          await applyDesktopScanLoginResult(res.data);
        } catch (applyErr: any) {
          await reportScanLoginResult(scanSession.sessionId, {
            secret: scanSession.secret,
            success: false,
            error: applyErr.message,
          }).catch((reportErr) => console.error("Failed to report scan login result", reportErr));
          reportScanLoginResultViaSocket(scanSession.sessionId, scanSession.secret, false, applyErr.message);
          throw applyErr;
        }

        await reportScanLoginResult(scanSession.sessionId, {
          secret: scanSession.secret,
          success: true,
        }).catch((reportErr) => console.error("Failed to report scan login result", reportErr));
        reportScanLoginResultViaSocket(scanSession.sessionId, scanSession.secret, true);
        trackEvent({
          feature: "scan_login",
          eventName: "scan_login_result_success",
          userId: user?.id ? String(user.id) : undefined,
          deviceId: device?.id ? String(device.id) : undefined,
        });
        messageApi.success(t("login.scanLoginSuccess"));
        navigate("/");
      } catch (error) {
        console.error(error);
        trackEvent({
          feature: "scan_login",
          eventName: "scan_login_result_failed",
          userId: user?.id ? String(user.id) : undefined,
          deviceId: device?.id ? String(device.id) : undefined,
          metadata: {
            message: error instanceof Error ? error.message : "unknown_error",
          },
        });
        messageApi.error(error instanceof Error ? error.message : t("login.scanLoginFailed"));
        createTargetSession();
      }
    };

    consumeConfirmedScan();
  }, [scanSession?.sessionId, scanStatus?.status]);

  useEffect(() => {
    if (!sourceType) {
      navigate("/source-manage");
      return;
    }

    const historyKey = getSourceHistoryKey(sourceType);
    const history = localStorage.getItem(historyKey);
    setServerHistory(history ? JSON.parse(history) : []);

    const savedActiveAddress = localStorage.getItem(getSourceAddressKey(sourceType));
    const configKey = `sourceConfig_${sourceType}`;
    const savedConfigStr = localStorage.getItem(configKey);
    let configs: SavedSourceConfig[] = [];
    try {
      if (savedConfigStr) configs = JSON.parse(savedConfigStr);
      if (!Array.isArray(configs)) configs = [];
    } catch {
      configs = [];
    }

    let matchedConfig = null;
    if (savedActiveAddress) {
      matchedConfig = configs.find(
        (c) =>
          c.internal === savedActiveAddress ||
          c.external === savedActiveAddress,
      );
    }

    if (matchedConfig) {
      loginForm.setFieldsValue({
        internalAddress: matchedConfig.internal || "",
        externalAddress: matchedConfig.external || "",
      });
      restoreCredentials(savedActiveAddress || "", sourceType);
    } else if (savedActiveAddress) {
      const isLocal =
        savedActiveAddress.includes("192.") ||
        savedActiveAddress.includes("127.") ||
        savedActiveAddress.includes("localhost") ||
        savedActiveAddress.includes(".local");
      if (isLocal) loginForm.setFieldsValue({ internalAddress: savedActiveAddress });
      else loginForm.setFieldsValue({ externalAddress: savedActiveAddress });

      restoreCredentials(savedActiveAddress, sourceType);
    }
  }, [sourceType, loginForm, navigate]);

  const handleRemoveHistory = (e: React.MouseEvent, value: string) => {
    e.stopPropagation();
    const historyKey = getSourceHistoryKey(sourceType);
    const history = localStorage.getItem(historyKey);
    if (history) {
      const list = (JSON.parse(history) as ServerHistoryItem[]).filter((item) => item.value !== value);
      localStorage.setItem(historyKey, JSON.stringify(list));
      setServerHistory(list);
    }
  };

  const restoreCredentials = (address: string, type: string) => {
    if (!address) return;
    const credsKey = `creds_${type}_${address}`;
    const savedCreds = localStorage.getItem(credsKey);
    if (savedCreds) {
      const { username, password } = JSON.parse(savedCreds);
      loginForm.setFieldsValue({ username, password });
      setRememberMe(true);
    } else {
      loginForm.setFieldsValue({ username: "", password: "" });
      setRememberMe(false);
    }
  };

  const saveConfig = (internal: string, external: string, type: string) => {
    const configKey = `sourceConfig_${type}`;
    const existingStr = localStorage.getItem(configKey);
    let existingConfigs: SavedSourceConfig[] = [];
    try {
      if (existingStr) {
        const parsed = JSON.parse(existingStr);
        if (Array.isArray(parsed)) existingConfigs = parsed;
      }
    } catch {
      existingConfigs = [];
    }

    const existingIndex = existingConfigs.findIndex(
      (c) =>
        (internal && c.internal === internal) ||
        (external && c.external === external),
    );

    if (existingIndex !== -1) {
      existingConfigs[existingIndex] = {
        ...existingConfigs[existingIndex],
        internal: internal || existingConfigs[existingIndex].internal,
        external: external || existingConfigs[existingIndex].external,
      };
    } else {
      existingConfigs.push({
        id: Date.now().toString(),
        internal: internal || "",
        external: external || "",
        name: t("login.server", { index: existingConfigs.length + 1 }),
      });
    }
    localStorage.setItem(configKey, JSON.stringify(existingConfigs));

    const historyKey = getSourceHistoryKey(type);
    const history = localStorage.getItem(historyKey);
    const list = history ? JSON.parse(history) : [];

    [internal, external].forEach((addr) => {
      if (addr && !list.find((i: ServerHistoryItem) => i.value === addr)) {
        list.push({ value: addr });
      }
    });
    localStorage.setItem(historyKey, JSON.stringify(list));
    setServerHistory(list);
  };

  const configureAdapter = (
    type: string,
    address: string,
    username?: string,
    password?: string,
  ) => {
    const mappedType = SOURCEMAP[type as keyof typeof SOURCEMAP] || "audiodock";
    localStorage.setItem("serverAddress", address);
    setServiceConfig({
      username,
      password,
      // 登录页切换数据源时清掉上一个源残留的 token，避免被新适配器当作本会话 token
      token: undefined,
      clientName: "SoundX Desktop",
      baseUrl: address,
    });
    if (mappedType === "subsonic") activateSubsonicAdapter();
    else if (mappedType === "audiobookshelf") activateAudiobookshelfAdapter();
    else if (mappedType === "emby") activateEmbyAdapter();
    else if (mappedType === "fnos") activateFnosAdapter({ baseUrl: address, username, password });
    else if (mappedType === "ugreen") activateUgreenAdapter({ baseUrl: address, username, password });
    else if (mappedType === "zspace") {
      const meta = loadZspaceMeta(address);
      activateZspaceAdapter({ baseUrl: address, username, password, nasId: meta.nasId, deviceId: meta.deviceId });
    } else activateNativeAdapter();
  };

  const checkConnectivity = async (
    internal: string,
    external: string,
    username?: string,
    password?: string,
  ) => {
    const type = sourceType;
    // 收集每个地址的真实失败原因，避免只抛一句笼统的「连接失败」查不动
    const failures: string[] = [];

    const tryAddress = async (addr: string) => {
      if (!addr) return false;
      if (!addr.startsWith("http") && !(isWeb() && addr.startsWith("/"))) {
        return false;
      }

      configureAdapter(type, addr, username, password);
      try {
        const response = await check();
        const code = (response as { code?: number } | null)?.code;
        // 401 也算可达：探测发生在登录前（或本地还残留着过期 token），
        // 服务能给出鉴权拒绝的响应就说明地址是通的
        if (code !== undefined && code !== 200 && code !== 401) {
          failures.push(
            `${addr}：${(response as { message?: string } | null)?.message || "连接失败"}`,
          );
          return false;
        }
        if (response) return true;
        if (SOURCEMAP[type as keyof typeof SOURCEMAP] === "subsonic") {
          return true;
        }
        failures.push(`${addr}：服务未响应`);
        return false;
      } catch (error) {
        failures.push(`${addr}：${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    };

    if (internal && (await tryAddress(internal))) {
      configureAdapter(type, internal, username, password);
      return internal;
    }
    if (external && (await tryAddress(external))) {
      configureAdapter(type, external, username, password);
      return external;
    }

    throw new Error(
      failures.length
        ? `${t("login.connectionFailed")}（${failures.join("；")}）`
        : t("login.connectionFailed"),
    );
  };

  const handleFinish = async (values: LoginFormValues) => {
    setLoading(true);
    trackEvent({
      feature: "scan_login",
      eventName: isLogin ? "source_login_submit" : "source_register_submit",
      userId: user?.id ? String(user.id) : undefined,
      deviceId: device?.id ? String(device.id) : undefined,
      metadata: {
        sourceType,
      },
    });
    const type = sourceType;
    const mappedType = SOURCEMAP[type as keyof typeof SOURCEMAP] || "audiodock";
    let internalAddress = values.internalAddress || "";
    let externalAddress = values.externalAddress || "";
    const username = values.username || "";
    const password = values.password || "";

    if (isWeb() && type === "AudioDock" && !internalAddress && !externalAddress) {
      internalAddress = "/api";
    }

    // 飞牛支持只填 FN Connect ID；绿联需填完整地址。先归一化成完整 URL，
    // 让「连通性探测」「存储」和「适配器实际请求」用同一个地址口径。
    internalAddress = normalizeMusicSourceAddress(mappedType, internalAddress);
    externalAddress = normalizeMusicSourceAddress(mappedType, externalAddress);

    if (!internalAddress && !externalAddress) {
      messageApi.error(t("login.enterAddress"));
      setLoading(false);
      return;
    }

    try {
      const activeAddress = await checkConnectivity(
        internalAddress,
        externalAddress,
        username,
        password,
      );

      localStorage.setItem(`serverAddress_${type}`, activeAddress);
      localStorage.setItem("selectedSourceType", type);
      // 飞牛只有音乐，残留的有声书模式会让列表变空
      enforceSourcePlayMode(type);
      saveConfig(internalAddress, externalAddress, type);

      const tokenKey = `token_${activeAddress}`;
      const userKey = `user_${activeAddress}`;
      const deviceKey = `device_${activeAddress}`;

      const saveCreds = (addr: string) => {
        if (rememberMe) {
          localStorage.setItem(
            `creds_${type}_${addr}`,
            JSON.stringify({ username, password }),
          );
        }
      };
      if (internalAddress) saveCreds(internalAddress);
      if (externalAddress) saveCreds(externalAddress);

      if (isLogin && isZspace) {
        const meta = loadZspaceMeta(activeAddress);
        const adapter = activateZspaceAdapter({
          baseUrl: activeAddress,
          username,
          password,
          nasId: meta.nasId,
          deviceId: meta.deviceId,
        });
        setZspaceAdapter(adapter);
        setPendingZspaceAddress(activeAddress);
        try {
          const res = await adapter.auth.login({ username, password });
          if (res.data) {
            completeZspaceLogin(activeAddress, res.data);
          }
        } catch (error) {
          if (isZspaceDeviceVerify(error)) {
            setSmsCode("");
            setVerifyOpen(true);
            messageApi.info("新设备登录需要短信验证码，请点击「发送验证码」");
          } else {
            throw error;
          }
        }
        return;
      }

      if (isLogin) {
        const deviceName = await tauriGetDeviceName();
        const res = await login({
          username,
          password,
          deviceName,
          deviceId: await computeStableDeviceId(),
          platform: getDevicePlatform(),
        });
        ensureSuccess(res);
        if (res.data) {
          const { token: newToken, device } = res.data;
          const userData = normalizeLoginUser(res.data);
          localStorage.setItem(tokenKey, newToken);
          localStorage.setItem(userKey, JSON.stringify(userData));
          if (device) localStorage.setItem(deviceKey, JSON.stringify(device));
          setLogin(newToken, userData as never, device);
          trackEvent({
            feature: "scan_login",
            eventName: "source_login_success",
            userId: userData?.id ? String(userData.id) : undefined,
            deviceId: device?.id ? String(device.id) : undefined,
            metadata: {
              sourceType,
            },
          });
          messageApi.success(t("login.loginSuccess"));
          navigate("/");
        }
      } else {
        const deviceName = await tauriGetDeviceName();
        const res = await register({
          username,
          password,
          deviceName,
          deviceId: await computeStableDeviceId(),
          platform: getDevicePlatform(),
        });
        ensureSuccess(res);
        if (res.data) {
          const { token: newToken, device } = res.data;
          const userData = normalizeLoginUser(res.data);
          localStorage.setItem(tokenKey, newToken);
          localStorage.setItem(userKey, JSON.stringify(userData));
          if (device) localStorage.setItem(deviceKey, JSON.stringify(device));
          setLogin(newToken, userData as never, device);
          trackEvent({
            feature: "scan_login",
            eventName: "source_register_success",
            userId: userData?.id ? String(userData.id) : undefined,
            deviceId: device?.id ? String(device.id) : undefined,
            metadata: {
              sourceType,
            },
          });
          messageApi.success(t("login.registerSuccess"));
          navigate("/");
        }
      }
    } catch (error) {
      console.error(error);
      trackEvent({
        feature: "scan_login",
        eventName: isLogin ? "source_login_failed" : "source_register_failed",
        userId: user?.id ? String(user.id) : undefined,
        deviceId: device?.id ? String(device.id) : undefined,
        metadata: {
          sourceType,
          message: error instanceof Error ? error.message : "unknown_error",
        },
      });
      const message =
        error instanceof Error ? error.message : t("login.operationFailed");
      // 浏览器里直连飞牛必被 CORS 拦，直接把原因写清楚，别让人以为是账号问题
      messageApi.error(
        isWeb() && type === "Feiniu"
          ? `${message}（浏览器环境无法直连飞牛，请用桌面客户端登录）`
          : message,
      );
    } finally {
      setLoading(false);
    }
  };

  const completeZspaceLogin = (address: string, payload: Record<string, unknown>) => {
    const newToken = String(payload.token || "");
    const nasId = payload.nasId ? String(payload.nasId) : undefined;
    const deviceId = payload.deviceId ? String(payload.deviceId) : undefined;
    saveZspaceMeta(address, { nasId, deviceId });
    const userData = normalizeLoginUser(payload);
    localStorage.setItem(`token_${address}`, newToken);
    localStorage.setItem(`user_${address}`, JSON.stringify(userData));
    if (payload.device) localStorage.setItem(`device_${address}`, JSON.stringify(payload.device));
    setLogin(newToken, userData as never, payload.device as never);
    setVerifyOpen(false);
    messageApi.success(t("login.loginSuccess"));
    navigate("/");
  };

  const handleSendZspaceCode = async () => {
    if (!zspaceAdapter) return;
    setSendingCode(true);
    try {
      await zspaceAdapter.auth.sendVerifyCode();
      messageApi.success("验证码已发送，请注意查收短信");
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : "验证码发送失败");
    } finally {
      setSendingCode(false);
    }
  };

  const handleVerifyZspaceCode = async () => {
    if (!zspaceAdapter || !smsCode.trim()) {
      messageApi.warning("请输入短信验证码");
      return;
    }
    setVerifying(true);
    try {
      const res = await zspaceAdapter.auth.verifyAndLogin(smsCode.trim());
      if (res.data) {
        completeZspaceLogin(pendingZspaceAddress || localStorage.getItem("serverAddress") || "", res.data);
      }
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : "验证失败，请重试");
    } finally {
      setVerifying(false);
    }
  };

  const qrValue = scanSession
    ? JSON.stringify({
        kind: "soundx-scan-login",
        version: 1,
        sessionId: scanSession.sessionId,
        secret: scanSession.secret,
        role: "target",
        deviceKind: "desktop",
      })
    : "";

  return (
    <div className={styles.container}>
      <Button
        icon={<LeftOutlined />}
        type="text"
        className={styles.backButton}
        onClick={() => navigate("/source-manage")}
      >
        {t("login.backToSelect")}
      </Button>
      {contextHolder}

      <div
        className={`${styles.card} ${supportsScanLogin ? "" : styles.cardSingle}`}
        style={
          mode === "dark"
            ? { background: "transparent", border: "none", boxShadow: "none" }
            : {}
        }
      >
        <div
          className={`${styles.contentGrid} ${
            supportsScanLogin ? "" : styles.contentGridSingle
          }`}
        >
          {supportsScanLogin && (
          <div className={styles.scanSection}>
            {scanStatus?.status === "waiting_confirm" ? (
              <div
                className={styles.confirmPanel}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  minHeight: 200,
                }}
              >
                <Title level={5} style={{ marginBottom: 16 }}>
                  {t("login.waitingConfirm")}
                </Title>
                <Text type="secondary" style={{ textAlign: "center" }}>
                  {t("login.scanInstructions")}
                </Text>
              </div>
            ) : (
              <div className={styles.qrPanel}>
                {qrValue ? (
                  <QRCode value={qrValue} size={240} errorLevel="L" bordered={false} />
                ) : null}
                <Button onClick={createTargetSession}>{t("login.refreshQR")}</Button>
              </div>
            )}
          </div>
          )}

          <div className={styles.formSection}>
          <div className={styles.header} style={{ marginBottom: isWeb() ? 20 : 0 }}>
            <img src={getLogo(sourceType)} alt={sourceType} className={styles.logo} />
            <Title style={{ margin: 0 }} level={4}>
              {SOURCE_LABELS[sourceType] || sourceType}{" "}
              {isLogin ? t("login.login") : t("login.register")}
            </Title>
            <Text type="secondary">
              {SOURCETIPSMAP[sourceType as keyof typeof SOURCETIPSMAP]}
            </Text>
          </div>

          <Form
            form={loginForm}
            layout="vertical"
            size="large"
            className={styles.form}
            onFinish={handleFinish}
          >
            <Form.Item label={t("login.internalAddress")} name="internalAddress">
              <AutoComplete
                options={serverHistory.map((item) => ({
                  value: item.value,
                  label: (
                    <Flex justify="space-between" align="center">
                      <Text>{item.value}</Text>
                      <Button
                        type="text"
                        size="small"
                        icon={<CloseOutlined style={{ fontSize: 10 }} />}
                        onClick={(e) => handleRemoveHistory(e, item.value)}
                      />
                    </Flex>
                  ),
                }))}
                onSelect={(val) => restoreCredentials(val, sourceType)}
              >
                <Input
                  prefix={<HddOutlined />}
                  placeholder={
                    isAudiobookshelf
                      ? "https://your-audiobookshelf.example.com"
                      : isFnos
                        ? "FN Connect ID（如 mmdctjj）"
                        : isUgreen
                          ? "uglink（如 xxx.cn22.ug.link）或 http://192.168.1.10:9999"
                          : isZspace
                            ? "zconnect.cn 或 http://192.168.1.10:5055"
                            : isWeb()
                            ? "/api"
                            : "http://192.168.x.x"
                  }
                  autoCapitalize="off"
                />
              </AutoComplete>
            </Form.Item>

            <Form.Item label={t("login.externalAddress")} name="externalAddress">
              <AutoComplete
                options={serverHistory.map((item) => ({
                  value: item.value,
                  label: (
                    <Flex justify="space-between" align="center">
                      <Text>{item.value}</Text>
                      <Button
                        type="text"
                        size="small"
                        icon={<CloseOutlined style={{ fontSize: 10 }} />}
                        onClick={(e) => handleRemoveHistory(e, item.value)}
                      />
                    </Flex>
                  ),
                }))}
                onSelect={(val) => restoreCredentials(val, sourceType)}
              >
                <Input
                  prefix={<HddOutlined />}
                  placeholder={
                    isFnos
                      ? "FN Connect ID（如 mmdctjj）"
                      : isUgreen
                        ? "uglink（如 xxx.cn22.ug.link）或 https://xxx.ug.link"
                        : isZspace
                          ? "zconnect.cn 或 https://xxx.zconnect.cn"
                          : "http://example.com..."
                  }
                  autoCapitalize="off"
                />
              </AutoComplete>
            </Form.Item>

            <Form.Item name="username" rules={[{ required: true }]}>
              <Input prefix={<UserOutlined />} placeholder={t("login.username")} />
            </Form.Item>
            <Form.Item name="password" rules={[{ required: true }]}>
              <Input.Password prefix={<LockOutlined />} placeholder={t("login.password")} />
            </Form.Item>

            {!isLogin && (
              <Form.Item
                name="confirmPassword"
                rules={[
                  { required: true, message: t("login.confirmPasswordRequired") },
                  ({ getFieldValue }) => ({
                    validator(_, value) {
                      if (!value || getFieldValue("password") === value) {
                        return Promise.resolve();
                      }
                      return Promise.reject(new Error(t("login.passwordMismatch")));
                    },
                  }),
                ]}
              >
                <Input.Password prefix={<LockOutlined />} placeholder={t("login.confirmPassword")} />
              </Form.Item>
            )}

            {isLogin ? (
              <>
                <Form.Item>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <Checkbox
                      checked={rememberMe}
                      onChange={(e) => setRememberMe(e.target.checked)}
                    >
                      {t("login.rememberMe")}
                    </Checkbox>
                    {sourceType === "AudioDock" && (
                      <Button
                        type="link"
                        size="small"
                        onClick={() => navigate("/forgot-password")}
                        style={{ padding: 0 }}
                      >
                        {t("login.forgotPassword")}
                      </Button>
                    )}
                  </div>
                </Form.Item>
                <Button htmlType="submit" block loading={loading}>
                  {t("login.login")}
                </Button>
              </>
            ) : (
              <Button htmlType="submit" type="primary" block loading={loading}>
                {t("login.register")}
              </Button>
            )}

            {!isFnos && !isUgreen && !isZspace && !isAudiobookshelf && (
              <Button
                type="link"
                block
                onClick={() => setIsLogin((prev) => !prev)}
                style={{ marginTop: 12 }}
              >
                {isLogin ? t("login.noAccount") : t("login.hasAccount")}
              </Button>
            )}
          </Form>
          </div>
        </div>
      </div>

      <Modal
        title="极空间新设备验证"
        open={verifyOpen}
        onOk={handleVerifyZspaceCode}
        onCancel={() => setVerifyOpen(false)}
        confirmLoading={verifying}
        okText="验证并登录"
        cancelText="取消"
      >
        <p style={{ color: "#888" }}>
          检测到当前设备尚未在极空间授权列表中，请输入手机收到的短信验证码完成验证。
        </p>
        <Flex gap={8}>
          <Input
            placeholder="请输入短信验证码"
            value={smsCode}
            onChange={(e) => setSmsCode(e.target.value)}
            onPressEnter={handleVerifyZspaceCode}
          />
          <Button onClick={handleSendZspaceCode} loading={sendingCode}>
            发送验证码
          </Button>
        </Flex>
      </Modal>
    </div>
  );
};

export default Login;
