import type { AnnualReport } from "@soundx/services";

/**
 * 年度报告页面模型（纯数据，React 渲染与 Canvas 导出共用）。
 *
 * 与 mobile 的 buildReportPages 保持相同的页面顺序、空维度跳过规则与
 * legacy 去名次语义，保证同一份数据在四端的报告口径一致。
 */

export interface PagePalette {
  bg: string;
  glow: string;
  text: string;
  sub: string;
  faint: string;
  accent: string;
  accentSoft: string;
  bar: string;
  divider: string;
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
  darkPalette("#1A1733", "#7B6CFF55", "#E9C46A"),
  lightPalette("#FDEDE8", "#FFB39A55", "#D96B4F"),
  lightPalette("#E8F0FD", "#7FA8FF55", "#4A72C4"),
  lightPalette("#FFF3D6", "#FFD16655", "#B8860B"),
  lightPalette("#E6F4EA", "#7BD8A055", "#3E8E5A"),
  lightPalette("#F2E8FC", "#C79AFF55", "#8B5CB8"),
  lightPalette("#FFE9EE", "#FF9BB055", "#C4567A"),
  lightPalette("#E2F5F7", "#7FD6DF55", "#3B8C96"),
  lightPalette("#FFF0E4", "#FFBE8555", "#C17432"),
  lightPalette("#EDEAF8", "#A99BF055", "#6E5CB0"),
  lightPalette("#F3F2F0", "#C9C4BC55", "#7A7268"),
];

