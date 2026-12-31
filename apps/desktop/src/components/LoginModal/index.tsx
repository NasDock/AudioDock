import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  HddOutlined,
  LoadingOutlined,
  LockOutlined,
  UserOutlined,
} from "@ant-design/icons";
import {
  check,
  login,
  normalizeMusicSourceAddress,
  register,
  setServiceConfig,
  useAudiobookshelfAdapter,
  useEmbyAdapter,
  useFnosAdapter,
  useNativeAdapter,
  useSubsonicAdapter,
  useUgreenAdapter,
  useZspaceAdapter,
  ZspaceApiError,
  type ZspaceMusicAdapter,
} from "@soundx/services";
import {
  AutoComplete,
  Button,
  Checkbox,
  Flex,
  Form,
  Input,
  Modal,
  Segmented,
  theme,
  Typography,
} from "antd";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import emby from "../../assets/emby.png";
import logo from "../../assets/logo.png";
import { AUDIOBOOKSHELF_LOGO, FNOS_LOGO, SOURCE_LABELS, SOURCEMAP, SOURCETIPSMAP, UGREEN_LOGO, ZSPACE_LOGO } from "../../constants/sources";
import { loadZspaceMeta, saveZspaceMeta } from "../../services/zspaceTransport";
import subsonic from "../../assets/subsonic.png";
import { useMessage } from "../../context/MessageContext";
import { useAuthStore } from "../../store/auth";
import { enforceSourcePlayMode } from "../../utils/playMode";
import styles from "./index.module.less";

const { Title, Text } = Typography;

