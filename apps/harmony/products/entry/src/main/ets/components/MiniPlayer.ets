import router from '@ohos.router';
import { buildTheme } from 'features_ui';
import type { Theme, ThemeMode } from 'features_ui';
import { Logger } from 'audiodock_common';
import { trackApi } from 'features_network';
import type { PlaybackQualityOption, PlaybackQualityProfile } from 'features_network';
import { kvStore } from 'features_storage';
import { playerStore } from '../context/PlayerStore';
import type { PlayerStateView, Track } from '../context/PlayerStore';
import { getCurrentQuality } from '../services/trackQuality';
import type { Quality } from '../services/trackQuality';
import { playerSkinStore } from '../theme/playerSkinStore';
import type { CoverStyle } from '../theme/playerSkinStore';
import { playerThemeStore } from '../theme/playerThemeStore';
import { getCachedDominantColor, rgbToHex } from '../utils/dominantColor';
import { CoverImage } from './CoverImage';
import { AppIcon } from './AppIcon';
import { VinylCover } from './VinylCover';
import { CdCover, CassetteCover, PolaroidCover, AmbientCover } from './CoverStyles';

/** 迷你播放器是否有内容（队列非空）。空队列时不占高度，供页面计算底部避让留白。 */
export function miniPlayerHasContent(): boolean {
  return playerStore.view().queue.length > 0;
}

/**
 * 全局迷你播放器，布局与行为对齐 mobile 的 MiniPlayer：
 * 封面 40×40 + 标题/艺人 + 上一首/播放暂停/下一首，点击整行进 PlayerPage。
 * MainPage 已悬浮在 tab 栏上方；其余需要展示的页面在根 Column 末尾挂载，
 * 隐藏页面（登录/播放器/设置/音源管理/MV）与 mobile 的 hideBottomBar 一致不挂。
 */
@Component
export struct MiniPlayer {
  @State private view: PlayerStateView = playerStore.view();
  @StorageLink('themeMode') @Watch('onThemeModeChange') themeMode: ThemeMode = 'light';
  @StorageProp('appLang') appLang: string = 'zh-CN';
  @State theme: Theme = buildTheme('light');
  // 音频品质徽标（对齐 mini MiniPlayer：艺术家右侧纯展示，不可点击；
  // 选中口径与 PlayerPage 一致 = 设置页偏好档校验后回落 defaultQuality）
  @State private qualityLabel: string = '';
  private qualityTrackId: string = '';
  private unsub: () => void = () => {};
  // 封面样式跟随当前生效皮肤（对齐 PlayerPage）：VIP 主题插件 > 本地皮肤，ambient 非 VIP 回退方形
  @State private skinCoverStyle: CoverStyle = 'square';
  @State private effectiveCoverStyle: CoverStyle = 'square';
  @State private isPlusVip: boolean = false;
  private unsubSkin: () => void = () => {};
  private unsubTheme: () => void = () => {};

  onThemeModeChange(): void {
    this.theme = buildTheme(this.themeMode);
    this.refreshEffectiveStyle();
  }

  aboutToAppear(): void {
    this.theme = buildTheme(this.themeMode);
    this.unsub = playerStore.subscribe(() => {
      this.view = playerStore.view();
      this.refreshQualityOnTrackChange();
      this.refreshAccentHex();
    });
    this.refreshQualityOnTrackChange();
    // 皮肤/主题 store 水合 + 订阅，样式变化即时同步到 mini 条封面
    this.unsubSkin = playerSkinStore.subscribe((): void => this.refreshEffectiveStyle());
    this.unsubTheme = playerThemeStore.subscribe((): void => this.refreshEffectiveStyle());
    playerSkinStore.hydrate().then((): void => this.refreshEffectiveStyle());
    playerThemeStore.hydrate().then((): void => this.refreshEffectiveStyle());
    void this.loadVipStatus();
    this.refreshEffectiveStyle();
    this.refreshAccentHex();
  }

