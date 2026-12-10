import { Image } from "expo-image";
import React from "react";
import { StyleSheet, Text, View, type ViewStyle } from "react-native";
import { getImageSource } from "../../utils/image";
import { AR_COLORS, AR_LAYOUT } from "./theme";

/**
 * 单页容器：每页自带背景色，captureRef 截图时不会带上页面外的底色。
 */
export const ReportPageShell: React.FC<{
  children: React.ReactNode;
  style?: ViewStyle;
}> = ({ children, style }) => (
  <View style={[styles.page, style]}>
    <View style={styles.pageInner}>{children}</View>
  </View>
);

export const PageKicker: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Text style={styles.kicker}>{children}</Text>
);

export const PageTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Text style={styles.title}>{children}</Text>
);

export const PageNarrative: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Text style={styles.narrative}>{children}</Text>
);

export const PageFootnote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Text style={styles.footnote}>{children}</Text>
);

export const StatTile: React.FC<{ value: string; label: string }> = ({ value, label }) => (
  <View style={styles.statTile}>
    <Text style={styles.statValue}>{value}</Text>
    <Text style={styles.statLabel}>{label}</Text>
  </View>
);

export const StatRow: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <View style={styles.statRow}>{children}</View>
);

/** 竖向柱状图（纯 View 实现，无第三方图表库，避免截图时未渲染） */
export const VerticalBars: React.FC<{
  values: number[];
  labels: string[];
  highlightIndex?: number;
  height?: number;
  /** 每隔多少根显示一个标签，24 小时图传 6 */
  labelStep?: number;
}> = ({ values, labels, highlightIndex = -1, height = 160, labelStep = 1 }) => {
  const max = Math.max(1, ...values);
  return (
    <View>
      <View style={[styles.vBars, { height }]}>
        {values.map((value, index) => {
          const ratio = value / max;
          return (
            <View key={index} style={styles.vBarSlot}>
              <View
                style={[
                  styles.vBar,
                  {
                    height: Math.max(value > 0 ? 3 : 1, ratio * (height - 8)),
                    backgroundColor:
                      index === highlightIndex
                        ? AR_COLORS.accent
                        : value > 0
                          ? AR_COLORS.blue
                          : AR_COLORS.bar,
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
            <Text style={styles.vBarLabel}>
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
}> = ({ items, color = AR_COLORS.blue }) => {
  const max = Math.max(1, ...items.map((item) => item.value));
  return (
    <View style={styles.hBars}>
      {items.map((item, index) => (
        <View key={index} style={styles.hBarRow}>
          <Text style={styles.hBarLabel}>{item.label}</Text>
          <View style={styles.hBarTrack}>
            <View
              style={[
                styles.hBarFill,
                {
                  width: `${Math.max(item.value > 0 ? 2 : 0, (item.value / max) * 100)}%`,
                  backgroundColor: color,
                },
              ]}
            />
          </View>
          <Text style={styles.hBarValue}>{item.valueText}</Text>
        </View>
      ))}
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
}> = ({ index, title, subtitle, right, cover, showCover = true, showIndex = true }) => (
  <View style={styles.rankRow}>
    {showIndex && (
      <Text style={[styles.rankIndex, index < 3 && { color: AR_COLORS.accent }]}>
        {index + 1}
      </Text>
    )}
    {showCover && (
      <Image
        source={getImageSource(cover, undefined, 200)}
        style={styles.rankCover}
        contentFit="cover"
        transition={0}
      />
    )}
    <View style={styles.rankText}>
      <Text style={styles.rankTitle} numberOfLines={1}>
        {title}
      </Text>
      {!!subtitle && (
        <Text style={styles.rankSubtitle} numberOfLines={1}>
          {subtitle}
        </Text>
      )}
    </View>
    {!!right && <Text style={styles.rankRight}>{right}</Text>}
  </View>
);

/** 通用「标签 + 名称 + 描述」块，用于年度之最 */
export const HighlightBlock: React.FC<{
  label: string;
  title: string;
  description?: string | null;
}> = ({ label, title, description }) => (
  <View style={styles.highlight}>
    <Text style={styles.highlightLabel}>{label}</Text>
    <Text style={styles.highlightTitle} numberOfLines={2}>
      {title}
    </Text>
    {!!description && <Text style={styles.highlightDesc}>{description}</Text>}
  </View>
);

const styles = StyleSheet.create({
  page: {
    flex: 1,
    backgroundColor: AR_COLORS.bg,
  },
  pageInner: {
    flex: 1,
    paddingHorizontal: AR_LAYOUT.horizontalPadding,
    paddingTop: AR_LAYOUT.topPadding,
    paddingBottom: AR_LAYOUT.bottomPadding,
    justifyContent: "center",
  },
  kicker: {
    color: AR_COLORS.accent,
    fontSize: 13,
    letterSpacing: 2,
    marginBottom: 10,
  },
  title: {
    color: AR_COLORS.text,
    fontSize: 28,
    fontWeight: "700",
    marginBottom: 14,
  },
  narrative: {
    color: AR_COLORS.sub,
    fontSize: 15,
    lineHeight: 24,
    marginBottom: 20,
  },
  footnote: {
    color: AR_COLORS.faint,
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
    backgroundColor: AR_COLORS.card,
    borderRadius: 16,
    paddingVertical: 18,
    paddingHorizontal: 12,
    alignItems: "center",
  },
  statValue: {
    color: AR_COLORS.text,
    fontSize: 22,
    fontWeight: "700",
  },
  statLabel: {
    color: AR_COLORS.sub,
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
    color: AR_COLORS.faint,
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
    color: AR_COLORS.sub,
    fontSize: 13,
    width: 40,
  },
  hBarTrack: {
    flex: 1,
    height: 10,
    borderRadius: 5,
    backgroundColor: AR_COLORS.bar,
    overflow: "hidden",
  },
  hBarFill: {
    height: "100%",
    borderRadius: 5,
  },
  hBarValue: {
    color: AR_COLORS.text,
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
    borderBottomColor: AR_COLORS.divider,
  },
  rankIndex: {
    color: AR_COLORS.faint,
    fontSize: 15,
    fontWeight: "700",
    width: 20,
  },
  rankCover: {
    width: 40,
    height: 40,
    borderRadius: 8,
    backgroundColor: AR_COLORS.cardAlt,
  },
  rankText: {
    flex: 1,
  },
  rankTitle: {
    color: AR_COLORS.text,
    fontSize: 15,
    fontWeight: "600",
  },
  rankSubtitle: {
    color: AR_COLORS.sub,
    fontSize: 12,
    marginTop: 2,
  },
  rankRight: {
    color: AR_COLORS.sub,
    fontSize: 12,
  },
  highlight: {
    backgroundColor: AR_COLORS.card,
    borderRadius: 16,
    padding: 18,
    marginBottom: 12,
  },
  highlightLabel: {
    color: AR_COLORS.accent,
    fontSize: 12,
    letterSpacing: 1,
    marginBottom: 8,
  },
  highlightTitle: {
    color: AR_COLORS.text,
    fontSize: 18,
    fontWeight: "700",
  },
  highlightDesc: {
    color: AR_COLORS.sub,
    fontSize: 13,
    marginTop: 6,
  },
});
