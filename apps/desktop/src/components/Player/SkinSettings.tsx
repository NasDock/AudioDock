import { FormatPainterOutlined } from "@ant-design/icons";
import {
  TrackingEvent as TE,
  TrackingFeature as TF,
} from "@soundx/services";
import { Modal } from "antd";
import React, { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { trackEvent } from "../../services/tracking";
import { rgba } from "../../hooks/useCoverDominantColor";
import type { Rgb } from "../../hooks/useCoverDominantColor";
import { usePlayerStore } from "../../store/player";
import {
  PLAYER_SKIN_DEFAULTS,
  usePlayerSkinStore,
  type CoverStyle,
  type LyricsAlign,
} from "../../store/playerSkin";
import { StyledCover } from "./CoverStyles";
import styles from "./SkinSettings.module.less";

const STYLE_OPTIONS: { value: CoverStyle; labelKey: string }[] = [
  { value: "square", labelKey: "player.styleDefault" },
  { value: "vinyl", labelKey: "player.styleVinyl" },
  { value: "cd", labelKey: "player.styleCd" },
  { value: "cassette", labelKey: "player.styleCassette" },
  { value: "polaroid", labelKey: "player.stylePolaroid" },
  { value: "ambient", labelKey: "player.styleAmbient" },
];

const ALIGN_OPTIONS: { value: LyricsAlign; labelKey: string; icon: string }[] =
  [
    {
      value: "left",
      labelKey: "player.alignLeft",
      icon: "M3 4h18v2H3zM3 9h12v2H3zM3 14h18v2H3zM3 19h10v2H3z",
    },
    {
      value: "center",
      labelKey: "player.alignCenter",
      icon: "M3 4h18v2H3zM6 9h12v2H6zM3 14h18v2H3zM7 19h10v2H7z",
    },
    {
      value: "right",
      labelKey: "player.alignRight",
      icon: "M3 4h18v2H3zM9 9h12v2H9zM3 14h18v2H3zM11 19h10v2H11z",
    },
  ];

/** 取色未就绪时的中性强调色 */
const FALLBACK_ACCENT = "rgb(140, 120, 220)";
/** 预览按 0.72 缩放：歌词字号 12~28px → 预览 8.6~20.2px，与真实播放页比例一致 */
const PREVIEW_LYRICS_SCALE = 0.72;

const formatTime = (sec: number) => {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const total = Math.floor(sec);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

interface SkinSettingsProps {
  className?: string;
  /** 预览用封面（高清档） */
  coverUri?: string;
  /** 低档占位封面（命中列表缓存，预览首帧不黑屏） */
  placeholderUri?: string;
  /** 封面主题色（useCoverDominantColor 提供） */
  accentColor?: Rgb | null;
  title?: string;
  artist?: string;
  album?: string;
  /** 已解析歌词，用于预览当前行 */
  lyrics?: { time: number; text: string }[];
}

/**
 * 播放详情页皮肤设置（内置插件层）：
 * 播放器样式（默认/黑胶/CD/卡带/拍立得/沉浸光晕）、歌词对齐、歌词字号。
 *
 * 形态：居中弹窗，左侧用**当前封面**实时渲染播放页（所选样式 + 模糊封面背景 + 主题色罩层
 * + 迷你歌词/进度/播控），右侧样式卡片本身也是「该样式 × 当前封面」的小预览，
 * 悬停即预览、点击才应用。歌词对齐/字号的改动同步反映在左侧预览上。
 *
 * 与 VIP 用户插件走同一套 --ad-detail-* 变量，用户插件优先级更高；
 * 弹窗恒为暗色玻璃态（播放详情页本身恒暗，与 antd 明暗主题无关）。
 */
const SkinSettings: React.FC<SkinSettingsProps> = ({
  className,
  coverUri,
  placeholderUri,
  accentColor,
  title,
  artist,
  album,
  lyrics,
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  /** 悬停预览的样式（null = 显示已应用样式） */
  const [hoverStyle, setHoverStyle] = useState<CoverStyle | null>(null);
  const {
    coverStyle,
    lyricsAlign,
    lyricsFontSize,
    setCoverStyle,
    setLyricsAlign,
    setLyricsFontSize,
  } = usePlayerSkinStore();

  // 预览里的播控与进度：直接读播放器 store，与真实播放态同步
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const currentTime = usePlayerStore((s) => s.currentTime);
  const duration = usePlayerStore((s) => s.duration);
  const play = usePlayerStore((s) => s.play);
  const pause = usePlayerStore((s) => s.pause);
  const next = usePlayerStore((s) => s.next);
  const prev = usePlayerStore((s) => s.prev);

  const activeStyle = hoverStyle ?? coverStyle;
  const activeLabel = t(
    STYLE_OPTIONS.find((o) => o.value === activeStyle)?.labelKey ??
      "player.styleDefault",
  );

  const accentCss = accentColor
    ? `rgb(${accentColor.r}, ${accentColor.g}, ${accentColor.b})`
    : FALLBACK_ACCENT;
  const tintBg = accentColor
    ? `linear-gradient(155deg, ${rgba(accentColor, 0.42)} 0%, ${rgba(
        accentColor,
        0.1,
      )} 52%, rgba(0, 0, 0, 0.42) 100%)`
    : "linear-gradient(155deg, rgba(0, 0, 0, 0.3) 0%, rgba(0, 0, 0, 0.55) 100%)";

  const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;

  /** 预览歌词：取当前行前 1 行起的 4 行，当前行高亮（与播放页一致的定位规则） */
  const previewLines = useMemo(() => {
    if (!lyrics || lyrics.length === 0) return [];
    let index = lyrics.findIndex((line) => line.time > currentTime) - 1;
    if (index === -2) index = -1;
    else if (index === -1) index = lyrics.length - 1;
    const start = Math.max(0, index - 1);
    return lyrics.slice(start, start + 4).map((line, i) => ({
      text: line.text,
      active: start + i === index,
    }));
  }, [lyrics, currentTime]);

  const close = () => {
    setHoverStyle(null);
    setOpen(false);
  };

  const applyStyle = (value: CoverStyle) => {
    trackEvent({
      feature: TF.THEME,
      eventName: TE.THEME_SKIN_CHANGE,
      metadata: { setting: "coverStyle", value },
    });
    setCoverStyle(value);
  };

  const handleGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[
      e.key as "ArrowRight" | "ArrowDown" | "ArrowLeft" | "ArrowUp"
    ];
    if (!dir) return;
    e.preventDefault();
    const index = STYLE_OPTIONS.findIndex((o) => o.value === coverStyle);
    const nextStyle =
      STYLE_OPTIONS[
        (index + dir + STYLE_OPTIONS.length) % STYLE_OPTIONS.length
      ].value;
    applyStyle(nextStyle);
    setHoverStyle(null);
    // 焦点跟随选中项（radiogroup 只有选中项 tabindex=0）
    requestAnimationFrame(() => {
      e.currentTarget
        .querySelector<HTMLButtonElement>(`[data-style="${nextStyle}"]`)
        ?.focus();
    });
  };

  const handleReset = () => {
    setHoverStyle(null);
    setCoverStyle(PLAYER_SKIN_DEFAULTS.coverStyle);
    setLyricsAlign(PLAYER_SKIN_DEFAULTS.lyricsAlign);
    setLyricsFontSize(PLAYER_SKIN_DEFAULTS.lyricsFontSize);
  };

  return (
    <>
      <FormatPainterOutlined
        className={className}
        style={{ fontSize: 20 }}
        onClick={() => setOpen(true)}
      />
      <Modal
        open={open}
        onCancel={close}
        footer={null}
        closable={false}
        centered
        width={960}
        // 全屏播放详情页是 zIndex 1100 的 Drawer，弹窗必须高于它
        zIndex={1200}
        // antd v5 的弹窗样式是 CSS-in-JS（特异性高于普通 class），
        // 这里用内联 styles 覆盖，确保圆角/内边距/背景不被默认样式吃掉
        styles={{
          content: {
            padding: 0,
            borderRadius: 22,
            overflow: "hidden",
            background: "rgba(26, 26, 32, 0.94)",
            border: "1px solid rgba(255, 255, 255, 0.1)",
            boxShadow: "0 40px 120px rgba(0, 0, 0, 0.55)",
            backdropFilter: "blur(44px) saturate(1.5)",
            WebkitBackdropFilter: "blur(44px) saturate(1.5)",
          },
          body: { padding: 0 },
        }}
      >
        {/* 仅打开时渲染：避免 6 个样式实例（含光晕 rAF）在后台常驻 */}
        {open ? (
          <div
            className={styles.wrap}
            style={{ ["--skin-accent" as string]: accentCss }}
          >
            {/* ───────── 左：实时预览舞台 ───────── */}
            <section className={styles.pv} aria-label={t("player.skinPreview")}>
              <div
                className={styles.pvBg}
                style={
                  // 必须带引号：未加引号的 url() 遇到括号会解析失败，背景图整条被丢弃
                  coverUri ? { backgroundImage: `url("${coverUri}")` } : undefined
                }
              />
              <div className={styles.pvTint} style={{ background: tintBg }} />
              <div className={styles.pvTop}>
                <span className={styles.chip}>
                  <i
                    className={styles.chipDot}
                    style={{ background: accentCss }}
                  />
                  {t("player.skinPreview")} · {activeLabel}
                </span>
                <span className={styles.chipGhost}>
                  {t("player.skinPreviewFromCover")}
                </span>
              </div>
              <div className={styles.pvMain}>
                <div className={styles.pvCover}>
                  <StyledCover
                    style={activeStyle}
                    uri={coverUri}
                    placeholderUri={placeholderUri}
                    size={200}
                    isPlaying={isPlaying}
                    title={title}
                    artist={artist}
                    accentColor={accentColor}
                  />
                </div>
                <div className={styles.pvInfo}>
                  <div className={styles.pvTitle}>{title || "No Track"}</div>
                  <div className={styles.pvArtist}>
                    {[artist, album].filter(Boolean).join(" · ")}
                  </div>
                  <div
                    className={styles.pvLyrics}
                    style={{
                      textAlign: lyricsAlign,
                      fontSize: `${Math.round(lyricsFontSize * PREVIEW_LYRICS_SCALE * 10) / 10}px`,
                    }}
                  >
                    {previewLines.length > 0 ? (
                      previewLines.map((line, i) => (
                        <p key={i} className={line.active ? styles.on : ""}>
                          {line.text}
                        </p>
                      ))
                    ) : (
                      <p>{t("player.skinNoLyrics")}</p>
                    )}
                  </div>
                </div>
              </div>
              <div className={styles.pvFoot}>
                <div className={styles.pvBar}>
                  <i style={{ width: `${progress * 100}%` }} />
                </div>
                <div className={styles.pvCtl}>
                  <span className={styles.pvTime}>
                    {formatTime(currentTime)} / {formatTime(duration)}
                  </span>
                  <div className={styles.pvBtns}>
                    <button
                      type="button"
                      onClick={() => prev()}
                      aria-label={t("player.skinPrevTrack")}
                    >
                      <svg viewBox="0 0 24 24">
                        <path d="M6 5h2v14H6zM20 5v14L9 12z" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className={styles.play}
                      onClick={() => (isPlaying ? pause() : play())}
                      aria-label={
                        isPlaying ? t("player.skinPause") : t("player.skinPlay")
                      }
                    >
                      <svg viewBox="0 0 24 24">
                        <path
                          d={
                            isPlaying
                              ? "M7 5h4v14H7zM13 5h4v14h-4z"
                              : "M8 5v14l11-7z"
                          }
                        />
                      </svg>
                    </button>
                    <button
                      type="button"
                      onClick={() => next()}
                      aria-label={t("player.skinNextTrack")}
                    >
                      <svg viewBox="0 0 24 24">
                        <path d="M16 5h2v14h-2zM4 5v14l11-7z" />
                      </svg>
                    </button>
                  </div>
                  <span className={styles.pvTime} style={{ textAlign: "right" }}>
                    &nbsp;
                  </span>
                </div>
              </div>
            </section>

            {/* ───────── 右：设置面板 ───────── */}
            <section className={styles.panel}>
              <header className={styles.panelHead}>
                <div>
                  <h2>{t("player.playerStyle")}</h2>
                  <div className={styles.sub}>{t("player.skinHoverHint")}</div>
                </div>
                <button
                  type="button"
                  className={styles.iconBtn}
                  onClick={close}
                  aria-label={t("player.skinClose")}
                >
                  <svg viewBox="0 0 24 24">
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </header>

              <div className={styles.panelBody}>
                <section>
                  <div className={styles.secHead}>
                    <span className={styles.secTitle}>
                      {t("player.playerStyle")}
                    </span>
                    <span className={styles.secHint}>
                      {t("player.skinCoverHint", {
                        count: STYLE_OPTIONS.length,
                      })}
                    </span>
                  </div>
                  <div
                    className={styles.grid}
                    role="radiogroup"
                    aria-label={t("player.playerStyle")}
                    onKeyDown={handleGridKeyDown}
                    onPointerLeave={() => setHoverStyle(null)}
                  >
                    {STYLE_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className={styles.card}
                        role="radio"
                        aria-checked={option.value === coverStyle}
                        tabIndex={option.value === coverStyle ? 0 : -1}
                        data-style={option.value}
                        onClick={() => applyStyle(option.value)}
                        onPointerEnter={() => setHoverStyle(option.value)}
                      >
                        <span className={styles.thumb}>
                          <StyledCover
                            style={option.value}
                            uri={coverUri}
                            placeholderUri={placeholderUri}
                            size={68}
                            // 卡片缩略图恒静止：只有左侧预览跟随播放态，
                            // 避免 6 份光晕 rAF 同时跑
                            isPlaying={false}
                            title={title}
                            artist={artist}
                            accentColor={accentColor}
                          />
                        </span>
                        <span className={styles.name}>
                          {t(option.labelKey)}
                        </span>
                        <span className={styles.badge}>
                          <svg viewBox="0 0 24 24">
                            <path d="M5 12.5l5 5L19 7.5" />
                          </svg>
                        </span>
                      </button>
                    ))}
                  </div>
                </section>

                <section>
                  <div className={styles.secHead}>
                    <span className={styles.secTitle}>
                      {t("player.skinLyrics")}
                    </span>
                    <span className={styles.secHint}>
                      {t("player.skinLyricsHint")}
                    </span>
                  </div>
                  <div className={styles.row}>
                    <span className={styles.rowLabel}>
                      {t("player.skinAlign")}
                    </span>
                    <div
                      className={styles.seg}
                      role="radiogroup"
                      aria-label={t("player.lyricsAlign")}
                    >
                      {ALIGN_OPTIONS.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={option.value === lyricsAlign}
                          tabIndex={option.value === lyricsAlign ? 0 : -1}
                          onClick={() => setLyricsAlign(option.value)}
                        >
                          <svg viewBox="0 0 24 24">
                            <path d={option.icon} />
                          </svg>
                          {t(option.labelKey)}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className={styles.row}>
                    <span className={styles.rowLabel}>
                      {t("player.skinFontSize")}
                    </span>
                    <div className={styles.sliderWrap}>
                      <input
                        type="range"
                        min={12}
                        max={28}
                        step={1}
                        value={lyricsFontSize}
                        aria-label={t("player.lyricsFontSize")}
                        onChange={(e) => setLyricsFontSize(+e.target.value)}
                      />
                      <output>{lyricsFontSize}px</output>
                    </div>
                  </div>
                </section>
              </div>

              <footer className={styles.panelFoot}>
                <span className={styles.footNote}>
                  {t("player.skinSavedHint")}
                </span>
                <div className={styles.footBtns}>
                  <button
                    type="button"
                    className={styles.btn}
                    onClick={handleReset}
                  >
                    {t("player.skinReset")}
                  </button>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    onClick={close}
                  >
                    {t("player.skinDone")}
                  </button>
                </div>
              </footer>
            </section>
          </div>
        ) : null}
      </Modal>
    </>
  );
};

export default SkinSettings;