  aboutToDisappear(): void {
    this.unsub();
    this.unsubSkin();
    this.unsubTheme();
  }

  private current(): Track | null {
    if (this.view.queue.length === 0) return null;
    return this.view.queue[this.view.currentIndex] ?? null;
  }

  /** 封面主题色（卡带外壳 / 光晕着色用；预取缓存命中即同步可读，未命中用兜底） */
  @State private accentHex: string = '#B08080';

  private refreshAccentHex(): void {
    const cur = this.current();
    if (cur === null) return;
    const rgb = getCachedDominantColor(cur.coverUrl);
    if (rgb !== null) this.accentHex = rgbToHex(rgb);
  }

  /** 本地 VIP 判定（对齐 PlayerThemePage.loadVipStatus，不发网络请求） */
  private async loadVipStatus(): Promise<void> {
    try {
      const status = await kvStore.get('plus_vip_status');
      let vip: boolean = status === 'true';
      if (!vip) {
        const data = await kvStore.get('plus_vip_data');
        if (data !== null) {
          try {
            const parsed = JSON.parse(data) as Record<string, Object>;
            vip = !!parsed['vipTier'] && parsed['vipTier'] !== 'NONE';
          } catch (e) {
            Logger.w('MiniPlayer', `parse vip data failed: ${String(e)}`);
          }
        }
      }
      this.isPlusVip = vip;
      this.refreshEffectiveStyle();
    } catch (e) {
      Logger.w('MiniPlayer', `loadVipStatus failed: ${String(e)}`);
    }
  }

  /** 生效封面样式：VIP 主题插件显式定义优先，否则本地皮肤；ambient 非 VIP 回退方形 */
  private refreshEffectiveStyle(): void {
    this.skinCoverStyle = playerSkinStore.getCoverStyle();
    const mode: 'light' | 'dark' = this.themeMode === 'light' ? 'light' : 'dark';
    const tokens = this.isPlusVip ? playerThemeStore.activeTokens(mode) : null;
    const pluginStyle = tokens?.coverStyle;
    let style: CoverStyle = this.skinCoverStyle;
    if (pluginStyle === 'square' || pluginStyle === 'vinyl' || pluginStyle === 'cd' ||
        pluginStyle === 'cassette' || pluginStyle === 'polaroid' || pluginStyle === 'ambient') {
      style = pluginStyle as CoverStyle;
    }
    if (style === 'ambient' && !this.isPlusVip) style = 'square';
    this.effectiveCoverStyle = style;
  }

  /** 曲目变化时拉音质档位（对齐 PlayerPage.refreshQualityProfile 的口径与竞态处理） */
  private refreshQualityOnTrackChange(): void {
    const cur = this.current();
    const curId: string = cur ? cur.id : '';
    if (curId === this.qualityTrackId) return;
    this.qualityTrackId = curId;
    if (!cur || cur.contentType === 'AUDIOBOOK') {
      this.qualityLabel = '';
      return;
    }
    trackApi.playbackQualities(curId)
      .then((profile: PlaybackQualityProfile) => {
        return getCurrentQuality().then((preferred: Quality): void => {
          if (this.qualityTrackId !== curId) return; // 慢响应覆盖新曲目状态
          const options: PlaybackQualityOption[] = profile.options ?? [];
          let selected: string = profile.defaultQuality;
          if (options.some((o: PlaybackQualityOption): boolean => o.quality === preferred)) {
            selected = preferred;
          }
          const opt = options.find((o: PlaybackQualityOption): boolean => o.quality === selected);
          this.qualityLabel = opt ? opt.label : '无损';
        });
      })
      .catch((e: Error): void => {
        Logger.w('MiniPlayer', `refreshQuality failed: ${String(e)}`);
        if (this.qualityTrackId !== curId) return;
        this.qualityLabel = '无损'; // 兜底静态文案（对齐 PlayerPage）
      });
  }

