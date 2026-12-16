import { FormatPainterOutlined } from "@ant-design/icons";
import {
  TrackingEvent as TE,
  TrackingFeature as TF,
} from "@soundx/services";
import { Drawer } from "antd";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { trackEvent } from "../../services/tracking";
import { useLocalVipStatus } from "../../hooks/useUiTheme";
import { useMessage } from "../../context/MessageContext";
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
/** 歌词预览按 0.72 缩放：歌词字号 12~28px → 预览 8.6~20.2px，与真实播放页比例一致 */
const PREVIEW_LYRICS_SCALE = 0.72;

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
  /** 已解析歌词，用于预览当前行 */
  lyrics?: { time: number; text: string }[];
}

/**
 * 播放详情页皮肤设置（内置插件层）：
 * 播放器样式（默认/黑胶/CD/卡带/拍立得/沉浸光晕）、歌词对齐、歌词字号。
 *
 * 形态：**右侧抽屉**（不是居中弹窗 —— 小窗口下弹窗会被压扁，预览与底部按钮都露不全）。
 * - 头部 / 底部操作区固定，中间内容超出时在抽屉内滚动；
 * - 每张样式卡片本身就是「该样式 × 当前封面」的实时预览，点击即应用；
 * - 歌词区只预览**当前行**，对齐与字号的改动即时反映在这行上。
 *
 * 与 VIP 用户插件走同一套 --ad-detail-* 变量，用户插件优先级更高；
 * 抽屉恒为暗色玻璃态（播放详情页本身恒暗，与 antd 明暗主题无关）。
 */
