import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  claimScanLoginSession,
  consumeScanLoginSession,
  createScanLoginSession,
  getScanLoginSession,
  normalizeMusicSourceAddress,
  reportScanLoginResult,
  reportScanLoginResultViaSocket,
  type ScanLoginSession,
  type ScanLoginSessionStatus,
  subscribeScanLoginSession,
  SOURCETIPSMAP,
  TrackingEvent as TE,
  TrackingFeature as TF,
} from "@soundx/services";

import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import QRCode from "react-native-qrcode-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "../src/context/AuthContext";
import { useTheme } from "../src/context/ThemeContext";
import {
  getMappedSourceType,
  getSourceLogo,
  isFnosRelayAddress,
  isFnosSource,
  SOURCE_LABELS,
} from "../src/constants/sources";
import { selectBestServer } from "../src/utils/networkUtils";
import {
  applyMobileScanLoginResult,
  collectMobileScanLoginPayload,
} from "../src/utils/scanLogin";
import { trackEvent } from "../src/services/tracking";

export default function LoginFormScreen() {
  const { colors } = useTheme();
  const {
    login,
    register,
    switchServer,
    setPlusToken,
    sendZspaceVerifyCode,
    verifyZspaceAndLogin,
  } = useAuth();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams();
  const { width, height } = useWindowDimensions();
  const isLandscape = width > height;

  const sourceType = (params.type as string) || "AudioDock";
  /** 飞牛：账号在 fnOS 里创建，不能自助注册；也没有扫码登录（那是 AudioDock 服务端的能力） */
  const isFnos = isFnosSource(sourceType);
  const mappedType = getMappedSourceType(sourceType);
  const isUgreen = mappedType === "ugreen";
  const isZspace = mappedType === "zspace";
  const isAudiobookshelf = mappedType === "audiobookshelf";
  const supportsScanLogin = !isFnos && !isUgreen && !isZspace && !isAudiobookshelf;

  const [isLogin, setIsLogin] = useState(true);
  const [loading, setLoading] = useState(false);
  const [verifyModalVisible, setVerifyModalVisible] = useState(false);
  const [smsCode, setSmsCode] = useState("");
  const [sendingCode, setSendingCode] = useState(false);
  const [verifyingCode, setVerifyingCode] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanSession, setScanSession] = useState<ScanLoginSession | null>(null);
  const [scanStatus, setScanStatus] = useState<ScanLoginSessionStatus | null>(null);
  const [selectedConfigIds, setSelectedConfigIds] = useState<Record<string, string[]>>({});
  const [externalAddress, setExternalAddress] = useState("");
  const [internalAddress, setInternalAddress] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const openedRef = useRef(false);
  useEffect(() => {
    if (openedRef.current) return;
    openedRef.current = true;
    trackEvent({
      feature: TF.LOGIN,
      eventName: TE.LOGIN_PAGE_OPEN,
      metadata: { page: "login_form" },
    });
  }, []);

  useEffect(() => {
    loadSourceConfig(sourceType);
  }, [sourceType]);

  useEffect(() => {
    if (!isLandscape || !supportsScanLogin) {
      setScanSession(null);
      setScanStatus(null);
      return;
    }

    createTargetSession();
  }, [isLandscape, supportsScanLogin]);

  useEffect(() => {
    if (!scanSession || !isLandscape) return;

    refreshScanStatus(scanSession).catch((error) => console.error(error));
    const unsubscribe = subscribeScanLoginSession(
      scanSession.sessionId,
      scanSession.secret,
      (status) => setScanStatus(status),
    );

    return () => unsubscribe();
  }, [scanSession, isLandscape]);

  // 二维码会话 TTL 只有 5 分钟，到期前自动刷新，避免扫到已过期二维码
  useEffect(() => {
    if (!scanSession || !isLandscape) return;
    const ms = scanSession.expiresAt - Date.now() - 10000;
    const timer = setTimeout(() => {
      createTargetSession();
    }, Math.max(ms, 5000));
    return () => clearTimeout(timer);
  }, [scanSession, isLandscape]);

  useEffect(() => {
    if (!scanSession || scanStatus?.status !== "confirmed") return;

    const consumeConfirmedScan = async () => {
      try {
        setScanBusy(true);
        const res = await consumeScanLoginSession(scanSession.sessionId, {
          secret: scanSession.secret,
        });

        try {
          await applyMobileScanLoginResult(res.data, {
            switchServer,
            setPlusToken,
          });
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
        router.replace("/(tabs)" as any);
      } catch (error: any) {
        console.error(error);
        Alert.alert("错误", error.message || "确认扫码登录失败");
      } finally {
        setScanBusy(false);
      }
    };

    consumeConfirmedScan();
  }, [scanSession?.sessionId, scanStatus?.status]);

  const qrValue = useMemo(() => {
    if (!scanSession) return "";
    return JSON.stringify({
      kind: "soundx-scan-login",
      version: 1,
      sessionId: scanSession.sessionId,
      secret: scanSession.secret,
      role: "target",
      deviceKind: "mobile",
    });
  }, [scanSession]);

  const loadSourceConfig = async (type: string) => {
    try {
      const configKey = `sourceConfig_${type}`;
      const savedConfig = await AsyncStorage.getItem(configKey);

      if (savedConfig) {
        const parsed = JSON.parse(savedConfig);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const lastConfig = parsed[parsed.length - 1];
          setInternalAddress(lastConfig.internal || "");
          setExternalAddress(lastConfig.external || "");

          if (lastConfig.external) await restoreCredentials(lastConfig.external, type);
          else if (lastConfig.internal) await restoreCredentials(lastConfig.internal, type);
        } else if (!Array.isArray(parsed)) {
          const { internal, external } = parsed;
          setInternalAddress(internal || "");
          setExternalAddress(external || "");
          if (external) await restoreCredentials(external, type);
          else if (internal) await restoreCredentials(internal, type);
        }
      } else {
        setInternalAddress(type === "AudioDock" ? "http://localhost:3000" : "");
        setExternalAddress("");
        setUsername("");
        setPassword("");
      }
    } catch (error) {
      console.error("Failed to load source config:", error);
    }
  };

  const restoreCredentials = async (address: string, type: string) => {
    try {
      const credsKey = `creds_${type}_${address}`;
      const savedCreds = await AsyncStorage.getItem(credsKey);
      if (savedCreds) {
        const { username: u, password: p } = JSON.parse(savedCreds);
        if (u) setUsername(u);
        if (p) setPassword(p);
      }
    } catch (e) {
      console.error("Failed to restore credentials", e);
    }
  };

  const refreshScanStatus = async (session: ScanLoginSession) => {
    const res = await getScanLoginSession(session.sessionId, session.secret);
    setScanStatus(res.data);
    return res.data;
  };

  const createTargetSession = async () => {
    try {
      const res = await createScanLoginSession({
        role: "target",
        deviceKind: "mobile",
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
      Alert.alert("错误", "创建扫码会话失败");
    }
  };

  const handleSubmit = async () => {
    if (!externalAddress && !internalAddress) {
      Alert.alert("错误", "请至少输入一个数据源地址（内网或外网）");
      return;
    }
    if (!username || !password) {
      Alert.alert("错误", "请填写用户名和密码");
      return;
    }
    if (!isLogin && password !== confirmPassword) {
      Alert.alert("错误", "两次输入的密码不一致");
      return;
    }

    trackEvent({
      feature: TF.LOGIN,
      eventName: TE.LOGIN_SUBMIT,
      metadata: { mode: isLogin ? "login" : "register", sourceType },
    });

    // 地址先归一化：
    // - 飞牛纯 FN Connect ID（mmdctjj）→ https://mmdctjj.fnos.net
    // - 绿联需填完整地址（uglink 补 https://，内网 IP 补默认端口）
    // - 内网 IP 仍按各自默认端口补齐
    // 否则「探测用的地址」和「适配器实际请求的地址」会对不上。
    const normalizedInternal = normalizeMusicSourceAddress(mappedType, internalAddress);
    const normalizedExternal = normalizeMusicSourceAddress(mappedType, externalAddress);

    try {
      setLoading(true);
      const bestAddress = await selectBestServer(
        normalizedInternal,
        normalizedExternal,
        sourceType,
      );

      if (!bestAddress) {
        // 中继域名连不上，八成是 FN Connect 没给这台设备放行（网关会 302 到登录页）
        const isRelay =
          isFnos &&
          (isFnosRelayAddress(normalizedInternal) ||
            isFnosRelayAddress(normalizedExternal));
        Alert.alert(
          "连接失败",
          isRelay
            ? "无法连接飞牛音乐。若用的是 FN Connect 中继域名（*.fnos.net），请确认中继已放行本设备；也可以改填 NAS 内网地址。"
            : "无法连接到任一服务器地址，请检查网络或地址输入",
        );
        setLoading(false);
        return;
      }

      const configKey = `sourceConfig_${sourceType}`;
      const existingStr = await AsyncStorage.getItem(configKey);
      let existingConfigs: Array<{ id: string; internal: string; external: string; name: string }> = [];

      try {
        if (existingStr) {
          const parsed = JSON.parse(existingStr);
          if (Array.isArray(parsed)) existingConfigs = parsed;
          else {
            existingConfigs = [{
              id: Date.now().toString(),
              internal: parsed.internal || "",
              external: parsed.external || "",
              name: "默认服务器",
            }];
          }
        }
      } catch {
        existingConfigs = [];
      }

      const existingIndex = existingConfigs.findIndex(
        (c) => c.internal === normalizedInternal && c.external === normalizedExternal,
      );

      if (existingIndex === -1) {
        existingConfigs.push({
          id: Date.now().toString(),
          internal: normalizedInternal,
          external: normalizedExternal,
          name: `服务器 ${existingConfigs.length + 1}`,
        });
      }

      await AsyncStorage.setItem(configKey, JSON.stringify(existingConfigs));
      await AsyncStorage.setItem(
        `creds_${sourceType}_${bestAddress}`,
        JSON.stringify({ username, password }),
      );

      await switchServer(bestAddress, sourceType, true);

      const mappedType = getMappedSourceType(sourceType);
      if (isLogin) {
        await login({ username, password });
      } else {
        if (mappedType === "subsonic") {
          throw new Error("Subsonic 数据源不支持注册");
        }
        if (mappedType === "audiobookshelf") {
          throw new Error("Audiobookshelf 账号请在服务端创建，不能在这里注册");
        }
        if (mappedType === "fnos") {
          throw new Error("飞牛音乐账号请在 fnOS 系统里创建，不能在这里注册");
        }
        if (mappedType === "ugreen") {
          throw new Error("绿联音乐账号请在 UGOS 系统里创建，不能在这里注册");
        }
        if (mappedType === "zspace") {
          throw new Error("极空间账号请在极空间客户端或系统中创建，不能在这里注册");
        }
        await register({ username, password });
      }

      trackEvent({
        feature: TF.LOGIN,
        eventName: TE.LOGIN_SUCCESS,
        metadata: { mode: isLogin ? "login" : "register", sourceType },
      });
      router.replace("/(tabs)");
    } catch (error: any) {
      trackEvent({
        feature: TF.LOGIN,
        eventName: TE.LOGIN_FAILED,
        metadata: { mode: isLogin ? "login" : "register", sourceType },
      });
      console.error(error);
      if (
        isZspace &&
        (error?.kind === "device-verify" || String(error?.code ?? "") === "N001414")
      ) {
        setSmsCode("");
        setVerifyModalVisible(true);
        return;
      }
      Alert.alert("错误", error.message || "Authentication failed");
    } finally {
      setLoading(false);
    }
  };



  const LogoIcon = () => {
    return <Image source={getSourceLogo(sourceType)} style={styles.logo} />;
  };

  const renderScanPanel = () => {
    // 飞牛没有扫码登录（扫码同步是 AudioDock 服务端的能力），直接不渲染
    if (!supportsScanLogin) return null;

    if (isLandscape) {
      if (scanStatus?.status === "waiting_confirm") {
        return (
          <View style={[styles.scanCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.scanTitle, { color: colors.text }]}>等待手机端确认</Text>
            <Text style={[styles.scanDesc, { color: colors.secondary }]}>
              手机已扫码。请在手机屏幕上勾选要导入的数据源，并在手机上点击确认发送...
            </Text>
            <ActivityIndicator style={{ marginTop: 24, alignSelf: "center" }} size="large" color={colors.primary} />
          </View>
        );
      }

      return (
        <View style={[styles.scanCard, styles.scanCardQr, { backgroundColor: "transparent", borderColor: "transparent" }]}>
          <Text style={[styles.qrLabel, { color: colors.secondary }]}>扫码登录</Text>
          {qrValue ? (
            <View style={styles.qrBox}>
              <QRCode value={qrValue} size={180} />
            </View>
          ) : null}
          <TouchableOpacity
            style={[styles.secondaryButton, { borderColor: colors.border, backgroundColor: colors.background }]}
            onPress={createTargetSession}
          >
            <Text style={[styles.secondaryButtonText, { color: colors.text }]}>刷新二维码</Text>
          </TouchableOpacity>
        </View>
      );
    }

    return (
      <View style={[styles.scanCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={[styles.scanTitle, { color: colors.text }]}>主动扫码登录</Text>
        <Text style={[styles.scanDesc, { color: colors.secondary }]}>
          通过扫一扫，可以将本设备的登录状态及配置数据同步到其他设备。
        </Text>
        <TouchableOpacity
          style={[styles.button, { backgroundColor: colors.primary }]}
          onPress={() => router.push(`/scan?sourceType=${encodeURIComponent(sourceType)}` as any)}
        >
          <Text style={[styles.buttonText, { color: colors.background }]}>去扫描二维码</Text>
        </TouchableOpacity>
      </View>
    );
  };

  const renderManualForm = () => (
    <View style={styles.form}>
      <Text style={[styles.label, { color: colors.text }]}>外网地址 (External)</Text>
      <TextInput
        style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.card }]}
        placeholder={
          isFnos
            ? "FN Connect ID（如 mmdctjj）"
            : isUgreen
              ? "https://xxx.cn22.ug.link"
              : isZspace
                ? "zconnect.cn 或 https://xxx.zconnect.cn"
                : "http://music.example.com"
        }
        placeholderTextColor={colors.secondary}
        value={externalAddress}
        onChangeText={setExternalAddress}
        autoCapitalize="none"
      />

      <Text style={[styles.label, { color: colors.text }]}>内网地址 (Internal)</Text>
      <TextInput
        style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.card }]}
        placeholder={
          isFnos
            ? "FN Connect ID（如 mmdctjj）"
            : isUgreen
              ? "http://192.168.1.10:9999"
              : isZspace
                ? "http://192.168.1.10:5055 或 zconnect.cn"
                : "http://192.168.x.x:3000"
        }
        placeholderTextColor={colors.secondary}
        value={internalAddress}
        onChangeText={setInternalAddress}
        autoCapitalize="none"
      />

      <Text style={[styles.label, { color: colors.text }]}>用户名</Text>
      <TextInput
        style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.card }]}
        placeholder="请输入用户名"
        placeholderTextColor={colors.secondary}
        value={username}
        onChangeText={setUsername}
        autoCapitalize="none"
      />

      <Text style={[styles.label, { color: colors.text }]}>密码</Text>
      <TextInput
        style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.card }]}
        placeholder="请输入密码"
        placeholderTextColor={colors.secondary}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
      />

      {!isLogin ? (
        <>
          <Text style={[styles.label, { color: colors.text }]}>确认密码</Text>
          <TextInput
            style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.card }]}
            placeholder="请再次输入密码"
            placeholderTextColor={colors.secondary}
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            secureTextEntry
          />
        </>
      ) : null}

      <TouchableOpacity
        style={[styles.button, { backgroundColor: colors.primary }]}
        onPress={handleSubmit}
        disabled={loading}
      >
        {loading ? (
          <ActivityIndicator color={colors.background} />
        ) : (
          <Text style={[styles.buttonText, { color: colors.background }]}>
            {isLogin ? "登录" : "注册"}
          </Text>
        )}
      </TouchableOpacity>

      {!isFnos && !isAudiobookshelf && !isUgreen && !isZspace ? (
        <TouchableOpacity onPress={() => setIsLogin((prev) => !prev)}>
          <Text style={[styles.switchText, { color: colors.primary }]}>
            {isLogin ? "没有账号？去注册" : "已有账号？去登录"}
          </Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );

  return (
    <View style={[styles.container, { backgroundColor: colors.background, paddingTop: insets.top }]}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={styles.keyboardView}
      >
        <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
          <View style={styles.header}>
            <TouchableOpacity
              onPress={() => {
                router.replace("/login" as any);
              }}
              style={styles.backButton}
            >
              <Text style={{ color: colors.text, fontSize: 12, marginLeft: 5 }}>切换类型</Text>
              <MaterialIcons name="grid-view" size={12} color={colors.text} />
            </TouchableOpacity>
          </View>

          <View
            style={[
              styles.content,
              isLandscape && styles.contentLandscape,
            ]}
          >
            {isLandscape ? renderScanPanel() : null}

            <View
              style={[
                styles.formCard,
                isLandscape && styles.formCardLandscape,
                { backgroundColor: colors.background },
              ]}
            >
              <View style={styles.logoContainer}>
                <LogoIcon />
                <Text style={[styles.title, { color: colors.text }]}>
                  {SOURCE_LABELS[sourceType] || sourceType} {isLogin ? "登录" : "注册"}
                </Text>
              </View>

              <Text style={[styles.tips, { color: colors.secondary }]}>
                {SOURCETIPSMAP[sourceType as keyof typeof SOURCETIPSMAP]}
              </Text>

              {renderManualForm()}
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      <Modal
        visible={verifyModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!verifyingCode) setVerifyModalVisible(false);
        }}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: "rgba(0,0,0,0.5)",
            justifyContent: "center",
            alignItems: "center",
            padding: 24,
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: 400,
              borderRadius: 20,
              padding: 22,
              backgroundColor: colors.card,
              borderWidth: 1,
              borderColor: colors.border,
              gap: 14,
            }}
          >
            <Text style={{ fontSize: 18, fontWeight: "700", color: colors.text }}>
              新设备安全验证
            </Text>
            <Text style={{ fontSize: 14, lineHeight: 20, color: colors.secondary }}>
              检测到极空间陌生设备登录，需要短信验证码完成身份核验。验证通过后本设备会被记住。
            </Text>
            <TextInput
              style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.background }]}
              placeholder="请输入短信验证码"
              placeholderTextColor={colors.secondary}
              keyboardType="number-pad"
              value={smsCode}
              onChangeText={setSmsCode}
            />
            <View style={{ flexDirection: "row", gap: 10 }}>
              <TouchableOpacity
                style={[styles.secondaryButton, { flex: 1, borderColor: colors.border }]}
                disabled={sendingCode || verifyingCode}
                onPress={async () => {
                  setSendingCode(true);
                  try {
                    await sendZspaceVerifyCode();
                    Alert.alert("提示", "验证码已发送，请查收短信");
                  } catch (error: any) {
                    Alert.alert("发送失败", error?.message || "请稍后重试");
                  } finally {
                    setSendingCode(false);
                  }
                }}
              >
                {sendingCode ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <Text style={[styles.secondaryButtonText, { color: colors.primary }]}>
                    发送验证码
                  </Text>
                )}
              </TouchableOpacity>
            </View>
            <TouchableOpacity
              style={[styles.button, { backgroundColor: colors.primary, marginTop: 0 }]}
              disabled={verifyingCode || !smsCode.trim()}
              onPress={async () => {
                if (!smsCode.trim()) {
                  Alert.alert("提示", "请输入短信验证码");
                  return;
                }
                setVerifyingCode(true);
                try {
                  await verifyZspaceAndLogin(smsCode.trim());
                  setVerifyModalVisible(false);
                  trackEvent({
                    feature: TF.LOGIN,
                    eventName: TE.LOGIN_SUCCESS,
                    metadata: { mode: "login", sourceType },
                  });
                  router.replace("/(tabs)");
                } catch (error: any) {
                  Alert.alert("验证失败", error?.message || "验证码错误或已过期");
                } finally {
                  setVerifyingCode(false);
                }
              }}
            >
              {verifyingCode ? (
                <ActivityIndicator color={colors.background} />
              ) : (
                <Text style={[styles.buttonText, { color: colors.background }]}>
                  验证并登录
                </Text>
              )}
            </TouchableOpacity>
            <TouchableOpacity
              disabled={verifyingCode}
              onPress={() => setVerifyModalVisible(false)}
            >
              <Text style={[styles.switchText, { color: colors.secondary }]}>取消</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  keyboardView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
  },
  header: {
    paddingHorizontal: 20,
    marginTop: 10,
    flexDirection: "row",
    alignItems: "center",
  },
  backButton: {
    padding: 5,
  },
  content: {
    flex: 1,
    padding: 24,
    gap: 18,
    justifyContent: "center",
    width: "100%",
    maxWidth: 600,
    alignSelf: "center",
  },
  contentLandscape: {
    flexDirection: "row",
    alignItems: "center",
    gap: 40,
  },
  formCard: {
    flex: 1,
    minWidth: 0,
    width: "100%",
  },
  formCardLandscape: {
    justifyContent: "center",
  },
  logoContainer: {
    alignItems: "center",
    marginBottom: 24,
  },
  logo: {
    width: 80,
    height: 80,
    marginBottom: 20,
    borderRadius: 16,
  },
  title: {
    fontSize: 24,
    fontWeight: "bold",
    textAlign: "center",
    marginBottom: 8,
  },
  tips: {
    fontSize: 13,
    textAlign: "center",
    marginBottom: 16,
    lineHeight: 20,
  },
  scanCard: {
    borderWidth: 1,
    borderRadius: 20,
    padding: 18,
    gap: 14,
    width: "100%",
    maxWidth: 380,
  },
  scanCardQr: {
    width: 200,
    maxWidth: 200,
    padding: 0,
  },
  scanTitle: {
    fontSize: 20,
    fontWeight: "700",
  },
  scanDesc: {
    fontSize: 13,
    lineHeight: 20,
  },
  qrBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 16,
  },
  qrLabel: {
    fontSize: 12,
    fontWeight: "500",
    textAlign: "center",
  },
  cameraFrame: {
    height: 280,
    borderRadius: 16,
    overflow: "hidden",
  },
  camera: {
    flex: 1,
  },
  secondaryButton: {
    borderWidth: 1,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: "center",
  },
  secondaryButtonText: {
    fontSize: 14,
    fontWeight: "600",
  },
  confirmList: {
    maxHeight: 280,
  },
  bundleCard: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
    gap: 12,
  },
  bundleTitle: {
    fontSize: 15,
    fontWeight: "700",
  },
  bundleItem: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  bundleItemTitle: {
    fontSize: 14,
    fontWeight: "600",
  },
  bundleItemMeta: {
    fontSize: 12,
    marginTop: 3,
    lineHeight: 18,
  },
  form: {
    width: "100%",
    gap: 15,
  },
  label: {
    fontSize: 14,
    fontWeight: "500",
    marginBottom: 5,
  },
  input: {
    height: 50,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 15,
    fontSize: 16,
  },
  button: {
    height: 50,
    borderRadius: 14,
    justifyContent: "center",
    alignItems: "center",
    marginTop: 8,
  },
  buttonText: {
    fontSize: 16,
    fontWeight: "600",
  },
  switchText: {
    textAlign: "center",
    fontSize: 14,
    fontWeight: "600",
    marginTop: 10,
  },
});
