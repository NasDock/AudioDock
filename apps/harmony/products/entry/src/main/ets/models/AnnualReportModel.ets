import type {
  AnnualReportDto, AnnualReportAlbumDto, AnnualReportArtistDto, AnnualReportTrackDto,
} from 'features_network';

/**
 * 年报页面模型（ArkTS 版）。
 * 与 desktop/mini 的 model.ts 保持同一套页面顺序、空维度跳过与 legacy 去名次语义。
 * 注意 ArkTS 禁用对象展开、解构与 any，所有对象字面量都必须有显式接口。
 */

export interface ArPalette {
  bg: string;
  glow: string;
  text: string;
  sub: string;
  faint: string;
  accent: string;
  bar: string;
  divider: string;
  dark: boolean;
}

function darkPalette(bg: string, glow: string, accent: string): ArPalette {
  const p: ArPalette = {
    bg: bg,
    glow: glow,
    text: '#FFFFFF',
    sub: 'rgba(255,255,255,0.72)',
    faint: 'rgba(255,255,255,0.42)',
    accent: accent,
    bar: 'rgba(255,255,255,0.12)',
    divider: 'rgba(255,255,255,0.12)',
    dark: true,
  };
  return p;
}

function lightPalette(bg: string, glow: string, accent: string): ArPalette {
  const p: ArPalette = {
    bg: bg,
    glow: glow,
    text: '#2C2A35',
    sub: '#666273',
    faint: '#9B97A6',
    accent: accent,
    bar: 'rgba(60,50,80,0.10)',
    divider: 'rgba(60,50,80,0.08)',
    dark: false,
  };
  return p;
}

export const AR_PALETTES: ArPalette[] = [
  darkPalette('#1A1733', '#7B6CFF55', '#E9C46A'),
  lightPalette('#FDEDE8', '#FFB39A55', '#D96B4F'),
  lightPalette('#E8F0FD', '#7FA8FF55', '#4A72C4'),
  lightPalette('#FFF3D6', '#FFD16655', '#B8860B'),
  lightPalette('#E6F4EA', '#7BD8A055', '#3E8E5A'),
  lightPalette('#F2E8FC', '#C79AFF55', '#8B5CB8'),
  lightPalette('#FFE9EE', '#FF9BB055', '#C4567A'),
  lightPalette('#E2F5F7', '#7FD6DF55', '#3B8C96'),
  lightPalette('#FFF0E4', '#FFBE8555', '#C17432'),
  lightPalette('#EDEAF8', '#A99BF055', '#6E5CB0'),
  lightPalette('#F3F2F0', '#C9C4BC55', '#7A7268'),
];

export const AR_WEEKDAYS: string[] = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export const AR_COPYRIGHT_NOTICE: string =
  '版权与使用提示\n' +
  '本报告的数据分析均在您的 NAS 设备本地完成，音频文件不会上传至服务器进行分析。报告中涉及的音乐作品、歌词、专辑封面、艺人资料及其他相关内容的著作权与相关合法权益，均归原权利人所有。\n' +
  '本报告仅供个人回顾与非商业使用，未经授权，请勿将本报告或其中的相关内容发布至公共平台。用户自行分享或发布的行为属于个人行为，若因此发生侵权或其他法律纠纷，由行为人自行承担相应责任。';

export interface ArStat {
  value: string;
  label: string;
}

export interface ArBars {
  values: number[];
  labels: string[];
  highlightIndex: number;
  labelStep: number;
}

export interface ArHBar {
  label: string;
  value: number;
  valueText: string;
}

export interface ArRank {
  title: string;
  subtitle: string;
  right: string;
  showIndex: boolean;
}

export interface ArHighlight {
  label: string;
  title: string;
  description: string;
}

/** 通用页面描述符：ArkUI 渲染只用这一种结构 */
export interface ArPage {
  key: string;
  kicker: string;
  title: string;
  narrative: string;
  footnote: string;
  coverYear: number;
  coverSubtitle: string;
  isCover: boolean;
  stats: ArStat[];
  bars: ArBars | null;
  hbars: ArHBar[];
  ranks: ArRank[];
  devices: ArHBar[];
  highlights: ArHighlight[];
  notes: string[];
  copyrightNotice: string;
  showDeviceTitle: boolean;
}

function emptyPage(key: string, kicker: string, title: string): ArPage {
  const page: ArPage = {
    key: key,
    kicker: kicker,
    title: title,
    narrative: '',
    footnote: '',
    coverYear: 0,
    coverSubtitle: '',
    isCover: false,
    stats: [],
    bars: null,
    hbars: [],
    ranks: [],
    devices: [],
    highlights: [],
    notes: [],
    copyrightNotice: '',
    showDeviceTitle: false,
  };
  return page;
}

export function arFormatDuration(ms: number): string {
  const totalMinutes: number = Math.round(ms / 60000);
  const hours: number = Math.floor(totalMinutes / 60);
  const minutes: number = totalMinutes % 60;
  if (hours <= 0) return `${minutes} 分钟`;
  if (minutes === 0) return `${hours} 小时`;
  return `${hours} 小时 ${minutes} 分钟`;
}

