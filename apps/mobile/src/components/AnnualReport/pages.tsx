import type { AnnualReport } from "@soundx/services";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  HighlightBlock,
  HorizontalBars,
  PageFootnote,
  PageKicker,
  PageNarrative,
  PageTitle,
  RankRow,
  ReportPageShell,
  StatRow,
  StatTile,
  VerticalBars,
  type ReportEntrance,
} from "./cards";
import {
  formatDateTime,
  formatDuration,
  toMinutes,
  useReportTheme,
  WEEKDAY_LABELS,
  type PagePalette,
} from "./theme";

export interface ReportPageDescriptor {
  key: string;
  /**
   * paletteIndex 由渲染方传入实际页序，保证每页一个柔彩底色。
   * entrance 控制入场递进动画：pending 未进入（停在起点）/ play 已进入（播一次）/ off 导出不播。
   */
  render: (opts: {
    showCover: boolean;
    paletteIndex: number;
    entrance?: ReportEntrance;
  }) => React.ReactNode;
}

const TYPE_LABELS: Record<string, string> = {
  MUSIC: "音乐",
  AUDIOBOOK: "有声书",
};

const ANNUAL_REPORT_COPYRIGHT_NOTICE =
  "版权与使用提示\n" +
  "本报告的数据分析均在您的 NAS 设备本地完成，音频文件不会上传至服务器进行分析。报告中涉及的音乐作品、歌词、专辑封面、艺人资料及其他相关内容的著作权与相关合法权益，均归原权利人所有。\n" +
  "本报告仅供个人回顾与非商业使用，未经授权，请勿将本报告或其中的相关内容发布至公共平台。用户自行分享或发布的行为属于个人行为，若因此发生侵权或其他法律纠纷，由行为人自行承担相应责任。";

const colorOf = (theme: PagePalette, key: keyof PagePalette): string =>
  String(theme[key] ?? "");

/** 封面大年份 */
const CoverYear: React.FC<{ year: number }> = ({ year }) => {
  const theme = useReportTheme();
  return (
    <Text style={[styles.coverYear, { color: colorOf(theme, "text") }]}>{year}</Text>
  );
};

const CoverSubtitle: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const theme = useReportTheme();
  return (
    <Text style={[styles.coverSubtitle, { color: colorOf(theme, "sub") }]}>{children}</Text>
  );
};

/** 构成页：设备列表（颜色走主题） */
const DeviceBlock: React.FC<{ devices: AnnualReport["byDevice"] }> = ({ devices }) => {
  const theme = useReportTheme();
  return (
    <View style={styles.deviceBlock}>
      <Text style={[styles.deviceTitle, { color: colorOf(theme, "accent") }]}>收听设备</Text>
      {devices.slice(0, 4).map((device, index) => (
        <View
          key={`${device.deviceName}-${index}`}
          style={[styles.deviceRow, { borderBottomColor: colorOf(theme, "divider") }]}
        >
          <Text style={[styles.deviceName, { color: colorOf(theme, "text") }]} numberOfLines={1}>
            {device.deviceName}
          </Text>
          <Text style={[styles.deviceValue, { color: colorOf(theme, "sub") }]}>
            {device.plays} 条记录
          </Text>
        </View>
      ))}
    </View>
  );
};

/** 数据说明页的逐条说明 */
const NoteList: React.FC<{ notes: string[] }> = ({ notes }) => {
  const theme = useReportTheme();
  return (
    <View style={styles.notes}>
      {notes.length > 0 ? (
        notes.map((note, index) => (
          <View key={index} style={styles.noteRow}>
            <Text style={[styles.noteDot, { color: colorOf(theme, "accent") }]}>•</Text>
            <Text style={[styles.noteText, { color: colorOf(theme, "sub") }]}>{note}</Text>
          </View>
        ))
      ) : (
        <Text style={[styles.noteText, { color: colorOf(theme, "sub") }]}>
          本报告基于端上播放事件统计，时长、播放次数与播完判定均为实测值。
        </Text>
      )}
    </View>
  );
};