const LoginModal: React.FC = () => {
  const { t } = useTranslation();
  const message = useMessage();
  const { token, login: setLogin } = useAuthStore();
  const [isLogin, setIsLogin] = useState(true);
  const [loading, setLoading] = useState(false);
  const [sourceType, setSourceType] = useState<string>(
    () => localStorage.getItem("selectedSourceType") || "AudioDock",
  );
  const [serverHistory, setServerHistory] = useState<{ value: string }[]>([]);
  const [rememberMe, setRememberMe] = useState(false);
  const [loginForm] = Form.useForm();
  const { token: themeToken } = theme.useToken();

  const [serverStatus, setServerStatus] = useState<
    "success" | "error" | "validating" | null
  >(null);
  const isZspace = SOURCEMAP[sourceType as keyof typeof SOURCEMAP] === "zspace";
  const [zspaceAdapter, setZspaceAdapter] = useState<ZspaceMusicAdapter | null>(null);
  const [zspaceMetaCtx, setZspaceMetaCtx] = useState<{ address: string; type: string } | null>(null);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [smsCode, setSmsCode] = useState("");
  const [sendingCode, setSendingCode] = useState(false);
  const [verifying, setVerifying] = useState(false);

  const isZspaceDeviceVerify = (error: unknown) =>
    (error instanceof ZspaceApiError &&
      (error.kind === "device-verify" || String(error.code) === "N001414")) ||
    String((error as { code?: unknown } | null)?.code ?? "") === "N001414";

  const persistZspaceSession = (address: string, type: string, payload: Record<string, unknown>) => {
    const newToken = String(payload.token || "");
    const userData = normalizeLoginUser(payload);
    saveZspaceMeta(address, {
      nasId: payload.nasId ? String(payload.nasId) : undefined,
      deviceId: payload.deviceId ? String(payload.deviceId) : undefined,
    });
    localStorage.setItem(`serverAddress_${type}`, address);
    localStorage.setItem("selectedSourceType", type);
    localStorage.setItem("serverAddress", address);
    localStorage.setItem(`token_${address}`, newToken);
    localStorage.setItem(`user_${address}`, JSON.stringify(userData));
    if (payload.device) localStorage.setItem(`device_${address}`, JSON.stringify(payload.device));
    setLogin(newToken, userData as any, payload.device as any);
  };

  const handleSendZspaceCode = async () => {
    if (!zspaceAdapter) return;
    setSendingCode(true);
    try {
      await zspaceAdapter.auth.sendVerifyCode();
      message.success("验证码已发送，请注意查收短信");
    } catch (error) {
      message.error(error instanceof Error ? error.message : "验证码发送失败");
    } finally {
      setSendingCode(false);
    }
  };

  const handleVerifyZspaceCode = async () => {
    if (!zspaceAdapter || !smsCode.trim()) {
      message.warning("请输入短信验证码");
      return;
    }
    setVerifying(true);
    try {
      const res = await zspaceAdapter.auth.verifyAndLogin(smsCode.trim());
      if (res.data && zspaceMetaCtx) {
        persistZspaceSession(zspaceMetaCtx.address, zspaceMetaCtx.type, res.data);
        setVerifyOpen(false);
        window.location.reload();
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : "验证失败，请重试");
    } finally {
      setVerifying(false);
    }
  };

  const normalizeLoginUser = (payload: any) => {
    if (payload?.user?.id) return payload.user;
    const { token, device, ...rest } = payload || {};
    return rest;
  };

  const getSourceHistoryKey = (type: string) => `serverHistory_${type}`;
  const getSourceAddressKey = (type: string) => `serverAddress_${type}`;

  // Load saved history and credentials when sourceType changes or on mount
  useEffect(() => {
    const historyKey = getSourceHistoryKey(sourceType);
    const history = localStorage.getItem(historyKey);
    if (history) {
      setServerHistory(JSON.parse(history));
    } else {
      setServerHistory(
        sourceType === "AudioDock" ? [{ value: "http://localhost:3000" }] : [],
      );
    }

    const addressKey = getSourceAddressKey(sourceType);
    const savedAddress = localStorage.getItem(addressKey);
    if (savedAddress) {
      loginForm.setFieldsValue({ serverAddress: savedAddress });
      // checkServerConnectivity(savedAddress, sourceType);
      restoreCredentials(savedAddress, sourceType);
    } else {
      loginForm.setFieldsValue({
        serverAddress: "",
        username: "",
        password: "",
      });
      setServerStatus(null);
    }
  }, [sourceType, loginForm]);

  const restoreCredentials = (address: string, type: string) => {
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

  const saveToHistory = (address: string, type: string) => {
    if (!address) return;
    const historyKey = getSourceHistoryKey(type);
    const history = localStorage.getItem(historyKey);
    let list = history ? JSON.parse(history) : [];
    if (!list.find((i: any) => i.value === address)) {
      list.push({ value: address });
      localStorage.setItem(historyKey, JSON.stringify(list));
      setServerHistory(list);
    }
  };

  const checkServerConnectivity = async (
    address: string,
    type: string,
    username?: string,
    password?: string,
  ) => {
    if (!address) return;
    if (!address.startsWith("http://") && !address.startsWith("https://"))
      return;

    setServerStatus("validating");

    // Configure adapter temporarily for check
    configureAdapter(type, address, username, password);

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3000); // 3s timeout

      // Use the generic check service call which now routes to the active adapter
      const response = await check();
      clearTimeout(timeoutId);

      if (response) {
        setServerStatus("success");
        message.success(t('loginModal.serverConnected', { type }));
        return;
      }
      // Special handling for Subsonic: if we get a response but code isn't 200, it might be auth error
      // which still means the server is reachable and is a Subsonic server.
      if (SOURCEMAP[type as keyof typeof SOURCEMAP] === "subsonic") {
        setServerStatus("success");
        return;
      }

      throw new Error("Invalid response");
    } catch (error) {
      console.error("Connectivity check failed:", error);
      setServerStatus("error");
      message.error(t('loginModal.serverConnectionFailed', { type }));
    }
  };

  const configureAdapter = (
    type: string,
    address: string,
    username?: string,
    password?: string,
  ) => {
    const mappedType = SOURCEMAP[type as keyof typeof SOURCEMAP] || "audiodock";

    // Set global base URL in request module (if available/exposed)
    // In desktop project, request instance is updated via setBaseURL equivalent
    localStorage.setItem("serverAddress", address); // This affects getBaseURL() in https/index.ts

    // Set credentials in global service config
    setServiceConfig({
      username,
      password,
      // 换源时清掉上一个源残留的 token，避免被新适配器当作本会话 token
      token: undefined,
      clientName: "SoundX Desktop",
      baseUrl: address,
    });

    if (mappedType === "subsonic") {
      useSubsonicAdapter();
    } else if (mappedType === "audiobookshelf") {
      useAudiobookshelfAdapter({ baseUrl: address, username, password });
    } else if (mappedType === "emby") {
      useEmbyAdapter();
    } else if (mappedType === "fnos") {
      useFnosAdapter({ baseUrl: address, username, password });
    } else if (mappedType === "ugreen") {
      useUgreenAdapter({ baseUrl: address, username, password });
    } else if (mappedType === "zspace") {
      const meta = loadZspaceMeta(address);
      useZspaceAdapter({ baseUrl: address, username, password, nasId: meta.nasId, deviceId: meta.deviceId });
    } else {
      useNativeAdapter();
    }
  };

  const handleFinish = async (values: any) => {
    setLoading(true);
    let skipReload = false;
    const type = sourceType;
    // 飞牛只填 ID 时归一化成完整 URL；绿联填完整地址。探测/存储/适配器用同一个地址
    const mappedType = SOURCEMAP[type as keyof typeof SOURCEMAP] || "audiodock";
    values.serverAddress = normalizeMusicSourceAddress(mappedType, values.serverAddress);
    const addressKey = getSourceAddressKey(type);

    localStorage.setItem(addressKey, values.serverAddress);
    localStorage.setItem("selectedSourceType", type);
    // 飞牛只有音乐，残留的有声书模式会让列表变空
    enforceSourcePlayMode(type);
    saveToHistory(values.serverAddress, type);

    const baseURL = values.serverAddress;
    const tokenKey = `token_${baseURL}`;
    const userKey = `user_${baseURL}`;
    const deviceKey = `device_${baseURL}`;
    const credsKey = `creds_${type}_${baseURL}`;

    // Final adapter configuration with full credentials
    configureAdapter(
      type,
      values.serverAddress,
      values.username,
      values.password,
    );

    try {
      checkServerConnectivity(
        values.serverAddress,
        type,
        values.username,
        values.password,
      );

      if (isLogin && isZspace) {
        const meta = loadZspaceMeta(baseURL);
        const adapter = useZspaceAdapter({
          baseUrl: baseURL,
          username: values.username,
          password: values.password,
          nasId: meta.nasId,
          deviceId: meta.deviceId,
        });
        setZspaceAdapter(adapter);
        setZspaceMetaCtx({ address: baseURL, type });
        try {
          const res = await adapter.auth.login({ username: values.username, password: values.password });
          if (res.data) {
            persistZspaceSession(baseURL, type, res.data);
            if (rememberMe) {
              localStorage.setItem(credsKey, JSON.stringify({ username: values.username, password: values.password }));
            } else {
              localStorage.removeItem(credsKey);
            }
            message.success(t('loginModal.loginSuccess'));
          }
        } catch (error) {
          if (isZspaceDeviceVerify(error)) {
            skipReload = true;
            setSmsCode("");
            setVerifyOpen(true);
            message.info("新设备登录需要短信验证码，请点击「发送验证码」");
          } else {
            throw error;
          }
        }
      } else if (isLogin) {
        const res = await login({
          username: values.username,
          password: values.password,
        });
        if (res.data) {
          const { token: newToken, device } = res.data;
          const userData = normalizeLoginUser(res.data);

          localStorage.setItem(tokenKey, newToken);
          localStorage.setItem(userKey, JSON.stringify(userData));
          if (device) localStorage.setItem(deviceKey, JSON.stringify(device));

          if (rememberMe) {
            localStorage.setItem(
              credsKey,
              JSON.stringify({
                username: values.username,
                password: values.password,
              }),
            );
          } else {
            localStorage.removeItem(credsKey);
          }

          setLogin(newToken, userData as any, device);
          message.success(t('loginModal.loginSuccess'));
        }
      } else {
        const res = await register({
          username: values.username,
          password: values.password,
        });
        if (res.data) {
          const { token: newToken, device } = res.data;
          const userData = normalizeLoginUser(res.data);

          localStorage.setItem(tokenKey, newToken);
          localStorage.setItem(userKey, JSON.stringify(userData));
          if (device) localStorage.setItem(deviceKey, JSON.stringify(device));

          setLogin(newToken, userData as any, device);
          message.success(t('loginModal.registerSuccess'));
        }
      }
    } catch (error: any) {
      console.error(error);
      message.error(error.message || t('loginModal.loginFailed'));
    } finally {
      setLoading(false);
      // Reload is used here to ensure all services pickup the new state correctly
      if (!skipReload) window.location.reload();
    }
  };

  const renderSourceIcon = (key: string) => {
    if (key === "Emby") return <img style={{ width: 24 }} src={emby} />;
    if (key === "Subsonic") return <img style={{ width: 24 }} src={subsonic} />;
    if (key === "Feiniu") return <img style={{ width: 24 }} src={FNOS_LOGO} />;
    if (key === "UGreen") return <img style={{ width: 24 }} src={UGREEN_LOGO} />;
    if (key === "ZSpace") return <img style={{ width: 24 }} src={ZSPACE_LOGO} />;
    if (key === "Audiobookshelf") return <img style={{ width: 24 }} src={AUDIOBOOKSHELF_LOGO} />;
    return <img style={{ width: 24 }} src={logo} />;
  };

  const sourceOptions = Object.keys(SOURCEMAP).map((key) => ({
    label: (
      <Flex gap={8} align="center">
        {renderSourceIcon(key)}
        <span>{SOURCE_LABELS[key] || key}</span>
      </Flex>
    ),
    value: key,
    disabled: key === "Emby",
  }));

  return (
    <Modal
      open={!token}
      footer={null}
      closable={false}
      maskClosable={false}
      mask={false}
      centered
      width={420}
      className={styles.loginModal}
    >
      <div className={styles.header}>
        <Title
          level={2}
          className={styles.title}
          style={{ color: themeToken.colorText }}
        >
          {isLogin ? "Login" : "Sign Up"}
        </Title>
        <Text
          className={styles.subtitle}
          style={{ color: themeToken.colorTextSecondary }}
        >
          {isLogin ? t('loginModal.welcomeBack') : t('loginModal.createAccountNew')}
        </Text>
      </div>

      <div style={{ marginBottom: 24 }}>
        <Segmented
          options={sourceOptions}
          value={sourceType}
          onChange={(val) => {
            setSourceType(val as string);
            localStorage.setItem("selectedSourceType", val as string);
            enforceSourcePlayMode(val as string);
          }}
        />
      </div>

      <div
        className={styles.switchText}
        style={{ color: themeToken.colorTextSecondary, textAlign: 'left', fontSize: 12 }}
      >
        {SOURCETIPSMAP[sourceType as keyof typeof SOURCETIPSMAP]}
      </div>

      <Form
        form={loginForm}
        layout="vertical"
        size="large"
        className={styles.form}
      >
        <Form.Item
          name="serverAddress"
          validateStatus={
            serverStatus === "error"
              ? "error"
              : serverStatus === "success"
                ? "success"
                : serverStatus === "validating"
                  ? "validating"
                  : ""
          }
          // hasFeedback
          rules={[
            { required: true, message: t('loginModal.enterServerAddress') },
            {
              validator: (_, value) => {
                if (!value) return Promise.resolve();
                // 飞牛允许只填 FN Connect ID；绿联填完整地址。归一化后再校验
                const mappedType = SOURCEMAP[sourceType as keyof typeof SOURCEMAP] || "audiodock";
                const normalized = normalizeMusicSourceAddress(mappedType, value);
                if (
                  normalized.startsWith("http://") ||
                  normalized.startsWith("https://")
                ) {
                  return Promise.resolve();
                }
                return Promise.reject(
                  new Error(t('loginModal.addressMustStartWithHttp')),
                );
              },
            },
          ]}
        >
          <AutoComplete
            options={serverHistory}
            onSelect={(val) => {
              // checkServerConnectivity(val, sourceType);
              restoreCredentials(val, sourceType);
            }}
            onChange={(val) => {
              if (val.startsWith("http")) {
                restoreCredentials(val, sourceType);
              }
            }}
          >
            <Input
              prefix={<HddOutlined />}
              placeholder={isZspace ? "zconnect.cn 或 http://192.168.1.10:5055" : t('loginModal.enterServerAddress')}
              autoCapitalize="off"
              // onBlur={(e) => checkServerConnectivity(e.target.value, sourceType)}
              suffix={
                serverStatus === "error" ? (
                  <CloseCircleOutlined />
                ) : serverStatus === "success" ? (
                  <CheckCircleOutlined />
                ) : serverStatus === "validating" ? (
                  <LoadingOutlined />
                ) : null
              }
            />
          </AutoComplete>
        </Form.Item>
        {isLogin ? (
          <>
            <Form.Item
              name="username"
              rules={[{ required: true, message: t('loginModal.enterUsername') }]}
            >
              <Input prefix={<UserOutlined />} placeholder={t('loginModal.enterUsername')} />
            </Form.Item>
            <Form.Item
              name="password"
              rules={[{ required: true, message: t('loginModal.enterPassword') }]}
            >
              <Input.Password
                prefix={<LockOutlined />}
                placeholder={t('loginModal.enterPassword')}
              />
            </Form.Item>
            <Form.Item style={{ marginBottom: 16 }}>
              <Checkbox
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                style={{ color: themeToken.colorTextSecondary }}
              >
                {t('loginModal.rememberMe')}
              </Checkbox>
            </Form.Item>
            <Form.Item style={{ marginBottom: 0 }}>
              <Button
                type="primary"
                onClick={async () => {
                  const values = await loginForm.validateFields();
                  handleFinish(values);
                }}
                block
                loading={loading}
                className={styles.submitButton}
              >
                {t('loginModal.login')}
              </Button>
            </Form.Item>
          </>
        ) : (
          <>
            <Form.Item
              name="username"
              rules={[{ required: true, message: t('loginModal.enterUsername') }]}
            >
              <Input prefix={<UserOutlined />} placeholder={t('loginModal.username')} />
            </Form.Item>
            <Form.Item
              name="password"
              rules={[{ required: true, message: t('loginModal.enterPassword') }]}
            >
              <Input.Password
                prefix={<LockOutlined />}
                placeholder={t('loginModal.password')}
              />
            </Form.Item>
            <Form.Item
              name="confirm"
              dependencies={["password"]}
              rules={[
                { required: true, message: t('loginModal.confirmPassword') },
                ({ getFieldValue }) => ({
                  validator(_, value) {
                    if (!value || getFieldValue("password") === value) {
                      return Promise.resolve();
                    }
                    return Promise.reject(new Error(t('loginModal.passwordMismatch')));
                  },
                }),
              ]}
            >
              <Input.Password
                prefix={<LockOutlined />}
                placeholder={t('loginModal.confirmPassword')}
              />
            </Form.Item>
            <Form.Item style={{ marginBottom: 0 }}>
              <Button
                type="primary"
                onClick={async () => {
                  const values = await loginForm.validateFields();
                  handleFinish(values);
                }}
                block
                loading={loading}
                className={styles.submitButton}
              >
                {t('loginModal.registerAndLogin')}
              </Button>
            </Form.Item>
          </>
        )}
      </Form>

      {sourceType === "AudioDock" ? (
        <div
          className={styles.switchText}
          style={{ color: themeToken.colorTextSecondary }}
        >
          {isLogin ? (
            <>
              {t('loginModal.noAccount')}
              <span
                className={styles.switchLink}
                onClick={() => setIsLogin(false)}
                style={{ color: themeToken.colorPrimary }}
              >
                {t('loginModal.register')}
              </span>
            </>
          ) : (
            <>
              {t('loginModal.hasAccount')}
              <span
                className={styles.switchLink}
                onClick={() => setIsLogin(true)}
                style={{ color: themeToken.colorPrimary }}
              >
                {t('loginModal.login')}
              </span>
            </>
          )}
        </div>
      ) : (
        <div
          className={styles.switchText}
          style={{ color: themeToken.colorTextSecondary }}
        >
          {t('loginModal.audioDockTagline')}
        </div>
      )}

      <div
        className={styles.footer}
        style={{ color: themeToken.colorTextTertiary }}
      >
        Created by AudioDock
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
        <p style={{ color: themeToken.colorTextSecondary }}>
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
    </Modal>
  );
};

export default LoginModal;
