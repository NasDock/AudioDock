import { createContext, useContext } from 'react'

/** 首页标题栏通知入口：检测结果驱动图标，弹窗可见性独立（点击才弹）。 */
export interface NoticeContextValue {
  hasUpdate: boolean
  hasPromotion: boolean
  openUpdate: () => void
  openPromotion: () => void
}

const NoticeContext = createContext<NoticeContextValue>({
  hasUpdate: false,
  hasPromotion: false,
  openUpdate: () => {},
  openPromotion: () => {},
})

export const NoticeProvider = NoticeContext.Provider
export const useNotice = (): NoticeContextValue => useContext(NoticeContext)
