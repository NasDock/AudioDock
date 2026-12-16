import { useEffect, useState } from "react";
import type { CoverStyle } from "../store/playerSkin";

const VALID_COVER_STYLES: CoverStyle[] = [
  "square",
  "vinyl",
  "cd",
  "cassette",
  "polaroid",
  "ambient",
];

export interface DetailCoverStyle {
  coverStyle: CoverStyle;
  tonearm: "none" | "basic";
}

/**
 * 读取 useUiTheme 写入 :root 的生效封面样式（VIP 主题插件 > 本地皮肤 > 兜底方形）。
 * 独立 mini 窗口 / 主窗口底部 mini 条 / 播放详情页共用同一份 CSS 变量，
 * 确保封面样式在各处一致；MutationObserver 监听变量重写（切主题/改皮肤/悬停预览）。
 */
export function useDetailCoverStyle(): DetailCoverStyle {
  const [state, setState] = useState<DetailCoverStyle>({
    coverStyle: "square",
    tonearm: "none",
  });

  useEffect(() => {
    const sync = () => {
      const root = getComputedStyle(document.documentElement);
      const coverV = root.getPropertyValue("--ad-detail-cover-style").trim();
      const armV = root.getPropertyValue("--ad-detail-tonearm").trim();
      const nextCover = VALID_COVER_STYLES.includes(coverV as CoverStyle)
        ? (coverV as CoverStyle)
        : "square";
      const nextArm = armV === "basic" ? "basic" : "none";
      setState((prev) =>
        prev.coverStyle === nextCover && prev.tonearm === nextArm
          ? prev
          : { coverStyle: nextCover, tonearm: nextArm },
      );
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style"],
    });
    return () => observer.disconnect();
  }, []);

  return state;
}