  build() {
    if (this.view.queue.length > 0) {
      Row() {
        // 封面样式跟随当前生效皮肤（与 PlayerPage / 桌面端 mini 条一致）
        if (this.effectiveCoverStyle === 'vinyl') {
          VinylCover({
            path: this.current()?.coverUrl ?? null,
            discSize: 40,
            fallbackText: (this.current()?.title ?? '?').substring(0, 1),
            isPlaying: this.view.isPlaying,
          })
        } else if (this.effectiveCoverStyle === 'cd') {
          CdCover({
            path: this.current()?.coverUrl ?? null,
            discSize: 40,
            fallbackText: (this.current()?.title ?? '?').substring(0, 1),
            isPlaying: this.view.isPlaying,
          })
        } else if (this.effectiveCoverStyle === 'cassette') {
          CassetteCover({
            path: this.current()?.coverUrl ?? null,
            discSize: 40,
            fallbackText: (this.current()?.title ?? '?').substring(0, 1),
            isPlaying: this.view.isPlaying,
            title: this.current()?.title ?? '',
            accentHex: this.accentHex,
          })
        } else if (this.effectiveCoverStyle === 'polaroid') {
          PolaroidCover({
            path: this.current()?.coverUrl ?? null,
            discSize: 40,
            fallbackText: (this.current()?.title ?? '?').substring(0, 1),
            title: this.current()?.title ?? '',
            artist: this.current()?.artist ?? '',
          })
        } else if (this.effectiveCoverStyle === 'ambient') {
          AmbientCover({
            path: this.current()?.coverUrl ?? null,
            discSize: 40,
            fallbackText: (this.current()?.title ?? '?').substring(0, 1),
            isPlaying: this.view.isPlaying,
            rhythmSeedText: (this.current()?.coverUrl ?? '') + (this.current()?.title ?? ''),
            accentHex: this.accentHex,
            trackId: this.current()?.id ?? '',
            positionMs: this.view.currentMs,
          })
        } else {
          CoverImage({
            path: this.current()?.coverUrl ?? null,
            imgWidth: 40,
            imgHeight: 40,
            radius: 4,
            fallbackText: (this.current()?.title ?? '?').substring(0, 1),
          })
        }
        Column({ space: 2 }) {
          Text(this.current()?.title ?? '')
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.theme.colors.text)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          // 艺术家 + 品质徽标（对齐 mini MiniPlayer mini-artist-row）
          Row({ space: 6 }) {
            Text(this.current()?.artist ?? '')
              .fontSize(12)
              .fontColor(this.theme.colors.textSecondary)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1)
            if (this.current()?.contentType !== 'AUDIOBOOK' && this.qualityLabel.length > 0) {
              Row() {
                Text(this.qualityLabel)
                  .fontSize(10)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.theme.colors.textSecondary)
              }
              .padding({ left: 6, right: 6, top: 1, bottom: 1 })
              .borderRadius(999)
              .border({ width: 1, color: this.theme.colors.border })
            }
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        .margin({ left: 10 })

        Row({ space: 20 }) {
          AppIcon({ name: 'skip-back', iconSize: 20, color: this.theme.colors.text })
            .onClick(() => playerStore.playPrevious().catch(() => undefined))
          AppIcon({
            name: this.view.isPlaying ? 'pause' : 'play',
            iconSize: 20,
            color: this.theme.colors.primary,
          })
            .onClick(() => playerStore.togglePlay().catch(() => undefined))
          AppIcon({ name: 'skip-forward', iconSize: 20, color: this.theme.colors.text })
            .onClick(() => playerStore.playNext().catch(() => undefined))
        }
        .margin({ left: 10 })
      }
      .height(60)
      .width('100%')
      .backgroundColor(this.theme.colors.background)
      .padding({ left: 10, right: 10 })
      .onClick(() => router.pushUrl({ url: 'pages/PlayerPage' }));
    }
  }
}
