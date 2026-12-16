/**
 * hm 播放页本地皮肤设置 —— 对齐 desktop/mobile playerSkinStore。
 *
 * 相当于「内置插件」：优先级低于 VIP 播放器主题插件（playerThemeStore），
 * 插件定义了的键以插件为准，插件没定义/非 VIP 时以本地选择为准。
 * 与 desktop/mobile 一致：coverStyle（六种）+ lyricsAlign（左/中/右）+ lyricsFontSize（12~28）。
 *
 * kvStore（preferences 'audiodock_kv'）持久化，key 与 desktop/mobile 同为 'audiodock-player-skin'。
 */
import { kvStore } from 'features_storage';
import { Logger } from 'audiodock_common';

const TAG = 'PlayerSkinStore';
const STORAGE_KEY = 'audiodock-player-skin';
const LEGACY_FONT_SIZE_KEY = 'lyric_font_size';

export type CoverStyle = 'square' | 'vinyl' | 'cd' | 'cassette' | 'polaroid' | 'ambient';
export type LyricsAlign = 'left' | 'center' | 'right';

export class PlayerSkinDefaults {
  coverStyle: CoverStyle = 'square';
  lyricsAlign: LyricsAlign = 'center';
  lyricsFontSize: number = 16;
}

export const PLAYER_SKIN_DEFAULTS: PlayerSkinDefaults = new PlayerSkinDefaults();

interface PersistShape {
  coverStyle: CoverStyle;
  lyricsAlign: LyricsAlign;
  lyricsFontSize: number;
}

type Listener = () => void;

export class PlayerSkinStore {
  private coverStyle: CoverStyle = PLAYER_SKIN_DEFAULTS.coverStyle;
  private lyricsAlign: LyricsAlign = PLAYER_SKIN_DEFAULTS.lyricsAlign;
  private lyricsFontSize: number = PLAYER_SKIN_DEFAULTS.lyricsFontSize;
  private listeners = new Set<Listener>();
  private hydrated = false;
  private hydrating: Promise<void> | null = null;

  isHydrated(): boolean {
    return this.hydrated;
  }

  hydrate(): Promise<void> {
    if (this.hydrating === null) {
      this.hydrating = kvStore.get(STORAGE_KEY)
        .then((raw: string | null): Promise<void> => {
          let hasFontSize: boolean = false;
          if (raw !== null && raw.length > 0) {
            try {
              const parsed = JSON.parse(raw) as PersistShape;
              const style: string = parsed.coverStyle;
              if (style === 'square' || style === 'vinyl' || style === 'cd' ||
                  style === 'cassette' || style === 'polaroid' || style === 'ambient') {
                this.coverStyle = style as CoverStyle;
              }
              const align: string = parsed.lyricsAlign;
              if (align === 'left' || align === 'center' || align === 'right') {
                this.lyricsAlign = align as LyricsAlign;
              }
              const size: number = parsed.lyricsFontSize;
              if (typeof size === 'number' && size >= 12 && size <= 28) {
                this.lyricsFontSize = Math.round(size);
                hasFontSize = true;
              }
            } catch (e) {
              Logger.w(TAG, `parse persisted skin failed: ${String(e)}`);
            }
          }
          // 旧版字号单独存 lyric_font_size：皮肤 JSON 里没有字号时迁移一次
          if (hasFontSize) return Promise.resolve();
          return kvStore.get(LEGACY_FONT_SIZE_KEY).then((legacy: string | null): void => {
            if (legacy === null || legacy.length === 0) return;
            const n: number = Number(legacy);
            if (!Number.isNaN(n) && n >= 12 && n <= 28) {
              this.lyricsFontSize = Math.round(n);
            }
          }).catch((): void => undefined);
        })
        .catch((e: Error): void => {
          Logger.w(TAG, `load skin failed: ${String(e)}`);
        })
        .finally((): void => {
          this.hydrated = true;
          this.notify();
        });
    }
    return this.hydrating;
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }

  private persist(): void {
    const shape: PersistShape = {
      coverStyle: this.coverStyle,
      lyricsAlign: this.lyricsAlign,
      lyricsFontSize: this.lyricsFontSize,
    };
    kvStore.set(STORAGE_KEY, JSON.stringify(shape)).catch((e: Error): void => {
      Logger.w(TAG, `persist failed: ${String(e)}`);
    });
  }

  getCoverStyle(): CoverStyle {
    return this.coverStyle;
  }

  setCoverStyle(v: CoverStyle): void {
    if (this.coverStyle === v) return;
    this.coverStyle = v;
    this.persist();
    this.notify();
  }

  getLyricsAlign(): LyricsAlign {
    return this.lyricsAlign;
  }

  setLyricsAlign(v: LyricsAlign): void {
    if (this.lyricsAlign === v) return;
    this.lyricsAlign = v;
    this.persist();
    this.notify();
  }

  getLyricsFontSize(): number {
    return this.lyricsFontSize;
  }

  setLyricsFontSize(v: number): void {
    const size: number = Math.min(28, Math.max(12, Math.round(v)));
    if (this.lyricsFontSize === size) return;
    this.lyricsFontSize = size;
    this.persist();
    this.notify();
  }

  /** 恢复默认（对齐 desktop handleReset） */
  resetDefaults(): void {
    this.coverStyle = PLAYER_SKIN_DEFAULTS.coverStyle;
    this.lyricsAlign = PLAYER_SKIN_DEFAULTS.lyricsAlign;
    this.lyricsFontSize = PLAYER_SKIN_DEFAULTS.lyricsFontSize;
    this.persist();
    this.notify();
  }
}

export const playerSkinStore = new PlayerSkinStore();
