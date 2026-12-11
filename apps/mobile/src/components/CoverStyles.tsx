/**
 * 播放页扩展封面样式：CD 镭射光盘 / 复古卡带 / 拍立得 / 沉浸光晕。
 *
 * 视觉参考（播放器四种封面视觉稿）：
 * - cassette：棕色外壳 + 米色标签（小封面 + SIDE A · 60 MIN + 歌名）+ 黑色窗口内米色辐条转轴；
 * - cd：整张封面铺满圆盘 + 银色同心反光环 + 中心孔；
 * - ambient：中心方形封面 + 外围长短交替的放射线（颜色取封面主题色）+ 呼吸光晕；
 * - polaroid：多张相纸堆叠 + 底部手写体歌名 / 歌手 / 日期（静态）。
 *
 * 动效：播放时 CD 整盘旋转、磁带双转轴旋转、光晕放射线旋转 + 呼吸；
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
  Line,
  LinearGradient,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";
import type { CoverStyle } from "../store/playerSkin";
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
// 沉浸光晕：中心圆形封面 + 主题色光环 + 密放射线（播放时缓慢旋转 + 呼吸）
export const AmbientCover: React.FC<ArtProps> = ({
  uri,
  placeholderUri,
  headers,
  size,
  isPlaying,
  accentColor,
  onLayout,
}) => {
  const svgId = useSvgId();
  const accent = accentColor ?? FALLBACK_ACCENT;
  const rayColor = rgbStr(accent);
  const brightRayColor = rgbStr(tintRgb(accent, 0.18));
  const spin = useSpin(isPlaying, 24000);
  const breath = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breath, { toValue: 1, duration: 2600, easing: Easing.inOut(Easing.sin), useNativeDriver: false }),
        Animated.timing(breath, { toValue: 0, duration: 2600, easing: Easing.inOut(Easing.sin), useNativeDriver: false }),
      ]),
    );
    if (isPlaying) loop.start();
    else loop.stop(); // 停在当前帧，恢复时续接
    return () => loop.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying]);

  const rayScale = breath.interpolate({ inputRange: [0, 1], outputRange: [1, 1.05] });
  const rayOpacity = breath.interpolate({ inputRange: [0, 1], outputRange: [0.82, 1] });
  const c = size / 2;
  const coverR = size * 0.22; // 中心圆形封面半径
  const ringR = size * 0.295; // 光环外缘
  const rays = useMemo(
    () =>
      Array.from({ length: 120 }, (_, i) => {
        const long = i % 2 === 0;
        const deg = i * 3;
        const a = ((deg - 90) * Math.PI) / 180;
        const r1 = size * 0.305;
        const r2 = size * (long ? 0.495 : 0.4);
        return {
          key: i,
          x1: c + r1 * Math.cos(a),
          y1: c + r1 * Math.sin(a),
          x2: c + r2 * Math.cos(a),
          y2: c + r2 * Math.sin(a),
          long,
          bright: i % 6 === 0,
        };
      }),
    [c, size],
  );

  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }} onLayout={onLayout}>
      {/* 光环 + 放射线层：播放时旋转 + 呼吸；封面保持静止 */}
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          {
            opacity: rayOpacity,
            transform: [{ rotate: spin }, { scale: rayScale }],
          },
        ]}
      >
        <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
          <Defs>
            <RadialGradient id={`${svgId}-halo`} cx="50%" cy="50%" r="50%">
              <Stop offset="0.4" stopColor={rayColor} stopOpacity={0.4} />
              <Stop offset="0.72" stopColor={rayColor} stopOpacity={0.12} />
              <Stop offset="1" stopColor={rayColor} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient id={`${svgId}-ring`} cx="50%" cy="50%" r="50%">
              <Stop offset="0.62" stopColor={rayColor} stopOpacity={0} />
              <Stop offset="0.82" stopColor={rayColor} stopOpacity={0.42} />
              <Stop offset="1" stopColor={rayColor} stopOpacity={0.1} />
            </RadialGradient>
          </Defs>
          {/* 外层弥散光晕 */}
          <Circle cx={c} cy={c} r={c} fill={`url(#${svgId}-halo)`} />
          {/* 封面外的主题色光环 */}
          <Circle cx={c} cy={c} r={ringR} fill={`url(#${svgId}-ring)`} />
          <Circle cx={c} cy={c} r={ringR} fill="none" stroke={rayColor} strokeOpacity={0.42} strokeWidth={1.2} />
          <Circle cx={c} cy={c} r={size * 0.245} fill="none" stroke={rayColor} strokeOpacity={0.22} strokeWidth={1} />
          {/* 放射线：长短交替，主题色 + 亮色点缀 */}
          {rays.map((r) => (
            <Line
              key={r.key}
              x1={r.x1}
              y1={r.y1}
              x2={r.x2}
              y2={r.y2}
              stroke={r.bright ? brightRayColor : rayColor}
              strokeWidth={r.long ? size * 0.0075 : size * 0.0045}
              strokeLinecap="round"
              opacity={r.long ? 0.9 : 0.6}
            />
          ))}
        </Svg>
      </Animated.View>
      {/* 中心圆形封面（静止） */}
      <View
        style={{
          borderRadius: coverR,
          shadowColor: "#000",
          shadowOffset: { width: 0, height: 10 },
          shadowOpacity: 0.55,
          shadowRadius: 18,
          elevation: 12,
        }}
      >
        {coverImage(uri, placeholderUri, headers, coverR * 2, coverR * 2, coverR)}
      </View>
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
