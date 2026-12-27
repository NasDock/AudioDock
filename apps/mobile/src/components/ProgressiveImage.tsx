/**
 * 渐进式封面：先用低档占位图（列表已加载、命中缓存）立即显示，后台预载高清图，
 * 加载完成后替换为高清，避免"点击列表播放 → mini/详情页封面重新下载期间黑屏"。
 *
 * 实现：低清图只作底层占位，高清图由最终显示位置的 Image 直接加载；
 * 高清 onLoad 后移除占位，不再经过 prefetch/隐藏 Image 再切换到另一个显示节点。
 * 因此目标图只有一次网络加载和一次原生解码，headers 也始终由真实显示节点携带。
 *
 * 切歌竞态：placeholderSource 的 uri 变化即视为换图，立即回落占位并废弃旧高清；
 * 高清完成回调校验图片判定键，避免上一首的迟到回调影响新曲。
 */
import React, { useEffect, useRef, useState } from "react";
import {
  Image,
  ImageSourcePropType,
  LayoutChangeEvent,
  StyleProp,
  StyleSheet,
  View,
  ViewStyle,
} from "react-native";

interface ProgressiveImageProps {
  /** 高清目标图（可含 headers） */
  source: ImageSourcePropType;
  /** 低档占位图（与播放列表同参数，命中缓存秒开；可含 headers） */
  placeholderSource: ImageSourcePropType;
  /** 外层容器样式（承载宽高/圆角等布局） */
  style?: StyleProp<ViewStyle>;
  onLayout?: (event: LayoutChangeEvent) => void;
  testID?: string;
}

const getUri = (source: ImageSourcePropType): string | undefined => {
  if (!source || typeof source === "number") return undefined;
  if (Array.isArray(source)) return source[0]?.uri;
  return (source as { uri?: string }).uri;
};

const ProgressiveImage: React.FC<ProgressiveImageProps> = ({
  source,
  placeholderSource,
  style,
  onLayout,
  testID,
}) => {
  const targetUri = getUri(source);
  const placeholderUri = getUri(placeholderSource);
  const [readyUri, setReadyUri] = useState<string | undefined>(undefined);
  // 切歌判定键：占位 uri + 高清 uri 共同决定"是不是同一张待显示的图"。
  // 只比较占位 uri 会漏掉"同一首歌因内外网切换导致高清 URL 变化"（900 档内网直连原图、
  // 外网走 optimize）的情况，那种情况下 readyUri 残留会让显示层错误回落到低档图。
  const imageKey = `${placeholderUri}||${targetUri}`;
  const lastImageKeyRef = useRef(imageKey);

  // 切歌/换源：判定键变化 → 清空就绪标记，立即回落到新占位图
  useEffect(() => {
    if (imageKey !== lastImageKeyRef.current) {
      lastImageKeyRef.current = imageKey;
      setReadyUri(undefined);
    }
  }, [imageKey]);

  // 目标图与占位图不同且尚未加载完成时，占位图保留在高清图下层。
  // 高清图自始至终由同一个真实 Image 加载，避免预载节点与显示节点重复请求/解码。
  const showPlaceholder =
    !!targetUri && targetUri !== placeholderUri && readyUri !== targetUri;

  const promoteHiRes = (): void => {
    // 只在判定键未变（未切歌）时才移除占位，防止旧高清回调影响新曲。
    if (lastImageKeyRef.current === imageKey) {
      setReadyUri(targetUri);
    }
  };

  return (
    <View style={[styles.wrapper, style]} onLayout={onLayout} testID={testID}>
      {showPlaceholder ? (
        <Image
          key="placeholder"
          source={placeholderSource}
          style={[styles.image, StyleSheet.absoluteFill]}
          resizeMode="cover"
        />
      ) : null}
      <Image
        key={imageKey}
        source={source}
        style={styles.image}
        resizeMode="cover"
        onLoad={promoteHiRes}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    overflow: "hidden",
  },
  image: {
    width: "100%",
    height: "100%",
  },
});

export default ProgressiveImage;
