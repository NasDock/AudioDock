/**
 * 年度收听报告视觉常量。
 *
 * 每页一个低饱和柔彩底色（ins 风），文字按底色深浅自动切换。
 * 通过 Context 传给所有卡片组件，保证截图时整页配色一致。
 */
import { createContext, useContext } from "react";

export interface PagePalette {
  bg: string;
  /** 柔光装饰色（半透明） */
  glow: string;
  text: string;
  sub: string;
  faint: string;
  accent: string;
  accentSoft: string;
  bar: string;
  divider: string;
  /** 深色底 = true，封面等深色页用 */
  dark: boolean;
}

const darkPalette = (bg: string, glow: string, accent: string): PagePalette => ({
  bg,
  glow,
  text: "#FFFFFF",
  sub: "rgba(255,255,255,0.72)",
  faint: "rgba(255,255,255,0.42)",
  accent,
  accentSoft: `${accent}33`,
  bar: "rgba(255,255,255,0.12)",
  divider: "rgba(255,255,255,0.12)",
  dark: true,
});

const lightPalette = (bg: string, glow: string, accent: string): PagePalette => ({
  bg,
  glow,
  text: "#2C2A35",
  sub: "#666273",
  faint: "#9B97A6",
  accent,
  accentSoft: `${accent}22`,
  bar: "rgba(60,50,80,0.10)",
  divider: "rgba(60,50,80,0.08)",
  dark: false,
});

/** 一页一个柔彩底色，顺序与 buildReportPages 一致 */
export const PAGE_PALETTES: PagePalette[] = [
  darkPalette("#1A1733", "#7B6CFF55", "#E9C46A"), // 封面：深蓝紫
  lightPalette("#FDEDE8", "#FFB39A55", "#D96B4F"), // 总量：蜜桃
  lightPalette("#E8F0FD", "#7FA8FF55", "#4A72C4"), // 月度：柔蓝
  lightPalette("#FFF3D6", "#FFD16655", "#B8860B"), // 时段：奶油黄
  lightPalette("#E6F4EA", "#7BD8A055", "#3E8E5A"), // 星期：薄荷绿
  lightPalette("#F2E8FC", "#C79AFF55", "#8B5CB8"), // 专辑：薰衣草
  lightPalette("#FFE9EE", "#FF9BB055", "#C4567A"), // 艺人：樱花粉
  lightPalette("#E2F5F7", "#7FD6DF55", "#3B8C96"), // 单曲：青瓷
  lightPalette("#FFF0E4", "#FFBE8555", "#C17432"), // 构成：杏色
  lightPalette("#EDEAF8", "#A99BF055", "#6E5CB0"), // 年度之最：淡紫
  lightPalette("#F3F2F0", "#C9C4BC55", "#7A7268"), // 数据说明：雾灰
];

const ReportThemeContext = createContext<PagePalette>(PAGE_PALETTES[0]);
export const ReportThemeProvider = ReportThemeContext.Provider;
export const useReportTheme = () => useContext(ReportThemeContext);

export const AR_LAYOUT = {
  horizontalPadding: 28,
  topPadding: 72,
  bottomPadding: 56,
};

export const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 毫秒 → 「X 小时 Y 分钟」 */
export const formatDuration = (ms: number): string => {
  const totalMinutes = Math.round(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes} 分钟`;
  if (minutes === 0) return `${hours} 小时`;
  return `${hours} 小时 ${minutes} 分钟`;
};

/** 毫秒 → 分钟（整数，至少 1） */
export const toMinutes = (ms: number): number => Math.max(1, Math.round(ms / 60000));

/** ISO 时间 → 「MM-DD HH:mm」，按报告时区换算 */
export const formatDateTime = (iso: string | null, tzOffsetMinutes: number): string => {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const shifted = new Date(date.getTime() + tzOffsetMinutes * 60000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(
    shifted.getUTCHours(),
  )}:${pad(shifted.getUTCMinutes())}`;
};
