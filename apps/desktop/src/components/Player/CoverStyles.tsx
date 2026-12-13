/**
 * 播放页扩展封面样式（1:1 对齐 mobile src/components/CoverStyles.tsx）：
 * CD 镭射光盘 / 复古卡带 / 拍立得 / 沉浸光晕。
 *
 * - cd：整张封面铺满圆盘 + 银色同心反光环 + 中心孔，播放时整盘 8s/圈 旋转；
 * - cassette：主题色外壳 + 浅色标签（小封面 + SIDE A · 60 MIN + 歌名）+ 黑色带窗内
 *   8 辐条双转轴，播放时 3.2s/圈 旋转；
 * - polaroid：三张相纸堆叠（-9°/7°/-2°）+ 底部手写体歌名/歌手/日期（静态，不随播放动）；
 * - ambient：中心圆形封面呼吸 + 三圈主题色光环脉动 + 三块模糊光斑飘移 + 56 根环形
 *   音频频谱条随节奏跳动（本地音律包络，切歌换种子）。
 *
 * 动效：旋转走 CSS animation-play-state（暂停停在当前帧，恢复续转，同 mobile useSpin）；
 * 光晕走 rAF 写 CSS 变量 + 频谱条直写 DOM（不重渲染 React 树），暂停冻结时钟、恢复续接
 * （同 mobile timeRef）。
 * 颜色：cassette / ambient 全部取封面主题色（accentColor，useCoverDominantColor 提供，
 * 未就绪兜底 FALLBACK_ACCENT）。封面统一走 LazyImage（低档占位秒开）。
 * square/vinyl 两种原有样式不在此文件，仍由 Player/index.tsx 直接渲染。
 */
import React, { useEffect, useMemo, useRef } from "react";
import LazyImage from "../LazyImage";
import { barEnergy, beatEnvelope, rhythmSeed } from "../../utils/audioRhythm";
import { sampleRealtimeRhythm } from "../../services/audioAnalyser";
import { rgba, shade, tint } from "../../hooks/useCoverDominantColor";
import type { Rgb } from "../../hooks/useCoverDominantColor";
import type { CoverStyle } from "../../store/playerSkin";
import styles from "./CoverStyles.module.less";

interface ArtProps {
  /** 封面图 URL（resolveArtworkUri 失败时可能为 undefined，LazyImage 自行兜底占位图） */
  uri: string | undefined;
  placeholderUri?: string;
  size: number;
  isPlaying: boolean;
  /** 卡带标签 / 拍立得相纸上的歌名 */
  title?: string;
  /** 拍立得相纸上的歌手名 */
  artist?: string;
  /** 封面主题色（卡带外壳 / 光晕着色，取自 useCoverDominantColor） */
  accentColor?: Rgb | null;
}

/** SVG Defs 的 id 必须每个实例唯一 */
let svgInstanceCounter = 0;
const useSvgId = () => useRef(`cs${++svgInstanceCounter}`).current;

/** 取色未就绪时的中性兜底（与 mobile FALLBACK_ACCENT 一致） */
const FALLBACK_ACCENT: Rgb = { r: 176, g: 128, b: 128 };
const rgbStr = (c: Rgb) => `rgb(${c.r}, ${c.g}, ${c.b})`;

