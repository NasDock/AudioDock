/**
 * 年度收听报告视觉常量。
 *
 * 报告页恒为深色（对齐播放详情页的处理）：年报是沉浸式阅读场景，
 * 不跟随系统主题，避免用户浅色模式下截图分享时观感不一致。
 */
export const AR_COLORS = {
  bg: "#0B0B10",
  card: "#16161E",
  cardAlt: "#1E1E28",
  text: "#FFFFFF",
  sub: "#A0A0B0",
  faint: "#5E5E6E",
  accent: "#E9C46A",
  accentSoft: "rgba(233, 196, 106, 0.16)",
  blue: "#6C9BFF",
  blueSoft: "rgba(108, 155, 255, 0.16)",
  bar: "#2A2A36",
  divider: "rgba(255, 255, 255, 0.08)",
};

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
