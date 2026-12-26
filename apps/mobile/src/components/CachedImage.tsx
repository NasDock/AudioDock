import React, { useEffect, useMemo, useState } from "react";
import { Image, type ImageProps } from "react-native";
import { cacheCover, getCachedCoverSync } from "../services/cache";

type CachedImageProps = ImageProps;

export const CachedImage: React.FC<CachedImageProps> = ({ source, ...props }) => {
  const [cachedUri, setCachedUri] = useState<string | null>(null);

  const remoteUri = useMemo(() => {
    if (!source || Array.isArray(source)) return null;
    if (typeof source === "number") return null;
    return source.uri || null;
  }, [source]);

  // 飞牛这类数据源的封面接口只认 Authorization 头：
  // 落盘缓存和最终渲染都要带上，否则 401。
  const headers = useMemo(() => {
    if (!source || Array.isArray(source) || typeof source === "number") return undefined;
    return (source as { headers?: Record<string, string> }).headers;
  }, [source]);

  useEffect(() => {
    let isMounted = true;

    if (!remoteUri) {
      setCachedUri(null);
      return;
    }

    if (!remoteUri.startsWith("http://") && !remoteUri.startsWith("https://")) {
      setCachedUri(remoteUri);
      return;
    }

    const memoryCached = getCachedCoverSync(remoteUri);
    if (memoryCached) {
      setCachedUri(memoryCached);
      return;
    }

    // 冷缓存时只让 cacheCover 发起网络下载；成功后再显示本地文件。
    // 不再同时挂载远端 Image，避免同一张图由两套加载器各下载一次。
    cacheCover(remoteUri, headers).then((uri) => {
      if (isMounted) {
        setCachedUri(uri);
      }
    });

    return () => {
      isMounted = false;
    };
  }, [remoteUri, headers]);

  if (typeof source === "number" || Array.isArray(source)) {
    return <Image {...props} source={source} />;
  }

  const memoryCachedUri = remoteUri ? getCachedCoverSync(remoteUri) : null;
  const isRemoteImage =
    !!remoteUri && (remoteUri.startsWith("http://") || remoteUri.startsWith("https://"));

  return (
    <Image
      {...props}
      source={{
        ...(source || {}),
        // 下载中的新封面继续保留上一张本地图，避免列表闪烁；首次挂载则显示占位背景。
        // 非 http 本地资源仍直接显示；下载失败时 cacheCover 返回远端 URL，保留原回退行为。
        uri: memoryCachedUri || cachedUri || (!isRemoteImage ? remoteUri : null) || undefined,
        headers,
      }}
    />
  );
};
