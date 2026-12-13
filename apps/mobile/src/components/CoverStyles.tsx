/**
 * 播放页扩展封面样式：CD 镭射光盘 / 复古卡带 / 拍立得 / 沉浸光晕。
 *
 * 视觉参考（播放器四种封面视觉稿）：
 * - cassette：棕色外壳 + 米色标签（小封面 + SIDE A · 60 MIN + 歌名）+ 黑色窗口内米色辐条转轴；
 * - cd：整张封面铺满圆盘 + 银色同心反光环 + 中心孔；
 * - ambient：中心圆形封面 + 主题色模糊光斑 / 脉动光环 / 环形音频频谱条（颜色取封面主题色）；
 * - polaroid：多张相纸堆叠 + 底部手写体歌名 / 歌手 / 日期（静态）。
 *
 * 动效：播放时 CD 整盘旋转、磁带双转轴旋转、光晕频谱条跳动 + 光斑飘移 + 光环/封面呼吸；
 * 拍立得保持静止。暂停停在当前帧，恢复从当前角度续转（同 VinylCover）。
 * 封面统一走 ProgressiveImage（带 headers，飞牛鉴权可用）。
 * square/vinyl 两种原有样式不在此文件，仍由 player.tsx 直接渲染。
 */
import React, { useEffect, useMemo, useRef } from "react";
import {
  Animated,
  Easing,
  LayoutChangeEvent,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Svg, {
  Circle,
  Defs,
  LinearGradient,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";
import type { CoverStyle } from "../store/playerSkin";
import { barEnergy, beatEnvelope, rhythmSeed } from "../utils/audioRhythm";
import {
  ensureVisualizerStarted,
  resetVisualizerForTrack,
  sampleRealtimeRhythm,
} from "../services/audioVisualizer";
import {
  hasEnvelopeRhythm,
  loadRhythmForTrack,
  sampleEnvelopeRhythm,
} from "../services/rhythmEnvelope";
import ProgressiveImage from "./ProgressiveImage";

interface ArtProps {
  uri: string;
  placeholderUri?: string;
  headers?: Record<string, string>;
  size: number;
  isPlaying: boolean;
  onLayout?: (event: LayoutChangeEvent) => void;
  /** 拍立得相纸 / 卡带标签上的歌名 */
  title?: string;
  /** 拍立得相纸上的歌手名 */
  artist?: string;
  /** 封面主题色（光晕放射线 / 光晕背景着色，取自 useCoverVisual） */
  accentColor?: { r: number; g: number; b: number } | null;
  /** 当前曲 id（仅主封面传）：用于拉取服务端节奏包络，轮播侧封面不传走合成节奏 */
  trackId?: number | string;
  /** 播放位置秒（~1Hz 更新）：包络模式按位置采样，rAF 内做插值补偿 */
  positionSec?: number;
}

/** SVG Defs 的 id 必须每个实例唯一：横屏封面轮播会同时挂载多个 */
let svgInstanceCounter = 0;
const useSvgId = () => useRef(`cs${++svgInstanceCounter}`).current;

/** 旋转 hook：暂停停在当前帧，恢复从当前角度续转（对齐 VinylCover） */
function useSpin(isPlaying: boolean, duration: number) {
  const rotation = useRef(new Animated.Value(0)).current;
  const loop = useRef<Animated.CompositeAnimation | null>(null);
  useEffect(() => {
    const current = (rotation as any).__getValue() as number;
    loop.current = Animated.loop(
      Animated.timing(rotation, {
        toValue: current + 360,
        duration,
        easing: Easing.linear,
        useNativeDriver: false,
      }),
    );
    if (isPlaying) loop.current.start();
    else loop.current.stop();
    return () => {
      loop.current?.stop();
      loop.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying]);
  return rotation.interpolate({
    inputRange: [0, 360],
    outputRange: ["0deg", "360deg"],
    extrapolate: "extend" as const,
  });
}

const spinStyle = (rotate: Animated.AnimatedInterpolation<string>) => ({
  transform: [{ rotate }],
});

/**
 * 往复脉动 hook：0→1→0 循环，播放启动、暂停停在当前帧并从当前值续接。
 * 用于光晕的模糊光斑飘移、光环缩放/透明度脉动、中心封面呼吸。
 */
function usePingPong(isPlaying: boolean, halfDuration: number, initial = 0) {
  const value = useRef(new Animated.Value(initial)).current;
  const loop = useRef<Animated.CompositeAnimation | null>(null);
  useEffect(() => {
    const current = (value as any).__getValue() as number;
    loop.current = Animated.loop(
      Animated.sequence([
        Animated.timing(value, {
          toValue: 1,
          duration: Math.max(1, halfDuration * (1 - current)),
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(value, {
          toValue: 0,
          duration: halfDuration,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    if (isPlaying) loop.current.start();
    else loop.current.stop(); // 停在当前帧，恢复时续接
    return () => {
      loop.current?.stop();
      loop.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, halfDuration]);
  return value;
}

const coverImage = (
  uri: string,
  placeholderUri: string | undefined,
  headers: Record<string, string> | undefined,
  width: number,
  height: number,
  borderRadius: number,
) => (
  <ProgressiveImage
    source={{ uri, headers }}
    placeholderSource={{ uri: placeholderUri || uri, headers }}
    style={{ width, height, borderRadius }}
  />
);

/** 取色未就绪时的中性兜底，避免首帧无颜色 */
const FALLBACK_ACCENT = { r: 176, g: 128, b: 128 };
const rgbStr = (c: { r: number; g: number; b: number }) => `rgb(${c.r}, ${c.g}, ${c.b})`;
/** 带透明度的主题色字符串，用于光环描边 / 发光 */
const rgbaStr = (c: { r: number; g: number; b: number }, a: number) =>
  `rgba(${c.r}, ${c.g}, ${c.b}, ${a})`;
/** 向白色混合（factor 0~1），用于亮色放射线 / 浅色标签 */
const tintRgb = (c: { r: number; g: number; b: number }, factor: number) => ({
  r: Math.round(c.r + (255 - c.r) * factor),
  g: Math.round(c.g + (255 - c.g) * factor),
  b: Math.round(c.b + (255 - c.b) * factor),
});
/** 按比例压暗（factor 0~1），用于外壳 / 辐条 */
const shadeRgb = (c: { r: number; g: number; b: number }, factor: number) => ({
  r: Math.round(c.r * factor),
  g: Math.round(c.g * factor),
  b: Math.round(c.b * factor),
});

// ─────────────────────────────────────────────────────────────────
// CD 镭射光盘：整张封面作圆盘 + 银色同心反光环 + 中心孔（播放时整盘旋转）
export const CdCover: React.FC<ArtProps> = ({
  uri,
  placeholderUri,
  headers,
  size,
  isPlaying,
  onLayout,
}) => {
  const rotate = useSpin(isPlaying, 8000);
  const svgId = useSvgId();
  const c = size / 2;

  return (
    <View style={{ width: size, height: size }} onLayout={onLayout}>
      <Animated.View style={[StyleSheet.absoluteFill, spinStyle(rotate)]}>
        {/* 封面铺满圆盘 */}
        {coverImage(uri, placeholderUri, headers, size, size, c)}
        {/* 银色 CD 同心环：外圈金属反光 + 内圈塑料 + 中心孔 */}
        <Svg width={size} height={size} style={StyleSheet.absoluteFill} pointerEvents="none">
          <Defs>
            <LinearGradient id={`${svgId}-sheen`} x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#ffffff" stopOpacity={0.9} />
              <Stop offset="0.35" stopColor="#c9d2dc" stopOpacity={0.35} />
              <Stop offset="0.6" stopColor="#ffffff" stopOpacity={0.7} />
              <Stop offset="1" stopColor="#9aa5b1" stopOpacity={0.3} />
            </LinearGradient>
          </Defs>
          <Circle cx={c} cy={c} r={size * 0.18} fill="none" stroke={`url(#${svgId}-sheen)`} strokeWidth={size * 0.055} />
          <Circle cx={c} cy={c} r={size * 0.18} fill="none" stroke="#ffffff" strokeOpacity={0.28} strokeWidth={1} />
          <Circle cx={c} cy={c} r={size * 0.115} fill="#ffffff" fillOpacity={0.12} />
          <Circle cx={c} cy={c} r={size * 0.115} fill="none" stroke="#ffffff" strokeOpacity={0.5} strokeWidth={size * 0.01} />
          <Circle cx={c} cy={c} r={size * 0.065} fill="none" stroke="#ffffff" strokeOpacity={0.3} strokeWidth={size * 0.007} />
          <Circle cx={c} cy={c} r={size * 0.028} fill="#1b1b1b" stroke="#ffffff" strokeOpacity={0.8} strokeWidth={size * 0.007} />
        </Svg>
      </Animated.View>
    </View>
  );
};

// ─────────────────────────────────────────────────────────────────
// 复古卡带：外壳/标签/转轴颜色均取封面主题色（播放时转轴旋转）
export const CassetteCover: React.FC<ArtProps> = ({
  uri,
  placeholderUri,
  headers,
  size,
  isPlaying,
  accentColor,
  onLayout,
  title,
}) => {
  const spin = useSpin(isPlaying, 3200);
  const svgId = useSvgId();
  const accent = accentColor ?? FALLBACK_ACCENT;
  // 外壳 = 主题色压暗，标签 = 主题色提亮到近白，转轴 = 主题色提亮，辐条 = 主题色压暗
  const shellLight = rgbStr(shadeRgb(accent, 0.52));
  const shellMid = rgbStr(shadeRgb(accent, 0.36));
  const shellDark = rgbStr(shadeRgb(accent, 0.21));
  const labelBg = rgbStr(tintRgb(accent, 0.86));
  const labelSub = rgbStr(shadeRgb(accent, 0.62));
  const labelText = rgbStr(shadeRgb(accent, 0.3));
  const reelLight = rgbStr(tintRgb(accent, 0.62));
  const reelMid = rgbStr(tintRgb(accent, 0.34));
  const reelEdge = rgbStr(shadeRgb(accent, 0.55));
  const spoke = rgbStr(shadeRgb(accent, 0.26));
  const w = size;
  const h = size * 0.65;
  const reelR = size * 0.115;
  const reelY = h * 0.71;

  const reel = (cx: number) => (
    <Animated.View
      style={[
        {
          position: "absolute",
          left: cx - reelR,
          top: reelY - reelR,
          width: reelR * 2,
          height: reelR * 2,
        },
        spinStyle(spin),
      ]}
    >
      <Svg width={reelR * 2} height={reelR * 2}>
        <Defs>
          <RadialGradient id={`${svgId}-reel`} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={reelLight} />
            <Stop offset="0.75" stopColor={reelMid} />
            <Stop offset="1" stopColor={reelEdge} />
          </RadialGradient>
        </Defs>
        <Circle cx={reelR} cy={reelR} r={reelR} fill={`url(#${svgId}-reel)`} stroke={reelEdge} strokeWidth={1.5} />
        {Array.from({ length: 8 }, (_, i) => (
          <Rect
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
        <Circle cx={reelR} cy={reelR} r={reelR * 0.2} fill={rgbStr(shadeRgb(accent, 0.12))} stroke={reelLight} strokeWidth={1.5} />
      </Svg>
    </Animated.View>
  );

  return (
    <View style={{ width: w, height: h }} onLayout={onLayout}>
      {/* 棕色外壳 + 黑色带窗 */}
      <Svg width={w} height={h} style={StyleSheet.absoluteFill} pointerEvents="none">
        <Defs>
          <LinearGradient id={`${svgId}-shell`} x1="0" y1="0" x2="0.25" y2="1">
            <Stop offset="0" stopColor={shellLight} />
            <Stop offset="0.45" stopColor={shellMid} />
            <Stop offset="1" stopColor={shellDark} />
          </LinearGradient>
        </Defs>
        <Rect x={0} y={0} width={w} height={h} rx={size * 0.045} fill={`url(#${svgId}-shell)`} stroke={shellLight} strokeWidth={1} />
        <Rect x={w * 0.12} y={h * 0.47} width={w * 0.76} height={h * 0.44} rx={size * 0.03} fill="#14110e" stroke="#000000" strokeOpacity={0.6} strokeWidth={1} />
        {/* 四角螺丝 */}
        {[
          [w * 0.045, h * 0.1],
          [w * 0.955, h * 0.1],
          [w * 0.045, h * 0.9],
          [w * 0.955, h * 0.9],
        ].map(([sx, sy], i) => (
          <Circle key={i} cx={sx} cy={sy} r={size * 0.014} fill={rgbStr(shadeRgb(accent, 0.12))} stroke={shellLight} strokeWidth={1} />
        ))}
      </Svg>
      {/* 标签：左侧小封面 + SIDE A · 60 MIN + 歌名 */}
      <View
        style={{
          position: "absolute",
          left: w * 0.07,
          top: h * 0.07,
          width: w * 0.86,
          height: h * 0.35,
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: size * 0.022,
          backgroundColor: labelBg,
          borderRadius: size * 0.012,
        }}
      >
        {coverImage(uri, placeholderUri, headers, h * 0.27, h * 0.27, size * 0.006)}
        <View style={{ flex: 1, marginLeft: size * 0.028 }}>
          <Text style={{ fontSize: size * 0.031, color: labelSub, letterSpacing: 1.2 }}>
            SIDE A · 60 MIN
          </Text>
          <Text numberOfLines={1} style={{ fontSize: size * 0.045, color: labelText, marginTop: size * 0.012 }}>
            {title || ""}
          </Text>
        </View>
      </View>
      {reel(w * 0.31)}
      {reel(w * 0.69)}
    </View>
  );
};

// ─────────────────────────────────────────────────────────────────
// 拍立得：多张相纸堆叠 + 底部歌名 / 歌手 / 日期（静态，不随播放动）
const POLAROID_MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

export const PolaroidCover: React.FC<ArtProps> = ({
  uri,
  placeholderUri,
  headers,
  size,
  onLayout,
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
  const paperW = photo + pad * 2;
  const paperH = photo + pad + foot;

  const paper = (rotate: string, opacity: number, withText: boolean) => (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        width: paperW,
        height: paperH,
        backgroundColor: withText ? "#f8f7f3" : "#e9e6dd",
        padding: pad,
        paddingBottom: foot,
        borderRadius: size * 0.008,
        transform: [{ rotate }],
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: withText ? 0.45 : 0.25,
        shadowRadius: 16,
        elevation: withText ? 10 : 6,
        opacity,
      }}
    >
      {coverImage(uri, placeholderUri, headers, photo, photo, size * 0.004)}
      {withText ? (
        <View style={{ position: "absolute", left: pad, right: pad, bottom: foot * 0.3, flexDirection: "row", alignItems: "center" }}>
          <Text numberOfLines={1} style={{ flex: 1, fontStyle: "italic", fontSize: size * 0.04, color: "#4a453e" }}>
            {title || ""}
            {artist ? ` · ${artist}` : ""}
          </Text>
          <Text style={{ fontSize: size * 0.03, color: "#9a9388", marginLeft: size * 0.02 }}>{dateLabel}</Text>
        </View>
      ) : null}
    </View>
  );

  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }} onLayout={onLayout}>
      <View pointerEvents="none" style={{ position: "absolute", width: size * 0.86, height: size * 0.86, borderRadius: size * 0.43, backgroundColor: "#e3c9b5", opacity: 0.1 }} />
      {paper("-9deg", 0.75, false)}
      {paper("7deg", 0.85, false)}
      {paper("-2deg", 1, true)}
    </View>
  );
};

// ─────────────────────────────────────────────────────────────────
// 沉浸光晕（参照用户 demo 的动效）：中心圆形封面呼吸 + 三圈主题色光环脉动 +
// 三块模糊光斑飘移 + 24 束放射光线随音律伸缩 + 56 根环形音频频谱条随节奏跳动。
// 颜色全部取自封面主题色。暂停：频谱/光线停帧、光斑/光环/封面停在当前帧并续接。
const AMBIENT_BARS = 56;
/** 放射光线束数（与频谱条错开采样：barEnergy 的 index 取 i*2+1） */
const AMBIENT_RAYS = 24;

export const AmbientCover: React.FC<ArtProps> = ({
  uri,
  placeholderUri,
  headers,
  size,
  isPlaying,
  accentColor,
  title,
  trackId,
  positionSec,
  onLayout,
}) => {
  const svgId = useSvgId();
  const accent = accentColor ?? FALLBACK_ACCENT;
  const primary = rgbStr(accent);
  const deep = rgbStr(shadeRgb(accent, 0.55)); // 暗斑 / 封面高光暗面
  const soft = rgbStr(tintRgb(accent, 0.35)); // 亮频谱条
  const c = size / 2;
  const orbD = size * 0.5; // 中心封面直径（demo 214/430）

  // 往复脉动：不同周期 + 初值错峰，模拟 demo 里 drift / ringPulse / breathe 的独立相位
  const drift1 = usePingPong(isPlaying, 9000);
  const drift2 = usePingPong(isPlaying, 11000, 0.6);
  const drift3 = usePingPong(isPlaying, 8000, 0.25);
  // 光环 / 封面呼吸不再走固定周期，改由本地音律包络驱动（切歌换种子）
  const seed = useMemo(() => rhythmSeed(uri || title), [uri, title]);
  const ring1 = useRef(new Animated.Value(0.2)).current;
  const ring2 = useRef(new Animated.Value(0.2)).current;
  const ring3 = useRef(new Animated.Value(0.2)).current;
  const breathe = useRef(new Animated.Value(0.2)).current;

  // 环形频谱：56 根竖条用三段正弦叠加驱动高度/透明度（对齐 demo 的 e 公式）
  const bars = useRef<Animated.Value[]>(
    Array.from({ length: AMBIENT_BARS }, () => new Animated.Value(0.12)),
  ).current;
  const barStyles = useMemo(
    () =>
      bars.map((v) => ({
        scaleY: v.interpolate({ inputRange: [0, 1], outputRange: [0.14, 1] }),
        opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.32, 0.98] }),
      })),
    [bars],
  );
  // 放射光线：24 束，能量采样与频谱条错开（i*2+1），驱动长度/明暗
  const rays = useRef<Animated.Value[]>(
    Array.from({ length: AMBIENT_RAYS }, () => new Animated.Value(0.12)),
  ).current;
  const rayStyles = useMemo(
    () =>
      rays.map((v) => ({
        scaleY: v.interpolate({ inputRange: [0, 1], outputRange: [0.3, 1] }),
        opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.18, 0.78] }),
      })),
    [rays],
  );
  const timeRef = useRef(0);
  const lastTsRef = useRef(0);
  // 播放位置锚点：positionSec ~1Hz 更新，rAF 内按墙钟插值出 50ms 级估计位置
  const posAnchorRef = useRef({ pos: positionSec ?? 0, at: Date.now() });
  useEffect(() => {
    posAnchorRef.current = { pos: positionSec ?? 0, at: Date.now() };
  }, [positionSec]);
  // 切歌重置真实频谱的平滑/拍点基线（seed 随曲目变化）
  useEffect(() => {
    resetVisualizerForTrack();
  }, [seed]);
  // 切歌异步拉服务端节奏包络（绝不阻塞播放）；拉到前走实时/合成回退链
  useEffect(() => {
    if (trackId != null) void loadRhythmForTrack(trackId);
  }, [trackId]);
  useEffect(() => {
    if (!isPlaying) {
      lastTsRef.current = 0; // 暂停停帧，恢复时避免一次大跳
      return;
    }
    // 实时 Visualizer 只是兜底：优先等服务端包络，没有包络才弹录音权限
    let cancelled = false;
    if (trackId != null) {
      void loadRhythmForTrack(trackId).then((ready) => {
        if (!cancelled && !ready && !hasEnvelopeRhythm()) {
          ensureVisualizerStarted();
        }
      });
    } else {
      ensureVisualizerStarted();
    }
    let raf = 0;
    const frame = (ts: number) => {
      const dt = lastTsRef.current === 0 ? 0.016 : Math.min(0.05, (ts - lastTsRef.current) / 1000);
      lastTsRef.current = ts;
      const t = (timeRef.current += dt);
      // 优先级：服务端包络（按播放位置）→ Android 实时 Visualizer → 本地合成节奏
      const anchor = posAnchorRef.current;
      const estPos = anchor.pos + (Date.now() - anchor.at) / 1000;
      const env = trackId != null ? sampleEnvelopeRhythm(AMBIENT_BARS, estPos) : null;
      const rt = env ? null : sampleRealtimeRhythm(AMBIENT_BARS);
      const live = env ?? rt;
      for (let i = 0; i < AMBIENT_BARS; i++) {
        bars[i].setValue(live ? live.bars[i] : barEnergy(t, seed, i, AMBIENT_BARS));
      }
      // 24 束放射光线：与频谱条错开采样（i*2+1），同拍点体系
      for (let i = 0; i < AMBIENT_RAYS; i++) {
        rays[i].setValue(live ? live.bars[(i * 2 + 1) % live.bars.length] : barEnergy(t, seed, i * 2 + 1, AMBIENT_RAYS));
      }
      // 光环 / 封面呼吸：真实模式下共用低频拍点（同起同落更贴合鼓点）
      ring1.setValue(live ? live.beat : beatEnvelope(t, seed));
      ring2.setValue(live ? live.beat : beatEnvelope(t, seed, 0.33));
      ring3.setValue(live ? live.beat : beatEnvelope(t, seed, 0.66));
      breathe.setValue(live ? live.beat : beatEnvelope(t, seed, 0.15));
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      lastTsRef.current = 0;
    };
  }, [isPlaying, seed, trackId, bars, rays, ring1, ring2, ring3, breathe]);

  const radius = size * 0.433; // 频谱环半径（demo 186/430）
  const barW = Math.max(1.5, size * 0.007);
  const barH = size * 0.14; // 满高（demo 60/430）
  // 放射光线：束心半径 0.37（封面缘 0.25 与频谱环 0.433 之间），比频谱条更细更长
  const rayRadius = size * 0.37;
  const rayW = Math.max(2, size * 0.008);
  const rayH = size * 0.18;

  const blobs = [
    { v: drift1, d: size * 0.605, left: size * 0.06, top: size * 0.05, color: deep, dx: size * 0.065, dy: -size * 0.05 },
    { v: drift2, d: size * 0.512, left: size * 0.428, top: size * 0.437, color: primary, dx: -size * 0.056, dy: size * 0.06 },
    { v: drift3, d: size * 0.419, left: size * 0.465, top: size * 0.279, color: rgbStr(shadeRgb(accent, 0.75)), dx: size * 0.037, dy: size * 0.07 },
  ];
  const rings = [
    { v: ring1, d: size * 0.767, a: 0.26, color: primary },
    { v: ring2, d: size * 0.912, a: 0.15, color: rgbStr(tintRgb(accent, 0.2)) },
    { v: ring3, d: size * 0.623, a: 0.18, color: rgbStr(tintRgb(accent, 0.5)) },
  ];

  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }} onLayout={onLayout}>
      {/* 模糊光斑：径向渐变模拟 blur，播放时缓慢飘移 */}
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {blobs.map((b, i) => (
          <Animated.View
            key={i}
            style={{
              position: "absolute",
              left: b.left,
              top: b.top,
              width: b.d,
              height: b.d,
              opacity: 0.5,
              transform: [
                { translateX: b.v.interpolate({ inputRange: [0, 1], outputRange: [0, b.dx] }) },
                { translateY: b.v.interpolate({ inputRange: [0, 1], outputRange: [0, b.dy] }) },
              ],
            }}
          >
            <Svg width={b.d} height={b.d} style={StyleSheet.absoluteFill}>
              <Defs>
                <RadialGradient id={`${svgId}-blob${i}`} cx="50%" cy="50%" r="50%">
                  <Stop offset="0" stopColor={b.color} stopOpacity={0.95} />
                  <Stop offset="0.55" stopColor={b.color} stopOpacity={0.5} />
                  <Stop offset="1" stopColor={b.color} stopOpacity={0} />
                </RadialGradient>
              </Defs>
              <Circle cx={b.d / 2} cy={b.d / 2} r={b.d / 2} fill={`url(#${svgId}-blob${i})`} />
            </Svg>
          </Animated.View>
        ))}
      </View>

      {/* 三圈光环：主题色细环，缩放 + 透明度脉动（错峰） */}
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {rings.map((r, i) => (
          <Animated.View
            key={i}
            style={{
              position: "absolute",
              left: c - r.d / 2,
              top: c - r.d / 2,
              width: r.d,
              height: r.d,
              borderRadius: r.d / 2,
              borderWidth: 1,
              borderColor: rgbaStr(accent, r.a),
              opacity: r.v.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] }),
              transform: [{ scale: r.v.interpolate({ inputRange: [0, 1], outputRange: [1, 1.05] }) }],
            }}
          />
        ))}
      </View>

      {/* 放射光线：24 束从封面边缘向外辐射，随音律伸缩/明暗（在频谱条下层） */}
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {rayStyles.map((s, i) => (
          <View
            key={i}
            style={{
              position: "absolute",
              left: c - rayW / 2,
              top: c - rayH / 2,
              width: rayW,
              height: rayH,
              transform: [{ rotate: `${((i * 360) / AMBIENT_RAYS).toFixed(2)}deg` }, { translateY: -rayRadius }],
            }}
          >
            <Animated.View
              style={{
                width: rayW,
                height: rayH,
                borderRadius: rayW / 2,
                backgroundColor: i % 3 === 0 ? soft : primary,
                shadowColor: primary,
                shadowOffset: { width: 0, height: 0 },
                shadowOpacity: 0.8,
                shadowRadius: size * 0.02,
                transform: [{ scaleY: s.scaleY }],
                opacity: s.opacity,
              }}
            />
          </View>
        ))}
      </View>

      {/* 环形音频频谱：56 根竖条环绕封面，播放时随节奏跳动 */}
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {barStyles.map((s, i) => (
          <View
            key={i}
            style={{
              position: "absolute",
              left: c - barW / 2,
              top: c - barH / 2,
              width: barW,
              height: barH,
              transform: [{ rotate: `${((i * 360) / AMBIENT_BARS).toFixed(2)}deg` }, { translateY: -radius }],
            }}
          >
            <Animated.View
              style={{
                width: barW,
                height: barH,
                borderRadius: barW / 2,
                backgroundColor: i % 3 === 0 ? soft : primary,
                transform: [{ scaleY: s.scaleY }],
                opacity: s.opacity,
              }}
            />
          </View>
        ))}
      </View>

      {/* 中心圆形封面：主题色发光 + 斜向高光，播放时轻微呼吸 */}
      <Animated.View
        pointerEvents="none"
        style={{
          width: orbD,
          height: orbD,
          borderRadius: orbD / 2,
          shadowColor: primary,
          shadowOffset: { width: 0, height: 0 },
          shadowOpacity: 0.65,
          shadowRadius: size * 0.12,
          elevation: 18,
          transform: [{ scale: breathe.interpolate({ inputRange: [0, 1], outputRange: [1, 1.05] }) }],
        }}
      >
        {coverImage(uri, placeholderUri, headers, orbD, orbD, orbD / 2)}
        <Svg width={orbD} height={orbD} style={StyleSheet.absoluteFill} pointerEvents="none">
          <Defs>
            <LinearGradient id={`${svgId}-sheen`} x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#ffffff" stopOpacity={0.2} />
              <Stop offset="0.42" stopColor="#ffffff" stopOpacity={0} />
              <Stop offset="1" stopColor={deep} stopOpacity={0.5} />
            </LinearGradient>
          </Defs>
          <Circle cx={orbD / 2} cy={orbD / 2} r={orbD / 2} fill={`url(#${svgId}-sheen)`} />
        </Svg>
      </Animated.View>
    </View>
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