// ─────────────────────────────────────────────────────────────────
// CD 镭射光盘：整张封面作圆盘 + 银色同心反光环 + 中心孔（播放时整盘旋转）
export const CdCover: React.FC<ArtProps> = ({
  uri,
  placeholderUri,
  size,
  isPlaying,
}) => {
  const svgId = useSvgId();
  const c = size / 2;

  return (
    <div
      className={`${styles.cd} ${isPlaying ? styles.playing : ""}`}
      style={{ width: size, height: size }}
    >
      <div className={styles.cdSpin}>
        {/* 封面铺满圆盘 */}
        <LazyImage
          src={uri}
          placeholderSrc={placeholderUri}
          width={size}
          height={size}
          alt=""
          className={styles.cdDisc}
        />
        {/* 银色 CD 同心环：外圈金属反光 + 内圈塑料 + 中心孔（与 mobile SVG 一致） */}
        <svg width={size} height={size} className={styles.overlay}>
          <defs>
            <linearGradient id={`${svgId}-sheen`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#ffffff" stopOpacity={0.9} />
              <stop offset="0.35" stopColor="#c9d2dc" stopOpacity={0.35} />
              <stop offset="0.6" stopColor="#ffffff" stopOpacity={0.7} />
              <stop offset="1" stopColor="#9aa5b1" stopOpacity={0.3} />
            </linearGradient>
          </defs>
          <circle cx={c} cy={c} r={size * 0.18} fill="none" stroke={`url(#${svgId}-sheen)`} strokeWidth={size * 0.055} />
          <circle cx={c} cy={c} r={size * 0.18} fill="none" stroke="#ffffff" strokeOpacity={0.28} strokeWidth={1} />
          <circle cx={c} cy={c} r={size * 0.115} fill="#ffffff" fillOpacity={0.12} />
          <circle cx={c} cy={c} r={size * 0.115} fill="none" stroke="#ffffff" strokeOpacity={0.5} strokeWidth={size * 0.01} />
          <circle cx={c} cy={c} r={size * 0.065} fill="none" stroke="#ffffff" strokeOpacity={0.3} strokeWidth={size * 0.007} />
          <circle cx={c} cy={c} r={size * 0.028} fill="#1b1b1b" stroke="#ffffff" strokeOpacity={0.8} strokeWidth={size * 0.007} />
        </svg>
      </div>
    </div>
  );
};

// ─────────────────────────────────────────────────────────────────
// 复古卡带：外壳/标签/转轴颜色均取封面主题色（播放时转轴旋转）
export const CassetteCover: React.FC<ArtProps> = ({
  uri,
  placeholderUri,
  size,
  isPlaying,
  accentColor,
  title,
}) => {
  const svgId = useSvgId();
  const accent = accentColor ?? FALLBACK_ACCENT;
  // 外壳 = 主题色压暗，标签 = 主题色提亮到近白，转轴 = 主题色提亮，辐条 = 主题色压暗
  const shellLight = rgbStr(shade(accent, 0.52));
  const shellMid = rgbStr(shade(accent, 0.36));
  const shellDark = rgbStr(shade(accent, 0.21));
  const labelBg = rgbStr(tint(accent, 0.86));
  const labelSub = rgbStr(shade(accent, 0.62));
  const labelText = rgbStr(shade(accent, 0.3));
  const reelLight = rgbStr(tint(accent, 0.62));
  const reelMid = rgbStr(tint(accent, 0.34));
  const reelEdge = rgbStr(shade(accent, 0.55));
  const spoke = rgbStr(shade(accent, 0.26));
  const w = size;
  const h = size * 0.65;
  const reelR = size * 0.115;
  const reelY = h * 0.71;

  const reel = (cx: number) => (
    <div
      className={styles.cassetteReel}
      style={{ left: cx - reelR, top: reelY - reelR, width: reelR * 2, height: reelR * 2 }}
      aria-hidden
    >
      <svg width={reelR * 2} height={reelR * 2}>
        <defs>
          <radialGradient id={`${svgId}-reel`} cx="50%" cy="50%" r="50%">
            <stop offset="0" stopColor={reelLight} />
            <stop offset="0.75" stopColor={reelMid} />
            <stop offset="1" stopColor={reelEdge} />
          </radialGradient>
        </defs>
        <circle cx={reelR} cy={reelR} r={reelR} fill={`url(#${svgId}-reel)`} stroke={reelEdge} strokeWidth={1.5} />
        {Array.from({ length: 8 }, (_, i) => (
          <rect
            key={i}
            x={reelR - size * 0.009}
            y={reelR - reelR * 0.82}
            width={size * 0.018}
            height={reelR * 0.6}
            rx={size * 0.004}
            fill={spoke}
            transform={`rotate(${i * 45} ${reelR} ${reelR})`}
          />
        ))}
        <circle cx={reelR} cy={reelR} r={reelR * 0.2} fill={rgbStr(shade(accent, 0.12))} stroke={reelLight} strokeWidth={1.5} />
      </svg>
    </div>
  );

  return (
    <div
      className={`${styles.cassette} ${isPlaying ? styles.playing : ""}`}
      style={{ width: w, height: h }}
    >
      {/* 主题色外壳 + 黑色带窗 */}
      <svg width={w} height={h} className={styles.overlay}>
        <defs>
          <linearGradient id={`${svgId}-shell`} x1="0" y1="0" x2="0.25" y2="1">
            <stop offset="0" stopColor={shellLight} />
            <stop offset="0.45" stopColor={shellMid} />
            <stop offset="1" stopColor={shellDark} />
          </linearGradient>
        </defs>
        <rect x={0} y={0} width={w} height={h} rx={size * 0.045} fill={`url(#${svgId}-shell)`} stroke={shellLight} strokeWidth={1} />
        <rect x={w * 0.12} y={h * 0.47} width={w * 0.76} height={h * 0.44} rx={size * 0.03} fill="#14110e" stroke="#000000" strokeOpacity={0.6} strokeWidth={1} />
        {/* 四角螺丝 */}
        {[
          [w * 0.045, h * 0.1],
          [w * 0.955, h * 0.1],
          [w * 0.045, h * 0.9],
          [w * 0.955, h * 0.9],
        ].map(([sx, sy], i) => (
          <circle key={i} cx={sx} cy={sy} r={size * 0.014} fill={rgbStr(shade(accent, 0.12))} stroke={shellLight} strokeWidth={1} />
        ))}
      </svg>
      {/* 标签：左侧小封面 + SIDE A · 60 MIN + 歌名 */}
      <div
        className={styles.cassetteLabel}
        style={{
          left: w * 0.07,
          top: h * 0.07,
          width: w * 0.86,
          height: h * 0.35,
          paddingLeft: size * 0.022,
          paddingRight: size * 0.022,
          backgroundColor: labelBg,
          borderRadius: size * 0.012,
        }}
      >
        <LazyImage
          src={uri}
          placeholderSrc={placeholderUri}
          width={h * 0.27}
          height={h * 0.27}
          alt=""
          style={{ borderRadius: size * 0.006 }}
        />
        <div className={styles.cassetteLabelText} style={{ marginLeft: size * 0.028 }}>
          <div style={{ fontSize: size * 0.031, color: labelSub, letterSpacing: 1.2 }}>
            SIDE A · 60 MIN
          </div>
          <div
            className={styles.cassetteLabelTitle}
            style={{ fontSize: size * 0.045, color: labelText, marginTop: size * 0.012 }}
          >
            {title || ""}
          </div>
        </div>
      </div>
      {reel(w * 0.31)}
      {reel(w * 0.69)}
    </div>
  );
};

// ─────────────────────────────────────────────────────────────────
// 拍立得：多张相纸堆叠 + 底部歌名 / 歌手 / 日期（静态，不随播放动）
const POLAROID_MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

export const PolaroidCover: React.FC<ArtProps> = ({
  uri,
  placeholderUri,
  size,
  title,
  artist,
}) => {
  const dateLabel = useMemo(() => {
    const d = new Date();
    return `${POLAROID_MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2, "0")}`;
  }, []);
  const photo = size * 0.8;
  const pad = size * 0.045;
  const foot = size * 0.16;

  const paper = (rotate: string, opacity: number, withText: boolean) => (
    <div
      className={styles.polaroidPaper}
      style={{
        backgroundColor: withText ? "#f8f7f3" : "#e9e6dd",
        padding: pad,
        paddingBottom: withText ? 0 : foot,
        borderRadius: size * 0.008,
        transform: `rotate(${rotate})`,
        boxShadow: withText
          ? "0 10px 16px rgba(0, 0, 0, 0.45)"
          : "0 10px 16px rgba(0, 0, 0, 0.25)",
        opacity,
      }}
      aria-hidden={!withText}
    >
      <LazyImage
        src={uri}
        placeholderSrc={placeholderUri}
        width={photo}
        height={photo}
        alt=""
        style={{ borderRadius: size * 0.004, display: "block" }}
      />
      {withText ? (
        <div className={styles.polaroidCaption} style={{ height: foot }}>
          <span
            className={styles.polaroidTitle}
            style={{ fontSize: size * 0.04, color: "#4a453e" }}
          >
            {title || ""}
            {artist ? ` · ${artist}` : ""}
          </span>
          <span style={{ fontSize: size * 0.03, color: "#9a9388", marginLeft: size * 0.02 }}>
            {dateLabel}
          </span>
        </div>
      ) : null}
    </div>
  );

  return (
    <div className={styles.polaroid} style={{ width: size, height: size }}>
      <div
        className={styles.polaroidBackdrop}
        style={{
          width: size * 0.86,
          height: size * 0.86,
          borderRadius: size * 0.43,
          backgroundColor: "#e3c9b5",
          opacity: 0.1,
        }}
        aria-hidden
      />
      {paper("-9deg", 0.75, false)}
      {paper("7deg", 0.85, false)}
      {paper("-2deg", 1, true)}
    </div>
  );
};

// ─────────────────────────────────────────────────────────────────
// 沉浸光晕（1:1 对齐 mobile AmbientCover）：中心圆形封面呼吸 + 三圈主题色光环脉动 +
// 三块模糊光斑飘移 + 56 根环形音频频谱条随节奏跳动。颜色全部取自封面主题色。
// rAF 只写 CSS 变量 / DOM style，不触发 React 重渲染；暂停冻结本地时钟（tRef），
// 所有动效停在当前帧，恢复从当前帧续接（对齐 mobile timeRef）。
const AMBIENT_BARS = 56;
/** 放射光线束数（与频谱条错开采样：barEnergy 的 index 取 i*2+1） */
const AMBIENT_RAYS = 24;

export const AmbientCover: React.FC<ArtProps> = ({
  uri,
  placeholderUri,
  size,
  isPlaying,
  accentColor,
  title,
}) => {
  const accent = accentColor ?? FALLBACK_ACCENT;
  const primary = rgbStr(accent);
  const deep = shade(accent, 0.55); // 暗斑 / 封面高光暗面
  const soft = rgbStr(tint(accent, 0.35)); // 亮频谱条
  const c = size / 2;
  const orbD = size * 0.5; // 中心封面直径
  const radius = size * 0.433; // 频谱环半径
  const barW = Math.max(1.5, size * 0.007);
  const barH = size * 0.14;
  // 放射光线：束心半径 0.37（封面缘 0.25 与频谱环 0.433 之间），比频谱条更细更长
  const rayRadius = size * 0.37;
  const rayW = Math.max(2, size * 0.008);
  const rayH = size * 0.18;

  const rootRef = useRef<HTMLDivElement>(null);
  const barsRef = useRef<(HTMLDivElement | null)[]>([]);
  const raysRef = useRef<(HTMLDivElement | null)[]>([]);
  const timeRef = useRef(0);
  const seed = useMemo(() => rhythmSeed(uri || title), [uri, title]);

  // 光斑飘移参数（mobile usePingPong 9s/11s/8s，初值 0/0.6/0.25 → 正弦相位）
  const blobs = [
    { d: size * 0.605, left: size * 0.06, top: size * 0.05, color: deep, dx: size * 0.065, dy: -size * 0.05, half: 9, phase: -Math.PI / 2 },
    { d: size * 0.512, left: size * 0.428, top: size * 0.437, color: accent, dx: -size * 0.056, dy: size * 0.06, half: 11, phase: 0.2014 },
    { d: size * 0.419, left: size * 0.465, top: size * 0.279, color: shade(accent, 0.75), dx: size * 0.037, dy: size * 0.07, half: 8, phase: -Math.PI / 6 },
  ];
  const rings = [
    { d: size * 0.767, a: 0.26, offset: 0 },
    { d: size * 0.912, a: 0.15, offset: 0.33 },
    { d: size * 0.623, a: 0.18, offset: 0.66 },
  ];

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const bars = barsRef.current;
    /** 把 t 时刻的全部动效写到 DOM（首帧也调用，保证暂停态有稳定画面） */
    const paint = (t: number) => {
      // 真实频谱优先（AnalyserNode 已挂且媒体未被跨源污染）；
      // null 时回退本地合成节奏（暂停态 / 第三方直连源 / 挂接失败）。
      const rt = sampleRealtimeRhythm(AMBIENT_BARS);
      // 光斑飘移：0→1→0 正弦（对齐 mobile usePingPong，纯氛围运动不跟节拍）
      blobs.forEach((b, i) => {
        const v = 0.5 + 0.5 * Math.sin((Math.PI * t) / b.half + b.phase);
        el.style.setProperty(`--cs-drift-${i}`, String(v));
      });
      // 光环错峰脉动 + 封面呼吸：真实模式下三圈共用低频拍点（同起同落更贴合鼓点）
      el.style.setProperty("--cs-ring-0", String(rt ? rt.beat : beatEnvelope(t, seed, 0)));
      el.style.setProperty("--cs-ring-1", String(rt ? rt.beat : beatEnvelope(t, seed, 0.33)));
      el.style.setProperty("--cs-ring-2", String(rt ? rt.beat : beatEnvelope(t, seed, 0.66)));
      el.style.setProperty("--cs-breathe", String(rt ? rt.beat : beatEnvelope(t, seed, 0.15)));
      // 24 束放射光线：与频谱条错开采样（i*2+1），同拍点体系
      const rayEls = raysRef.current;
      for (let i = 0; i < AMBIENT_RAYS; i++) {
        const ray = rayEls[i];
        if (!ray) continue;
        const e = rt ? rt.bars[(i * 2 + 1) % rt.bars.length] : barEnergy(t, seed, i * 2 + 1, AMBIENT_RAYS);
        const deg = (i * 360) / AMBIENT_RAYS;
        ray.style.transform = `rotate(${deg}deg) translateY(${-rayRadius}px) scaleY(${0.3 + e * 0.7})`;
        ray.style.opacity = String(0.18 + e * 0.6);
      }
      // 56 根频谱条：直写 transform/opacity
      for (let i = 0; i < AMBIENT_BARS; i++) {
        const bar = bars[i];
        if (!bar) continue;
        const e = rt ? rt.bars[i] : barEnergy(t, seed, i, AMBIENT_BARS);
        const deg = (i * 360) / AMBIENT_BARS;
        bar.style.transform = `rotate(${deg}deg) translateY(${-radius}px) scaleY(${0.14 + e * 0.86})`;
        bar.style.opacity = String(0.32 + e * 0.66);
      }
    };
    paint(timeRef.current); // 首帧 / 暂停态定格
    if (!isPlaying) return;
    let raf = 0;
    let last = 0;
    const frame = (ts: number) => {
      const dt = last ? Math.min(0.05, (ts - last) / 1000) : 0.016;
      last = ts;
      timeRef.current += dt;
      paint(timeRef.current);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, seed, size]);

  return (
    <div
      ref={rootRef}
      className={styles.ambient}
      style={{ width: size, height: size }}
    >
      {/* 三块模糊光斑：径向渐变模拟 blur，播放时缓慢飘移 */}
      {blobs.map((b, i) => (
        <div
          key={i}
          className={styles.ambientBlob}
          style={{
            left: b.left,
            top: b.top,
            width: b.d,
            height: b.d,
            background: `radial-gradient(circle, ${rgba(b.color, 0.95)} 0%, ${rgba(b.color, 0.5)} 55%, ${rgba(b.color, 0)} 100%)`,
            // 漂移量 = CSS 变量 × 方向系数
            ["--cs-dx" as string]: `${b.dx}px`,
            ["--cs-dy" as string]: `${b.dy}px`,
            transform: `translate(calc(var(--cs-drift-${i}, 0) * var(--cs-dx)), calc(var(--cs-drift-${i}, 0) * var(--cs-dy)))`,
          }}
          aria-hidden
        />
      ))}

      {/* 三圈光环：主题色细环，缩放 + 透明度脉动（错峰） */}
      {rings.map((r, i) => (
        <div
          key={i}
          className={styles.ambientRing}
          style={{
            left: c - r.d / 2,
            top: c - r.d / 2,
            width: r.d,
            height: r.d,
            borderColor: rgba(accent, r.a),
            opacity: `calc(0.85 + var(--cs-ring-${i}, 0) * 0.15)`,
            transform: `scale(calc(1 + var(--cs-ring-${i}, 0) * 0.05))`,
          }}
          aria-hidden
        />
      ))}

      {/* 放射光线：24 束从封面边缘向外辐射（内端亮、尖端透明），随音律伸缩/明暗（在频谱条下层） */}
      {Array.from({ length: AMBIENT_RAYS }, (_, i) => (
        <div
          key={i}
          ref={(el) => {
            raysRef.current[i] = el;
          }}
          className={styles.ambientRay}
          style={{
            left: c - rayW / 2,
            top: c - rayH / 2,
            width: rayW,
            height: rayH,
            borderRadius: rayW / 2,
            background: `linear-gradient(to top, ${rgba(i % 3 === 0 ? tint(accent, 0.35) : accent, 0.85)} 0%, ${rgba(accent, 0)} 100%)`,
            boxShadow: `0 0 ${size * 0.02}px ${rgba(accent, 0.5)}`,
          }}
          aria-hidden
        />
      ))}

      {/* 环形音频频谱：56 根竖条环绕封面（transform 由 rAF 直写） */}
      {Array.from({ length: AMBIENT_BARS }, (_, i) => (
        <div
          key={i}
          ref={(el) => {
            barsRef.current[i] = el;
          }}
          className={styles.ambientBar}
          style={{
            left: c - barW / 2,
            top: c - barH / 2,
            width: barW,
            height: barH,
            borderRadius: barW / 2,
            backgroundColor: i % 3 === 0 ? soft : primary,
          }}
          aria-hidden
        />
      ))}

      {/* 中心圆形封面：主题色发光 + 斜向高光，播放时轻微呼吸 */}
      <div
        className={styles.ambientOrb}
        style={{
          width: orbD,
          height: orbD,
          boxShadow: `0 0 ${size * 0.12}px ${rgba(accent, 0.65)}`,
          transform: `scale(calc(1 + var(--cs-breathe, 0) * 0.05))`,
        }}
      >
        <LazyImage
          src={uri}
          placeholderSrc={placeholderUri}
          width={orbD}
          height={orbD}
          alt=""
          className={styles.ambientOrbImg}
        />
        <div
          className={styles.ambientOrbSheen}
          style={{
            background: `linear-gradient(135deg, rgba(255, 255, 255, 0.2) 0%, rgba(255, 255, 255, 0) 42%, ${rgba(deep, 0.5)} 100%)`,
          }}
          aria-hidden
        />
      </div>
    </div>
  );
};

/** 样式分发：square/vinyl 由调用方处理，此处仅分发四种扩展样式 */
export interface StyledCoverProps extends ArtProps {
  style: Exclude<CoverStyle, "square" | "vinyl">;
}

export const StyledCover: React.FC<StyledCoverProps> = (props) => {
  switch (props.style) {
    case "cd":
      return <CdCover {...props} />;
    case "cassette":
      return <CassetteCover {...props} />;
    case "polaroid":
      return <PolaroidCover {...props} />;
    case "ambient":
      return <AmbientCover {...props} />;
    default:
      return null;
  }
};
