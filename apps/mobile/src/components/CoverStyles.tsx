/**
 * 播放页扩展封面样式：CD 镭射光盘 / 复古卡带 / 拍立得 / 沉浸光晕。
 *
 * 与 VinylCover.tsx 同源写法：RN Animated（JS driver，暂停停在当前帧、恢复续转）
 * + react-native-svg 绘制纹理；封面统一走 ProgressiveImage（带 headers，飞牛鉴权可用）。
 * square/vinyl 两种原有样式不在此文件，仍由 player.tsx 直接渲染。
 */
import React, { useEffect, useRef } from "react";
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
  Ellipse,
  LinearGradient,
  Path,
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
}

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

// ─────────────────────────────────────────────────────────────────
// CD 镭射光盘：银灰底盘 + 彩虹折射扇区 + 内圈反光 + 中心孔 + 圆形封面标签
const CD_COLORS = [
  "#ff7a96", "#ffd67a", "#8cffbe", "#7ad6ff", "#aa96ff", "#ff7ad6", "#ffd67a", "#8cffbe",
];

const polar = (cx: number, cy: number, r: number, deg: number) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
};
const sector = (cx: number, cy: number, r: number, start: number, end: number) => {
  const p1 = polar(cx, cy, r, end);
  const p2 = polar(cx, cy, r, start);
  const large = end - start > 180 ? 1 : 0;
  return `M ${cx} ${cy} L ${p1.x} ${p1.y} A ${r} ${r} 0 ${large} 0 ${p2.x} ${p2.y} Z`;
};

export const CdCover: React.FC<ArtProps> = ({ uri, placeholderUri, headers, size, isPlaying, onLayout }) => {
  const rotate = useSpin(isPlaying, 6000);
  const c = size / 2;
  const labelR = size * 0.175;
  const wedgeR = size * 0.48;
  const wedges = CD_COLORS.map((color, i) => ({ color, d: sector(c, c, wedgeR, i * 45, (i + 1) * 45) }));

  return (
    <View style={{ width: size, height: size }} onLayout={onLayout}>
      {/* 静态底盘 */}
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Defs>
          <RadialGradient id="cdBase" cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor="#eef1f5" />
            <Stop offset="0.7" stopColor="#d8dde4" />
            <Stop offset="1" stopColor="#b9c0c9" />
          </RadialGradient>
        </Defs>
        <Circle cx={c} cy={c} r={c} fill="url(#cdBase)" />
      </Svg>
      {/* 旋转层：彩虹折射 + 内圈 + 封面标签 */}
      <Animated.View style={[StyleSheet.absoluteFill, spinStyle(rotate)]}>
        <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
          {wedges.map((w, i) => (
            <Path key={i} d={w.d} fill={w.color} fillOpacity={0.22} />
          ))}
          <Circle cx={c} cy={c} r={size * 0.41} fill="none" stroke="#ffffff" strokeOpacity={0.45} strokeWidth={1.5} />
          <Circle cx={c} cy={c} r={labelR + 4} fill="none" stroke="#ffffff" strokeOpacity={0.55} strokeWidth={2} />
        </Svg>
        <View style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center" }]}>
          <ProgressiveImage
            source={{ uri, headers }}
            placeholderSource={{ uri: placeholderUri || uri, headers }}
            style={{ width: labelR * 2, height: labelR * 2, borderRadius: labelR }}
          />
        </View>
      </Animated.View>
      {/* 中心孔（静止） */}
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle cx={c} cy={c} r={size * 0.026} fill="#111" stroke="#ffffff" strokeOpacity={0.7} strokeWidth={2} />
      </Svg>
    </View>
  );
};

