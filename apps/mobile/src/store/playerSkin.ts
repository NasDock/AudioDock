/**
 * Mobile 播放页本地皮肤设置（对齐 desktop store/playerSkin.ts）：
 * 相当于「内置插件」，优先级低于 VIP 播放器主题插件（playerThemeStore）——
 * 插件定义了的键以插件为准，插件没定义/非 VIP 时以本地选择为准。
 *
 * coverStyle 共六种（square/vinyl/cd/cassette/polaroid/ambient），与主题插件 coverStyle 同键；
 * lyricsAlign / lyricsFontSize 与 desktop 皮肤设置一致（歌词对齐 / 字号）。
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";

export type CoverStyle =
  | "square"
  | "vinyl"
  | "cd"
  | "cassette"
  | "polaroid"
  | "ambient";

export type LyricsAlign = "left" | "center" | "right";

/** 合法样式白名单（hydrate 校验用，与 CoverStyle 保持同步） */
const VALID_COVER_STYLES: CoverStyle[] = [
  "square",
  "vinyl",
  "cd",
  "cassette",
  "polaroid",
  "ambient",
];

const VALID_LYRICS_ALIGNS: LyricsAlign[] = ["left", "center", "right"];

export const PLAYER_SKIN_DEFAULTS = {
  coverStyle: "square" as CoverStyle,
  lyricsAlign: "center" as LyricsAlign,
  lyricsFontSize: 16,
};

interface PlayerSkinState {
  coverStyle: CoverStyle;
  lyricsAlign: LyricsAlign;
  lyricsFontSize: number;
}

const STORAGE_KEY = "audiodock-player-skin";
/** 旧版独立字号存储 key（迁移用） */
const LEGACY_FONT_SIZE_KEY = "lyric_font_size";

let state: PlayerSkinState = { ...PLAYER_SKIN_DEFAULTS };
let listeners: Array<() => void> = [];
let hydrated = false;

const notify = () => listeners.forEach((fn) => fn());

const persist = () => {
  AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(state)).catch((e) => {
    console.warn("Failed to persist player skin", e);
  });
};

const normalizeFontSize = (raw: number): number | null => {
  if (!Number.isFinite(raw)) return null;
  const size = Math.round(raw);
  if (size < 12 || size > 28) return null;
  return size;
};

const hydrate = (): void => {
  AsyncStorage.getItem(STORAGE_KEY)
    .then(async (raw) => {
      const next: PlayerSkinState = { ...state };
      let hasFontSize = false;
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed) {
            if (VALID_COVER_STYLES.includes(parsed.coverStyle)) {
              next.coverStyle = parsed.coverStyle as CoverStyle;
            }
            if (VALID_LYRICS_ALIGNS.includes(parsed.lyricsAlign)) {
              next.lyricsAlign = parsed.lyricsAlign as LyricsAlign;
            }
            const size = normalizeFontSize(parsed.lyricsFontSize);
            if (size !== null) {
              next.lyricsFontSize = size;
              hasFontSize = true;
            }
          }
        } catch (e) {
          console.warn("Failed to parse persisted player skin", e);
        }
      }
      // 旧版字号单独存 lyric_font_size：皮肤 JSON 里没有字号时迁移一次
      if (!hasFontSize) {
        try {
          const legacy = await AsyncStorage.getItem(LEGACY_FONT_SIZE_KEY);
          if (legacy != null) {
            const size = normalizeFontSize(parseFloat(legacy));
            if (size !== null) next.lyricsFontSize = size;
          }
        } catch {
          // ignore migration failure
        }
      }
      state = next;
    })
    .catch((e) => console.warn("Failed to load player skin", e))
    .finally(() => {
      hydrated = true;
      notify();
    });
};

void hydrate();

export const playerSkinStore = {
  getState: () => state,
  isHydrated: () => hydrated,

  subscribe: (fn: () => void) => {
    listeners.push(fn);
    return () => {
      listeners = listeners.filter((l) => l !== fn);
    };
  },

  setCoverStyle: (coverStyle: CoverStyle) => {
    if (state.coverStyle === coverStyle) return;
    state = { ...state, coverStyle };
    persist();
    notify();
  },

  setLyricsAlign: (lyricsAlign: LyricsAlign) => {
    if (state.lyricsAlign === lyricsAlign) return;
    state = { ...state, lyricsAlign };
    persist();
    notify();
  },

  setLyricsFontSize: (lyricsFontSize: number) => {
    const size = normalizeFontSize(lyricsFontSize) ?? state.lyricsFontSize;
    if (state.lyricsFontSize === size) return;
    state = { ...state, lyricsFontSize: size };
    persist();
    notify();
  },
};

/** React 订阅入口 */
export function usePlayerSkin(): PlayerSkinState & {
  setCoverStyle: (v: CoverStyle) => void;
  setLyricsAlign: (v: LyricsAlign) => void;
  setLyricsFontSize: (v: number) => void;
} {
  const state = useSyncExternalStore(
    playerSkinStore.subscribe,
    playerSkinStore.getState,
  );
  return {
    ...state,
    setCoverStyle: playerSkinStore.setCoverStyle,
    setLyricsAlign: playerSkinStore.setLyricsAlign,
    setLyricsFontSize: playerSkinStore.setLyricsFontSize,
  };
}