export const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export const formatDuration = (ms: number): string => {
  const totalMinutes = Math.round(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes} 分钟`;
  if (minutes === 0) return `${hours} 小时`;
  return `${hours} 小时 ${minutes} 分钟`;
};

export const toMinutes = (ms: number): number => Math.max(1, Math.round(ms / 60000));

/** ISO 时间 → MM-DD HH:mm，按报告时区换算 */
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

export interface RankRowData {
  title: string;
  subtitle: string | null;
  right: string | null;
  cover: string | null;
  showCover: boolean;
  showIndex: boolean;
  roundCover: boolean;
}

export interface BarChartData {
  values: number[];
  labels: string[];
  highlightIndex: number;
  labelStep: number;
}

export interface HBarItem {
  label: string;
  value: number;
  valueText: string;
}

export interface HighlightData {
  label: string;
  title: string;
  description: string;
}

/** 通用页面描述符：React 与 Canvas 都只认这一种结构 */
export interface ReportPage {
  key: string;
  kicker: string;
  title: string;
  narrative?: string;
  footnote?: string;
  coverYear?: number;
  coverSubtitle?: string;
  stats?: { value: string; label: string }[];
  bars?: BarChartData;
  hbars?: HBarItem[];
  ranks?: RankRowData[];
  devices?: { name: string; value: string }[];
  highlights?: HighlightData[];
  notes?: string[];
  copyrightNotice?: string;
}

const TYPE_LABELS: Record<string, string> = { MUSIC: "音乐", AUDIOBOOK: "有声书" };

export const ANNUAL_REPORT_COPYRIGHT_NOTICE =
  "版权与使用提示\n" +
  "本报告的数据分析均在您的 NAS 设备本地完成，音频文件不会上传至服务器进行分析。报告中涉及的音乐作品、歌词、专辑封面、艺人资料及其他相关内容的著作权与相关合法权益，均归原权利人所有。\n" +
  "本报告仅供个人回顾与非商业使用，未经授权，请勿将本报告或其中的相关内容发布至公共平台。用户自行分享或发布的行为属于个人行为，若因此发生侵权或其他法律纠纷，由行为人自行承担相应责任。";

export const buildReportPages = (report: AnnualReport): ReportPage[] => {
  const isLegacy = report.dataSource !== "playEvent";
  const tz = report.timezoneOffsetMinutes;
  const pages: ReportPage[] = [];
  const hasListen = report.totals.listenMs > 0;

  pages.push({
    key: "cover",
    kicker: "AUDIODOCK · 年度收听报告",
    title: "",
    coverYear: report.year,
    coverSubtitle: hasListen ? "你的音乐，这一年" : "这一年还没有收听记录",
    footnote: `生成于 ${formatDateTime(report.generatedAt, tz)}\n向上滑动继续`,
  });

  if (hasListen) {
    const totalDays = Math.floor(report.totals.listenMs / 86400000);
    pages.push({
      key: "totals",
      kicker: "这一年",
      title: `你一共听了\n${formatDuration(report.totals.listenMs)}`,
      narrative:
        totalDays > 0
          ? `相当于连续 ${totalDays} 天不间断地播放。`
          : "平均到每个活跃日，都有一段属于自己的时间。",
      stats: [
        { value: `${report.totals.activeDays}`, label: "活跃天数" },
        { value: `${report.totals.distinctAlbums}`, label: "专辑" },
        { value: `${report.totals.segments}`, label: "收听片段" },
      ],
    });

    const monthlyValues = report.monthly.map((item) => item.listenMs);
    const peakMonthIndex = monthlyValues.indexOf(Math.max(...monthlyValues));
    if (monthlyValues.some((value) => value > 0)) {
      pages.push({
        key: "monthly",
        kicker: "月度趋势",
        title: "听歌最多的月份",
        narrative: `${peakMonthIndex + 1} 月是你听歌最多的一个月，共 ${formatDuration(
          monthlyValues[peakMonthIndex],
        )}。`,
        bars: {
          values: monthlyValues,
          labels: report.monthly.map((item) => `${item.month}`),
          highlightIndex: peakMonthIndex,
          labelStep: 1,
        },
      });
    }

    const hourlyValues = report.hourly.map((item) => item.listenMs);
    const peakHourIndex = hourlyValues.indexOf(Math.max(...hourlyValues));
    if (hourlyValues.some((value) => value > 0)) {
      pages.push({
        key: "hourly",
        kicker: "收听时段",
        title: "一天里，你什么时候在听",
        narrative: `${peakHourIndex} 点是你最常听歌的时刻。`,
        bars: {
          values: hourlyValues,
          labels: report.hourly.map((item) => `${item.hour}`),
          highlightIndex: peakHourIndex,
          labelStep: 6,
        },
      });
    }

    const weekdayItems = report.weekday.map((item) => ({
      label: WEEKDAY_LABELS[item.weekday] ?? "",
      value: item.listenMs,
      valueText: formatDuration(item.listenMs),
    }));
    if (weekdayItems.some((item) => item.value > 0)) {
      const peak = weekdayItems.reduce((a, b) => (b.value > a.value ? b : a));
      pages.push({
        key: "weekday",
        kicker: "星期分布",
        title: `${peak.label}听得最多`,
        hbars: weekdayItems,
      });
    }
  }

  if (report.topAlbums.length > 0) {
    pages.push({
      key: "topAlbums",
      kicker: "专辑",
      title: "最常听的专辑",
      ranks: report.topAlbums.slice(0, 6).map((album) => ({
        title: album.name,
        subtitle: album.artist,
        right: `${toMinutes(album.listenMs)} 分钟`,
        cover: album.cover,
        showCover: true,
        showIndex: true,
        roundCover: false,
      })),
    });
  }

  if (report.topArtists.length > 0) {
    pages.push({
      key: "topArtists",
      kicker: "艺人",
      title: isLegacy ? "常听的艺人" : "最常听的艺人",
      ranks: report.topArtists.slice(0, 6).map((artist) => ({
        title: artist.name,
        subtitle: `${artist.distinctTracks} 首曲目`,
        right: isLegacy ? null : `${artist.plays} 次`,
        cover: artist.avatar,
        showCover: !!artist.avatar,
        showIndex: !isLegacy,
        roundCover: true,
      })),
      footnote: isLegacy ? "该数据源下艺人播放次数不可全信，仅按曲目覆盖列出。" : undefined,
    });
  }

  if (report.topTracks.length > 0) {
    pages.push({
      key: "topTracks",
      kicker: "单曲",
      title: report.tracksUnordered ? "常听的单曲" : "最常听的单曲",
      ranks: report.topTracks.slice(0, 6).map((track) => ({
        title: track.name,
        subtitle: track.artist,
        right: report.tracksUnordered ? null : `${track.plays} 次`,
        cover: track.cover,
        showCover: true,
        showIndex: !report.tracksUnordered,
        roundCover: false,
      })),
      footnote: report.tracksUnordered
        ? "该模式下单曲不排名，顺序不代表播放次数。"
        : undefined,
    });
  }

  if (report.byType.length > 0) {
    pages.push({
      key: "composition",
      kicker: "构成",
      title: "你都在听什么",
      hbars: report.byType.map((item) => ({
        label: TYPE_LABELS[item.type] ?? item.type,
        value: item.listenMs,
        valueText: formatDuration(item.listenMs),
      })),
      devices:
        report.byDevice.length > 0
          ? report.byDevice.slice(0, 4).map((device) => ({
              name: device.deviceName,
              value: `${device.plays} 条记录`,
            }))
          : undefined,
      footnote: report.byDevice.length > 0 ? "收听设备" : undefined,
    });
  }

  const { firstAlbum, latestNightTrack, earliestMorningTrack } = report.extremes;
  if (firstAlbum || latestNightTrack || earliestMorningTrack) {
    const highlights: HighlightData[] = [];
    if (firstAlbum) {
      highlights.push({
        label: "第一张专辑",
        title: firstAlbum.name,
        description: [firstAlbum.artist, formatDateTime(firstAlbum.firstListenedAt, tz)]
          .filter(Boolean)
          .join(" · "),
      });
    }
    if (latestNightTrack) {
      highlights.push({
        label: "最晚的深夜",
        title: latestNightTrack.name,
        description: [
          latestNightTrack.artist,
          formatDateTime(latestNightTrack.lastPlayedAt, tz),
        ]
          .filter(Boolean)
          .join(" · "),
      });
    }
    if (earliestMorningTrack) {
      highlights.push({
        label: "最早的清晨",
        title: earliestMorningTrack.name,
        description: [
          earliestMorningTrack.artist,
          formatDateTime(earliestMorningTrack.lastPlayedAt, tz),
        ]
          .filter(Boolean)
          .join(" · "),
      });
    }
    pages.push({
      key: "extremes",
      kicker: "年度之最",
      title: "属于你的几个瞬间",
      highlights,
    });
  }

  pages.push({
    key: "notes",
    kicker: "关于这份报告",
    title: "数据说明",
    notes:
      report.notes.length > 0
        ? report.notes
        : ["本报告基于端上播放事件统计，时长、播放次数与播完判定均为实测值。"],
    footnote: `统计区间：${
      formatDateTime(report.coverage.listen.from, tz) || "—"
    } 至 ${formatDateTime(report.coverage.listen.to, tz) || "—"}\n仅统计 AudioDock 原生曲库`,
    copyrightNotice: ANNUAL_REPORT_COPYRIGHT_NOTICE,
  });

  return pages;
};