// ─────────────────────────────────────────────────────────────────
// 复古卡带：深灰圆角外壳 + 两个旋转卷轴 + 中央标签（封面）
export const CassetteCover: React.FC<ArtProps> = ({ uri, placeholderUri, headers, size, isPlaying, onLayout }) => {
  const rotate = useSpin(isPlaying, 3200);
  const w = size;
  const h = size * 0.64;
  const reelR = size * 0.115;
  const reelY = h * 0.7;

  const reel = (cx: number) => (
    <Animated.View style={[{ position: "absolute", left: cx - reelR, top: reelY - reelR, width: reelR * 2, height: reelR * 2 }, spinStyle(rotate)]}>
      <Svg width={reelR * 2} height={reelR * 2}>
        <Defs>
          <RadialGradient id="reelHub" cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor="#1a1a1a" />
            <Stop offset="0.35" stopColor="#1a1a1a" />
            <Stop offset="0.36" stopColor="#c9ccd2" />
            <Stop offset="1" stopColor="#8f939b" />
          </RadialGradient>
        </Defs>
        <Circle cx={reelR} cy={reelR} r={reelR} fill="url(#reelHub)" stroke="#55585f" strokeWidth={2} />
        {[0, 60, 120, 180, 240, 300].map((deg) => {
          const a = (deg * Math.PI) / 180;
          return (
            <Ellipse
              key={deg}
              cx={reelR + Math.cos(a) * reelR * 0.62}
              cy={reelR + Math.sin(a) * reelR * 0.62}
              rx={reelR * 0.16}
              ry={reelR * 0.28}
              fill="#2a2c31"
            />
          );
        })}
        <Circle cx={reelR} cy={reelR} r={reelR * 0.18} fill="#111" />
      </Svg>
    </Animated.View>
  );

  return (
    <View style={{ width: w, height: h }} onLayout={onLayout}>
      <Svg width={w} height={h} style={StyleSheet.absoluteFill}>
        <Defs>
          <LinearGradient id="cassetteShell" x1="0" y1="0" x2="0.3" y2="1">
            <Stop offset="0" stopColor="#3a3d44" />
            <Stop offset="0.5" stopColor="#212329" />
            <Stop offset="1" stopColor="#17181c" />
          </LinearGradient>
        </Defs>
        <Rect x={0} y={0} width={w} height={h} rx={size * 0.05} fill="url(#cassetteShell)" />
        <Rect x={w * 0.06} y={h * 0.08} width={w * 0.88} height={h * 0.52} rx={6} fill="#ffffff" fillOpacity={0.06} stroke="#ffffff" strokeOpacity={0.14} />
        <Rect x={w * 0.31} y={h * 0.62} width={w * 0.38} height={h * 0.3} rx={h * 0.15} fill="#000000" fillOpacity={0.45} />
        {/* 螺丝孔 */}
        {[[w * 0.05, h * 0.12], [w * 0.95, h * 0.12], [w * 0.05, h * 0.88], [w * 0.95, h * 0.88]].map(([sx, sy], i) => (
          <Circle key={i} cx={sx} cy={sy} r={size * 0.014} fill="#0c0d10" stroke="#5a5d64" strokeWidth={1} />
        ))}
      </Svg>
      {/* 标签封面 */}
      <View style={{ position: "absolute", left: w * 0.07, top: h * 0.1, width: w * 0.86, height: h * 0.47 }}>
        <ProgressiveImage
          source={{ uri, headers }}
          placeholderSource={{ uri: placeholderUri || uri, headers }}
          style={{ width: "100%", height: "100%", borderRadius: 4 }}
        />
      </View>
      {reel(w * 0.31)}
      {reel(w * 0.69)}
    </View>
  );
};

// ─────────────────────────────────────────────────────────────────
// 拍立得：白色相纸 + 底部宽留白 + 轻微倾斜 + 柔和投影（静态）
export const PolaroidCover: React.FC<ArtProps & { title?: string }> = ({ uri, placeholderUri, headers, size, onLayout, title }) => {
  const pad = size * 0.055;
  const foot = size * 0.16;
  return (
    <View
      onLayout={onLayout}
      style={{
        width: size + pad * 2,
        padding: pad,
        paddingBottom: foot,
        backgroundColor: "#f6f6f3",
        borderRadius: 4,
        transform: [{ rotate: "-3deg" }],
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 12 },
        shadowOpacity: 0.5,
        shadowRadius: 18,
        elevation: 12,
      }}
    >
      <ProgressiveImage
        source={{ uri, headers }}
        placeholderSource={{ uri: placeholderUri || uri, headers }}
        style={{ width: size, height: size, borderRadius: 2 }}
      />
      {title ? (
        <Text numberOfLines={1} style={{ marginTop: size * 0.05, textAlign: "center", color: "#555", fontSize: size * 0.045, fontStyle: "italic" }}>
          {title}
        </Text>
      ) : null}
    </View>
  );
};

// ─────────────────────────────────────────────────────────────────
// 沉浸光晕：封面居中 + 放大封面副本作光晕 + 呼吸缩放（播放时）
export const AmbientCover: React.FC<ArtProps> = ({ uri, placeholderUri, headers, size, isPlaying, onLayout }) => {
  const rotation = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(rotation, { toValue: 1, duration: 2250, easing: Easing.inOut(Easing.sin), useNativeDriver: false }),
        Animated.timing(rotation, { toValue: 0, duration: 2250, easing: Easing.inOut(Easing.sin), useNativeDriver: false }),
      ]),
    );
    if (isPlaying) loop.start();
    else { loop.stop(); rotation.setValue(0); }
    return () => loop.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying]);
  const glowScale = rotation.interpolate({ inputRange: [0, 1], outputRange: [1.02, 1.18] });
  const glowOpacity = rotation.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0.7] });

  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }} onLayout={onLayout}>
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: glowOpacity, transform: [{ scale: glowScale }] }]} pointerEvents="none">
        <ProgressiveImage
          source={{ uri, headers }}
          placeholderSource={{ uri: placeholderUri || uri, headers }}
          style={{ width: "100%", height: "100%", borderRadius: size / 2 }}
        />
      </Animated.View>
      <ProgressiveImage
        source={{ uri, headers }}
        placeholderSource={{ uri: placeholderUri || uri, headers }}
        style={{ width: size * 0.76, height: size * 0.76, borderRadius: size * 0.08, shadowColor: "#000", shadowOffset: { width: 0, height: 20 }, shadowOpacity: 0.55, shadowRadius: 30, elevation: 14 }}
      />
    </View>
  );
};

/** 样式分发：square/vinyl 由调用方处理，此处仅分发四种扩展样式 */
export interface StyledCoverProps extends ArtProps {
  style: Exclude<CoverStyle, "square" | "vinyl">;
  title?: string;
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
