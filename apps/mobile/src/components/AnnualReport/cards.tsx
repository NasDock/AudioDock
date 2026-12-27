import { Image } from "expo-image";
import React, { createContext, useContext, useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { getImageSource } from "../../utils/image";
import { AR_LAYOUT, PAGE_PALETTES, ReportThemeProvider, useReportTheme } from "./theme";

/**
 * 入场动画状态：
 * - pending：页面尚未进入视口，停在动画起点（柱高 0 / 列表行透明）
 * - play：页面已进入过，逐项播放一次递进动画，结束后保持终态
 * - off：导出长图等场景，直接渲染终态不播动画
 */
export type ReportEntrance = "pending" | "play" | "off";

const ReportEntranceContext = createContext<ReportEntrance>("off");
const useReportEntrance = () => useContext(ReportEntranceContext);

/** 入场递进节奏（与桌面端保持一致） */
const LIST_GROW_MS = 460;
const LIST_STAGGER_MS = 70;
const BAR_GROW_MS = 560;
const BAR_STAGGER_MS = 24;
const HBAR_GROW_MS = 600;
const HBAR_STAGGER_MS = 70;

/**
 * 整组共用的 0→1 进度值：play 时跑一次 timing；pending 停在 0；off 恒为 1。
 * 各子项用 interpolate 把自己映射到总时长中的 [start, end] 窗口，一次动画驱动整组交错。
 */
const useEntranceProgress = (
  entrance: ReportEntrance,
  durationMs: number,
  delayMs = 0,
  nativeDriver = false,
): Animated.Value => {
  const value = useRef(new Animated.Value(entrance === "off" ? 1 : 0)).current;
  useEffect(() => {
    if (entrance !== "play") {
      value.setValue(entrance === "off" ? 1 : 0);
      return;
    }
    value.setValue(0);
    const animation = Animated.timing(value, {
      toValue: 1,
      duration: durationMs,
      delay: delayMs,
      easing: Easing.out(Easing.cubic),
      // height / width 是布局属性不能用 native driver；单页几十个节点开销可控
      useNativeDriver: nativeDriver,
    });
    animation.start();
    return () => animation.stop();
  }, [entrance, durationMs, delayMs, nativeDriver, value]);
  return value;
};

/** 第 index 项在总时长里的归一化 [start, end] 生长窗口 */
const staggerWindow = (index: number, count: number, growMs: number, staggerMs: number) => {
  const total = growMs + Math.max(0, count - 1) * staggerMs;
  const start = (index * staggerMs) / total;
  const end = Math.min(1, (index * staggerMs + growMs) / total);
  return { start, end, total };
};

/**
 * 单页容器：注入该页配色 + 柔光装饰，captureRef 截图会把背景一起截进去。
 */
export const ReportPageShell: React.FC<{
  children: React.ReactNode;
  paletteIndex: number;
  entrance?: ReportEntrance;
  style?: ViewStyle;
}> = ({ children, paletteIndex, entrance = "off", style }) => {
  const palette = PAGE_PALETTES[paletteIndex % PAGE_PALETTES.length];
  return (
    <ReportThemeProvider value={palette}>
      <ReportEntranceContext.Provider value={entrance}>
        <View style={[styles.page, { backgroundColor: palette.bg }, style]}>
          {/* ins 风柔光：两团低透明度色块，让纯色底有层次 */}
          <View
            pointerEvents="none"
            style={[
              styles.glow,
              {
                backgroundColor: palette.glow,
                width: 320,
                height: 320,
                top: -90,
                right: -110,
              },
            ]}
          />
          <View
            pointerEvents="none"
            style={[
              styles.glow,
              {
                backgroundColor: palette.glow,
                width: 240,
                height: 240,
                bottom: -80,
                left: -90,
              },
            ]}
          />
          <View style={styles.pageInner}>{children}</View>
        </View>
      </ReportEntranceContext.Provider>
    </ReportThemeProvider>
  );
};

export const PageKicker: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const theme = useReportTheme();
  return <Text style={[styles.kicker, { color: theme.accent }]}>{children}</Text>;
};

export const PageTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const theme = useReportTheme();
  return <Text style={[styles.title, { color: theme.text }]}>{children}</Text>;
};

export const PageNarrative: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const theme = useReportTheme();
  return <Text style={[styles.narrative, { color: theme.sub }]}>{children}</Text>;
};

export const PageFootnote: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const theme = useReportTheme();
  return <Text style={[styles.footnote, { color: theme.faint }]}>{children}</Text>;
};

