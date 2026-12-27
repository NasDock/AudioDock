import { Dropdown, Modal, Spin } from "antd";
import { getAnnualReport, type AnnualReport } from "@soundx/services";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { usePlayerStore } from "../../store/player";
import request from "../../https";
import {
  downloadReportCanvas,
  renderReportCanvas,
} from "./canvas";
import { buildReportPages, PAGE_PALETTES } from "./model";
import styles from "./index.module.less";

/**
 * 年度收听报告：全屏竖滑卡片 + 当前页/完整长图导出 + 最常听歌曲 BGM。
 *
 * 口径限制由服务端 notes 返回并单独成页；BGM 独立请求需手动带 token
 * （audio 元素不走 axios 拦截器），主播放器正在播放时不抢音频焦点。
 */
const AnnualReportPage: React.FC = () => {
  const navigate = useNavigate();
  const [report, setReport] = useState<AnnualReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  /** 已进入过的页（粘性）：入场递进动画只播一次，回到该页保持终态不重播 */
  const [revealed, setRevealed] = useState<Record<number, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [bgmPlaying, setBgmPlaying] = useState(false);
  const [bgmMuted, setBgmMuted] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const bgmUrlRef = useRef<string | null>(null);

  const pages = useMemo(() => (report ? buildReportPages(report) : []), [report]);
  const palette = PAGE_PALETTES[pageIndex % PAGE_PALETTES.length];

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const year = new Date().getFullYear();
      const response = await getAnnualReport(year, {
        // getTimezoneOffset 东区为负，取反后与服务端约定一致
        tzOffset: -new Date().getTimezoneOffset(),
        topLimit: 10,
      });
      if (!response || response.code !== 200 || !response.data) {
        throw new Error(response?.message || "获取年度报告失败");
      }
      setReport(response.data);
      setPageIndex(0);
      scrollRef.current?.scrollTo({ top: 0 });
    } catch (e: any) {
      setError(e?.message || "获取年度报告失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 当前页首次进入时标记为已揭示：动画只播一次，回到该页保持终态不重播
  useEffect(() => {
    setRevealed((prev) => (prev[pageIndex] ? prev : { ...prev, [pageIndex]: true }));
  }, [pageIndex]);

  const goToPage = useCallback(
    (index: number) => {
      const target = Math.max(0, Math.min(index, pages.length - 1));
      scrollRef.current?.scrollTo({ top: target * scrollRef.current.clientHeight, behavior: "smooth" });
      setPageIndex(target);
    },
    [pages.length],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowDown" || event.key === "PageDown") goToPage(pageIndex + 1);
      if (event.key === "ArrowUp" || event.key === "PageUp") goToPage(pageIndex - 1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [goToPage, pageIndex]);

  // ---- BGM：单独请求音频 Blob（带 token），避免 audio 元素不走拦截器 ----
  const stopBgm = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.src = "";
    }
    if (bgmUrlRef.current) {
      URL.revokeObjectURL(bgmUrlRef.current);
      bgmUrlRef.current = null;
    }
    setBgmPlaying(false);
  }, []);

  const startBgm = useCallback(async () => {
    const track =
      report?.bgmTrack ??
      report?.topTracks?.find((item) => item.type === "MUSIC" && item.trackId !== null);
    if (!track?.trackId) return;
    try {
      stopBgm();
      // response interceptor 返回 response.data，这里拿到的是 Blob
      const blob = (await request.get(`/track/stream/${track.trackId}`, {
        responseType: "blob",
      })) as unknown as Blob;
      const url = URL.createObjectURL(blob);
      const audio = audioRef.current;
      if (!audio) return;
      bgmUrlRef.current = url;
      audio.src = url;
      audio.loop = true;
      audio.volume = 0.7;
      await audio.play();
      setBgmPlaying(true);
      setBgmMuted(false);
    } catch {
      setBgmPlaying(false);
    }
  }, [report, stopBgm]);

  useEffect(() => {
    if (!report || bgmMuted) return;
    if (usePlayerStore.getState().isPlaying) return;
    void startBgm();
    // 只在报告加载完成后尝试一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report?.generatedAt]);

  useEffect(
    () => () => {
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        audio.src = "";
      }
      if (bgmUrlRef.current) URL.revokeObjectURL(bgmUrlRef.current);
    },
    [],
  );

  const toggleBgm = useCallback(() => {
    if (bgmPlaying) {
      setBgmMuted(true);
      stopBgm();
    } else {
      void startBgm();
    }
  }, [bgmPlaying, startBgm, stopBgm]);

  // ---- 保存图片 ----
  const saveImage = useCallback(
    async (all: boolean) => {
      if (saving || pages.length === 0) return;
      setSaving(true);
      try {
        const canvas = renderReportCanvas(pages, PAGE_PALETTES, all);
        await downloadReportCanvas(
          canvas,
          `AudioDock 年度报告 ${new Date().getFullYear()}${all ? "" : ` 第 ${pageIndex + 1} 页`}`,
        );
      } catch (e: any) {
        Modal.error({ title: "保存失败", content: e?.message || "图片生成失败，请重试" });
      } finally {
        setSaving(false);
      }
    },
    [pageIndex, pages, saving],
  );

  return (
    <div className={styles.root} style={{ backgroundColor: palette.bg }}>
      <audio ref={audioRef} preload="none" />

      {loading && (
        <div className={styles.center}>
          <Spin size="large" />
          <div className={styles.centerText}>正在生成你的年度报告…</div>
        </div>
      )}

      {!loading && error && (
        <div className={styles.center}>
          <div className={styles.centerText}>{error}</div>
          <button className={styles.retry} onClick={() => void load()}>
            重试
          </button>
        </div>
      )}

      {!loading && !error && report && (
        <div
          ref={scrollRef}
          className={styles.scroll}
          onScroll={(event) => {
            const element = event.currentTarget;
            if (element.clientHeight > 0) {
              setPageIndex(Math.round(element.scrollTop / element.clientHeight));
            }
          }}
        >
          {pages.map((page, index) => {
            const current = PAGE_PALETTES[index % PAGE_PALETTES.length];
            return (
              <section
                key={page.key}
                className={`${styles.page} ${revealed[index] ? styles.pageActive : ""}`}
                style={{ backgroundColor: current.bg }}
              >
                <div className={styles.glowTop} style={{ backgroundColor: current.glow }} />
                <div className={styles.glowBottom} style={{ backgroundColor: current.glow }} />
                <div className={styles.pageInner}>
                  <div className={styles.kicker} style={{ color: current.accent }}>
                    {page.kicker}
                  </div>
                  {page.coverYear !== undefined ? (
                    <>
                      <div className={styles.coverYear} style={{ color: current.text }}>
                        {page.coverYear}
                      </div>
                      <div className={styles.coverSubtitle} style={{ color: current.sub }}>
                        {page.coverSubtitle}
                      </div>
                    </>
                  ) : (
                    <>
                      <h1 className={styles.title} style={{ color: current.text }}>
                        {page.title}
                      </h1>
                      {page.narrative && (
                        <p className={styles.narrative} style={{ color: current.sub }}>
                          {page.narrative}
                        </p>
                      )}
                    </>
                  )}

                  {page.stats && (
                    <div className={styles.stats}>
                      {page.stats.map((stat) => (
                        <div
                          key={stat.label}
                          className={styles.statTile}
                          style={{ backgroundColor: current.bar }}
                        >
                          <div className={styles.statValue} style={{ color: current.text }}>
                            {stat.value}
                          </div>
                          <div className={styles.statLabel} style={{ color: current.sub }}>
                            {stat.label}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {page.bars && (
                    <div className={styles.bars}>
                      <div className={styles.barTrack} style={{ height: 180 }}>
                        {page.bars.values.map((value, i) => {
                          const max = Math.max(1, ...page.bars!.values);
                          return (
                            <div key={i} className={styles.barSlot}>
                              <div
                                className={`${styles.bar} ${styles.barGrow}`}
                                style={{
                                  height: Math.max(value > 0 ? 4 : 2, (value / max) * 172),
                                  backgroundColor:
                                    i === page.bars!.highlightIndex
                                      ? current.accent
                                      : value > 0
                                        ? current.sub
                                        : current.bar,
                                  animationDelay: `${i * 24}ms`,
                                }}
                              />
                            </div>
                          );
                        })}
                      </div>
                      <div className={styles.barLabels}>
                        {page.bars.labels.map((label, i) => (
                          <div key={i} className={styles.barSlot}>
                            <span style={{ color: current.faint }}>
                              {i % page.bars!.labelStep === 0 ? label : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {page.hbars && (
                    <div className={styles.hbars}>
                      {page.hbars.map((item, i) => {
                        const max = Math.max(1, ...page.hbars!.map((it) => it.value));
                        return (
                          <div key={i} className={styles.hbarRow}>
                            <span className={styles.hbarLabel} style={{ color: current.sub }}>
                              {item.label}
                            </span>
                            <div className={styles.hbarTrack} style={{ backgroundColor: current.bar }}>
                              <div
                                className={`${styles.hbarFill} ${styles.hbarGrow}`}
                                style={{
                                  width: `${Math.max(
                                    item.value > 0 ? 2 : 0,
                                    (item.value / max) * 100,
                                  )}%`,
                                  backgroundColor: current.accent,
                                  animationDelay: `${i * 70}ms`,
                                }}
                              />
                            </div>
                            <span className={styles.hbarValue} style={{ color: current.text }}>
                              {item.valueText}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {page.ranks && (
                    <div className={styles.ranks}>
                      {page.ranks.map((row, i) => (
                        <div
                          key={`${row.title}-${i}`}
                          className={`${styles.rankRow} ${styles.listItem}`}
                          style={{
                            borderBottomColor: current.divider,
                            animationDelay: `${i * 70}ms`,
                          }}
                        >
                          {row.showIndex && (
                            <span
                              className={styles.rankIndex}
                              style={{ color: i < 3 ? current.accent : current.faint }}
                            >
                              {i + 1}
                            </span>
                          )}
                          {row.showCover && (
                            <span
                              className={`${styles.rankCover} ${row.roundCover ? styles.rankCoverRound : ""}`}
                              style={{ backgroundColor: current.bar }}
                            />
                          )}
                          <div className={styles.rankText}>
                            <div className={styles.rankTitle} style={{ color: current.text }}>
                              {row.title}
                            </div>
                            {row.subtitle && (
                              <div className={styles.rankSubtitle} style={{ color: current.sub }}>
                                {row.subtitle}
                              </div>
                            )}
                          </div>
                          {row.right && (
                            <span className={styles.rankRight} style={{ color: current.sub }}>
                              {row.right}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {page.devices && (
                    <div className={styles.devices}>
                      {page.devices.map((device, i) => (
                        <div
                          key={`${device.name}-${i}`}
                          className={styles.deviceRow}
                          style={{ borderBottomColor: current.divider }}
                        >
                          <span style={{ color: current.text }}>{device.name}</span>
                          <span style={{ color: current.sub }}>{device.value}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {page.highlights && (
                    <div className={styles.highlights}>
                      {page.highlights.map((block, i) => (
                        <div
                          key={i}
                          className={styles.highlight}
                          style={{ backgroundColor: current.bar }}
                        >
                          <div className={styles.highlightLabel} style={{ color: current.accent }}>
                            {block.label}
                          </div>
                          <div className={styles.highlightTitle} style={{ color: current.text }}>
                            {block.title}
                          </div>
                          {block.description && (
                            <div className={styles.highlightDesc} style={{ color: current.sub }}>
                              {block.description}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {page.notes && (
                    <div className={styles.notes}>
                      {page.notes.map((note, i) => (
                        <div key={i} className={styles.noteRow}>
                          <span style={{ color: current.accent }}>•</span>
                          <span style={{ color: current.sub }}>{note}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {page.footnote && !(page.devices && page.key === "composition") && (
                    <p className={styles.footnote} style={{ color: current.faint }}>
                      {page.footnote}
                    </p>
                  )}

                  {page.copyrightNotice && (
                    <p className={styles.copyrightNotice} style={{ color: current.faint }}>
                      {page.copyrightNotice}
                    </p>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <div className={styles.topBar}>
        <button className={styles.iconButton} onClick={() => navigate(-1)} title="返回">
          ←
        </button>
        <div className={styles.pageIndicator}>
          <span style={{ color: palette.faint }}>
            {pageIndex + 1} / {pages.length}
          </span>
          {bgmPlaying && <span style={{ color: palette.accent }}>♫</span>}
        </div>
        <div className={styles.actions}>
          <button className={styles.iconButton} onClick={toggleBgm} title="背景音乐">
            {bgmPlaying ? "♪" : "♩"}
          </button>
          <Dropdown
            menu={{
              items: [
                { key: "current", label: "当前页", onClick: () => void saveImage(false) },
                { key: "all", label: "完整长图", onClick: () => void saveImage(true) },
              ],
            }}
            disabled={saving || !report}
          >
            <button className={styles.saveButton} style={{ color: palette.accent }} disabled={saving}>
              {saving ? "保存中…" : "保存图片"}
            </button>
          </Dropdown>
        </div>
      </div>

      {report && pages.length > 1 && (
        <div className={styles.sideNav}>
          <button
            className={styles.sideButton}
            style={{ color: palette.text }}
            disabled={pageIndex === 0}
            onClick={() => goToPage(pageIndex - 1)}
          >
            ↑
          </button>
          <button
            className={styles.sideButton}
            style={{ color: palette.text }}
            disabled={pageIndex >= pages.length - 1}
            onClick={() => goToPage(pageIndex + 1)}
          >
            ↓
          </button>
        </div>
      )}
    </div>
  );
};

export default AnnualReportPage;
