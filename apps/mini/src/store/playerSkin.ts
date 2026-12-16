import Taro from '@tarojs/taro'
import { useSyncExternalStore } from 'react'

/**
 * mini 播放页皮肤设置（对齐 desktop/mobile/hm store/playerSkin）：
 * 六种封面样式，与 VIP 主题插件 coverStyle 同键；优先级低于主题插件。
 * 与 desktop 一致：lyricsAlign（左/中/右）+ lyricsFontSize（rpx，24~44，默认 32）。
 * 用 Taro storage 持久化（key 与四端一致：audiodock-player-skin）。
 */
export type CoverStyle = 'square' | 'vinyl' | 'cd' | 'cassette' | 'polaroid' | 'ambient'
export type LyricsAlign = 'left' | 'center' | 'right'

interface PlayerSkinState {
  coverStyle: CoverStyle
  lyricsAlign: LyricsAlign
  lyricsFontSize: number
}

const STORAGE_KEY = 'audiodock-player-skin'
/** 旧版字号单独存储 key（迁移用） */
const LEGACY_FONT_SIZE_KEY = 'lyric_font_size'
const VALID: CoverStyle[] = ['square', 'vinyl', 'cd', 'cassette', 'polaroid', 'ambient']
const VALID_ALIGN: LyricsAlign[] = ['left', 'center', 'right']

export const PLAYER_SKIN_DEFAULTS = {
  coverStyle: 'square' as CoverStyle,
  lyricsAlign: 'center' as LyricsAlign,
  lyricFontSize: 32,
}

let state: PlayerSkinState = {
  coverStyle: PLAYER_SKIN_DEFAULTS.coverStyle,
  lyricsAlign: PLAYER_SKIN_DEFAULTS.lyricsAlign,
  lyricsFontSize: PLAYER_SKIN_DEFAULTS.lyricFontSize,
}
let listeners: Array<() => void> = []
let hydrated = false

const notify = () => listeners.forEach(fn => fn())

const normalizeFontSize = (raw: number): number | null => {
  if (!Number.isFinite(raw)) return null
  const n = Math.round(raw)
  if (n < 24 || n > 44) return null
  return n
}

const hydrate = (): void => {
  const next: PlayerSkinState = { ...state }
  let hasFontSize = false
  try {
    const raw = Taro.getStorageSync(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed) {
        if (VALID.includes(parsed.coverStyle)) {
          next.coverStyle = parsed.coverStyle as CoverStyle
        }
        if (VALID_ALIGN.includes(parsed.lyricsAlign)) {
          next.lyricsAlign = parsed.lyricsAlign as LyricsAlign
        }
        const size = normalizeFontSize(Number(parsed.lyricsFontSize))
        if (size !== null) {
          next.lyricsFontSize = size
          hasFontSize = true
        }
      }
    }
    // 旧版字号单独存 lyric_font_size（rpx）：皮肤 JSON 里没有字号时迁移一次
    if (!hasFontSize) {
      const legacy = Taro.getStorageSync(LEGACY_FONT_SIZE_KEY)
      const size = normalizeFontSize(Number(legacy))
      if (size !== null) next.lyricsFontSize = size
    }
  } catch (e) {
    console.warn('Failed to load player skin', e)
  } finally {
    state = next
    hydrated = true
    notify()
  }
}

void hydrate()

const persist = (): void => {
  try {
    Taro.setStorageSync(STORAGE_KEY, JSON.stringify(state))
  } catch (e) {
    console.warn('Failed to persist player skin', e)
  }
}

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
    state = { ...state, coverStyle }
    persist()
    notify()
  },
  setLyricsAlign: (lyricsAlign: LyricsAlign): void => {
    if (state.lyricsAlign === lyricsAlign) return
    state = { ...state, lyricsAlign }
    persist()
    notify()
  },
  setLyricsFontSize: (lyricsFontSize: number): void => {
    const size = normalizeFontSize(lyricsFontSize)
    if (size === null || state.lyricsFontSize === size) return
    state = { ...state, lyricsFontSize: size }
    persist()
    notify()
  },
  resetDefaults: (): void => {
    state = {
      coverStyle: PLAYER_SKIN_DEFAULTS.coverStyle,
      lyricsAlign: PLAYER_SKIN_DEFAULTS.lyricsAlign,
      lyricsFontSize: PLAYER_SKIN_DEFAULTS.lyricFontSize,
    }
    persist()
    notify()
  },
}

export function usePlayerSkin(): PlayerSkinState & {
  setCoverStyle: (v: CoverStyle) => void
  setLyricsAlign: (v: LyricsAlign) => void
  setLyricsFontSize: (v: number) => void
} {
  const skin = useSyncExternalStore(
    playerSkinStore.subscribe,
    playerSkinStore.getState,
    playerSkinStore.getState,
  )
  return {
    ...skin,
    setCoverStyle: playerSkinStore.setCoverStyle,
    setLyricsAlign: playerSkinStore.setLyricsAlign,
    setLyricsFontSize: playerSkinStore.setLyricsFontSize,
  }
}