export const StatTile: React.FC<{ value: string; label: string }> = ({ value, label }) => {
  const theme = useReportTheme();
  return (
    <View style={[styles.statTile, { backgroundColor: theme.bar }]}>
      <Text style={[styles.statValue, { color: theme.text }]}>{value}</Text>
      <Text style={[styles.statLabel, { color: theme.sub }]}>{label}</Text>
    </View>
  );
};

export const StatRow: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <View style={styles.statRow}>{children}</View>
);

/** 竖向柱状图（纯 View 实现，无第三方图表库，避免截图时未渲染） */
export const VerticalBars: React.FC<{
  values: number[];
  labels: string[];
  highlightIndex?: number;
  height?: number;
  labelStep?: number;
}> = ({ values, labels, highlightIndex = -1, height = 160, labelStep = 1 }) => {
  const theme = useReportTheme();
  const entrance = useReportEntrance();
  const max = Math.max(1, ...values);
  const totalMs = BAR_GROW_MS + Math.max(0, values.length - 1) * BAR_STAGGER_MS;
  const progress = useEntranceProgress(entrance, totalMs);
  return (
    <View>
      <View style={[styles.vBars, { height }]}>
        {values.map((value, index) => {
          const ratio = value / max;
          const target = Math.max(value > 0 ? 3 : 1, ratio * (height - 8));
          const { start, end } = staggerWindow(index, values.length, BAR_GROW_MS, BAR_STAGGER_MS);
          const animatedHeight = progress.interpolate({
            inputRange: [start, end],
            outputRange: [0, target],
            extrapolate: "clamp",
          });
          return (
            <View key={index} style={styles.vBarSlot}>
              <Animated.View
                style={[
                  styles.vBar,
                  {
                    height: animatedHeight,
                    backgroundColor:
                      index === highlightIndex
                        ? theme.accent
                        : value > 0
                          ? theme.sub
                          : theme.bar,
                  },
                ]}
              />
            </View>
          );
        })}
      </View>
      <View style={styles.vBarLabels}>
        {labels.map((label, index) => (
          <View key={index} style={styles.vBarSlot}>
            <Text style={[styles.vBarLabel, { color: theme.faint }]}>
              {index % labelStep === 0 ? label : ""}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
};

/** 横向条形（星期分布、类型占比） */
export const HorizontalBars: React.FC<{
  items: { label: string; value: number; valueText: string }[];
  color?: string;
}> = ({ items, color }) => {
  const theme = useReportTheme();
  const entrance = useReportEntrance();
  const fill = color ?? theme.accent;
  const max = Math.max(1, ...items.map((item) => item.value));
  const totalMs = HBAR_GROW_MS + Math.max(0, items.length - 1) * HBAR_STAGGER_MS;
  const progress = useEntranceProgress(entrance, totalMs);
  return (
    <View style={styles.hBars}>
      {items.map((item, index) => {
        const target = Math.max(item.value > 0 ? 2 : 0, (item.value / max) * 100);
        const { start, end } = staggerWindow(
          index,
          items.length,
          HBAR_GROW_MS,
          HBAR_STAGGER_MS,
        );
        // 宽度按百分比插值：0% → 目标百分比，条形从左向右生长
        const animatedWidth = progress.interpolate({
          inputRange: [start, end],
          outputRange: ["0%", `${target}%`],
          extrapolate: "clamp",
        });
        return (
          <View key={index} style={styles.hBarRow}>
            <Text style={[styles.hBarLabel, { color: theme.sub }]}>{item.label}</Text>
            <View style={[styles.hBarTrack, { backgroundColor: theme.bar }]}>
              <Animated.View
                style={[
                  styles.hBarFill,
                  {
                    width: animatedWidth,
                    backgroundColor: fill,
                  },
                ]}
              />
            </View>
            <Text style={[styles.hBarValue, { color: theme.text }]}>{item.valueText}</Text>
          </View>
        );
      })}
    </View>
  );
};

/** 榜单行：序号 + 封面（可选）+ 主副标题 + 右侧数值 */
export const RankRow: React.FC<{
  index: number;
  title: string;
  subtitle?: string | null;
  right?: string | null;
  cover?: string | null;
  showCover?: boolean;
  showIndex?: boolean;
  /** 头像走圆形（艺人头像），默认方形圆角（专辑 / 单曲封面） */
  roundCover?: boolean;
}> = ({
  index,
  title,
  subtitle,
  right,
  cover,
  showCover = true,
  showIndex = true,
  roundCover = false,
}) => {
  const theme = useReportTheme();
  const entrance = useReportEntrance();
  const progress = useEntranceProgress(entrance, LIST_GROW_MS, index * LIST_STAGGER_MS);
  const animatedRow = {
    opacity: progress,
    transform: [
      {
        translateY: progress.interpolate({
          inputRange: [0, 1],
          outputRange: [14, 0],
          extrapolate: "clamp",
        }),
      },
    ],
  };
  return (
    <Animated.View style={[styles.rankRow, { borderBottomColor: theme.divider }, animatedRow]}>
      {showIndex && (
        <Text style={[styles.rankIndex, { color: index < 3 ? theme.accent : theme.faint }]}>
          {index + 1}
        </Text>
      )}
      {showCover && (
        <Image
          source={getImageSource(cover, undefined, 200)}
          style={[styles.rankCover, roundCover && styles.rankCoverRound]}
          contentFit="cover"
          transition={0}
        />
      )}
      <View style={styles.rankText}>
        <Text style={[styles.rankTitle, { color: theme.text }]} numberOfLines={1}>
          {title}
        </Text>
        {!!subtitle && (
          <Text style={[styles.rankSubtitle, { color: theme.sub }]} numberOfLines={1}>
            {subtitle}
          </Text>
        )}
      </View>
      {!!right && <Text style={[styles.rankRight, { color: theme.sub }]}>{right}</Text>}
    </Animated.View>
  );
};

/** 通用「标签 + 名称 + 描述」块，用于年度之最 */
export const HighlightBlock: React.FC<{
  label: string;
  title: string;
  description?: string | null;
}> = ({ label, title, description }) => {
  const theme = useReportTheme();
  return (
    <View style={[styles.highlight, { backgroundColor: theme.bar }]}>
      <Text style={[styles.highlightLabel, { color: theme.accent }]}>{label}</Text>
      <Text style={[styles.highlightTitle, { color: theme.text }]} numberOfLines={2}>
        {title}
      </Text>
      {!!description && (
        <Text style={[styles.highlightDesc, { color: theme.sub }]}>{description}</Text>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  page: {
    flex: 1,
    overflow: "hidden",
  },
  glow: {
    position: "absolute",
    borderRadius: 999,
  },
  pageInner: {
    flex: 1,
    paddingHorizontal: AR_LAYOUT.horizontalPadding,
    paddingTop: AR_LAYOUT.topPadding,
    paddingBottom: AR_LAYOUT.bottomPadding,
    justifyContent: "center",
  },
  kicker: {
    fontSize: 13,
    letterSpacing: 2,
    marginBottom: 10,
    fontWeight: "600",
  },
  title: {
    fontSize: 28,
    fontWeight: "700",
    marginBottom: 14,
  },
  narrative: {
    fontSize: 15,
    lineHeight: 24,
    marginBottom: 20,
  },
  footnote: {
    fontSize: 12,
    lineHeight: 18,
    marginTop: 18,
  },
  statRow: {
    flexDirection: "row",
    gap: 12,
    marginTop: 8,
  },
  statTile: {
    flex: 1,
    borderRadius: 16,
    paddingVertical: 18,
    paddingHorizontal: 12,
    alignItems: "center",
  },
  statValue: {
    fontSize: 22,
    fontWeight: "700",
  },
  statLabel: {
    fontSize: 12,
    marginTop: 6,
  },
  vBars: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 4,
  },
  vBarSlot: {
    flex: 1,
    alignItems: "center",
  },
  vBar: {
    width: "100%",
    borderRadius: 3,
  },
  vBarLabels: {
    flexDirection: "row",
    gap: 4,
    marginTop: 8,
  },
  vBarLabel: {
    fontSize: 10,
  },
  hBars: {
    gap: 12,
  },
  hBarRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  hBarLabel: {
    fontSize: 13,
    width: 40,
  },
  hBarTrack: {
    flex: 1,
    height: 10,
    borderRadius: 5,
    overflow: "hidden",
  },
  hBarFill: {
    height: "100%",
    borderRadius: 5,
  },
  hBarValue: {
    fontSize: 12,
    width: 64,
    textAlign: "right",
  },
  rankRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rankIndex: {
    fontSize: 15,
    fontWeight: "700",
    width: 20,
  },
  rankCover: {
    width: 40,
    height: 40,
    borderRadius: 8,
  },
  rankCoverRound: {
    borderRadius: 20,
  },
  rankText: {
    flex: 1,
  },
  rankTitle: {
    fontSize: 15,
    fontWeight: "600",
  },
  rankSubtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  rankRight: {
    fontSize: 12,
  },
  highlight: {
    borderRadius: 16,
    padding: 18,
    marginBottom: 12,
  },
  highlightLabel: {
    fontSize: 12,
    letterSpacing: 1,
    marginBottom: 8,
  },
  highlightTitle: {
    fontSize: 18,
    fontWeight: "700",
  },
  highlightDesc: {
    fontSize: 13,
    marginTop: 6,
  },
});
