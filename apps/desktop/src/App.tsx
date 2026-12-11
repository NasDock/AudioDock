import { ConfigProvider, message, Skeleton } from "antd";
import zhCN from "antd/locale/zh_CN";
import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import Header from "./components/Header/index";
import Player from "./components/Player/index";
import Sidebar from "./components/Sidebar/index";
import TitleBar from "./components/TitleBar/index";
import { getThemeConfig } from "./config/themeConfig";
import { MessageProvider } from "./context/MessageContext";
import { ThemeProvider, useTheme } from "./context/ThemeContext";
import { useUiTheme, useLocalVipStatus } from "./hooks/useUiTheme";
import CarMode, { type CarModeSeekBridge } from "./components/CarMode/index";
import LyricWindow from "./pages/LyricWindow";
import Recommended from "./pages/Recommended";

const ArtistDetail = lazy(() => import("./pages/ArtistDetail"));
const ArtistList = lazy(() => import("./pages/ArtistList"));
const Category = lazy(() => import("./pages/Category"));
const Collections = lazy(() => import("./pages/Collections"));
const CollectionDetail = lazy(() => import("./pages/CollectionDetail"));
const Favorites = lazy(() => import("./pages/Favorites"));
const Listened = lazy(() => import("./pages/Listened"));
const PlaylistDetail = lazy(() => import("./pages/PlaylistDetail"));
const Detail = lazy(() => import("./components/Detail/index"));
const Settings = lazy(() => import("./pages/Settings/index"));
const Folder = lazy(() => import("./pages/Folder/index"));
const Downloads = lazy(() => import("./pages/Downloads/index"));
const UserManagement = lazy(() => import("./pages/Admin/UserManagement/index"));
const AccessTokenManagement = lazy(() => import("./pages/Admin/AccessTokenManagement/index"));
const Songs = lazy(() => import("./pages/Songs/index"));
const Login = lazy(() => import("./pages/Login/index"));
const ForgotPassword = lazy(() => import("./pages/ForgotPassword/index"));
const SourceManage = lazy(() => import("./pages/SourceManage/index"));
const TaskList = lazy(() => import("./pages/TTS/TaskList/index"));
const TaskCenter = lazy(() => import("./pages/TaskCenter/index"));
const CreateTask = lazy(() => import("./pages/TTS/CreateTask/index"));
const ProductUpdates = lazy(() => import("./pages/ProductUpdates/index"));
const MemberLogin = lazy(() => import("./pages/MemberLogin/index"));
const MemberBenefits = lazy(() => import("./pages/MemberBenefits/index"));
const MemberDetail = lazy(() => import("./pages/MemberDetail/index"));
const AnnualReport = lazy(() => import("./pages/AnnualReport/index"));

import { theme } from "antd";
import { useEffect, useRef, useState } from "react";
import InviteListener from "./components/InviteListener";
import MiniPlayer from "./components/MiniPlayer";
import UpdateModal from "./components/UpdateModal";
import PromotionModal from "./components/PromotionModal";
import { useCheckUpdate } from "./hooks/useCheckUpdate";
import { useCheckPromotion } from "./hooks/useCheckPromotion";
import i18n from "./i18n";
import { socketService } from "./services/socket";
import { useAuthStore } from "./store/auth";
import { useSettingsStore, type SettingsState } from "./store/settings";
import { isMvSupported } from "./utils";
import { isTauri } from "./utils/platform";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";

// Wrapper to provide consistent background and color based on theme tokens
const RootWrapper = ({
  children,
  mode,
}: {
  children: React.ReactNode;
  mode: string;
}) => {
  const { token } = theme.useToken();
  return (
    <div
      style={{
        backgroundColor: mode === "dark" ? "#000" : undefined,
        color: token.colorText,
        minHeight: "100vh",
        width: "100vw",
        overflowX: "hidden",
      }}
    >
      {children}
    </div>
  );
};

