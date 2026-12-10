import { Ionicons } from "@expo/vector-icons";
import { getAnnualReport, type AnnualReport } from "@soundx/services";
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
import { AR_COLORS } from "../src/components/AnnualReport/theme";

/**
 * 年度收听报告：全屏竖滑卡片 + 保存本地图片。
 *
 * 口径限制由服务端 `notes` 返回，页面里单独成页展示（见 pages.tsx）。
 * 这里只负责加载、翻页、截图保存。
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
  const [pageHeight, setPageHeight] = useState(0);
  const [saving, setSaving] = useState(false);
  /** 长图容器只在用户点「保存长图」时才挂载，避免常驻双倍渲染 */
  const [renderLong, setRenderLong] = useState(false);

  const pageRefs = useRef<(View | null)[]>([]);
  const longRef = useRef<View | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await getAnnualReport(year, {
        // JS 的 getTimezoneOffset 返回 UTC - 本地，东区为负，取反后与服务端约定一致（东八区 = 480）
        tzOffset: -new Date().getTimezoneOffset(),
        topLimit: 10,
      });
      // 服务端异常会被包成 HTTP 200 + body code，必须校验 code 否则会拿到空 data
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
      <StatusBar style="light" />

      {loading && (
        <View style={styles.center}>
          <ActivityIndicator color={AR_COLORS.accent} />
          <Text style={styles.centerText}>正在生成你的年度报告…</Text>
        </View>
      )}

      {!loading && !!error && (
        <View style={styles.center}>
          <Text style={styles.centerText}>{error}</Text>
          <TouchableOpacity style={styles.retryBtn} onPress={load}>
            <Text style={styles.retryText}>重试</Text>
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
              {page.render({ showCover: true })}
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
          {pages.map((page) => (
            <View key={page.key} style={{ height: pageHeight }}>
              {page.render({ showCover: false })}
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
          <Ionicons name="chevron-back" size={26} color={AR_COLORS.text} />
        </TouchableOpacity>

        {pages.length > 0 && (
          <Text style={styles.pageIndicator}>
            {pageIndex + 1} / {pages.length}
          </Text>
        )}

        <TouchableOpacity
          style={styles.saveBtn}
          onPress={handleSaveMenu}
          disabled={saving || !report || loading}
          hitSlop={8}
        >
          {saving ? (
            <ActivityIndicator size="small" color={AR_COLORS.accent} />
          ) : (
            <>
              <Ionicons name="download-outline" size={18} color={AR_COLORS.accent} />
              <Text style={styles.saveText}>保存</Text>
            </>
          )}
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: AR_COLORS.bg,
  },
  scroll: {
    flex: 1,
  },
  measure: {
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
    color: AR_COLORS.sub,
    fontSize: 14,
    textAlign: "center",
  },
  retryBtn: {
    paddingHorizontal: 24,
    paddingVertical: 10,
    borderRadius: 20,
    backgroundColor: AR_COLORS.accentSoft,
  },
  retryText: {
    color: AR_COLORS.accent,
    fontSize: 14,
    fontWeight: "600",
  },
  longShot: {
    position: "absolute",
    left: 0,
    top: 0,
    zIndex: -1,
    backgroundColor: AR_COLORS.bg,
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
  pageIndicator: {
    color: AR_COLORS.faint,
    fontSize: 12,
  },
  saveBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 40,
    paddingHorizontal: 10,
  },
  saveText: {
    color: AR_COLORS.accent,
    fontSize: 14,
    fontWeight: "600",
  },
});
