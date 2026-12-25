import { getAnnualReport, type AnnualReport } from '@soundx/services';
import { Canvas, Swiper, SwiperItem, Text, View } from '@tarojs/components';
import Taro from '@tarojs/taro';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CANVAS_HEIGHT,
  CANVAS_ID,
  CANVAS_WIDTH,
  saveCurrentPage,
} from '../../components/AnnualReport/canvas';
import { buildReportPages, PAGE_PALETTES } from '../../components/AnnualReport/model';
import './index.scss';

/**
 * 年度收听报告：竖向 Swiper 卡片 + 当前页保存相册。
 *
 * 小程序不做 BGM：BackgroundAudioManager 已被主播放器占用，独立 InnerAudioContext
 * 又带不上 Authorization 头，强行播会抢音频焦点。桌面/鸿蒙同理按端能力取舍。
 */
export default function AnnualReport() {
  const [report, setReport] = useState<AnnualReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  /** 已进入过的页（粘性）：入场递进动画只播一次，回到该页保持终态不重播 */
  const [revealed, setRevealed] = useState<Record<number, boolean>>({ 0: true });
  const [saving, setSaving] = useState(false);

  const pages = useMemo(() => (report ? buildReportPages(report) : []), [report]);
  const palette = PAGE_PALETTES[pageIndex % PAGE_PALETTES.length];

  useEffect(() => {
    setRevealed((prev) => (prev[pageIndex] ? prev : { ...prev, [pageIndex]: true }));
  }, [pageIndex]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await getAnnualReport(new Date().getFullYear(), {
        // 东区 getTimezoneOffset 为负，取反后与服务端约定一致
        tzOffset: -new Date().getTimezoneOffset(),
        topLimit: 10,
      });
      // 服务端异常包成 HTTP 200 + body code，必须校验 code
      if (!response || response.code !== 200 || !response.data) {
        throw new Error(response?.message || '获取年度报告失败');
      }
      setReport(response.data);
      setPageIndex(0);
    } catch (e: any) {
      setError(e?.message || '获取年度报告失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = useCallback(async () => {
    if (saving || pages.length === 0) return;
    setSaving(true);
    try {
      await saveCurrentPage(pages[pageIndex], PAGE_PALETTES[pageIndex % PAGE_PALETTES.length]);
    } catch (e: any) {
      Taro.showToast({ title: e?.message || '保存失败，请重试', icon: 'none' });
    } finally {
      setSaving(false);
    }
  }, [pageIndex, pages, saving]);

  return (
    <View className='ar-root'>
      {loading && (
        <View className='ar-center'>
          <Text className='ar-center-text'>正在生成你的年度报告…</Text>
        </View>
      )}

      {!loading && error && (
        <View className='ar-center'>
          <Text className='ar-center-text'>{error}</Text>
          <View className='ar-retry' onClick={() => void load()}>
            <Text>重试</Text>
          </View>
        </View>
      )}

      {!loading && !error && report && pages.length > 0 && (
        <Swiper
          className='ar-swiper'
          vertical
          current={pageIndex}
          indicatorDots={false}
          circular={false}
          duration={320}
          onChange={(e) => setPageIndex(e.detail.current)}
        >
          {pages.map((page, index) => {
            const current = PAGE_PALETTES[index % PAGE_PALETTES.length];
            return (
              <SwiperItem key={page.key}>
                <View
                  className={`ar-page ${revealed[index] ? 'ar-page-active' : ''}`}
                  style={{ background: current.bg }}
                >
                  <View className='ar-glow ar-glow-top' style={{ background: current.glow }} />
                  <View className='ar-glow ar-glow-bottom' style={{ background: current.glow }} />
                  <View className='ar-page-inner'>
                    <Text className='ar-kicker' style={{ color: current.accent }}>
                      {page.kicker}
                    </Text>

                    {page.coverYear !== undefined ? (
                      <>
                        <Text className='ar-cover-year' style={{ color: current.text }}>
                          {page.coverYear}
                        </Text>
                        <Text className='ar-cover-subtitle' style={{ color: current.sub }}>
                          {page.coverSubtitle}
                        </Text>
                      </>
                    ) : (
                      <>
                        <Text className='ar-title' style={{ color: current.text }}>
                          {page.title}
                        </Text>
                        {page.narrative && (
                          <Text className='ar-narrative' style={{ color: current.sub }}>
                            {page.narrative}
                          </Text>
                        )}
                      </>
                    )}

                    {page.stats && (
                      <View className='ar-stats'>
                        {page.stats.map((stat) => (
                          <View
                            key={stat.label}
                            className='ar-stat-tile'
                            style={{ background: current.bar }}
                          >
                            <Text className='ar-stat-value' style={{ color: current.text }}>
                              {stat.value}
                            </Text>
                            <Text className='ar-stat-label' style={{ color: current.sub }}>
                              {stat.label}
                            </Text>
                          </View>
                        ))}
                      </View>
                    )}

                    {page.bars && (
                      <View className='ar-bars'>
                        <View className='ar-bar-track'>
                          {page.bars.values.map((value, i) => {
                            const max = Math.max(1, ...page.bars!.values);
                            return (
                              <View key={i} className='ar-bar-slot'>
                                <View
                                  className='ar-bar ar-bar-grow'
                                  style={{
                                    height: `${Math.max(
                                      value > 0 ? 4 : 2,
                                      (value / max) * 150,
                                    )}rpx`,
                                    background:
                                      i === page.bars!.highlightIndex
                                        ? current.accent
                                        : value > 0
                                          ? current.sub
                                          : current.bar,
                                    animationDelay: `${i * 24}ms`,
                                  }}
                                />
                              </View>
                            );
                          })}
                        </View>
                        <View className='ar-bar-labels'>
                          {page.bars.labels.map((label, i) => (
                            <View key={i} className='ar-bar-slot'>
                              <Text style={{ color: current.faint, fontSize: '20rpx' }}>
                                {i % page.bars!.labelStep === 0 ? label : ''}
                              </Text>
                            </View>
                          ))}
                        </View>
                      </View>
                    )}

                    {page.hbars && (
                      <View className='ar-hbars'>
                        {page.hbars.map((item, i) => {
                          const max = Math.max(1, ...page.hbars!.map((it) => it.value));
                          return (
                            <View key={i} className='ar-hbar-row'>
                              <Text className='ar-hbar-label' style={{ color: current.sub }}>
                                {item.label}
                              </Text>
                              <View className='ar-hbar-track' style={{ background: current.bar }}>
                                <View
                                  className='ar-hbar-fill ar-hbar-grow'
                                  style={{
                                    width: `${Math.max(
                                      item.value > 0 ? 2 : 0,
                                      (item.value / max) * 100,
                                    )}%`,
                                    background: current.accent,
                                    animationDelay: `${i * 70}ms`,
                                  }}
                                />
                              </View>
                              <Text className='ar-hbar-value' style={{ color: current.text }}>
                                {item.valueText}
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                    )}

                    {page.ranks && (
                      <View className='ar-ranks'>
                        {page.ranks.map((row, i) => (
                          <View
                            key={`${row.title}-${i}`}
                            className='ar-rank-row ar-list-item'
                            style={{
                              borderBottomColor: current.divider,
                              animationDelay: `${i * 70}ms`,
                            }}
                          >
                            {row.showIndex && (
                              <Text
                                className='ar-rank-index'
                                style={{ color: i < 3 ? current.accent : current.faint }}
                              >
                                {i + 1}
                              </Text>
                            )}
                            {row.showCover && (
                              <View
                                className={`ar-rank-cover ${row.roundCover ? 'ar-rank-cover-round' : ''}`}
                                style={{ background: current.bar }}
                              />
                            )}
                            <View className='ar-rank-text'>
                              <Text className='ar-rank-title' style={{ color: current.text }}>
                                {row.title}
                              </Text>
                              {row.subtitle && (
                                <Text className='ar-rank-subtitle' style={{ color: current.sub }}>
                                  {row.subtitle}
                                </Text>
                              )}
                            </View>
                            {row.right && (
                              <Text className='ar-rank-right' style={{ color: current.sub }}>
                                {row.right}
                              </Text>
                            )}
                          </View>
                        ))}
                      </View>
                    )}

                    {page.devices && (
                      <View className='ar-devices'>
                        {page.devices.map((device, i) => (
                          <View
                            key={`${device.name}-${i}`}
                            className='ar-device-row'
                            style={{ borderBottomColor: current.divider }}
                          >
                            <Text style={{ color: current.text }}>{device.name}</Text>
                            <Text style={{ color: current.sub }}>{device.value}</Text>
                          </View>
                        ))}
                      </View>
                    )}

                    {page.highlights && (
                      <View className='ar-highlights'>
                        {page.highlights.map((block, i) => (
                          <View
                            key={i}
                            className='ar-highlight'
                            style={{ background: current.bar }}
                          >
                            <Text className='ar-highlight-label' style={{ color: current.accent }}>
                              {block.label}
                            </Text>
                            <Text className='ar-highlight-title' style={{ color: current.text }}>
                              {block.title}
                            </Text>
                            {block.description && (
                              <Text className='ar-highlight-desc' style={{ color: current.sub }}>
                                {block.description}
                              </Text>
                            )}
                          </View>
                        ))}
                      </View>
                    )}

                    {page.notes && (
                      <View className='ar-notes'>
                        {page.notes.map((note, i) => (
                          <View key={i} className='ar-note-row'>
                            <Text style={{ color: current.accent }}>•</Text>
                            <Text style={{ color: current.sub }}>{note}</Text>
                          </View>
                        ))}
                      </View>
                    )}

                    {page.footnote && !(page.devices && page.key === 'composition') && (
                      <Text className='ar-footnote' style={{ color: current.faint }}>
                        {page.footnote}
                      </Text>
                    )}

                    {page.copyrightNotice && (
                      <Text className='ar-copyright-notice' style={{ color: current.faint }}>
                        {page.copyrightNotice}
                      </Text>
                    )}
                  </View>
                </View>
              </SwiperItem>
            );
          })}
        </Swiper>
      )}

      <View className='ar-top-bar'>
        <View className='ar-back' onClick={() => Taro.navigateBack()}>
          <Text style={{ color: palette.text, fontSize: '44rpx' }}>‹</Text>
        </View>
        <Text className='ar-page-indicator' style={{ color: palette.faint }}>
          {pageIndex + 1} / {pages.length}
        </Text>
        <View className='ar-save' onClick={() => void handleSave()}>
          <Text style={{ color: palette.accent }}>{saving ? '保存中' : '保存'}</Text>
        </View>
      </View>

      {/* 离屏导出画布：不能 display:none，否则部分机型拿不到绘制结果 */}
      <Canvas
        canvasId={CANVAS_ID}
        className='ar-export-canvas'
        style={{ width: `${CANVAS_WIDTH}px`, height: `${CANVAS_HEIGHT}px` }}
      />
    </View>
  );
}