const AppContent = () => {
  const { mode } = useTheme();
  const { plugin: uiPlugin } = useUiTheme();
  const themeConfig = getThemeConfig(mode, uiPlugin);
  const [messageApi, contextHolder] = message.useMessage();
  const { token, user } = useAuthStore();

  const { checkUpdate, updateInfo, startDownload } = useCheckUpdate();
  const { promotion, checkPromotion, ignorePromotion } = useCheckPromotion();
  const isVip = useLocalVipStatus();

  // 新版本 / 活动只在首页标题栏显示图标，用户点击后才弹窗，避免启动即打扰。
  // 检测结果（updateInfo / promotion）保留在 hook 里驱动图标；弹窗可见性独立。
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [promotionModalOpen, setPromotionModalOpen] = useState(false);
  const hasUpdate = !!updateInfo;
  const hasPromotion = !!promotion && !isVip;

  useEffect(() => {
    // Check update on startup
    const timer = setTimeout(() => {
      checkUpdate();
    }, 5000);
    return () => clearTimeout(timer);
  }, []);

  const settings = useSettingsStore((state: SettingsState) => state);
  const { autoLaunch, language, activityNotifyEnabled } = settings.general;
  const carModeEnabled = settings.carMode?.enabled ?? false;
  const carModeSeekBridgeRef = useRef<CarModeSeekBridge>({ current: null });

  useEffect(() => {
    // Check promotion on startup (delayed, once)
    // 设置页「活动通知」关闭时不弹；会员用户不弹
    if (!activityNotifyEnabled || isVip) return;
    const timer = setTimeout(() => {
      // 再兜底读一次本地缓存，避免 isVip 尚未刷新完成
      if (localStorage.getItem("plus_vip_status") === "true") return;
      checkPromotion();
    }, 6000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activityNotifyEnabled, isVip]);

  useEffect(() => {
    if (token && user) {
      socketService.connect();
    } else {
      socketService.disconnect();
    }
  }, [token, user]);

  useEffect(() => {
    if (language === "system") {
      const systemLang = navigator.language.startsWith("zh") ? "zh-CN" : "en";
      if (i18n.language !== systemLang) {
        i18n.changeLanguage(systemLang);
      }
    }
  }, [language, i18n.language]);

  useEffect(() => {
    if (isTauri()) {
      invoke("set_auto_launch", { enable: autoLaunch }).catch(console.error);
      
      const handlePositionUpdate = (pos: { x: number; y: number }) => {
        useSettingsStore.getState().updateDesktopLyric("x", pos.x);
        useSettingsStore.getState().updateDesktopLyric("y", pos.y);
      };

      let unlisten: (() => void) | undefined;
      listen("lyric:position-updated", (event) => {
        handlePositionUpdate(event.payload as { x: number; y: number });
      }).then((fn) => {
        unlisten = fn;
      });
      
      return () => {
        if (unlisten) unlisten();
      };
    }
  }, []);

  useEffect(() => {
    // Sync the persisted download path to the backend early so the local media
    // streaming server can resolve cached audio files from the start.
    if (isTauri()) {
      invoke("update_download_path", {
        path: useSettingsStore.getState().download.downloadPath,
      }).catch(console.error);
    }
  }, []);

  const isLyricWindow = window.location.hash.includes("/lyric");
  const isMiniPlayer = window.location.hash.includes("/mini");

  // 主窗口切换主题时广播给 mini/lyric 窗口：各窗口的 settings store 只在
  // 加载时从共享 localStorage 读一次，运行中切换主题不会跨窗口自动同步。
  // 目标窗口不存在时 emitTo reject，静默忽略。
  const themeSetting = settings.general.theme;
  useEffect(() => {
    if (!isTauri() || isLyricWindow || isMiniPlayer) return;
    emitTo("mini", "theme:update", { theme: themeSetting }).catch(() => {});
    emitTo("lyric", "theme:update", { theme: themeSetting }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themeSetting]);

  if (isLyricWindow) {
    return (
      <ConfigProvider theme={themeConfig} locale={zhCN}>
        <LyricWindow />
      </ConfigProvider>
    );
  }

  if (isMiniPlayer) {
    return (
      <ConfigProvider theme={themeConfig} locale={zhCN}>
        <MiniPlayer
          onRestore={() => {
            if (isTauri()) {
              invoke("show_main_window").catch(console.error);
            }
          }}
        />
      </ConfigProvider>
    );
  }

  // If no token, and not in login/source-manage, redirect (or show login routes)
  // We can handle this via Routes structure.

  const isAuthenticated = !!token;

  // 业务页面 Routes（普通模式与车机模式共用）
  const mainRoutes = (
    <Suspense fallback={<Skeleton active />}>
      <Routes>
        <Route path="/" element={<Navigate to="/recommended" replace />} />
        <Route path="/recommended" element={<Recommended />} />
        <Route path="/detail" element={<Detail />} />
        <Route path="/artist/:id" element={<ArtistDetail />} />
        <Route path="/category" element={<Category />} />
        {/* 飞牛音乐没有 MV 能力：入口隐藏的同时，深链/历史记录也要挡回去 */}
        <Route path="/mvs" element={isMvSupported() ? <Mvs /> : <Navigate to="/recommended" replace />} />
        <Route path="/mv" element={isMvSupported() ? <MvDetail /> : <Navigate to="/recommended" replace />} />
        <Route path="/mv/:id" element={isMvSupported() ? <MvDetail /> : <Navigate to="/recommended" replace />} />
        <Route path="/collections" element={<Collections />} />
        <Route path="/collection/:id" element={<CollectionDetail />} />
        <Route path="/songs" element={<Songs />} />
        <Route path="/favorites" element={<Favorites />} />
        <Route path="/listened" element={<Listened />} />
        <Route path="/artists" element={<ArtistList />} />
        <Route path="/playlist/:id" element={<PlaylistDetail />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/annual-report" element={<AnnualReport />} />
        <Route path="/folders" element={<Folder />} />
        <Route path="/folder/:id" element={<Folder />} />
        <Route path="/downloads" element={<Downloads />} />
        <Route path="/admin/users" element={<UserManagement />} />
        <Route path="/admin/access-tokens" element={<AccessTokenManagement />} />
        <Route path="/tts/tasks" element={<TaskList />} />
        <Route path="/tts/create" element={<CreateTask />} />
        <Route path="/product-updates" element={<ProductUpdates />} />
        <Route path="/task-center" element={<TaskCenter />} />
      </Routes>
    </Suspense>
  );

  return (
    <ConfigProvider theme={themeConfig} locale={zhCN}>
      <RootWrapper mode={mode}>
        {contextHolder}
        <MessageProvider messageApi={messageApi}>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              height: "100vh",
              width: "100vw",
              backgroundColor: "transparent",
            }}
          >
            {/* Win/Linux 无边框窗口的自定义标题栏（macOS 不渲染），全局路由层，
                登录/数据源管理等未认证页面同样可用 */}
            <TitleBar />
            <div
              style={{
                flex: 1,
                minHeight: 0,
                display: "flex",
                flexDirection: "column",
              }}
            >
              <Suspense fallback={<Skeleton active />}>
                <Routes>
              <Route path="/member-login" element={<MemberLogin />} />

              <>
                <Route path="/source-manage" element={<SourceManage />} />
                <Route path="/login" element={<Login />} />
                <Route path="/forgot-password" element={<ForgotPassword />} />
                <Route path="/member-benefits" element={<MemberBenefits />} />
                <Route path="/member-detail" element={<MemberDetail />} />

                {isAuthenticated ? (
                  <Route
                    path="/*"
                    element={
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          height: "100%",
                          width: "100%",
                          backgroundColor: "transparent",
                        }}
                      >
                        {carModeEnabled ? (
                          <CarMode seekBridge={carModeSeekBridgeRef.current}>
                            <div
                              style={{
                                display: "flex",
                                flex: 1,
                                minWidth: 0,
                                overflow: "hidden",
                              }}
                            >
                              <Sidebar />
                              <div
                                style={{
                                  flex: 1,
                                  display: "flex",
                                  flexDirection: "column",
                                  overflow: "hidden",
                                }}
                              >
                                <Header
                                hasUpdate={hasUpdate}
                                hasPromotion={hasPromotion}
                                onOpenUpdate={() => setUpdateModalOpen(true)}
                                onOpenPromotion={() => setPromotionModalOpen(true)}
                              />
                                {mainRoutes}
                              </div>
                            </div>
                          </CarMode>
                        ) : (
                          <div
                            style={{
                              display: "flex",
                              flex: 1,
                              overflow: "hidden",
                            }}
                          >
                            <Sidebar />
                            <div
                              style={{
                                flex: 1,
                                display: "flex",
                                flexDirection: "column",
                                overflow: "hidden",
                              }}
                            >
                              <Header
                                hasUpdate={hasUpdate}
                                hasPromotion={hasPromotion}
                                onOpenUpdate={() => setUpdateModalOpen(true)}
                                onOpenPromotion={() => setPromotionModalOpen(true)}
                              />
                              {mainRoutes}
                            </div>
                          </div>
                        )}

                        <Player
                          hideMiniPlayer={carModeEnabled}
                          seekBridge={
                            carModeEnabled
                              ? carModeSeekBridgeRef.current
                              : undefined
                          }
                        />
                        <UpdateModal
                          visible={updateModalOpen && !!updateInfo}
                          updateInfo={updateInfo}
                          onCancel={() => setUpdateModalOpen(false)}
                          onDownload={startDownload}
                        />
                        <PromotionModal
                          visible={promotionModalOpen && hasPromotion}
                          promotion={promotion}
                          onClose={() => setPromotionModalOpen(false)}
                          onIgnore={() => {
                            setPromotionModalOpen(false);
                            ignorePromotion();
                          }}
                        />
                        <InviteListener />
                      </div>
                    }
                  />
                ) : (
                  <Route
                    path="*"
                    element={<Navigate to="/source-manage" replace />}
                  />
                )}
              </>
                </Routes>
              </Suspense>
            </div>
          </div>
        </MessageProvider>
      </RootWrapper>
    </ConfigProvider>
  );
};

// ... existing imports

const Mvs = lazy(() => import("./pages/Mvs"));
const MvDetail = lazy(() => import("./pages/MvDetail"));

function App() {
  return (
    <ThemeProvider>
      <AppContent />
    </ThemeProvider>
  );
}

export default App;
