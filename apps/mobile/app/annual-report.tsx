import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getAnnualReport, type AnnualReport } from "@soundx/services";
import { Audio } from "expo-av";
import * as MediaLibrary from "expo-media-library";
import { useLocalSearchParams, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { captureRef } from "react-native-view-shot";
import { buildReportPages } from "../src/components/AnnualReport/pages";
import { PAGE_PALETTES } from "../src/components/AnnualReport/theme";
import { getBaseURL } from "../src/https";

/**
 * 年度收听报告：全屏竖滑卡片 + 保存本地图片 + 最常听歌曲 BGM。
 *
 * 口径限制由服务端 `notes` 返回，页面里单独成页展示（见 pages.tsx）。
 */
export default function AnnualReportScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const params = useLocalSearchParams<{ year?: string }>();

  const year = useMemo(() => {
    const parsed = Number(params.year);
    return Number.isFinite(parsed) && parsed > 2000 ? parsed : new Date().getFullYear();
  }, [params.year]);

  const [report, setReport] = useState<AnnualReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  /** 已进入过的页（粘性）：入场递进动画只播一次，回到该页保持终态不重播 */
  const [revealed, setRevealed] = useState<Record<number, boolean>>({});
  const [pageHeight, setPageHeight] = useState(0);
  const [saving, setSaving] = useState(false);
  const [renderLong, setRenderLong] = useState(false);
  /** 用户是否主动关闭 BGM；一旦关闭本次进入不再自动开启 */
  const [bgmMuted, setBgmMuted] = useState(false);
  const [bgmPlaying, setBgmPlaying] = useState(false);

  const pageRefs = useRef<(View | null)[]>([]);
  const longRef = useRef<View | null>(null);
  const bgmSoundRef = useRef<Audio.Sound | null>(null);

  const currentPalette = PAGE_PALETTES[pageIndex % PAGE_PALETTES.length];

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await getAnnualReport(year, {
        // JS 的 getTimezoneOffset 返回 UTC - 本地，东区为负，取反后与服务端约定一致（东八区 = 480）
        tzOffset: -new Date().getTimezoneOffset(),
        topLimit: 10,
      });
      // 服务端异常会被包成 HTTP 200 + body code，必须校验 code
      if (!response || response.code !== 200 || !response.data) {
        throw new Error(response?.message || "获取年度报告失败");
      }
      setReport(response.data);
      setPageIndex(0);
    } catch (e: any) {
      setError(e?.message || "获取年度报告失败");
    } finally {
      setLoading(false);
    }
  }, [year]);

  useEffect(() => {
    load();
  }, [load]);

  const pages = useMemo(() => (report ? buildReportPages(report) : []), [report]);

  // 当前页首次进入时标记为已揭示：入场动画只播一次，回到该页保持终态
  useEffect(() => {
    setRevealed((prev) => (prev[pageIndex] ? prev : { ...prev, [pageIndex]: true }));
  }, [pageIndex]);

  // ---- BGM：进入时播放最常听的一首歌，可关闭 ----
  const stopBgm = useCallback(async () => {
    try {
      if (bgmSoundRef.current) {
        await bgmSoundRef.current.stopAsync();
        await bgmSoundRef.current.unloadAsync();
        bgmSoundRef.current = null;
      }
    } catch {
      // 播放器已释放，忽略
    }
    setBgmPlaying(false);
  }, []);

  const startBgm = useCallback(async () => {
    const track =
      report?.bgmTrack ??
      report?.topTracks?.find((item) => item.type === "MUSIC" && item.trackId !== null);
    if (!track?.trackId) return;
    try {
      await stopBgm();
      const baseURL = getBaseURL().replace(/\/$/, "");
      const uri = `${baseURL}/track/stream/${track.trackId}`;
      // 年报只统计 AudioDock 原生曲库，/track/stream 走 JwtAuthGuard，
      // 必须带当前服务端地址的 Bearer token（主播放器由 axios 拦截器注入，这里是独立请求）。
      const headers: Record<string, string> = {};
      const token = await AsyncStorage.getItem(`token_${baseURL}`);
      if (token) headers.Authorization = `Bearer ${token}`;
      const { sound } = await Audio.Sound.createAsync(
        { uri, headers },
        { shouldPlay: true, isLooping: true, volume: 0.7 },
      );
      bgmSoundRef.current = sound;
      setBgmPlaying(true);
      setBgmMuted(false);
    } catch {
      // BGM 失败不影响报告阅读
      setBgmPlaying(false);
    }
  }, [report, stopBgm]);

  // 报告加载完成后自动开启一次 BGM：
  // - 用户主动关闭过就不再自动开
  // - 主播放器正在播时不抢音频焦点（避免把用户的歌切掉），点 BGM 按钮才强制播
  useEffect(() => {
    if (!report || bgmMuted) return;
    let cancelled = false;
    (async () => {
      try {
        const player = await import("react-native-track-player");
        const state = await player.default.getPlaybackState();
        if (!cancelled && state.state !== player.State.Playing) await startBgm();
      } catch {
        if (!cancelled) await startBgm();
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report?.generatedAt]);

  useEffect(() => {
    return () => {
      if (bgmSoundRef.current) {
        bgmSoundRef.current.stopAsync().catch(() => undefined);
        bgmSoundRef.current.unloadAsync().catch(() => undefined);
        bgmSoundRef.current = null;
      }
    };
  }, []);

  const toggleBgm = useCallback(() => {
    if (bgmPlaying) {
      setBgmMuted(true);
      stopBgm();
    } else {
      startBgm();
    }
  }, [bgmPlaying, startBgm, stopBgm]);

  // ---- 保存图片 ----
  const saveToAlbum = useCallback(async (target: View | null, fileName: string) => {
    if (!target) return;
    const permission = await MediaLibrary.requestPermissionsAsync();
    if (!permission.granted) {
      Alert.alert("无法保存", "需要相册权限才能保存图片，请在系统设置中开启。");
      return;
    }
    const uri = await captureRef(target, { format: "png", quality: 1 });
    await MediaLibrary.saveToLibraryAsync(uri);
    Alert.alert("已保存", `${fileName} 已保存到相册`);
  }, []);

  const handleSaveCurrent = useCallback(async () => {
    if (saving) return;
    const target = pageRefs.current[pageIndex];
    if (!target) return;
    setSaving(true);
    try {
      await saveToAlbum(target, `AudioDock 年度报告 ${year} 第 ${pageIndex + 1} 页`);
    } catch (e: any) {
      Alert.alert("保存失败", e?.message || "截图失败，请重试");
    } finally {
      setSaving(false);
    }
  }, [pageIndex, saving, saveToAlbum, year]);

  const handleSaveLong = useCallback(async () => {
    if (saving || !report) return;
    setSaving(true);
    try {
      setRenderLong(true);
      // 等离屏容器完成布局与文字渲染后再截图
      await new Promise((resolve) => setTimeout(resolve, 400));
      await saveToAlbum(longRef.current, `AudioDock 年度报告 ${year}`);
    } catch (e: any) {
      Alert.alert("保存失败", e?.message || "截图失败，请重试");
    } finally {
      setRenderLong(false);
      setSaving(false);
    }
  }, [report, saving, saveToAlbum, year]);

  const handleSaveMenu = useCallback(() => {
    Alert.alert("保存图片", "选择要保存的内容", [
      { text: "当前页", onPress: handleSaveCurrent },
      { text: "完整长图", onPress: handleSaveLong },
      { text: "取消", style: "cancel" },
    ]);
  }, [handleSaveCurrent, handleSaveLong]);

  return (
    <View style={styles.root}>
      <StatusBar style={currentPalette.dark ? "light" : "dark"} />

      {loading && (
        <View style={[styles.center, { backgroundColor: PAGE_PALETTES[0].bg }]}>
          <ActivityIndicator color={PAGE_PALETTES[0].accent} />
          <Text style={[styles.centerText, { color: PAGE_PALETTES[0].sub }]}>
            正在生成你的年度报告…
          </Text>
        </View>
      )}

      {!loading && !!error && (
        <View style={[styles.center, { backgroundColor: PAGE_PALETTES[0].bg }]}>
          <Text style={[styles.centerText, { color: PAGE_PALETTES[0].sub }]}>{error}</Text>
          <TouchableOpacity
            style={[styles.retryBtn, { backgroundColor: PAGE_PALETTES[0].accentSoft }]}
            onPress={load}
          >
            <Text style={[styles.retryText, { color: PAGE_PALETTES[0].accent }]}>重试</Text>
          </TouchableOpacity>
        </View>
      )}

      {!loading && !error && report && (
        <ScrollView
          pagingEnabled
          showsVerticalScrollIndicator={false}
          scrollEventThrottle={16}
          onLayout={(event) => setPageHeight(event.nativeEvent.layout.height)}
          onMomentumScrollEnd={(event) => {
            const offset = event.nativeEvent.contentOffset.y;
            if (pageHeight > 0) setPageIndex(Math.round(offset / pageHeight));
          }}
          style={styles.scroll}
        >
          {pages.map((page, index) => (
            <View
              key={page.key}
              style={{ height: pageHeight }}
              ref={(el) => {
                pageRefs.current[index] = el;
              }}
              collapsable={false}
            >
              {page.render({
                showCover: true,
                paletteIndex: index,
                entrance: revealed[index] ? "play" : "pending",
              })}
            </View>
          ))}
        </ScrollView>
      )}

      {renderLong && pageHeight > 0 && (
        <View
          ref={longRef}
          collapsable={false}
          pointerEvents="none"
          style={[
            styles.longShot,
            { width: screenWidth, height: pages.length * pageHeight },
          ]}
        >
          {pages.map((page, index) => (
            <View key={page.key} style={{ height: pageHeight }}>
              {/* 导出长图直接渲染终态，不播入场动画 */}
              {page.render({ showCover: false, paletteIndex: index, entrance: "off" })}
            </View>
          ))}
        </View>
      )}

      <View style={[styles.topBar, { paddingTop: insets.top + 8 }]} pointerEvents="box-none">
        <TouchableOpacity
          style={styles.iconBtn}
          onPress={() =>
            router.canGoBack() ? router.back() : router.replace("/(tabs)/personal" as any)
          }
          hitSlop={8}
        >
          <Ionicons name="chevron-back" size={26} color={currentPalette.text} />
        </TouchableOpacity>

        <View style={styles.pageIndicatorWrap}>
          <Text style={[styles.pageIndicator, { color: currentPalette.faint }]}>
            {pageIndex + 1} / {pages.length}
          </Text>
          {bgmPlaying && (
            <Ionicons name="musical-notes" size={12} color={currentPalette.accent} />
          )}
        </View>

        <View style={styles.topActions}>
          {/* BGM 开关 */}
          <TouchableOpacity style={styles.iconBtn} onPress={toggleBgm} hitSlop={8}>
            <Ionicons
              name={bgmPlaying ? "volume-medium" : "volume-mute-outline"}
              size={21}
              color={currentPalette.text}
            />
          </TouchableOpacity>
          {/* 保存 */}
          <TouchableOpacity
            style={styles.saveBtn}
            onPress={handleSaveMenu}
            disabled={saving || !report || loading}
            hitSlop={8}
          >
            {saving ? (
              <ActivityIndicator size="small" color={currentPalette.accent} />
            ) : (
              <>
                <Ionicons name="download-outline" size={18} color={currentPalette.accent} />
                <Text style={[styles.saveText, { color: currentPalette.accent }]}>保存</Text>
              </>
            )}
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: PAGE_PALETTES[0].bg,
  },
  scroll: {
    flex: 1,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
    paddingHorizontal: 32,
  },
  centerText: {
    fontSize: 14,
    textAlign: "center",
  },
  retryBtn: {
    paddingHorizontal: 24,
    paddingVertical: 10,
    borderRadius: 20,
  },
  retryText: {
    fontSize: 14,
    fontWeight: "600",
  },
  longShot: {
    position: "absolute",
    left: 0,
    top: 0,
    zIndex: -1,
  },
  topBar: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  iconBtn: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  pageIndicatorWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  pageIndicator: {
    fontSize: 12,
  },
  topActions: {
    flexDirection: "row",
    alignItems: "center",
  },
  saveBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 40,
    paddingHorizontal: 8,
  },
  saveText: {
    fontSize: 14,
    fontWeight: "600",
  },
});
