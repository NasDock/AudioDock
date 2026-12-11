import React, { createContext, useContext } from "react";

/**
 * 首页标题栏通知入口（新版本 / 活动）。
 *
 * 检测结果（是否有更新/活动）与弹窗可见性解耦：
 * 有内容时标题栏显示图标，用户点图标才打开弹窗。
 */
export interface NoticeContextValue {
  hasUpdate: boolean;
  hasPromotion: boolean;
  openUpdate: () => void;
  openPromotion: () => void;
}

const NoticeContext = createContext<NoticeContextValue>({
  hasUpdate: false,
  hasPromotion: false,
  openUpdate: () => {},
  openPromotion: () => {},
});

export const NoticeProvider = NoticeContext.Provider;
export const useNotice = (): NoticeContextValue => useContext(NoticeContext);
