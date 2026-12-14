import Taro from '@tarojs/taro'
import { useSyncExternalStore } from 'react'

/**
 * mini 播放页皮肤设置（对齐 mobile/hm/desktop store/playerSkin）：
 * 六种封面样式，与 VIP 主题插件 coverStyle 同键；优先级低于主题插件。
 * 用 Taro storage 持久化（key 与四端一致：audiodock-player-skin）。
 */
export type CoverStyle = 'square' | 'vinyl' | 'cd' | 'cassette' | 'polaroid' | 'ambient'

interface PlayerSkinState {
  coverStyle: CoverStyle
}

const STORAGE_KEY = 'audiodock-player-skin'
const VALID: CoverStyle[] = ['square', 'vinyl', 'cd', 'cassette', 'polaroid', 'ambient']

let state: PlayerSkinState = { coverStyle: 'square' }
let listeners: Array<() => void> = []
let hydrated = false

const notify = () => listeners.forEach(fn => fn())

const hydrate = (): void => {
  try {
    const raw = Taro.getStorageSync(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && VALID.includes(parsed.coverStyle)) {
        state = { coverStyle: parsed.coverStyle as CoverStyle }
      }
    }
  } catch (e) {
    console.warn('Failed to load player skin', e)
  } finally {
    hydrated = true
    notify()
  }
}

void hydrate()

export const playerSkinStore = {
  getState: (): PlayerSkinState => state,
  isHydrated: (): boolean => hydrated,
  subscribe: (fn: () => void) => {
    listeners.push(fn)
    return () => {
      listeners = listeners.filter(l => l !== fn)
    }
  },
  setCoverStyle: (coverStyle: CoverStyle): void => {
    if (state.coverStyle === coverStyle) return
    state = { coverStyle }
    try {
      Taro.setStorageSync(STORAGE_KEY, JSON.stringify(state))
    } catch (e) {
      console.warn('Failed to persist player skin', e)
    }
    notify()
  },
}

export function usePlayerSkin(): PlayerSkinState & { setCoverStyle: (v: CoverStyle) => void } {
  const skin = useSyncExternalStore(
    playerSkinStore.subscribe,
    playerSkinStore.getState,
    playerSkinStore.getState,
  )
  return { ...skin, setCoverStyle: playerSkinStore.setCoverStyle }
}
