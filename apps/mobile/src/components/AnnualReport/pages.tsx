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
} from "./cards";
import {
  AR_COLORS,
  formatDateTime,
  formatDuration,
  toMinutes,
  WEEKDAY_LABELS,
} from "./theme";

export interface ReportPageDescriptor {
  key: string;
  render: (opts: { showCover: boolean }) => React.ReactNode;
}

const TYPE_LABELS: Record<string, string> = {
  MUSIC: "音乐",
  AUDIOBOOK: "有声书",
};

/**
 * 组装报告页面。
 *
 * - 口径限制（`report.notes`）**单独成页**，不在其他页底部用小字标注，
 *   避免降级版数据被当成精确数据阅读。
 * - 完全没有收听数据时只保留封面 + 说明页。
 * - legacy 模式下单曲 / 艺人不可排名，页面标题与行内数值都去掉名次语义。
 */
export const buildReportPages = (report: AnnualReport): ReportPageDescriptor[] => {
  const isLegacy = report.dataSource === "legacy";
  const tz = report.timezoneOffsetMinutes;
  const pages: ReportPageDescriptor[] = [];

  const hasListen = report.totals.listenMs > 0;

  // 1. 封面
  pages.push({
    key: "cover",
    render: () => (
      <ReportPageShell>
        <PageKicker>AUDIODOCK · 年度收听报告</PageKicker>
        <Text style={styles.coverYear}>{report.year}</Text>
        <Text style={styles.coverSubtitle}>
          {hasListen ? "你的音乐，这一年" : "这一年还没有收听记录"}
        </Text>
        <PageFootnote>
          生成于 {formatDateTime(report.generatedAt, tz)}
          {"\n"}向上滑动继续
        </PageFootnote>
      </ReportPageShell>
    ),
  });

  if (hasListen) {
    // 2. 总量
    const totalDays = Math.floor(report.totals.listenMs / 86400000);
    pages.push({
      key: "totals",
      render: () => (
        <ReportPageShell>
          <PageKicker>这一年</PageKicker>
          <PageTitle>你一共听了{"\n"}{formatDuration(report.totals.listenMs)}</PageTitle>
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

    // 3. 月度趋势
    const monthlyValues = report.monthly.map((item) => item.listenMs);
    const peakMonthIndex = monthlyValues.indexOf(Math.max(...monthlyValues));
    if (monthlyValues.some((value) => value > 0)) {
      pages.push({
        key: "monthly",
        render: () => (
          <ReportPageShell>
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

    // 4. 24 小时时段
    const hourlyValues = report.hourly.map((item) => item.listenMs);
    const peakHourIndex = hourlyValues.indexOf(Math.max(...hourlyValues));
    if (hourlyValues.some((value) => value > 0)) {
      pages.push({
        key: "hourly",
        render: () => (
          <ReportPageShell>
            <PageKicker>收听时段</PageKicker>
            <PageTitle>一天里，你什么时候在听</PageTitle>
            <PageNarrative>
              {peakHourIndex >= 0
                ? `${peakHourIndex} 点是你最常听歌的时刻。`
                : ""}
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

    // 5. 星期分布
    const weekdayItems = report.weekday.map((item) => ({
      label: WEEKDAY_LABELS[item.weekday] ?? "",
      value: item.listenMs,
      valueText: formatDuration(item.listenMs),
    }));
    if (weekdayItems.some((item) => item.value > 0)) {
      const peakWeekday = weekdayItems.reduce((a, b) => (b.value > a.value ? b : a));
      pages.push({
        key: "weekday",
        render: () => (
          <ReportPageShell>
            <PageKicker>星期分布</PageKicker>
            <PageTitle>{peakWeekday.label}听得最多</PageTitle>
            <HorizontalBars items={weekdayItems} />
          </ReportPageShell>
        ),
      });
    }
  }

  // 6. Top 专辑
  if (report.topAlbums.length > 0) {
    pages.push({
      key: "topAlbums",
      render: ({ showCover }) => (
        <ReportPageShell>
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

  // 7. Top 艺人
  if (report.topArtists.length > 0) {
    pages.push({
      key: "topArtists",
      render: () => (
        <ReportPageShell>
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
                showCover={false}
                showIndex={!isLegacy}
              />
            ))}
          </View>
          {isLegacy && (
            <PageFootnote>降级数据源下艺人播放次数不可信，仅按曲目覆盖列出。</PageFootnote>
          )}
        </ReportPageShell>
      ),
    });
  }

  // 8. 单曲
  if (report.topTracks.length > 0) {
    pages.push({
      key: "topTracks",
      render: ({ showCover }) => (
        <ReportPageShell>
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

  // 9. 构成（音乐 vs 有声书 + 设备）
  if (report.byType.length > 0) {
    pages.push({
      key: "composition",
      render: () => (
        <ReportPageShell>
          <PageKicker>构成</PageKicker>
          <PageTitle>你都在听什么</PageTitle>
          <HorizontalBars
            items={report.byType.map((item) => ({
              label: TYPE_LABELS[item.type] ?? item.type,
              value: item.listenMs,
              valueText: formatDuration(item.listenMs),
            }))}
            color={AR_COLORS.accent}
          />
          {report.byDevice.length > 0 && (
            <View style={styles.deviceBlock}>
              <Text style={styles.deviceTitle}>收听设备</Text>
              {report.byDevice.slice(0, 4).map((device, index) => (
                <View key={`${device.deviceName}-${index}`} style={styles.deviceRow}>
                  <Text style={styles.deviceName} numberOfLines={1}>
                    {device.deviceName}
                  </Text>
                  <Text style={styles.deviceValue}>{device.plays} 条记录</Text>
                </View>
              ))}
            </View>
          )}
        </ReportPageShell>
      ),
    });
  }

  // 10. 年度之最
  const { firstAlbum, latestNightTrack, earliestMorningTrack } = report.extremes;
  if (firstAlbum || latestNightTrack || earliestMorningTrack) {
    pages.push({
      key: "extremes",
      render: () => (
        <ReportPageShell>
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
              description={[latestNightTrack.artist, formatDateTime(latestNightTrack.lastPlayedAt, tz)]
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

  // 11. 数据说明（口径限制单独成页）
  pages.push({
    key: "notes",
    render: () => (
      <ReportPageShell>
        <PageKicker>关于这份报告</PageKicker>
        <PageTitle>数据说明</PageTitle>
        <View style={styles.notes}>
          {report.notes.length > 0 ? (
            report.notes.map((note, index) => (
              <View key={index} style={styles.noteRow}>
                <Text style={styles.noteDot}>•</Text>
                <Text style={styles.noteText}>{note}</Text>
              </View>
            ))
          ) : (
            <Text style={styles.noteText}>
              本报告基于端上播放事件统计，时长、播放次数与播完判定均为实测值。
            </Text>
          )}
        </View>
        <PageFootnote>
          统计区间：{formatDateTime(report.coverage.listen.from, tz) || "—"} 至{" "}
          {formatDateTime(report.coverage.listen.to, tz) || "—"}
          {"\n"}仅统计 AudioDock 原生曲库
        </PageFootnote>
      </ReportPageShell>
    ),
  });

  return pages;
};

const styles = StyleSheet.create({
  coverYear: {
    color: AR_COLORS.text,
    fontSize: 84,
    fontWeight: "800",
    letterSpacing: -2,
  },
  coverSubtitle: {
    color: AR_COLORS.sub,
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
    color: AR_COLORS.accent,
    fontSize: 12,
    letterSpacing: 1,
    marginBottom: 10,
  },
  deviceRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: AR_COLORS.divider,
  },
  deviceName: {
    color: AR_COLORS.text,
    fontSize: 14,
    flex: 1,
    marginRight: 12,
  },
  deviceValue: {
    color: AR_COLORS.sub,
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
    color: AR_COLORS.accent,
    fontSize: 14,
    lineHeight: 22,
  },
  noteText: {
    color: AR_COLORS.sub,
    fontSize: 14,
    lineHeight: 22,
    flex: 1,
  },
});