export function arToMinutes(ms: number): number {
  const minutes: number = Math.round(ms / 60000);
  return minutes < 1 ? 1 : minutes;
}

export function arFormatDateTime(iso: string, tzOffsetMinutes: number): string {
  if (iso.length === 0) return '';
  const date: Date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const shifted: Date = new Date(date.getTime() + tzOffsetMinutes * 60000);
  const pad = (n: number): string => (n < 10 ? `0${n}` : `${n}`);
  return `${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}

function arMax(values: number[]): number {
  let max: number = 1;
  for (let i = 0; i < values.length; i++) {
    if (values[i] > max) max = values[i];
  }
  return max;
}

function arDescription(artist: string | null, time: string): string {
  if (artist !== null && artist.length > 0) return `${artist} · ${time}`;
  return time;
}

function hasPositive(values: number[]): boolean {
  for (let i = 0; i < values.length; i++) {
    if (values[i] > 0) return true;
  }
  return false;
}

function firstRank(albums: AnnualReportAlbumDto[], isLegacy: boolean): ArRank[] {
  const rows: ArRank[] = [];
  const limit: number = albums.length < 6 ? albums.length : 6;
  for (let i = 0; i < limit; i++) {
    const album = albums[i];
    const row: ArRank = {
      title: album.name,
      subtitle: album.artist === null ? '' : album.artist,
      right: `${arToMinutes(album.listenMs)} 分钟`,
      showIndex: !isLegacy,
    };
    rows.push(row);
  }
  return rows;
}

function artistRanks(artists: AnnualReportArtistDto[], isLegacy: boolean): ArRank[] {
  const rows: ArRank[] = [];
  const limit: number = artists.length < 6 ? artists.length : 6;
  for (let i = 0; i < limit; i++) {
    const artist = artists[i];
    const row: ArRank = {
      title: artist.name,
      subtitle: `${artist.distinctTracks} 首曲目`,
      right: isLegacy ? '' : `${artist.plays} 次`,
      showIndex: !isLegacy,
    };
    rows.push(row);
  }
  return rows;
}

function trackRanks(tracks: AnnualReportTrackDto[], unordered: boolean): ArRank[] {
  const rows: ArRank[] = [];
  const limit: number = tracks.length < 6 ? tracks.length : 6;
  for (let i = 0; i < limit; i++) {
    const track = tracks[i];
    const row: ArRank = {
      title: track.name,
      subtitle: track.artist === null ? '' : track.artist,
      right: unordered ? '' : `${track.plays} 次`,
      showIndex: !unordered,
    };
    rows.push(row);
  }
  return rows;
}

export function buildArPages(report: AnnualReportDto): ArPage[] {
  const pages: ArPage[] = [];
  const isLegacy: boolean = report.dataSource !== 'playEvent';
  const tz: number = report.timezoneOffsetMinutes;
  const hasListen: boolean = report.totals.listenMs > 0;

  const cover = emptyPage('cover', 'AUDIODOCK · 年度收听报告', '');
  cover.isCover = true;
  cover.coverYear = report.year;
  cover.coverSubtitle = hasListen ? '你的音乐，这一年' : '这一年还没有收听记录';
  cover.footnote = `生成于 ${arFormatDateTime(report.generatedAt, tz)}\n向上滑动继续`;
  pages.push(cover);

  if (hasListen) {
    const totalDays: number = Math.floor(report.totals.listenMs / 86400000);
    const totals = emptyPage('totals', '这一年', `你一共听了\n${arFormatDuration(report.totals.listenMs)}`);
    totals.narrative = totalDays > 0
      ? `相当于连续 ${totalDays} 天不间断地播放。`
      : '平均到每个活跃日，都有一段属于自己的时间。';
    const days: ArStat = { value: `${report.totals.activeDays}`, label: '活跃天数' };
    const albums: ArStat = { value: `${report.totals.distinctAlbums}`, label: '专辑' };
    const segments: ArStat = { value: `${report.totals.segments}`, label: '收听片段' };
    totals.stats.push(days, albums, segments);
    pages.push(totals);

    const monthlyValues: number[] = report.monthly.map((item): number => item.listenMs);
    if (hasPositive(monthlyValues)) {
      const monthly = emptyPage('monthly', '月度趋势', '听歌最多的月份');
      const labels: string[] = report.monthly.map((item): string => `${item.month}`);
      const bars: ArBars = {
        values: monthlyValues,
        labels: labels,
        highlightIndex: monthlyValues.indexOf(arMax(monthlyValues)),
        labelStep: 1,
      };
      monthly.bars = bars;
      const peak: number = bars.highlightIndex + 1;
      monthly.narrative = `${peak} 月是你听歌最多的一个月，共 ${arFormatDuration(monthlyValues[bars.highlightIndex])}。`;
      pages.push(monthly);
    }

    const hourlyValues: number[] = report.hourly.map((item): number => item.listenMs);
    if (hasPositive(hourlyValues)) {
      const hourly = emptyPage('hourly', '收听时段', '一天里，你什么时候在听');
      const labels: string[] = report.hourly.map((item): string => `${item.hour}`);
      const bars: ArBars = {
        values: hourlyValues,
        labels: labels,
        highlightIndex: hourlyValues.indexOf(arMax(hourlyValues)),
        labelStep: 6,
      };
      hourly.bars = bars;
      hourly.narrative = `${bars.highlightIndex} 点是你最常听歌的时刻。`;
      pages.push(hourly);
    }

    const weekBars: ArHBar[] = report.weekday.map((item): ArHBar => {
      const bar: ArHBar = {
        label: AR_WEEKDAYS[item.weekday],
        value: item.listenMs,
        valueText: arFormatDuration(item.listenMs),
      };
      return bar;
    });
    if (weekBars.length > 0 && hasPositive(weekBars.map((item): number => item.value))) {
      let peak = weekBars[0];
      for (let i = 1; i < weekBars.length; i++) {
        if (weekBars[i].value > peak.value) peak = weekBars[i];
      }
      const weekday = emptyPage('weekday', '星期分布', `${peak.label}听得最多`);
      weekday.hbars = weekBars;
      pages.push(weekday);
    }
  }

  if (report.topAlbums.length > 0) {
    const albumPage = emptyPage('topAlbums', '专辑', '最常听的专辑');
    albumPage.ranks = firstRank(report.topAlbums, isLegacy);
    pages.push(albumPage);
  }

  if (report.topArtists.length > 0) {
    const artistPage = emptyPage('topArtists', '艺人', isLegacy ? '常听的艺人' : '最常听的艺人');
    artistPage.ranks = artistRanks(report.topArtists, isLegacy);
    if (isLegacy) artistPage.footnote = '该数据源下艺人播放次数不可全信，仅按曲目覆盖列出。';
    pages.push(artistPage);
  }

  if (report.topTracks.length > 0) {
    const trackPage = emptyPage('topTracks', '单曲', report.tracksUnordered ? '常听的单曲' : '最常听的单曲');
    trackPage.ranks = trackRanks(report.topTracks, report.tracksUnordered);
    if (report.tracksUnordered) trackPage.footnote = '该模式下单曲不排名，顺序不代表播放次数。';
    pages.push(trackPage);
  }

  if (report.byType.length > 0) {
    const composition = emptyPage('composition', '构成', '你都在听什么');
    composition.hbars = report.byType.map((item): ArHBar => {
      const bar: ArHBar = {
        label: item.type === 'MUSIC' ? '音乐' : item.type === 'AUDIOBOOK' ? '有声书' : item.type,
        value: item.listenMs,
        valueText: arFormatDuration(item.listenMs),
      };
      return bar;
    });
    composition.devices = report.byDevice.slice(0, 4).map((item): ArHBar => {
      const bar: ArHBar = {
        label: item.deviceName,
        value: item.plays,
        valueText: `${item.plays} 条记录`,
      };
      return bar;
    });
    composition.showDeviceTitle = composition.devices.length > 0;
    pages.push(composition);
  }

  const extremes = report.extremes;
  if (extremes.firstAlbum !== null || extremes.latestNightTrack !== null || extremes.earliestMorningTrack !== null) {
    const extremePage = emptyPage('extremes', '年度之最', '属于你的几个瞬间');
    if (extremes.firstAlbum !== null) {
      const block: ArHighlight = {
        label: '第一张专辑',
        title: extremes.firstAlbum.name,
        description: arDescription(extremes.firstAlbum.artist, arFormatDateTime(extremes.firstAlbum.firstListenedAt, tz)),
      };
      extremePage.highlights.push(block);
    }
    if (extremes.latestNightTrack !== null) {
      const block: ArHighlight = {
        label: '最晚的深夜',
        title: extremes.latestNightTrack.name,
        description: arDescription(extremes.latestNightTrack.artist, arFormatDateTime(extremes.latestNightTrack.lastPlayedAt, tz)),
      };
      extremePage.highlights.push(block);
    }
    if (extremes.earliestMorningTrack !== null) {
      const block: ArHighlight = {
        label: '最早的清晨',
        title: extremes.earliestMorningTrack.name,
        description: arDescription(extremes.earliestMorningTrack.artist, arFormatDateTime(extremes.earliestMorningTrack.lastPlayedAt, tz)),
      };
      extremePage.highlights.push(block);
    }
    pages.push(extremePage);
  }

  const notes = emptyPage('notes', '关于这份报告', '数据说明');
  if (report.notes.length > 0) {
    notes.notes = report.notes;
  } else {
    notes.notes.push('本报告基于端上播放事件统计，时长、播放次数与播完判定均为实测值。');
  }
  const from: string = arFormatDateTime(report.coverage.listen.from === null ? '' : report.coverage.listen.from, tz);
  const to: string = arFormatDateTime(report.coverage.listen.to === null ? '' : report.coverage.listen.to, tz);
  notes.footnote = `统计区间：${from === '' ? '—' : from} 至 ${to === '' ? '—' : to}\n仅统计 AudioDock 原生曲库`;
  notes.copyrightNotice = AR_COPYRIGHT_NOTICE;
  pages.push(notes);

  return pages;
}