const SkinSettings: React.FC<SkinSettingsProps> = ({
  className,
  coverUri,
  placeholderUri,
  accentColor,
  title,
  artist,
  lyrics,
}) => {
  const { t } = useTranslation();
  const message = useMessage();
  const [open, setOpen] = useState(false);
  const {
    coverStyle,
    lyricsAlign,
    lyricsFontSize,
    previewCoverStyle,
    setCoverStyle,
    setLyricsAlign,
    setLyricsFontSize,
    setPreviewCoverStyle,
  } = usePlayerSkinStore();

  // 动感光晕仅会员可用（与 UI 主题插件同一套会员判定）
  const isVip = useLocalVipStatus();
  // 会员过期/退出后的本地残留 ambient 按默认方形展示与选中
  const selectedStyle: CoverStyle =
    coverStyle === "ambient" && !isVip ? "square" : coverStyle;
  const canUseStyle = (value: CoverStyle) => value !== "ambient" || isVip;

  // 歌词当前行跟随真实播放进度
  const currentTime = usePlayerStore((s) => s.currentTime);

  // 字号滑块埋点去重：原生 range 无「拖动结束」事件，onPointerUp/onKeyUp 只埋最终值一次
  const fontSizeTrackedRef = useRef(lyricsFontSize);
  const commitFontSizeTrack = (value: number) => {
    if (value === fontSizeTrackedRef.current) return;
    fontSizeTrackedRef.current = value;
    trackEvent({
      feature: TF.THEME,
      eventName: TE.THEME_SKIN_CHANGE,
      metadata: { setting: "lyricsFontSize", value },
    });
  };

  const accentCss = accentColor
    ? `rgb(${accentColor.r}, ${accentColor.g}, ${accentColor.b})`
    : FALLBACK_ACCENT;

  /** 当前歌词行：定位规则与播放详情页完全一致 */
  const currentLine = useMemo(() => {
    if (!lyrics || lyrics.length === 0) return null;
    let index = lyrics.findIndex((line) => line.time > currentTime) - 1;
    if (index === -2) index = -1;
    else if (index === -1) index = lyrics.length - 1;
    return index >= 0 ? lyrics[index].text : "";
  }, [lyrics, currentTime]);

  // 关闭/卸载时清掉悬停预览态，避免真实播放详情页停在预览样式
  const close = () => {
    setPreviewCoverStyle(null);
    setOpen(false);
  };

  useEffect(
    () => () => {
      usePlayerSkinStore.getState().setPreviewCoverStyle(null);
    },
    [],
  );

  const applyStyle = (value: CoverStyle) => {
    if (!canUseStyle(value)) {
      message.warning(t("settings.playerThemeVipOnly"));
      return;
    }
    trackEvent({
      feature: TF.THEME,
      eventName: TE.THEME_SKIN_CHANGE,
      metadata: { setting: "coverStyle", value },
    });
    setCoverStyle(value);
    setPreviewCoverStyle(null);
  };

  /**
   * 悬停卡片：临时把该样式同步到背后真实播放详情页 + 卡片自身动画点亮。
   * 预览不受会员限制（非会员也能预览会员样式，仅点击应用时拦截提示）。
   */
  const previewStyle = (value: CoverStyle) => {
    setPreviewCoverStyle(value);
  };

  const handleGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[
      e.key as "ArrowRight" | "ArrowDown" | "ArrowLeft" | "ArrowUp"
    ];
    if (!dir) return;
    e.preventDefault();
    const available = STYLE_OPTIONS.filter((o) => canUseStyle(o.value));
    const current = available.findIndex((o) => o.value === selectedStyle);
    const nextStyle =
      available[
        (current + dir + available.length) % available.length
      ].value;
    applyStyle(nextStyle);
    // 焦点跟随选中项（radiogroup 只有选中项 tabindex=0）。
    // 必须先取下 currentTarget：事件回调返回后 React 会把它置空
    const grid = e.currentTarget;
    requestAnimationFrame(() => {
      grid
        .querySelector<HTMLButtonElement>(`[data-style="${nextStyle}"]`)
        ?.focus();
    });
  };

  const handleReset = () => {
    setPreviewCoverStyle(null);
    setCoverStyle(PLAYER_SKIN_DEFAULTS.coverStyle);
    setLyricsAlign(PLAYER_SKIN_DEFAULTS.lyricsAlign);
    setLyricsFontSize(PLAYER_SKIN_DEFAULTS.lyricsFontSize);
  };

  const previewFontSize =
    Math.round(lyricsFontSize * PREVIEW_LYRICS_SCALE * 10) / 10;

  return (
    <>
      <FormatPainterOutlined
        className={className}
        style={{ fontSize: 20 }}
        onClick={() => setOpen(true)}
      />
      <Drawer
        open={open}
        onClose={close}
        placement="right"
        // 窄窗口下不超出窗口；rc-drawer 对非纯数字字符串原样透传给 CSS
        width="min(420px, 100vw)"
        // 全屏播放详情页是 zIndex 1100 的 Drawer，本抽屉必须高于它
        zIndex={1200}
        // 本组件在全屏详情 Drawer 的 React 树里，rc-drawer 会按嵌套抽屉处理：
        // 打开时通过 context 通知外层 push（外层 Player Drawer 已设 push={false} 防上移）；
        // 这里同样关闭，避免本抽屉的 push 距离向下传递。
        push={false}
        closable={false}
        // 关闭后销毁：避免 6 个封面实例（含光晕 rAF）在后台常驻
        destroyOnHidden
        title={
          <div className={styles.head}>
            <h2>{t("player.playerStyle")}</h2>
            <div className={styles.sub}>{t("player.skinApplyHint")}</div>
          </div>
        }
        extra={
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
        }
        footer={
          <div className={styles.foot}>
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
          </div>
        }
        // antd v5 的抽屉样式是 CSS-in-JS（特异性高于普通 class），
        // 这里用内联 styles 覆盖，确保暗色玻璃态与内边距不被默认样式吃掉
        styles={{
          content: {
            background: "rgba(22, 22, 28, 0.96)",
            borderLeft: "1px solid rgba(255, 255, 255, 0.1)",
            boxShadow: "-24px 0 80px rgba(0, 0, 0, 0.5)",
            backdropFilter: "blur(40px) saturate(1.5)",
            WebkitBackdropFilter: "blur(40px) saturate(1.5)",
            ["--skin-accent" as string]: accentCss,
          } as React.CSSProperties,
          header: {
            padding: "18px 20px 12px",
            borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
            background: "transparent",
          },
          body: {
            padding: "14px 20px 18px",
            background: "transparent",
          },
          footer: {
            padding: "12px 20px",
            borderTop: "1px solid rgba(255, 255, 255, 0.08)",
            background: "transparent",
          },
          // 遮罩略淡：悬停卡片时能看到背后播放详情页实时换样式
          mask: { background: "rgba(0, 0, 0, 0.32)" },
        }}
      >
        <div className={styles.body}>
          {/* ───────── 播放器样式：每张卡片即「该样式 × 当前封面」实时预览 ───────── */}
          <section>
            <div className={styles.secHead}>
              <span className={styles.secTitle}>{t("player.playerStyle")}</span>
              <span className={styles.secHint}>
                {t("player.skinCoverHint", { count: STYLE_OPTIONS.length })}
              </span>
            </div>
            <div
              className={styles.grid}
              role="radiogroup"
              aria-label={t("player.playerStyle")}
              onKeyDown={handleGridKeyDown}
              onMouseLeave={() => setPreviewCoverStyle(null)}
            >
              {STYLE_OPTIONS.map((option) => {
                const vipOnly = option.value === "ambient";
                const hovering = previewCoverStyle === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    className={`${styles.card} ${hovering ? styles.previewing : ""}`}
                    role="radio"
                    aria-checked={option.value === selectedStyle}
                    tabIndex={option.value === selectedStyle ? 0 : -1}
                    data-style={option.value}
                    onClick={() => applyStyle(option.value)}
                    onMouseEnter={() => previewStyle(option.value)}
                    onFocus={() => previewStyle(option.value)}
                    onBlur={() => setPreviewCoverStyle(null)}
                  >
                    <span className={styles.thumb}>
                      <StyledCover
                        style={option.value}
                        uri={coverUri}
                        placeholderUri={placeholderUri}
                        size={68}
                        // 仅悬停/聚焦的那张卡片跑动效（同一时刻最多 1 份 rAF），
                        // 其余卡片恒静止避免 6 份光晕 rAF 同时跑
                        isPlaying={hovering}
                        title={title}
                        artist={artist}
                        accentColor={accentColor}
                      />
                    </span>
                    <span className={styles.name}>
                      {t(option.labelKey)}
                    </span>
                    {vipOnly && (
                      <span
                        className={styles.vipTag}
                        title={t("settings.playerThemeVipOnly")}
                      >
                        <svg viewBox="0 0 24 24" aria-hidden>
                          <path d="M3 8l4.5 3.2L12 5l4.5 6.2L21 8l-1.8 10.5H4.8L3 8z" />
                        </svg>
                        {t("settings.playerThemeVipBadge")}
                      </span>
                    )}
                    <span className={styles.badge}>
                      <svg viewBox="0 0 24 24">
                        <path d="M5 12.5l5 5L19 7.5" />
                      </svg>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* ───────── 歌词：当前行预览 + 对齐 / 字号 ───────── */}
          <section>
            <div className={styles.secHead}>
              <span className={styles.secTitle}>{t("player.skinLyrics")}</span>
              <span className={styles.secHint}>
                {t("player.skinLyricsPreview")}
              </span>
            </div>
            <div
              className={styles.lyricPv}
              style={{
                textAlign: lyricsAlign,
                fontSize: `${previewFontSize}px`,
              }}
            >
              {currentLine === null ? (
                <p className={styles.empty}>{t("player.skinNoLyrics")}</p>
              ) : (
                <p className={currentLine ? styles.on : styles.empty}>
                  {currentLine || "…"}
                </p>
              )}
            </div>
            <div className={styles.row}>
              <span className={styles.rowLabel}>{t("player.skinAlign")}</span>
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
                    onClick={() => {
                      trackEvent({
                        feature: TF.THEME,
                        eventName: TE.THEME_SKIN_CHANGE,
                        metadata: { setting: "lyricsAlign", value: option.value },
                      });
                      setLyricsAlign(option.value);
                    }}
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
                  onPointerUp={(e) => commitFontSizeTrack(+e.currentTarget.value)}
                  onKeyUp={(e) => commitFontSizeTrack(+e.currentTarget.value)}
                />
                <output>{lyricsFontSize}px</output>
              </div>
            </div>
          </section>
        </div>
      </Drawer>
    </>
  );
};

export default SkinSettings;