const CopyrightNotice: React.FC = () => {
  const theme = useReportTheme();
  return (
    <Text style={[styles.copyrightNotice, { color: colorOf(theme, "faint") }]}>
      {ANNUAL_REPORT_COPYRIGHT_NOTICE}
    </Text>
  );
};

/**
 * 组装报告页面。
 *
 * - 口径限制（`report.notes`）**单独成页**，不在其他页底部用小字标注。
 * - 完全没有收听数据时只保留封面 + 说明页。
 * - mixed / legacy 模式下单曲 / 艺人不可排名，页面标题与行内数值都去掉名次语义。
 */
export const buildReportPages = (report: AnnualReport): ReportPageDescriptor[] => {
  const isLegacy = report.dataSource !== "playEvent";
  const tz = report.timezoneOffsetMinutes;
  const pages: ReportPageDescriptor[] = [];

  const hasListen = report.totals.listenMs > 0;

  pages.push({
    key: "cover",
    render: ({ paletteIndex, entrance }) => (
      <ReportPageShell paletteIndex={paletteIndex} entrance={entrance}>
        <PageKicker>AUDIODOCK · 年度收听报告</PageKicker>
        <CoverYear year={report.year} />
        <CoverSubtitle>
          {hasListen ? "你的音乐，这一年" : "这一年还没有收听记录"}
        </CoverSubtitle>
        <PageFootnote>
          生成于 {formatDateTime(report.generatedAt, tz)}
          {"\n"}向上滑动继续
        </PageFootnote>
      </ReportPageShell>
    ),
  });

  if (hasListen) {
    const totalDays = Math.floor(report.totals.listenMs / 86400000);
    pages.push({
      key: "totals",
      render: ({ paletteIndex, entrance }) => (
        <ReportPageShell paletteIndex={paletteIndex} entrance={entrance}>
          <PageKicker>这一年</PageKicker>
          <PageTitle>
            你一共听了{"\n"}
            {formatDuration(report.totals.listenMs)}
          </PageTitle>
          <PageNarrative>
            {totalDays > 0
              ? `相当于连续 ${totalDays} 天不间断地播放。`
              : "平均到每个活跃日，都有一段属于自己的时间。"}
          </PageNarrative>
          <StatRow>
            <StatTile value={`${report.totals.activeDays}`} label="活跃天数" />
            <StatTile value={`${report.totals.distinctAlbums}`} label="专辑" />
            <StatTile value={`${report.totals.segments}`} label="收听片段" />
          </StatRow>
        </ReportPageShell>
      ),
    });

    const monthlyValues = report.monthly.map((item) => item.listenMs);
    const peakMonthIndex = monthlyValues.indexOf(Math.max(...monthlyValues));
    if (monthlyValues.some((value) => value > 0)) {
      pages.push({
        key: "monthly",
        render: ({ paletteIndex, entrance }) => (
          <ReportPageShell paletteIndex={paletteIndex} entrance={entrance}>
            <PageKicker>月度趋势</PageKicker>
            <PageTitle>听歌最多的月份</PageTitle>
            <PageNarrative>
              {peakMonthIndex >= 0
                ? `${peakMonthIndex + 1} 月是你听歌最多的一个月，共 ${formatDuration(
                    monthlyValues[peakMonthIndex],
                  )}。`
                : ""}
            </PageNarrative>
            <VerticalBars
              values={monthlyValues}
              labels={report.monthly.map((item) => `${item.month}`)}
              highlightIndex={peakMonthIndex}
            />
          </ReportPageShell>
        ),
      });
    }

    const hourlyValues = report.hourly.map((item) => item.listenMs);
    const peakHourIndex = hourlyValues.indexOf(Math.max(...hourlyValues));
    if (hourlyValues.some((value) => value > 0)) {
      pages.push({
        key: "hourly",
        render: ({ paletteIndex, entrance }) => (
          <ReportPageShell paletteIndex={paletteIndex} entrance={entrance}>
            <PageKicker>收听时段</PageKicker>
            <PageTitle>一天里，你什么时候在听</PageTitle>
            <PageNarrative>
              {peakHourIndex >= 0 ? `${peakHourIndex} 点是你最常听歌的时刻。` : ""}
            </PageNarrative>
            <VerticalBars
              values={hourlyValues}
              labels={report.hourly.map((item) => `${item.hour}`)}
              highlightIndex={peakHourIndex}
              labelStep={6}
              height={170}
            />
          </ReportPageShell>
        ),
      });
    }

    const weekdayItems = report.weekday.map((item) => ({
      label: WEEKDAY_LABELS[item.weekday] ?? "",
      value: item.listenMs,
      valueText: formatDuration(item.listenMs),
    }));
    if (weekdayItems.some((item) => item.value > 0)) {
      const peakWeekday = weekdayItems.reduce((a, b) => (b.value > a.value ? b : a));
      pages.push({
        key: "weekday",
        render: ({ paletteIndex, entrance }) => (
          <ReportPageShell paletteIndex={paletteIndex} entrance={entrance}>
            <PageKicker>星期分布</PageKicker>
            <PageTitle>{peakWeekday.label}听得最多</PageTitle>
            <HorizontalBars items={weekdayItems} />
          </ReportPageShell>
        ),
      });
    }
  }

  if (report.topAlbums.length > 0) {
    pages.push({
      key: "topAlbums",
      render: ({ showCover, paletteIndex, entrance }) => (
        <ReportPageShell paletteIndex={paletteIndex} entrance={entrance}>
          <PageKicker>专辑</PageKicker>
          <PageTitle>最常听的专辑</PageTitle>
          <View style={styles.list}>
            {report.topAlbums.slice(0, 6).map((album, index) => (
              <RankRow
                key={`${album.albumId ?? album.name}-${index}`}
                index={index}
                title={album.name}
                subtitle={album.artist}
                right={`${toMinutes(album.listenMs)} 分钟`}
                cover={album.cover}
                showCover={showCover}
              />
            ))}
          </View>
        </ReportPageShell>
      ),
    });
  }

  if (report.topArtists.length > 0) {
    pages.push({
      key: "topArtists",
      render: ({ paletteIndex, entrance }) => (
        <ReportPageShell paletteIndex={paletteIndex} entrance={entrance}>
          <PageKicker>艺人</PageKicker>
          <PageTitle>{isLegacy ? "常听的艺人" : "最常听的艺人"}</PageTitle>
          <View style={styles.list}>
            {report.topArtists.slice(0, 6).map((artist, index) => (
              <RankRow
                key={`${artist.artistId ?? artist.name}-${index}`}
                index={index}
                title={artist.name}
                subtitle={`${artist.distinctTracks} 首曲目`}
                right={isLegacy ? null : `${artist.plays} 次`}
                cover={artist.avatar}
                showCover={!!artist.avatar}
                showIndex={!isLegacy}
                roundCover
              />
            ))}
          </View>
          {isLegacy && (
            <PageFootnote>该数据源下艺人播放次数不可全信，仅按曲目覆盖列出。</PageFootnote>
          )}
        </ReportPageShell>
      ),
    });
  }

  if (report.topTracks.length > 0) {
    pages.push({
      key: "topTracks",
      render: ({ showCover, paletteIndex, entrance }) => (
        <ReportPageShell paletteIndex={paletteIndex} entrance={entrance}>
          <PageKicker>单曲</PageKicker>
          <PageTitle>{report.tracksUnordered ? "常听的单曲" : "最常听的单曲"}</PageTitle>
          <View style={styles.list}>
            {report.topTracks.slice(0, 6).map((track, index) => (
              <RankRow
                key={`${track.trackId ?? track.name}-${index}`}
                index={index}
                title={track.name}
                subtitle={track.artist}
                right={report.tracksUnordered ? null : `${track.plays} 次`}
                cover={track.cover}
                showCover={showCover}
                showIndex={!report.tracksUnordered}
              />
            ))}
          </View>
          {report.tracksUnordered && (
            <PageFootnote>该模式下单曲不排名，顺序不代表播放次数。</PageFootnote>
          )}
        </ReportPageShell>
      ),
    });
  }

  if (report.byType.length > 0) {
    pages.push({
      key: "composition",
      render: ({ paletteIndex, entrance }) => (
        <ReportPageShell paletteIndex={paletteIndex} entrance={entrance}>
          <PageKicker>构成</PageKicker>
          <PageTitle>你都在听什么</PageTitle>
          <HorizontalBars
            items={report.byType.map((item) => ({
              label: TYPE_LABELS[item.type] ?? item.type,
              value: item.listenMs,
              valueText: formatDuration(item.listenMs),
            }))}
          />
          {report.byDevice.length > 0 && <DeviceBlock devices={report.byDevice} />}
        </ReportPageShell>
      ),
    });
  }

  const { firstAlbum, latestNightTrack, earliestMorningTrack } = report.extremes;
  if (firstAlbum || latestNightTrack || earliestMorningTrack) {
    pages.push({
      key: "extremes",
      render: ({ paletteIndex, entrance }) => (
        <ReportPageShell paletteIndex={paletteIndex} entrance={entrance}>
          <PageKicker>年度之最</PageKicker>
          <PageTitle>属于你的几个瞬间</PageTitle>
          {!!firstAlbum && (
            <HighlightBlock
              label="第一张专辑"
              title={firstAlbum.name}
              description={[firstAlbum.artist, formatDateTime(firstAlbum.firstListenedAt, tz)]
                .filter(Boolean)
                .join(" · ")}
            />
          )}
          {!!latestNightTrack && (
            <HighlightBlock
              label="最晚的深夜"
              title={latestNightTrack.name}
              description={[
                latestNightTrack.artist,
                formatDateTime(latestNightTrack.lastPlayedAt, tz),
              ]
                .filter(Boolean)
                .join(" · ")}
            />
          )}
          {!!earliestMorningTrack && (
            <HighlightBlock
              label="最早的清晨"
              title={earliestMorningTrack.name}
              description={[
                earliestMorningTrack.artist,
                formatDateTime(earliestMorningTrack.lastPlayedAt, tz),
              ]
                .filter(Boolean)
                .join(" · ")}
            />
          )}
        </ReportPageShell>
      ),
    });
  }

  pages.push({
    key: "notes",
    render: ({ paletteIndex, entrance }) => (
      <ReportPageShell paletteIndex={paletteIndex} entrance={entrance}>
        <PageKicker>关于这份报告</PageKicker>
        <PageTitle>数据说明</PageTitle>
        <NoteList notes={report.notes} />
        <PageFootnote>
          统计区间：{formatDateTime(report.coverage.listen.from, tz) || "—"} 至{" "}
          {formatDateTime(report.coverage.listen.to, tz) || "—"}
          {"\n"}仅统计 AudioDock 原生曲库
        </PageFootnote>
        <CopyrightNotice />
      </ReportPageShell>
    ),
  });

  return pages;
};

const styles = StyleSheet.create({
  coverYear: {
    fontSize: 84,
    fontWeight: "800",
    letterSpacing: -2,
  },
  coverSubtitle: {
    fontSize: 20,
    marginTop: 8,
  },
  list: {
    marginTop: 4,
  },
  deviceBlock: {
    marginTop: 28,
  },
  deviceTitle: {
    fontSize: 12,
    letterSpacing: 1,
    marginBottom: 10,
  },
  deviceRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  deviceName: {
    fontSize: 14,
    flex: 1,
    marginRight: 12,
  },
  deviceValue: {
    fontSize: 12,
  },
  notes: {
    gap: 12,
  },
  noteRow: {
    flexDirection: "row",
    gap: 10,
  },
  noteDot: {
    fontSize: 14,
    lineHeight: 22,
  },
  noteText: {
    fontSize: 14,
    lineHeight: 22,
    flex: 1,
  },
  copyrightNotice: {
    fontSize: 10,
    lineHeight: 16,
    marginTop: 16,
  },
});
