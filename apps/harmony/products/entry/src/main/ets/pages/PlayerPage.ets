import router from '@ohos.router';
import promptAction from '@ohos.promptAction';
import type { common } from '@kit.AbilityKit';
import { buildTheme } from 'features_ui';
import type { Theme, ThemeMode } from 'features_ui';
import { t, getLang } from 'features_i18n';
import { formatDuration, Logger } from 'audiodock_common';
import { trackApi, playlistApi, artistApi, albumApi, miApi, plusApi, setPlusAuthToken, deviceApi, mvApi, isMvSupported, trackEvent, TE } from 'features_network';
import type { PlaylistDto, ArtistDto, AlbumDto, MiDevice, TrackDto, OnlineDevice, MVDto, PlaybackQualityOption, PlaybackQualityProfile } from 'features_network';
import { kvStore } from 'features_storage';
import type { LyricLine } from 'features_player';
import { playerStore } from '../context/PlayerStore';
import type { PlayerStateView, Track } from '../context/PlayerStore';
import { syncStore } from '../context/SyncStore';
import type { SyncStateView } from '../context/SyncStore';
import { resolveTrackToPlayer } from '../services/trackResolver';
import { getCurrentQuality } from '../services/trackQuality';
import type { Quality } from '../services/trackQuality';
import { getOrCreateDeviceId } from '../utils/device';
import { getImageUrl } from '../utils/image';
import { coverDisplayUri } from '../utils/coverCache';
import { socketService } from 'features_socket';
import { likesHistory } from '../services/LikesHistoryService';
import { downloadTrack, isTrackDownloaded } from '../services/downloadService';
import type { EventPayload, EventPayloadId } from '../services/LikesHistoryService';
import { CoverImage } from '../components/CoverImage';
import { AppIcon } from '../components/AppIcon';
import type { AppIconName } from '../components/AppIcon';
import { XiaoAiIcon } from '../components/XiaoAiIcon';
import { PlayingIndicator } from '../components/PlayingIndicator';
import { SyncInviteModal } from '../components/SyncInviteModal';
import { SyncNotification } from '../components/SyncNotification';
import { mvPlaylistStore } from '../store/MvPlaylistStore';
import { playerThemeStore } from '../theme/playerThemeStore';
import type { PlayerThemeTokens } from '../theme/playerThemeSchema';
import { playerSkinStore } from '../theme/playerSkinStore';
import type { CoverStyle, LyricsAlign } from '../theme/playerSkinStore';
import { fetchDominantColor, getCachedDominantColor, rgbToHex, alphaHex, shade } from '../utils/dominantColor';
import { applySystemBar, applyPlayerSystemBar } from '../services/systemBar';
import type { Rgb } from '../utils/dominantColor';
import { VinylCover } from '../components/VinylCover';
import { CdCover, CassetteCover, PolaroidCover, AmbientCover } from '../components/CoverStyles';

class MoreOption {
  key: string = '';
  label: string = '';
  icon: AppIconName = 'gear';
  disabled: boolean = false;

  constructor(key: string, label: string, icon: AppIconName = 'gear', disabled: boolean = false) {
    this.key = key;
    this.label = label;
    this.icon = icon;
    this.disabled = disabled;
  }
}

/** 播放器样式选项（皮肤设置面板 3×2 网格） */
class SkinStyleOption {
  value: CoverStyle = 'square';
  labelKey: string = '';

  constructor(value: CoverStyle, labelKey: string) {
    this.value = value;
    this.labelKey = labelKey;
  }
}

/** 播放流转的播放列表载体 */
class TransferPlaylist {
  list: Track[] = [];
  index: number = 0;
}

/** 横屏堆叠式封面轮播（1-2-3-2-1）的渲染项：队列绝对索引（ForEach key）+ 曲目 */
class CoverFlowEntry {
  idx: number = 0;
  track: Track | null = null;
}

/** 播放流转 payload（ArkTS 严格模式要求显式 class，禁用未声明接口的对象字面量） */
class TransferSessionPayload {
  targetDeviceId: string = '';
  /** 兜底匹配维度：deviceId 漂移时服务端按 deviceName+platform 回退匹配 */
  targetDeviceName: string = '';
  targetPlatform: string = '';
  currentTrack: Track | null = null;
  playlist: TransferPlaylist = new TransferPlaylist();
  progress: number = 0;
}

/** 把任意端（web/mobile/hm）发来的流转曲目规范化为 hm 播放器内部 Track。 */
function normalizeTransferTrack(raw: Record<string, Object>): Track {
  const pickStr = (...keys: string[]): string => {
    for (const k of keys) {
      const v = raw[k];
      if (v !== undefined && v !== null && String(v) !== '') return String(v);
    }
    return '';
  };
  const pickNum = (key: string): number | undefined => {
    const v = raw[key];
    return typeof v === 'number' ? v : undefined;
  };
  const id = pickStr('id');
  const path = pickStr('path');
  let url = pickStr('url');
  if (!url) {
    if (path && (path.startsWith('http://') || path.startsWith('https://'))) {
      url = path;
    } else if (id) {
      url = trackApi.streamUrl(id, 'high');
    }
  }
  const track: Track = {
    id,
    title: pickStr('title', 'name'),
    url,
    artist: pickStr('artist') || undefined,
    album: pickStr('album') || undefined,
    duration: pickNum('duration'),
    ext: pickStr('ext') || undefined,
    coverUrl: pickStr('coverUrl', 'cover') || undefined,
    lyrics: pickStr('lyrics') || undefined,
    contentType: pickStr('contentType', 'type') || undefined,
  };
  return track;
}

/**
 * 播放器详情页，布局与行为对齐 mobile 的 PlayerDetailView：
 * 竖屏：顶部左侧返回（chevron-down）、右侧更多按钮（⋮，打开选项半模态）；中部封面 200×200
 * （点按切换歌词）/ 歌词列表（高亮当前行并自动滚动居中，点按切回封面）；底部信息行
 * （曲名+艺人+喜欢）、进度条（松手 seek）、控制行（播放模式 / 上一首 / 播放暂停 / 下一首 / 播放列表）。
 * 横屏（根容器 width > height）：左右双列布局——左列封面 250×250 居中 + 返回/更多按钮
 * 绝对定位于左上/右上 + 控制条悬浮左列底部（bottom:40, left:10%），空间不足时 3s 无操作
 * 自动隐藏控制条、点封面切换显隐；右列常驻歌词列表（有声书时为播放列表）。
 * 播放列表用半模态展示，点击行跳转播放。
 */
@Entry
@Component
struct PlayerPage {
  @State private view: PlayerStateView = playerStore.view();
  // 倍速独立成响应式字段：@State 对 view 对象的嵌套属性（view.speed）不做深度观察，
  // subscribe 里整体替换 view 时子组件未必重建（参考设置页 themeMode 用 @StorageLink 而非嵌套对象）。
  @State private speed: number = playerStore.view().speed;
  // 跳过片头/片尾秒数独立成响应式字段：与 speed 同理，@State 对 view.skipIntroDuration
  // 这类嵌套属性不做深度观察，subscribe 里整体替换 view 时角标不会重绘（导致确认后仍显示"关"）。
  @State private skipIntroSec: number = playerStore.view().skipIntroDuration;
  @State private skipOutroSec: number = playerStore.view().skipOutroDuration;
  @State private showLyrics: boolean = false;
  @State private showPlaylist: boolean = false;
  // 修复 3：播放列表三 Tab（current/history/favorites），对齐 mobile PlaylistModal TabType
  @State private playlistTab: 'current' | 'history' | 'favorites' = 'current';
  @State private playlistTabLoaded: Record<string, boolean> = {};
  @State private showMore: boolean = false;
  @State private liked: boolean = false;
  @State private showSleepTimer: boolean = false;
  @State private showAddToPlaylist: boolean = false;
  @State private showControlPos: boolean = false;
  // 播放器样式选择半模态（内置皮肤层：默认/黑胶）
  @State private showPlayerStyle: boolean = false;
  // 本地皮肤设置（内置插件层，优先级低于 VIP 主题插件，见 theme/playerSkinStore）
  @State private skinCoverStyle: CoverStyle = 'square';
  @State private skinLyricsAlign: LyricsAlign = 'center';
  @State private skinLyricsFontSize: number = 16;
  // 封面主题色（本地提取，见 utils/dominantColorLocal.ets）：背景渐变 + 进度条着色，取色失败为 null 回退默认
  @State private coverColor: Rgb | null = null;
  /** 正在解析的封面 key，用于丢弃快速切歌时过期的异步取色结果（对齐 mobile hook 的 cancelled） */
  private coverColorKey: string = '';
  private unsubSkinStore: (() => void) | null = null;
  // 有声书：跳过片头/片尾设置半模态（对齐 mobile PlayerMoreModal skip modal）
  @State private showSkipSheet: boolean = false;
  @State private skipSheetType: 'intro' | 'outro' = 'intro';
  /** 弹窗内临时值，确认后才写入 playerStore（对齐 mobile tempSkipTime） */
  @State private tempSkipTime: number = 0;
  // 修复 1：当前曲目下载状态（对齐 mobile PlayerMoreModal isDownloaded / isDownloading）
  @State private isDownloaded: boolean = false;
  @State private isDownloading: boolean = false;
  @State private controlBottomOffset: number = 0;
  @State private playlists: PlaylistDto[] = [];
  // 当前曲目是否有 MV（对齐 mobile player.tsx hasMv / checkMvStatus）
  @State private hasMv: boolean = false;
  private mvDto: MVDto | null = null;
  // 音频品质徽标（对齐 mobile player.tsx qualityButton：艺术家右侧胶囊，点击循环切档）
  @State private qualityLabel: string = '';
  @State private qualityOptionCount: number = 0;
  private qualityOptions: PlaybackQualityOption[] = [];
  private currentQuality: string = 'lossless';
  // 小爱音箱投放相关状态（对齐 mobile player.tsx 的 mi* 状态）
  @State private showMiCast: boolean = false;
  @State private miDevices: MiDevice[] = [];
  @State private miLoggedIn: boolean = false;
  @State private miQRCodeUrl: string = '';
  @State private miLoading: boolean = false;
  @State private miCasting: boolean = false;
  // 在线设备（播放流转）
  @State private onlineDevices: OnlineDevice[] = [];
  @State private transferringId: string = '';
  @State private selfDeviceId: string = '';
  private miPollingId: number = -1;
  // 同步播放相关状态（对齐 mobile player.tsx 的 sync* 状态）
  @State private syncView: SyncStateView = syncStore.view();
  @State private showSyncInvite: boolean = false;
  @State private syncCheckLoading: boolean = false;
  // [修复 2] 同步控制入口常驻（不再软下线）。isPlusVip 仍用于：
  // - 加载状态（页面打开时拉一次 plus profile）
  // - 非会员点击 sync 时弹"开通 Plus"对话框（对齐 mobile player.tsx handleSyncPress 的 VIP 校验）
  @State private isPlusVip: boolean = false;
  private unsubSync: (() => void) | null = null;
  private unsubPlayerLeft: (() => void) | null = null;
  @StorageLink('themeMode') @Watch('onThemeModeChange') themeMode: ThemeMode = 'light';
  @State private langAtBuild: string = getLang();
  // 播放详情页恒为深色（对齐 mobile player.tsx：theme === "light" ? darkColors : themeColors）。
  // 背景是磨砂封面 + 深色渐变，亮色主题下若用亮板会「深底深字」看不清；
  // 全局主题只影响播放页以外的界面。themeMode 仍保留：仅用于插件主题 light/dark 段选择
  // 与离开页面时恢复全局系统栏。
  @State theme: Theme = buildTheme('dark');
  // ─── 播放器主题插件（对齐 mobile usePlayerTheme）───
  // 激活主题 + VIP 时生效，全部 token 可选、缺省回退主题默认；festive 按 dark 段处理
  @State private themeTokens: PlayerThemeTokens | null = null;
  private unsubThemeStore: (() => void) | null = null;
  // 沉浸式避让区高度（vp，services/systemBar publishAvoidArea 下发）
  @StorageProp('statusBarHeightVp') statusBarHeightVp: number = 0;
  @StorageProp('navBarHeightVp') navBarHeightVp: number = 0;
  private lyricScroller: Scroller = new Scroller();
  private lastTrackId: string = '';
  private lastLyricIndex: number = -1;
  // ─── 歌词手动滚动接管（对齐 mobile LyricsScrollArea） ───
  // @State 独立字段：view 是 playerStore 快照，@State 不深度观察其嵌套属性
  @State private lyricInteracting: boolean = false;
  @State private lyricCenteredIndex: number = -1;
  // ref 形态：原生滚动回调 / 定时器 / subscribe 闸门需要同步读最新值
  private lyricInteractingRef: boolean = false;
  private lyricCenteredIndexRef: number = -1;
  private lyricIdleTimerId: number = -1;
  private lyricSeekPlayAt: number = 0;
  // 轻点 / 拖动判别：Down 只记起点，Move 位移超阈值才算「手动滚动」
  private lyricTouchStartY: number = 0;
  private lyricTouchingRef: boolean = false;
  private lyricDragActiveRef: boolean = false;
  private lyricDragEndAt: number = 0;
  private unsub: () => void = () => {};
  private unsubLike: () => void = () => {};
  // ─── 横屏布局状态（对齐 mobile player.tsx landscape 逻辑） ───
  // isLandscape：根容器 onAreaChange 测得 width > height 时进入横屏双列布局
  @State private isLandscape: boolean = false;
  // controlsVisible + controlsOpacity：空间不足（needsAutoHide）时控制条 3s 无操作自动隐藏
  @State private controlsVisible: boolean = true;
  @State private controlsOpacity: number = 1;
  @State private containerHeight: number = 0;
  @State private leftColumnWidth: number = 0;
  private controlsHeight: number = 0;
  private hideTimerId: number = -1;
  // ─── 横屏伪 3D 封面轮播（coverflow）状态 ───
  /** 拖拽中横向偏移（vp），松手动画结束或回弹后归 0 */
  @State private coverFlowOffset: number = 0;
  /** 松手吸附/回弹动画进行中，屏蔽重复触发 */
  private coverFlowAnimating: boolean = false;
  /** 轮播手势层宽度（onAreaChange 测量），用于点击命中间算 */
  private coverFlowWidth: number = 0;

  onThemeModeChange(): void {
    // 播放页恒深色（对齐 mobile），全局主题切换只刷新插件 token 分段
    this.theme = buildTheme('dark');
    this.refreshPlayerTheme();
  }

  /** VIP + 激活主题时取当前模式 token，否则 null（对齐 mobile usePlayerTheme） */
  private refreshPlayerTheme(): void {
    if (!this.isPlusVip) {
      this.themeTokens = null;
      return;
    }
    const mode: 'light' | 'dark' = this.themeMode === 'light' ? 'light' : 'dark';
    this.themeTokens = playerThemeStore.activeTokens(mode);
  }

  // ─── 主题 token 取值助手（缺省回退主题默认，对齐 mobile `token?.x ?? 默认值`）───
  private ptBackground(): string {
    return this.themeTokens?.background ?? this.theme.colors.background;
  }

  private ptHeaderIcon(): string {
    return this.themeTokens?.headerIconColor ?? this.theme.colors.text;
  }

  private ptTitle(): string {
    return this.themeTokens?.titleColor ?? this.theme.colors.text;
  }

  private ptArtist(): string {
    return this.themeTokens?.artistColor ?? this.theme.colors.textSecondary;
  }

  private ptProgress(): string {
    const p = this.themeTokens?.progressColor;
    if (p !== undefined) return p;
    // 封面主题色（对齐 desktop/mobile：插件未定义进度色时用封面色）
    if (this.coverColor !== null) return rgbToHex(this.coverColor);
    return this.theme.colors.primary;
  }

  /**
   * 播放/暂停键图标色：背景用 ptProgress()（封面色/插件色），图标按封面亮度自适应，
   * 避免浅色封面出现同色图标看不清（对齐 mobile playButtonIconColor）。
   * 插件显式定义 progressColor 时无法可靠解析任意 CSS 色，统一用背景色（深色主题即白字）。
   */
  private ptPlayIconColor(): string {
    if (this.coverColor !== null && this.themeTokens?.progressColor === undefined) {
      const c = this.coverColor;
      const luminance = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
      return luminance > 170 ? this.theme.colors.background : this.theme.colors.text;
    }
    return this.theme.colors.background;
  }

  /** 缓冲层底色：仅 #RRGGBB 可拼 alpha 后缀（对齐 mobile bufferedColor），否则回退主题色 */
  private ptBuffered(): string {
    const p = this.themeTokens?.progressColor;
    if (p !== undefined && /^#[0-9a-f]{6}$/i.test(p)) return `#4D${p.substring(1)}`;
    if (p === undefined && this.coverColor !== null) return alphaHex(this.coverColor, 0.3);
    return `#4D${this.theme.colors.primary.substring(3)}`;
  }

  private ptControl(defaultColor: string): string {
    return this.themeTokens?.controlColor ?? defaultColor;
  }

  private ptLyricActive(): string {
    return this.themeTokens?.lyricsActiveColor ?? this.theme.colors.primary;
  }

  private ptLyric(): string {
    return this.themeTokens?.lyricsColor ?? this.theme.colors.text;
  }

  private ptLyricAlign(): TextAlign {
    // 歌词对齐：VIP 主题插件优先，否则用本地皮肤设置（对齐 desktop 优先级）
    const a = this.themeTokens?.lyricsAlign ?? this.skinLyricsAlign;
    if (a === 'left') return TextAlign.Start;
    if (a === 'right') return TextAlign.End;
    return TextAlign.Center;
  }

  private ptLyricBase(): number {
    const t = this.themeTokens?.lyricsFontSize;
    if (t !== undefined && t >= 12 && t <= 40) return t;
    return this.skinLyricsFontSize;
  }

  /** 封面样式：VIP 主题插件显式定义以插件为准（插件优先），否则用本地皮肤设置 */
  private ptCoverStyle(): CoverStyle {
    const pluginStyle = this.themeTokens?.coverStyle;
    if (pluginStyle === 'square' || pluginStyle === 'vinyl' || pluginStyle === 'cd' ||
        pluginStyle === 'cassette' || pluginStyle === 'polaroid' || pluginStyle === 'ambient') {
      return pluginStyle as CoverStyle;
    }
    if (this.skinCoverStyle === 'ambient' && !this.isPlusVip) return 'square';
    return this.skinCoverStyle;
  }

  /** 黑胶样式便捷判断（唱针/旧分支复用） */
  private ptIsVinyl(): boolean {
    return this.ptCoverStyle() === 'vinyl';
  }

  /** 唱针：插件显式定义以插件为准；否则黑胶自带唱针（对齐 desktop 内置皮肤 vinyl→tonearm=basic） */
  private ptTonearm(): boolean {
    const arm = this.themeTokens?.tonearm;
    if (arm !== undefined) return arm === 'basic';
    return this.ptIsVinyl();
  }

  /**
   * 封面主题色刷新（对齐 mobile useCoverVisual）：
   * 命中内存缓存时首帧同步可见，避免重进播放页先闪中性黑；未命中再本地异步解析。
   */
  private refreshCoverColor(): void {
    const cur = this.current();
    const cover: string | null = cur?.coverUrl ?? null;
    const key: string = cover ?? '';
    this.coverColorKey = key;
    const cached: Rgb | null = getCachedDominantColor(cover);
    if (cached !== null) {
      this.coverColor = cached;
      return;
    }
    this.coverColor = null;
    fetchDominantColor(cover)
      .then((c: Rgb | null): void => {
        // 期间又切歌了，丢弃这次结果
        if (this.coverColorKey !== key) return;
        this.coverColor = c;
      })
      .catch(() => undefined);
  }

  // ─── 背景渐变三段色（顶/中/底）───
  // 对齐 mobile player.tsx bgStopTop/Mid/Bottom（同源 desktop 公式），播放页恒深色、不分明暗主题：
  // 顶 原色0.5 → 中 shade(0.5)·0.75 → 底 shade(0.22)·0.94；取色失败退中性黑遮罩（0.35/0.62/0.85）。
  // 罩层另有 backdropBlur 真磨砂 + rgba(0,0,0,0.25) 压暗层（对齐 mobile 模糊层 brightness(0.75) 近似）。

  /** 背景渐变顶部色 */
  private bgTintTop(): string {
    if (this.coverColor === null) {
      return '#59000000'; // rgba(0,0,0,0.35)
    }
    return alphaHex(this.coverColor, 0.5);
  }

  /** 背景渐变中部色 */
  private bgTintMid(): string {
    if (this.coverColor === null) {
      return '#9E000000'; // rgba(0,0,0,0.62)
    }
    return alphaHex(shade(this.coverColor, 0.5), 0.75);
  }

  /** 背景渐变底部色 */
  private bgTintBottom(): string {
    if (this.coverColor === null) {
      return '#D9000000'; // rgba(0,0,0,0.85)
    }
    return alphaHex(shade(this.coverColor, 0.22), 0.94);
  }

  /** 方形封面圆角：主题 coverRadius 覆盖默认（vinyl 时忽略） */
  private ptCoverRadius(fallback: number): number {
    const r = this.themeTokens?.coverRadius;
    return r !== undefined ? r : fallback;
  }

  /** 竖屏黑胶盘径：对齐 mobile min(width-60, 290)，hm 竖屏封面基准 200 → 290 */
  private vinylSize(): number {
    return 290;
  }

  /** 横屏黑胶盘径：受高度约束（对齐 mobile min(height*0.72, vinylSize)） */
  private landscapeVinylSize(): number {
    if (this.containerHeight > 0) return Math.min(this.containerHeight * 0.72, 290);
    return 290;
  }

  aboutToAppear(): void {
    // 播放页恒深色（对齐 mobile player.tsx 强制暗色板），不跟随全局亮色主题
    this.theme = buildTheme('dark');
    // 恢复控制组底部偏移（对齐 mobile player.tsx L328 读 AsyncStorage 'player_controls_bottom_offset'）
    kvStore.get('player_controls_bottom_offset')
      .then((v: string | null): void => {
        const n: number = v !== null ? Number(v) : NaN;
        if (!Number.isNaN(n) && n >= 0 && n <= 120) this.controlBottomOffset = n;
      })
      .catch((e: Error): void => {
        Logger.w('PlayerPage', `read player_controls_bottom_offset failed: ${String(e)}`);
      });
    // 播放器主题：水合 + 订阅变更（激活/编辑/删除主题即时生效；VIP 门槛在 refreshPlayerTheme 内）
    this.unsubThemeStore = playerThemeStore.subscribe((): void => this.refreshPlayerTheme());
    playerThemeStore.hydrate()
      .then((): void => this.refreshPlayerTheme())
      .catch(() => undefined);
    // 本地皮肤设置：水合 + 订阅变更（播放器样式 默认/黑胶）
    this.unsubSkinStore = playerSkinStore.subscribe((): void => {
      this.skinCoverStyle = playerSkinStore.getCoverStyle();
      this.skinLyricsAlign = playerSkinStore.getLyricsAlign();
      this.skinLyricsFontSize = playerSkinStore.getLyricsFontSize();
    });
    playerSkinStore.hydrate()
      .then((): void => {
        this.skinCoverStyle = playerSkinStore.getCoverStyle();
        this.skinLyricsAlign = playerSkinStore.getLyricsAlign();
        this.skinLyricsFontSize = playerSkinStore.getLyricsFontSize();
      })
      .catch(() => undefined);
    // 封面主题色：进入页面先取一次（后续切歌在 playerStore.subscribe 里刷新）
    this.refreshCoverColor();
    this.unsub = playerStore.subscribe(() => {
      this.view = playerStore.view();
      this.speed = this.view.speed;
      this.skipIntroSec = this.view.skipIntroDuration;
      this.skipOutroSec = this.view.skipOutroDuration;
      const cur = this.current();
      const curId = cur ? cur.id : '';
      if (curId !== this.lastTrackId) {
        this.lastTrackId = curId;
        this.refreshLike();
        // 修复 1：曲目变化时刷新 isDownloaded
        this.refreshDownloadStatus();
        // 曲目变化时刷新 MV 可用性（对齐 mobile checkMvStatus）
        this.refreshMvStatus();
        // 曲目变化时刷新音质档位（对齐 mobile syncTrackQuality effect）
        this.refreshQualityProfile();
        // 曲目变化时刷新封面主题色（对齐 mobile useCoverDominantColor）
        this.refreshCoverColor();
        // 切歌复位歌词接管状态，避免新歌沿用上一首的中心行
        this.resetLyricInteraction();
      }
      // 横屏时右侧歌词常驻（对齐 mobile: isLandscape ? type !== AUDIOBOOK : showLyrics）
      // ★ 接管闸门：用户手动拖歌词期间，activeLyricIndex 再怎么变也不能把位置抢回去
      const lyricsVisible = this.isLandscape || this.showLyrics;
      if (lyricsVisible && !this.lyricInteractingRef &&
          this.view.activeLyricIndex !== this.lastLyricIndex) {
        this.lastLyricIndex = this.view.activeLyricIndex;
        if (this.lastLyricIndex >= 0) {
          this.lyricScroller.scrollToIndex(this.lastLyricIndex, true, ScrollAlign.CENTER);
        }
      }
    });
    this.unsubLike = likesHistory.on('trackLike', (p: EventPayload) => {
      const payload = p as EventPayloadId;
      const cur = this.current();
      if (cur && payload.id === cur.id) this.liked = payload.liked;
    });
    // 同步播放状态订阅 + player_left 弹窗（对齐 mobile player.tsx 的 player_left 处理）
    this.syncView = syncStore.view();
    this.unsubSync = syncStore.subscribe((): void => {
      this.syncView = syncStore.view();
    });
    this.unsubPlayerLeft = syncStore.onPlayerLeft((p): void => {
      promptAction.showDialog({
        title: t('sync.syncStatus'),
        message: t('player.userDisconnected', [
          ['username', p.username || ''],
          ['deviceName', p.deviceName || ''],
        ]),
        buttons: [{ text: t('common.ok'), color: '#3F51B5' }],
      }).catch(() => undefined);
    });
    const cur = this.current();
    this.lastTrackId = cur ? cur.id : '';
    this.refreshLike();
    this.refreshDownloadStatus();
    this.refreshMvStatus();
    this.refreshQualityProfile();
    this.loadVipStatus();
    // 播放流转：注册接收端监听 + 初始化本机 deviceId
    socketService.on('transfer_received', this.onTransferReceived);
    getOrCreateDeviceId().then((id: string): void => {
      this.selfDeviceId = id;
    }).catch(() => undefined);
    const params = router.getParams() as Record<string, string> | undefined;
    const trackId = params?.['trackId'];
    if (trackId) this.loadSingle(trackId);
  }

  // [软下线] 校验 plus VIP 状态，驱动同步控制入口的显隐（对齐 PersonalPage.loadVipStatus）
  private async loadVipStatus(): Promise<void> {
    try {
      const plusUserId = await kvStore.get('plus_user_id');
      if (plusUserId !== null && plusUserId.length > 0) {
        const token = await kvStore.get('plus_token');
        if (token) setPlusAuthToken(token);
        const profile = await plusApi.getMe(plusUserId);
        this.isPlusVip = !!profile.vipTier && profile.vipTier !== 'NONE';
        // VIP 状态就位后刷新主题 token（对齐 mobile useLocalVipStatus 门架）
        this.refreshPlayerTheme();
      }
    } catch (e) {
      Logger.w('PlayerPage', `loadVipStatus failed: ${String(e)}`);
    }
  }

  aboutToDisappear(): void {
    // 页面销毁兜底恢复系统栏（onPageHide 未触发的销毁路径）
    applySystemBar(this.themeMode);
    this.unsub();
    this.unsubLike();
    if (this.unsubSync) this.unsubSync();
    if (this.unsubPlayerLeft) this.unsubPlayerLeft();
    if (this.unsubThemeStore) this.unsubThemeStore();
    if (this.unsubSkinStore) this.unsubSkinStore();
    socketService.off('transfer_received', this.onTransferReceived);
    if (this.hideTimerId !== -1) {
      clearTimeout(this.hideTimerId);
      this.hideTimerId = -1;
    }
    this.clearLyricIdleTimer();
    this.stopMiPolling();
  }

  // ─── 横屏控制条自动隐藏（对齐 mobile player.tsx resetHideTimer / needsAutoHide） ───
  // 横屏封面尺寸：对齐 mobile（横竖屏统一 200，不再按内容类型区分）
  private landscapeCoverSize(): number {
    return 200;
  }
  // 左列封面区内容高度：封面 + （有声书时）按钮组约 80
  private landscapeContentHeight(): number {
    const base = this.landscapeCoverSize();
    return this.current()?.contentType === 'AUDIOBOOK' ? base + 80 : base;
  }
  // needsAutoHide = isLandscape && 内容高度 + 控制条高度 + 80 > 容器高度
  private needsAutoHide(): boolean {
    return this.isLandscape && this.controlsHeight > 0 &&
      this.landscapeContentHeight() + this.controlsHeight + 80 > this.containerHeight;
  }

  // ─── 横屏堆叠式封面轮播（1-2-3-2-1） ───
  /**
   * 手机横屏判定：横屏且高度 < 500vp（手机横屏高度约 390~430vp，平板 600+）。
   * 手机横屏下没有控制组（只有封面 + 中心播放/暂停按钮），不再依赖 controlsHeight 测量，
   * 避免「不测控制条高度就进不了轮播模式」的循环依赖。
   */
  private isPhoneLandscape(): boolean {
    return this.isLandscape && this.containerHeight > 0 && this.containerHeight < 500;
  }

  // 轮播模式：手机横屏 + 队列多于 1 首（单首队列退化为单封面 + 中心播放键）
  private isCoverFlowMode(): boolean {
    return this.isPhoneLandscape() && this.view.queue.length > 1;
  }

  /**
   * 堆叠布局锚点（封面基准宽 200vp）：
   * 尺寸 1:2:3 → 中心 200，相邻 133.3，最外 66.7；
   * 非当前封面只露出 1/3，其余藏在更靠中心的封面后面。
   * 推导：pos±1 可见条 = 133.3/3 ≈ 44.4（从中心封面边缘 100 起），封面中心 x = 100 − 88.9 + 66.7 ≈ 77.8；
   *       pos±2 可见条 = 66.7/3 ≈ 22.2（从 pos±1 可见条边缘 144.4 起），封面中心 x ≈ 133.3。
   */
  private coverFlowAnchorX(step: number): number {
    if (step <= 0) return 0;
    if (step === 1) return 77.8;
    return 133.3;
  }

  private coverFlowAnchorScale(step: number): number {
    if (step <= 0) return 1;
    if (step === 1) return 2 / 3;
    return 1 / 3;
  }

  /** 拖拽一步的视觉位移（vp）：中心封面中心到相邻封面中心的距离 */
  private coverFlowStep(): number {
    return this.coverFlowAnchorX(1);
  }

  /** 参与渲染的项：当前曲目前后各 2 首（越界跳过，不循环） */
  private coverFlowEntries(): CoverFlowEntry[] {
    const list: CoverFlowEntry[] = [];
    const cur = this.view.currentIndex;
    for (let p = -2; p <= 2; p++) {
      const idx = cur + p;
      if (idx < 0 || idx >= this.view.queue.length) continue;
      const e = new CoverFlowEntry();
      e.idx = idx;
      e.track = this.view.queue[idx];
      list.push(e);
    }
    return list;
  }

  /**
   * 某项的实时视觉位置（相对中心，拖拽中为小数）。
   * 注意是 pos + offset/step：左滑 offset 为负 → effPos 减小 → 右侧（pos>0，下一首）
   * 移向中心，封面跟随手指方向；写成 pos − offset/step 会导致视觉与切歌方向相反。
   *
   * 注意 2：pos 必须由 idx − this.view.currentIndex 现场算出（读 @State 建立订阅），
   * 不能从 ForEach 构建时的闭包传 pos——key 稳定时 ForEach 复用子节点不重渲染，
   * 闭包里的 pos 是旧值，切歌后封面位置/数量全乱（"刷新无规则"的根因）。
   */
  private coverFlowEffPos(idx: number): number {
    return (idx - this.view.currentIndex) + this.coverFlowOffset / this.coverFlowStep();
  }

  /** 分段线性插值：整数位命中锚点，小数位在相邻锚点间过渡（拖拽跟手） */
  private coverFlowX(idx: number): number {
    const ep = Math.max(-2, Math.min(2, this.coverFlowEffPos(idx)));
    const sign = ep >= 0 ? 1 : -1;
    const a = Math.abs(ep);
    const i0 = Math.floor(a);
    const i1 = Math.min(2, i0 + 1);
    const f = a - i0;
    const v = this.coverFlowAnchorX(i0) +
      (this.coverFlowAnchorX(i1) - this.coverFlowAnchorX(i0)) * f;
    return sign * v;
  }

  private coverFlowScale(idx: number): number {
    const ep = Math.max(-2, Math.min(2, this.coverFlowEffPos(idx)));
    const a = Math.abs(ep);
    const i0 = Math.floor(a);
    const i1 = Math.min(2, i0 + 1);
    const f = a - i0;
    return this.coverFlowAnchorScale(i0) +
      (this.coverFlowAnchorScale(i1) - this.coverFlowAnchorScale(i0)) * f;
  }

  private coverFlowOpacity(idx: number): number {
    const a = Math.abs(this.coverFlowEffPos(idx));
    return Math.max(0.7, 1 - a * 0.15);
  }

  private coverFlowZIndex(idx: number): number {
    return 100 - Math.round(Math.abs(this.coverFlowEffPos(idx)) * 10);
  }

  /** 回弹到中心（未越过切换阈值/已到队列边界时） */
  private coverFlowRebound(): void {
    if (this.coverFlowAnimating) return;
    this.coverFlowAnimating = true;
    animateTo({
      duration: 220,
      curve: Curve.EaseOut,
      onFinish: () => { this.coverFlowAnimating = false; },
    }, () => {
      this.coverFlowOffset = 0;
    });
  }

  /**
   * 吸附切换到目标索引：先动画滑出到位（offset → -step*step），
   * onFinish 里切歌并无动画归零——切歌后原相邻项就位中心，视觉连续。
   */
  private coverFlowSnapTo(target: number): void {
    const step = target - this.view.currentIndex;
    if (this.coverFlowAnimating) return;
    if (step === 0 || target < 0 || target >= this.view.queue.length) {
      this.coverFlowRebound();
      return;
    }
    this.coverFlowAnimating = true;
    const stepPx = this.coverFlowStep();
    animateTo({
      duration: 180,
      curve: Curve.EaseOut,
      onFinish: () => {
        playerStore.playAt(target).catch(() => undefined);
        this.coverFlowOffset = 0;
        this.coverFlowAnimating = false;
      },
    }, () => {
      this.coverFlowOffset = -step * stepPx;
    });
  }

  /** 松手结算：位移超 30% 或速度超阈值则切一首，否则回弹 */
  private onCoverFlowSwipeEnd(offsetX: number, velocityX: number): void {
    if (this.coverFlowAnimating) return;
    const progress = offsetX / this.coverFlowStep();
    let step = 0;
    if (progress <= -0.3 || velocityX < -400) {
      step = 1;
    } else if (progress >= 0.3 || velocityX > 400) {
      step = -1;
    }
    if (step === 0) {
      this.coverFlowRebound();
      return;
    }
    this.coverFlowSnapTo(this.view.currentIndex + step);
  }

  /** 点当前封面：播放/暂停切换（手机横屏无控制组，封面中心按钮是唯一播控） */
  private onCoverFlowCenterTap(): void {
    if (Math.abs(this.coverFlowOffset) > 4 || this.coverFlowAnimating) return;
    playerStore.togglePlay().catch(() => undefined);
  }

  /**
   * 轮播手势层点击命中间算（x 为相对手势层左上角的横坐标）：
   * |dx|<=100 当前封面（±100 即中心封面半宽）→ 切换控制组显隐；
   * 100<|dx|<=144.4 → 相邻封面（其可见 1/3 区域）；144.4<|dx|<=166.7 → 最外封面；
   * 再往外是空白区 → 隐藏时唤回控制组。
   */
  private onCoverFlowTap(x: number): void {
    if (Math.abs(this.coverFlowOffset) > 4 || this.coverFlowAnimating) return;
    // 点击任意位置唤回 chrome（顶部按钮 + 中心播放键）并重置 3s 隐藏计时
    this.resetHideTimer();
    const dx = x - this.coverFlowWidth / 2;
    const adx = Math.abs(dx);
    if (adx <= 100) {
      this.onCoverFlowCenterTap();
      return;
    }
    if (adx <= 166.7) {
      const dir = dx > 0 ? 1 : -1;
      const pos = adx <= 144.4 ? 1 : 2;
      this.coverFlowSnapTo(this.view.currentIndex + dir * pos);
      return;
    }
    // 空白区点击：无操作（手机横屏无控制组可唤回）
  }

  private resetHideTimer(): void {
    if (this.hideTimerId !== -1) {
      clearTimeout(this.hideTimerId);
      this.hideTimerId = -1;
    }
    // 手机横屏：chrome = 顶部按钮行 + 中心播放键（无控制条）；平板横屏：chrome = 控制条（needsAutoHide 时才自动隐藏）
    const autoHide = this.isPhoneLandscape() || this.needsAutoHide();
    if (!autoHide) {
      this.showLandscapeControls();
      return;
    }
    this.showLandscapeControls();
    this.hideTimerId = setTimeout(() => {
      this.hideTimerId = -1;
      if (this.isPhoneLandscape() || (this.isLandscape && this.needsAutoHide())) {
        this.hideLandscapeControls();
      }
    }, 3000);
  }

  private showLandscapeControls(): void {
    this.controlsVisible = true;
    animateTo({ duration: 300, curve: Curve.EaseOut }, () => {
      this.controlsOpacity = 1;
    });
  }

  /** 隐藏横屏控制条（+ 顶部按钮）。控制条是 Stack 悬浮层不占布局，封面位置不动。 */
  private hideLandscapeControls(): void {
    this.controlsVisible = false;
    animateTo({ duration: 300, curve: Curve.EaseOut }, () => {
      this.controlsOpacity = 0;
    });
  }

  private current(): Track | null {
    if (this.view.queue.length === 0) return null;
    return this.view.queue[this.view.currentIndex] ?? null;
  }

  private refreshLike(): void {
    const cur = this.current();
    if (!cur) { this.liked = false; return; }
    likesHistory.isTrackLiked(cur.id)
      .then((v: boolean) => { this.liked = v; })
      .catch(() => undefined);
  }

  private toggleLike(): void {
    const cur = this.current();
    if (!cur) return;
    if (this.liked) {
      trackEvent(TE.PLAYER_UNLIKE).catch((): void => undefined);
      likesHistory.unlikeTrack(cur.id).catch(() => undefined);
    } else {
      trackEvent(TE.PLAYER_LIKE).catch((): void => undefined);
      likesHistory.likeTrack(cur.id).catch(() => undefined);
    }
  }

  // ===== 小爱音箱投放（对齐 mobile player.tsx） =====
  private stopMiPolling(): void {
    if (this.miPollingId !== -1) {
      clearInterval(this.miPollingId);
      this.miPollingId = -1;
    }
  }

  private startMiQRPolling(lpUrl: string): void {
    this.stopMiPolling();
    this.miPollingId = setInterval(async () => {
      try {
        const status = await miApi.getQRCodeStatus(lpUrl);
        if (status.status === 'success') {
          this.stopMiPolling();
          this.miLoggedIn = true;
          this.miQRCodeUrl = '';
          promptAction.showToast({ message: t('player.miLoginSuccess') });
          const res = await miApi.getDevices();
          this.miDevices = res.devices || [];
        } else if (status.status === 'expired' || status.status === 'error') {
          this.stopMiPolling();
          this.miQRCodeUrl = '';
        }
      } catch (e) {
        // 静默失败，等待下次轮询
      }
    }, 2000);
  }

  private async handleOpenMiCast(): Promise<void> {
    this.showMiCast = true;
    this.miLoading = true;
    // 打开弹窗时加载在线设备 + 订阅上下线事件实时刷新
    this.loadOnlineDevices();
    socketService.on('device_online', this.onDevicePresenceChange);
    socketService.on('device_offline', this.onDevicePresenceChange);
    try {
      const auth = await miApi.getAuthStatus();
      this.miLoggedIn = auth.logged_in;
      if (auth.logged_in) {
        const res = await miApi.getDevices();
        this.miDevices = res.devices || [];
      } else {
        const qr = await miApi.getQRCode();
        if (qr.already_logged_in) {
          this.miLoggedIn = true;
          const res = await miApi.getDevices();
          this.miDevices = res.devices || [];
        } else if (qr.qrcode_url) {
          this.miQRCodeUrl = qr.qrcode_url;
          if (qr.status_url) this.startMiQRPolling(qr.status_url);
        }
      }
    } catch (e) {
      Logger.w('PlayerPage', `loadMiDevices failed: ${String(e)}`);
      promptAction.showToast({ message: t('player.loadMiDevicesFailed') });
    } finally {
      this.miLoading = false;
    }
  }

  private handleCloseMiCast(): void {
    this.showMiCast = false;
    this.stopMiPolling();
    socketService.off('device_online', this.onDevicePresenceChange);
    socketService.off('device_offline', this.onDevicePresenceChange);
  }

  /** WS 设备上下线回调：刷新在线设备列表 */
  private onDevicePresenceChange = (): void => {
    this.loadOnlineDevices();
  };

  /** 加载当前账号的在线设备列表（排除本机，仅保留在线） */
  private async loadOnlineDevices(): Promise<void> {
    try {
      if (this.selfDeviceId === '') {
        this.selfDeviceId = await getOrCreateDeviceId();
      }
      const list = await deviceApi.listMyDevices();
      const selfId = this.selfDeviceId;
      this.onlineDevices = list.filter((d: OnlineDevice) => d.isOnline && (d.deviceId ?? '') !== selfId);
    } catch (e) {
      Logger.w('PlayerPage', `loadOnlineDevices failed: ${String(e)}`);
    }
  }

  /** 播放流转：把当前播放推给目标在线设备 */
  private async handleTransferToDevice(target: OnlineDevice): Promise<void> {
    const cur = this.current();
    if (!cur) {
      promptAction.showToast({ message: t('player.miCastNoTrack') });
      return;
    }
    const targetDeviceId = target.deviceId ?? '';
    if (targetDeviceId === '') {
      promptAction.showToast({ message: t('player.transferFailed') });
      return;
    }
    this.transferringId = targetDeviceId;
    try {
      // harmony 内部用毫秒，流转协议统一用秒（对齐 mobile/desktop）
      const progressSec = Math.floor(this.view.currentMs / 1000);
      const pl = new TransferPlaylist();
      pl.list = this.view.queue;
      pl.index = this.view.currentIndex;
      const payload = new TransferSessionPayload();
      payload.targetDeviceId = targetDeviceId;
      payload.targetDeviceName = target.name ?? '';
      payload.targetPlatform = target.platform ?? '';
      payload.currentTrack = cur;
      payload.playlist = pl;
      payload.progress = progressSec;

      if (!socketService.isConnected()) {
        // WS 不可用（云端网关不支持 WebSocket upgrade，ohos 原生 WS 无法直连）时
        // 走 REST 兜底，与 desktop/mobile 的策略一致：服务端网关负责在线投递
        // （新版服务端对暂离线目标还会暂存 10min 补投），统一按成功提示。
        Logger.i('PlayerPage', `[Transfer] socket 未连接，走 REST 兜底: target=${targetDeviceId} (${target.name})`);
        const delivered = await deviceApi.transferSession(payload);
        Logger.i('PlayerPage', `[Transfer] REST 兜底完成: delivered=${delivered}`);
        if (this.view.isPlaying) {
          await playerStore.togglePlay();
        }
        promptAction.showToast({ message: t('player.transferSuccess', [['device', target.name]]) });
        this.handleCloseMiCast();
        return;
      }

      Logger.i('PlayerPage', `[Transfer] emit transfer_session: target=${targetDeviceId} (${target.name}) trackId=${cur.id} progress=${progressSec}s`);

      // 等服务端 ack（transfer_sent / transfer_failed），5s 超时兜底
      const delivered = await this.awaitTransferAck(targetDeviceId, payload);

      if (!delivered) {
        promptAction.showToast({ message: t('player.transferFailed') });
        return;
      }
      if (this.view.isPlaying) {
        await playerStore.togglePlay();
      }
      promptAction.showToast({ message: t('player.transferSuccess', [['device', target.name]]) });
      this.handleCloseMiCast();
    } catch (e) {
      Logger.w('PlayerPage', `[Transfer] transfer failed: ${String(e)}`);
      promptAction.showToast({ message: t('player.transferFailed') });
    } finally {
      this.transferringId = '';
    }
  }

  /** 发出 transfer_session 并等待服务端 ack（transfer_sent/transfer_failed），超时按失败处理 */
  private awaitTransferAck(targetDeviceId: string, payload: TransferSessionPayload): Promise<boolean> {
    return new Promise<boolean>((resolve: (value: boolean) => void): void => {
      let settled = false;
      let timer: number = -1;
      const cleanup = (): void => {
        settled = true;
        socketService.off('transfer_sent', onSent);
        socketService.off('transfer_failed', onFailed);
        if (timer !== -1) {
          clearTimeout(timer);
          timer = -1;
        }
      };
      const onSent = (p: Object | null | undefined): void => {
        const rec = p as Record<string, Object> | null;
        const ackId = rec ? String(rec['targetDeviceId'] ?? '') : '';
        if (settled || ackId !== targetDeviceId) return;
        Logger.i('PlayerPage', `[Transfer] transfer_sent ack for ${targetDeviceId}`);
        cleanup();
        resolve(true);
      };
      const onFailed = (p: Object | null | undefined): void => {
        const rec = p as Record<string, Object> | null;
        const ackId = rec ? String(rec['targetDeviceId'] ?? '') : '';
        const reason = rec ? String(rec['reason'] ?? '') : '';
        if (settled || ackId !== targetDeviceId) return;
        Logger.w('PlayerPage', `[Transfer] transfer_failed: reason=${reason} target=${ackId}`);
        cleanup();
        resolve(false);
      };
      timer = setTimeout((): void => {
        if (settled) return;
        Logger.w('PlayerPage', `[Transfer] ack timeout for ${targetDeviceId}（服务端 5s 未回，按未送达处理）`);
        cleanup();
        resolve(false);
      }, 5000) as number;
      socketService.on('transfer_sent', onSent);
      socketService.on('transfer_failed', onFailed);
      socketService.emit('transfer_session', payload);
    });
  }

  /** 接收端：监听其他设备发来的流转请求，接管播放 */
  private onTransferReceived = (payload: Object | null | undefined): void => {
    this.handleTransferReceived(payload);
  };

  private async handleTransferReceived(payload: Object | null | undefined): Promise<void> {
    if (!payload) {
      Logger.w('PlayerPage', '[Transfer] transfer_received payload 为空，忽略');
      return;
    }
    try {
      const p = payload as Record<string, Object>;
      const playlistObj = p['playlist'] as Record<string, Object> | undefined;
      const rawList = playlistObj ? (playlistObj['list'] as Record<string, Object>[]) : undefined;
      const index = playlistObj ? Number(playlistObj['index'] ?? 0) : 0;
      const rawTrack = p['currentTrack'] as Record<string, Object> | undefined;
      const progressSec = Number(p['progress'] ?? 0);
      const fromDevice = String(p['fromDeviceName'] ?? '');
      // 各端 Track 模型字段命名不同（hm 用 title/url/coverUrl，web/mobile 用 name/path/cover），
      // 统一规范化后再交给播放器，否则只有同名字段（artist 等）能存活，歌名/播放地址全丢。
      const list: Track[] | undefined = rawList && Array.isArray(rawList)
        ? rawList.map((it: Record<string, Object>): Track => normalizeTransferTrack(it))
        : undefined;
      const track: Track | undefined = rawTrack ? normalizeTransferTrack(rawTrack) : undefined;
      Logger.i('PlayerPage', `[Transfer] handle transfer_received: from=${fromDevice} trackId=${track?.id ?? '(none)'} title=${track?.title ?? ''} listLen=${list ? list.length : 0} index=${index} progress=${progressSec}s`);

      // 根据流转曲目的内容类型切换到对应模式（音乐/有声书），否则目标端会在错误模式下播放
      const targetTrack = (list && list.length > 0) ? list[Math.max(0, index)] : track;
      if (targetTrack && targetTrack.contentType) {
        const targetMode = targetTrack.contentType === 'AUDIOBOOK' ? 'AUDIOBOOK' : 'MUSIC';
        const currentMode = AppStorage.get<string>('playMode') ?? 'MUSIC';
        if (currentMode !== targetMode) {
          AppStorage.setOrCreate('playMode', targetMode);
          await kvStore.set('playMode', targetMode);
          await playerStore.switchContentMode(targetMode);
        }
      }

      if (list && list.length > 0) {
        await playerStore.playTrackList(list, Math.max(0, index));
      } else if (track) {
        await playerStore.playTrack(track);
      } else {
        Logger.w('PlayerPage', '[Transfer] transfer_received 无 playlist 且无 currentTrack，忽略');
        return;
      }
      // 秒 → 毫秒
      if (progressSec > 0) {
        await playerStore.seek(progressSec * 1000);
      }
      promptAction.showToast({ message: t('player.transferReceived', [['device', fromDevice]]) });
    } catch (e) {
      Logger.e('PlayerPage', `[Transfer] handleTransferReceived failed: ${String(e)}`);
    }
  }

  private async handleCastToMi(deviceId: string, deviceName: string): Promise<void> {
    const cur = this.current();
    if (!cur) {
      promptAction.showToast({ message: t('player.miCastNoTrack') });
      return;
    }
    this.miCasting = true;
    try {
      const quality = await getCurrentQuality();
      const url = trackApi.streamUrl(cur.id, quality);
      const title = `${cur.title} - ${cur.artist ?? ''}`;
      await miApi.playByUrl(deviceId, url, title);
      if (this.view.isPlaying) {
        await playerStore.togglePlay();
      }
      promptAction.showToast({ message: t('player.miCastSuccess', [['device', deviceName]]) });
      this.handleCloseMiCast();
    } catch (e) {
      Logger.w('PlayerPage', `cast to Mi failed: ${String(e)}`);
      promptAction.showToast({ message: t('player.miCastFailed') });
    } finally {
      this.miCasting = false;
    }
  }

  private playModeIcon(): AppIconName {
    switch (this.view.playMode) {
      case 'SHUFFLE': return 'shuffle';
      case 'LOOP_LIST': return 'repeat';
      case 'LOOP_SINGLE': return 'repeat-once';
      default: return 'playlist';
    }
  }

  /** 在线设备平台图标（desktop/tablet/tv/watch/phone/mini/web） */
  private platformIcon(platform: string): AppIconName {
    switch (platform) {
      case 'desktop': return 'desktop';
      case 'tablet': return 'tablet';
      case 'tv': return 'tv';
      case 'watch': return 'watch';
      default: return 'music-note'; // phone / mini / web 兜底
    }
  }

  // ─── 同步播放入口（对齐 mobile player.tsx 的 handleSyncPress / handleDisconnect） ───

  /**
   * 同步按钮点击：
     1. 已同步 → 弹确认 → 断开
     2. 未同步 → 校验 plus VIP → 通过则打开 SyncInviteModal
   */
  private async handleSyncPress(): Promise<void> {
    if (this.syncCheckLoading) return;
    const sv = syncStore.view();
    if (sv.isSynced) {
      this.confirmLeaveSync();
      return;
    }
    this.syncCheckLoading = true;
    try {
      const plusToken = await kvStore.get('plus_token');
      const plusUserId = await kvStore.get('plus_user_id');
      if (!plusToken || !plusUserId) {
        await promptAction.showDialog({
          title: t('playerPage.notice'),
          message: t('playerPage.vipFeatureOnly'),
          buttons: [
            { text: t('common.cancel'), color: '#888' },
            { text: t('playerPage.activateNow'), color: '#3F51B5' },
          ],
        }).catch(() => undefined);
        // ArkUI 的 showDialog 不返回 button index；按 mobile 行为简单提示，跳转交由用户主动去 PersonalPage
        return;
      }
      setPlusAuthToken(plusToken);
      let id: string = plusUserId;
      try {
        const parsed = JSON.parse(plusUserId) as string;
        if (parsed) id = parsed;
      } catch { /* keep raw */ }
      const profile = await plusApi.getMe(id);
      const vipTier = profile?.vipTier;
      const isVip = !!vipTier && vipTier !== 'NONE';
      if (isVip) {
        this.showSyncInvite = true;
      } else {
        await promptAction.showDialog({
          title: t('playerPage.notice'),
          message: t('playerPage.vipFeatureOnly'),
          buttons: [
            { text: t('common.cancel'), color: '#888' },
            { text: t('playerPage.activateNow'), color: '#3F51B5' },
          ],
        }).catch(() => undefined);
      }
    } catch (e) {
      Logger.w('PlayerPage', `VIP check failed: ${String(e)}`);
      promptAction.showToast({ message: t('playerPage.vipStatusFailed') });
    } finally {
      this.syncCheckLoading = false;
    }
  }

  /** 已同步时弹确认；用户点确认后断开并清空 SyncStore。 */
  private confirmLeaveSync(): void {
    promptAction.showDialog({
      title: t('sync.syncStatus'),
      message: t('sync.disconnectConfirm'),
      buttons: [
        { text: t('common.cancel'), color: '#888' },
        { text: t('common.confirm'), color: '#3F51B5' },
      ],
    }).then((res): void => {
      // showDialog 回调按 button index 区分：0=cancel, 1=confirm
      if (res.index === 1) {
        playerStore.leaveSyncSession();
      }
    }).catch(() => undefined);
  }

  onPageShow(): void {
    // 沉浸式系统栏：状态栏/小横条透明透出播放页全屏背景；播放页恒深色（对齐 mobile），图标恒白
    applyPlayerSystemBar('dark');
    // 语言可能在后台（语言页/系统设置）被修改：回显时若语言已变化，切换 if 分支重建整页。
    // 不能在隐藏时重建——@StorageProp 在后台更新触发的重建会导致路由页触摸失效，
    // 因此用 langAtBuild 把重建延迟到页面可见时。
    const cur = getLang();
    if (cur !== this.langAtBuild) this.langAtBuild = cur;
  }

  onPageHide(): void {
    // 离开播放页恢复全局系统栏配色（主题背景色 + 主题文字色图标）
    applySystemBar(this.themeMode);
  }

  build() {
    // 语言切换时重建整页：条件读取 langAtBuild 建立依赖（框架只追踪读取状态变量的表达式，
    // t() 是普通函数无法被追踪），语言变化使 if 分支切换，旧子树销毁、新子树重建，
    // 所有 t() 文案（含局部 @Builder 和 @Prop 传串的子组件）都按新语言重新求值。
    // 沉浸式：背景层放在外层 Stack 全屏铺满（覆盖状态栏/小横条区域，配合 applyPlayerSystemBar
    // 透明系统栏透出背景）；内容 Column 保留 padding 避让系统区。
    Stack({ alignContent: Alignment.TopStart }) {
      // 封面主题色背景（三层叠加，全屏含系统区），对齐 mobile coverTintLayer：
      // ① 清晰封面放大打底（1.2 防 backdropBlur 边缘采样露底）——只要有封面就渲染：
      //    外链封面/取色失败也有磨砂质感（desktop 同款行为），不退回纯色
      // ② 磨砂压暗罩层：backdropBlur 实时高斯模糊（mobile 是预模糊小图，hm 用真磨砂等效）
      //    + rgba(0,0,0,0.25) 压暗（对齐 mobile 模糊层 brightness(0.75) 的黑色半透明近似）
      // ③ 三段主题色渐变罩层（公式对齐 mobile bgStopTop/Mid/Bottom）
      // 插件显式定义背景时整体不渲染（插件优先）
      if (this.themeTokens?.background === undefined &&
        (this.current()?.coverUrl !== undefined || this.coverColor !== null)) {
        if (this.current()?.coverUrl !== undefined) {
          // mini 态闲时已预下载落盘：同步拿 file://，首帧就有磨砂底图，不再等网络
          Image(coverDisplayUri(getImageUrl(this.current()?.coverUrl, 300)))
            .width('100%')
            .height('100%')
            .objectFit(ImageFit.Cover)
            .scale({ x: 1.2, y: 1.2 })
            // 覆盖层必须显式放行触摸，否则挡住下层所有交互
            .hitTestBehavior(HitTestMode.None)
        }
        Column()
          .width('100%')
          .height('100%')
          .backdropBlur(80)
          .backgroundColor('#40000000')
          // 覆盖层必须显式放行触摸，否则挡住下层所有交互
          .hitTestBehavior(HitTestMode.None)
        Column()
          .width('100%')
          .height('100%')
          .linearGradient({
            // ArkUI angle 70 ≈ CSS 160deg（偏右下的竖向渐变），对齐 mobile SVG x2=0.35,y2=1
            angle: 70,
            colors: [
              [this.bgTintTop(), 0.0],
              [this.bgTintMid(), 0.5],
              [this.bgTintBottom(), 1.0],
            ],
          })
          // 覆盖层必须显式放行触摸，否则挡住下层所有交互
          .hitTestBehavior(HitTestMode.None)
      }
      Column() {
        if (this.langAtBuild === 'zh-CN') {
          this.LocalizedContent()
        } else {
          this.LocalizedContent()
        }
      }
      .width('100%').height('100%')
      .padding({ top: this.statusBarHeightVp, bottom: this.navBarHeightVp })
    }
    .width('100%').height('100%')
    .backgroundColor(this.ptBackground())
  }

  @Builder
  LocalizedContent() {
    // 注意：必须用 Stack 包裹，不能用 Column。
    // 原因——SyncNotification 内部用 width('100%').height('100%') 占据全屏做悬浮通知，
    // 如果放在 Column 里，它的 height('100%') 会跟 content() 的 layoutWeight(1) 抢主轴空间，
    // 把整个 content 高度压扁成几乎 0，controls() 信息行/进度条/控制行全部被挤出屏幕外。
    // Stack 子元素之间不互相挤占空间，SyncNotification 作为顶层叠层不影响主 Column layout。
    Stack({ alignContent: Alignment.TopStart }) {
      // 背景层已上移到 build() 外层 Stack（全屏铺满含系统区），此处不再重复渲染。
      // 主体内容（占满 Stack 100%×100%）
      Column() {
        if (this.view.queue.length === 0) {
          if (!this.isLandscape) {
            this.header();
          }
          Text(t('player.empty'))
            .fontColor(this.theme.colors.textSecondary)
            .margin({ top: 80 });
        } else if (this.isLandscape) {
          this.landscapeContent();
        } else {
          this.header();
          this.content();
        }
      }
      .width('100%').height('100%')
      .onAreaChange((oldVal: Area, newVal: Area) => {
        // 对齐 mobile: isLandscape = width > height；方向切换时重置自动隐藏计时
        const landscape = (newVal.width as number) > (newVal.height as number);
        const changed = landscape !== this.isLandscape;
        this.isLandscape = landscape;
        this.containerHeight = newVal.height as number;
        if (changed) {
          if (this.isPhoneLandscape()) {
            // 手机横屏：chrome（顶部按钮 + 中心播放键）展示 3s 后自动隐藏，点击任意位置唤回
            this.coverFlowOffset = 0;
            this.resetHideTimer();
          } else if (this.needsAutoHide()) {
            this.resetHideTimer();
          } else {
            if (this.hideTimerId !== -1) {
              clearTimeout(this.hideTimerId);
              this.hideTimerId = -1;
            }
            this.showLandscapeControls();
          }
        }
      });

      // ArkUI 每个组件只能绑定一个 bindSheet，用不可见锚点分散绑定。
      // 独立挂在 Stack 层而非内容 Column 内：竖屏时内容 Column 被 if/else 整段替换会重建锚点，
      // 导致已打开的半模态跟随旧子树销毁。
      Column().width(0).height(0)
        .bindSheet($$this.showPlaylist, this.playlistSheet(), {
          height: '60%',
          dragBar: true,
          backgroundColor: this.theme.colors.background,
          // 宽屏（>=600vp，如平板横屏）下半模态默认 popup 贴边，显式指定：横屏居中、竖屏底部
          preferType: this.isLandscape ? SheetType.CENTER : SheetType.BOTTOM,
        })
      Column().width(0).height(0)
        .bindSheet($$this.showMore, this.moreSheet(), {
          // 对齐 mobile PlayerMoreModal：底部弹层高度跟随内容（wrap_content），不固定百分比、不内部滚动
          height: SheetSize.FIT_CONTENT,
          dragBar: true,
          backgroundColor: this.theme.colors.surface,
          // 宽屏（>=600vp，如平板横屏）下半模态默认 popup 贴边，显式指定：横屏居中、竖屏底部
          preferType: this.isLandscape ? SheetType.CENTER : SheetType.BOTTOM,
        })
      Column().width(0).height(0)
        .bindSheet($$this.showSleepTimer, this.sleepTimerSheet(), {
          height: 360,
          dragBar: true,
          backgroundColor: this.theme.colors.surface,
          // 宽屏（>=600vp，如平板横屏）下半模态默认 popup 贴边，显式指定：横屏居中、竖屏底部
          preferType: this.isLandscape ? SheetType.CENTER : SheetType.BOTTOM,
        })
      Column().width(0).height(0)
        .bindSheet($$this.showAddToPlaylist, this.addToPlaylistSheet(), {
          height: '50%',
          dragBar: true,
          backgroundColor: this.theme.colors.surface,
          // 宽屏（>=600vp，如平板横屏）下半模态默认 popup 贴边，显式指定：横屏居中、竖屏底部
          preferType: this.isLandscape ? SheetType.CENTER : SheetType.BOTTOM,
        })
      Column().width(0).height(0)
        .bindSheet($$this.showControlPos, this.controlPosSheet(), {
          height: 260,
          dragBar: true,
          backgroundColor: this.theme.colors.surface,
          // 宽屏（>=600vp，如平板横屏）下半模态默认 popup 贴边，显式指定：横屏居中、竖屏底部
          preferType: this.isLandscape ? SheetType.CENTER : SheetType.BOTTOM,
        })
      // 播放器样式选择（内置皮肤层：默认/黑胶/CD/卡带/拍立得/光晕，共 6 项）
      // 标题 ~32vp + 6 行 × ~54vp ≈ 360vp，给足高度避免只有几项却要滚动
      Column().width(0).height(0)
        .bindSheet($$this.showPlayerStyle, this.playerStyleSheet(), {
          height: 600,
          dragBar: true,
          backgroundColor: this.theme.colors.surface,
          preferType: this.isLandscape ? SheetType.CENTER : SheetType.BOTTOM,
        })
      // 有声书：跳过片头/片尾设置（对齐 mobile PlayerMoreModal skip modal）
      Column().width(0).height(0)
        .bindSheet($$this.showSkipSheet, this.skipSheet(), {
          height: 420,
          dragBar: true,
          backgroundColor: this.theme.colors.surface,
          // 宽屏（>=600vp，如平板横屏）下半模态默认 popup 贴边，显式指定：横屏居中、竖屏底部
          preferType: this.isLandscape ? SheetType.CENTER : SheetType.BOTTOM,
        })
      Column().width(0).height(0)
        .bindSheet($$this.showMiCast, this.miCastSheet(), {
          height: 420,
          dragBar: true,
          backgroundColor: this.theme.colors.surface,
          // 宽屏（>=600vp，如平板横屏）下半模态默认 popup 贴边，显式指定：横屏居中、竖屏底部
          preferType: this.isLandscape ? SheetType.CENTER : SheetType.BOTTOM,
        })
      Column().width(0).height(0)
        .bindSheet($$this.showSyncInvite, this.syncInviteSheet(), {
          height: '70%',
          dragBar: true,
          backgroundColor: this.theme.colors.surface,
          // 宽屏（>=600vp，如平板横屏）下半模态默认 popup 贴边，显式指定：横屏居中、竖屏底部
          preferType: this.isLandscape ? SheetType.CENTER : SheetType.BOTTOM,
        })

      // 同步邀请通知：覆盖在所有内容之上（顶级 Stack，作为叠层不参与主轴 layout）
      Stack() { SyncNotification() }
        .width('100%').height('100%')
        .hitTestBehavior(HitTestMode.Transparent);
    }
    .width('100%').height('100%')
    // 注意：本层不能带 backgroundColor——背景层已上移到 build() 外层 Stack 全屏铺满，
    // 这里再画 ptBackground 会把中间内容区的磨砂渐变背景整个盖住（外层已有同款底色兜底）。
  }

  @Builder header() {
    Row() {
      AppIcon({ name: 'chevron-down', iconSize: 26, color: this.ptHeaderIcon() })
        .width(44).height(44)
        .onClick(() => router.back());
      Row().layoutWeight(1);
      Text('⋮')
        .fontSize(22)
        .fontColor(this.ptHeaderIcon())
        .width(44).height(44)
        .textAlign(TextAlign.Center)
        .onClick(() => { this.showMore = true; });
    }
    .width('100%').height(56)
    .padding({ left: 10, right: 10 });
  }

  /**
   * 横屏布局：
   * 手机横屏（高<500vp）：无控制组——队列>1 首为堆叠式封面轮播（滑动切歌），
   *       单首为单封面；封面中心叠半透明虚化播放/暂停按钮（点封面=播放/暂停）；
   * 平板横屏：单封面 + 底部悬浮控制条，空间不足时 3s 无操作自动隐藏，点封面切换显隐；
   * 右列：歌词列表常驻居中滚动（有声书时显示播放列表）。
   */
  /**
   * 手机横屏封面中心的播放/暂停按钮：半透明白底 + 背景虚化（毛玻璃）。
   * 结构说明：wrapper 用 HitTestMode.None 永不吞触摸；内层 Stack 自带 onClick
   * （单封面模式下点在按钮上也能播放/暂停）。轮播模式下本按钮位于手势层
   * （zIndex 1000）之下，滑动/点击由手势层统一处理。
   * 注意外层必须套 100%×100% 居中容器：外层 Stack 的 alignContent=Bottom 会把
   * 高度自适应的子组件压到底部，填满高度的容器不受其影响，按钮才能保持在封面中心。
   */
  @Builder centerPlayButton() {
    Column() {
      Stack() {
        AppIcon({
          name: this.view.isPlaying ? 'pause' : 'play',
          iconSize: 30,
          color: this.ptPlayIconColor(),
        });
      }
      .width(64)
      .height(64)
      .borderRadius(32)
      .backgroundColor(this.ptProgress())
      .onClick(() => {
        // chrome 隐藏时不可点（单封面模式下按钮在最上层）
        if (!this.controlsVisible) return;
        this.resetHideTimer();
        playerStore.togglePlay().catch(() => undefined);
      });
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    // 随 chrome 显隐（手机横屏 3s 自动隐藏，点击任意位置唤回）
    .opacity(this.controlsOpacity)
    .hitTestBehavior(HitTestMode.None)
    .zIndex(110);
  }

  /**
   * 横屏堆叠式封面轮播（1-2-3-2-1）：当前曲目居中最大，前后各 2 首依次缩小堆叠在两侧，
   * 非当前封面只露出 1/3（其余藏在更靠中心的封面下）；左右滑动切歌
   *（松手位移超 30% 或速度阈值触发），点当前封面切换控制组显隐，点两侧封面跳到该曲。
   * 注意：封面项不挂任何手势，所有手势由末尾的透明手势层独占——否则子组件 onClick
   * 会跟容器 PanGesture 竞争，导致滑动失效且松手误触点击（唤出控制组）。
   */
  @Builder coverFlow() {
    Stack() {
      ForEach(this.coverFlowEntries(), (entry: CoverFlowEntry) => {
        Stack() {
          CoverImage({
            path: entry.track?.coverUrl ?? null,
            imgWidth: 200,
            imgHeight: 200,
            radius: 15,
            fallbackText: (entry.track?.title ?? '?').substring(0, 1),
          });
        }
        .width(200)
        .height(200)
        .borderRadius(15)
        .clip(true)
        .shadow({ radius: 18, color: '#59000000', offsetX: 0, offsetY: 10 })
        .scale({
          x: this.coverFlowScale(entry.idx),
          y: this.coverFlowScale(entry.idx),
          centerX: '50%',
          centerY: '50%',
        })
        .translate({ x: this.coverFlowX(entry.idx), y: 0 })
        .opacity(this.coverFlowOpacity(entry.idx))
        .zIndex(this.coverFlowZIndex(entry.idx));
        // key 用队列绝对索引（不含 pos）：切歌后同一曲目节点复用不重建（避免封面重载闪烁）；
        // pos 变化靠 transform 辅助方法里读 this.view.currentIndex 建立订阅来驱动更新
      }, (entry: CoverFlowEntry) => `${entry.idx}`);

      // 中心播放/暂停按钮（在封面之上、手势层之下）
      this.centerPlayButton();

      // 手势层：透明覆盖整个轮播区，独占滑动/点击手势。
      // 必须 zIndex(1000) 提到最高层——封面项 zIndex 最高 100、按钮 110，
      // Default 模式的普通容器也会吞掉下层触摸（封面区下半部滑不动的根因）。
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor('#00FFFFFF')
        .zIndex(1000)
        .onAreaChange((oldVal: Area, newVal: Area) => {
          this.coverFlowWidth = newVal.width as number;
        })
        .gesture(
          PanGesture({ direction: PanDirection.Horizontal, distance: 5 })
            .onActionUpdate((e: GestureEvent) => {
              if (this.coverFlowAnimating) return;
              let v = e.offsetX;
              // 队列两端拖拽阻尼（30%）
              const cur = this.view.currentIndex;
              if ((cur <= 0 && v > 0) || (cur >= this.view.queue.length - 1 && v < 0)) {
                v = v * 0.3;
              }
              const max = this.coverFlowStep() * 1.5;
              this.coverFlowOffset = Math.max(-max, Math.min(max, v));
            })
            .onActionEnd((e: GestureEvent) => {
              this.onCoverFlowSwipeEnd(e.offsetX, e.velocityX);
            })
        )
        .onClick((e: ClickEvent) => {
          this.onCoverFlowTap(e.x);
        });
    }
    .width('100%')
    .height('100%')
    .clip(true);
  }

  @Builder landscapeContent() {
    Row() {
      // ── 左列（顶部按钮行流内 + Stack 悬浮控制条，对齐 mobile 绝对定位悬浮、封面位置不随显隐变化） ──
      Column() {
        // 顶部：关闭（左） + 更多（右），固定在左列顶部
        // 随控制条一起显隐（横屏沉浸式，对齐 mobile 横屏顶部按钮行为）。
        // 隐藏时用 HitTestMode.Block 而不是 None：None 只禁自身、子组件仍可点击，
        // Block 由容器吃掉触摸并阻断子组件（隐藏后按钮不可再触发）。
        Row() {
          Row() {
            AppIcon({ name: 'chevron-down', iconSize: 26, color: this.theme.colors.text });
          }
          .width(44).height(44)
          .justifyContent(FlexAlign.Center)
          .onClick(() => router.back());

          Blank();

          Row() {
            Text('⋮')
              .fontSize(22)
              .fontColor(this.theme.colors.text)
              .textAlign(TextAlign.Center);
          }
          .width(44).height(44)
          .justifyContent(FlexAlign.Center)
          .onClick(() => { this.showMore = true; });
        }
        .width('100%')
        // 顶部按钮行随 chrome 显隐：手机横屏 3s 自动隐藏（点击任意位置唤回），
        // 平板横屏随控制条显隐；隐藏时 Block 吃掉触摸并支持点击唤回
        .opacity(this.controlsOpacity)
        .hitTestBehavior(this.controlsVisible ? HitTestMode.Default : HitTestMode.Block)
        .onClick(() => {
          if (!this.controlsVisible) {
            this.resetHideTimer();
          }
        });

        // 中部 + 底部：Stack 悬浮结构（对齐 mobile：控制条绝对定位悬浮底部、不参与布局，
        // 封面区始终占满剩余高度居中，控制条显隐不会改变封面位置）。
        // alignContent Bottom 只对高度自适应的控制条生效；封面区 height 100% 填满不受影响。
        Stack({ alignContent: Alignment.Bottom }) {
          if (this.isCoverFlowMode()) {
            this.coverFlow();
          } else {
          // 封面 + 有声书操作按钮组，居中，占满剩余空间
          Column() {
            // 封面样式：黑胶 / CD / 卡带 / 拍立得 / 光晕 / 默认方形（coverRadius 可调）
            if (this.ptCoverStyle() === 'vinyl') {
              VinylCover({
                path: this.current()?.coverUrl ?? null,
                discSize: this.landscapeVinylSize(),
                fallbackText: (this.current()?.title ?? '?').substring(0, 1),
                isPlaying: this.view.isPlaying,
                tonearm: this.ptTonearm(),
              })
                .onClick((): void => this.handleLandscapeCoverClick());
            } else if (this.ptCoverStyle() === 'cd') {
              CdCover({
                path: this.current()?.coverUrl ?? null,
                discSize: this.landscapeVinylSize(),
                fallbackText: (this.current()?.title ?? '?').substring(0, 1),
                isPlaying: this.view.isPlaying,
              })
                .onClick((): void => this.handleLandscapeCoverClick());
            } else if (this.ptCoverStyle() === 'cassette') {
              CassetteCover({
                path: this.current()?.coverUrl ?? null,
                discSize: this.landscapeVinylSize(),
                fallbackText: (this.current()?.title ?? '?').substring(0, 1),
                isPlaying: this.view.isPlaying,
                title: this.current()?.title ?? '',
                accentHex: this.coverColor !== null ? rgbToHex(this.coverColor) : '#B08080',
              })
                .onClick((): void => this.handleLandscapeCoverClick());
            } else if (this.ptCoverStyle() === 'polaroid') {
              PolaroidCover({
                path: this.current()?.coverUrl ?? null,
                discSize: this.landscapeVinylSize(),
                fallbackText: (this.current()?.title ?? '?').substring(0, 1),
                title: this.current()?.title ?? '',
                artist: this.current()?.artist ?? '',
              })
                .onClick((): void => this.handleLandscapeCoverClick());
            } else if (this.ptCoverStyle() === 'ambient') {
              AmbientCover({
                path: this.current()?.coverUrl ?? null,
                discSize: this.landscapeVinylSize(),
                fallbackText: (this.current()?.title ?? '?').substring(0, 1),
                isPlaying: this.view.isPlaying,
                rhythmSeedText: (this.current()?.coverUrl ?? '') + (this.current()?.title ?? ''),
                accentHex: this.coverColor !== null ? rgbToHex(this.coverColor) : '#B08080',
                trackId: this.current()?.id ?? '',
                positionMs: this.view.currentMs,
              })
                .onClick((): void => this.handleLandscapeCoverClick());
            } else {
              CoverImage({
                path: this.current()?.coverUrl ?? null,
                imgWidth: this.landscapeCoverSize(),
                imgHeight: this.landscapeCoverSize(),
                radius: this.ptCoverRadius(15),
                fallbackText: (this.current()?.title ?? '?').substring(0, 1),
              })
                .onClick((): void => this.handleLandscapeCoverClick());
            }
            // 横屏/平板模式：有声书封面下方置顶操作按钮组（与竖屏同一组）
            if (this.current()?.contentType === 'AUDIOBOOK') {
              this.audiobookQuickActions();
            }
          }
          .alignItems(HorizontalAlign.Center)
          .justifyContent(FlexAlign.Center)
          .width('100%')
          .height('100%')
          .onClick(() => {
            // 手机横屏：点封面区空白 = 唤回 chrome（并播放/暂停）；平板横屏：唤回控制组
            if (this.isPhoneLandscape()) {
              this.resetHideTimer();
              playerStore.togglePlay().catch(() => undefined);
              return;
            }
            if (!this.controlsVisible && this.needsAutoHide()) {
              this.resetHideTimer();
            }
          });
          }

          // 手机横屏单封面（队列仅 1 首）：封面中心播放/暂停按钮
          //（轮播模式的按钮在 coverFlow() 内部、手势层之下）
          if (this.isPhoneLandscape() && !this.isCoverFlowMode()) {
            this.centerPlayButton();
          }

          // 悬浮控制条（仅平板横屏；手机横屏已完全移除控制组）
          // 横屏同样应用控制组底部偏移（与竖屏 content() 一致，此前漏接导致横屏调不动）。
          // 隐藏用 Visibility.Hidden 而不是 opacity+hitTestBehavior：Hidden 不占命中测试
          // （Block 会吃掉该区域全部触摸，挡住下层轮播的滑动手势——轮播滑动失效的根因；
          //  None 只禁自身、按钮子组件仍可点）。Hidden 保留布局，controlsHeight 测量不受影响。
          if (!this.isPhoneLandscape()) {
            Column() {
              this.controls();
            }
            .width('100%')
            .borderRadius(16)
            .padding(10)
            .margin({ bottom: this.controlBottomOffset })
            // 控制条不再垫不透明主题底色（亮色模式下是白块压住背景渐变）；
            // 仅插件主题显式定义背景时保留实底（插件优先）
            .backgroundColor(this.themeTokens !== null && this.themeTokens.background !== undefined
              ? this.themeTokens.background
              : '#00000000')
            .visibility(this.controlsVisible ? Visibility.Visible : Visibility.Hidden)
            .onClick(() => {
              if (!this.controlsVisible && this.needsAutoHide()) {
                this.resetHideTimer();
              }
            })
            .onAreaChange((oldVal: Area, newVal: Area) => {
              const firstMeasure = this.controlsHeight <= 0;
              this.controlsHeight = newVal.height as number;
              if (firstMeasure && this.needsAutoHide()) {
                this.resetHideTimer();
              }
            });
          }
        }
        .layoutWeight(1)
        .width('100%');
      }
      .layoutWeight(1)
      .height('100%')
      .padding(24);

      // ── 右列（对齐 landscapeRight: flex:1, padding:24, paddingTop:34, paddingBottom:14, center） ──
      Column() {
        if (this.current()?.contentType === 'AUDIOBOOK') {
          this.playlistPanel();
        } else {
          this.lyricsView();
        }
      }
      .layoutWeight(1)
      .height('100%')
      .padding({ left: 24, right: 24, top: 34, bottom: 14 })
      .justifyContent(FlexAlign.Center);
    }
    .width('100%')
    .layoutWeight(1);
  }

  /** 横屏封面点击：手机横屏无控制组=播放/暂停（同时唤回 chrome）；平板横屏=切换控制条显隐 */
  private handleLandscapeCoverClick(): void {
    if (this.isPhoneLandscape()) {
      this.resetHideTimer();
      playerStore.togglePlay().catch(() => undefined);
      return;
    }
    if (this.needsAutoHide()) {
      if (this.controlsVisible) {
        if (this.hideTimerId !== -1) {
          clearTimeout(this.hideTimerId);
          this.hideTimerId = -1;
        }
        this.hideLandscapeControls();
      } else {
        this.resetHideTimer();
      }
    }
  }

  /** 横屏右列播放列表面板（对齐 mobile landscape 中 AUDIOBOOK 时的 renderPlaylist 内联列表）。 */
  @Builder playlistPanel() {
    List() {
      ForEach(this.view.queue, (track: Track, index: number) => {
        ListItem() {
          Row({ space: 10 }) {
            if (index === this.view.currentIndex && this.view.isPlaying) {
              PlayingIndicator({ color: this.theme.colors.primary })
                .width(30);
            } else {
              Text(`${index + 1}`)
                .fontSize(14)
                .fontColor(index === this.view.currentIndex
                  ? this.theme.colors.primary
                  : this.theme.colors.textSecondary)
                .width(30)
                .textAlign(TextAlign.Center);
            }
            CoverImage({
              path: track.coverUrl ?? null,
              imgWidth: 20,
              imgHeight: 20,
              radius: 2,
              fallbackText: (track.title ?? '?').substring(0, 1),
            });
            Column({ space: 2 }) {
              Text(track.title)
                .fontSize(15)
                .fontColor(index === this.view.currentIndex
                  ? this.theme.colors.primary
                  : this.theme.colors.text)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(track.artist ?? '')
                .fontSize(12)
                .fontColor(this.theme.colors.textSecondary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);
          }
          .width('100%')
          .padding({ top: 10, bottom: 10, left: 16, right: 16 })
          .onClick(() => {
            playerStore.playTrackList(this.view.queue, index).catch(() => undefined);
          });
        }
      }, (track: Track, index: number) => `${index}_${track.id}`);
    }
    .width('100%')
    .layoutWeight(1)
    .scrollBar(BarState.Off);
  }

  @Builder content() {
    Column() {
      // 中部：封面 / 歌词，占满剩余空间
      Column() {
        if (this.showLyrics) {
          this.lyricsView();
        } else {
          // 封面样式：黑胶 / CD / 卡带 / 拍立得 / 光晕 / 默认方形（coverRadius 可调）
          if (this.ptCoverStyle() === 'vinyl') {
            VinylCover({
              path: this.current()?.coverUrl ?? null,
              discSize: this.vinylSize(),
              fallbackText: (this.current()?.title ?? '?').substring(0, 1),
              isPlaying: this.view.isPlaying,
              tonearm: this.ptTonearm(),
            })
              .onClick(() => { this.showLyrics = true; });
          } else if (this.ptCoverStyle() === 'cd') {
            CdCover({
              path: this.current()?.coverUrl ?? null,
              discSize: this.vinylSize(),
              fallbackText: (this.current()?.title ?? '?').substring(0, 1),
              isPlaying: this.view.isPlaying,
            })
              .onClick(() => { this.showLyrics = true; });
          } else if (this.ptCoverStyle() === 'cassette') {
            CassetteCover({
              path: this.current()?.coverUrl ?? null,
              discSize: this.vinylSize(),
              fallbackText: (this.current()?.title ?? '?').substring(0, 1),
              isPlaying: this.view.isPlaying,
              title: this.current()?.title ?? '',
              accentHex: this.coverColor !== null ? rgbToHex(this.coverColor) : '#B08080',
            })
              .onClick(() => { this.showLyrics = true; });
          } else if (this.ptCoverStyle() === 'polaroid') {
            PolaroidCover({
              path: this.current()?.coverUrl ?? null,
              discSize: this.vinylSize(),
              fallbackText: (this.current()?.title ?? '?').substring(0, 1),
              title: this.current()?.title ?? '',
              artist: this.current()?.artist ?? '',
            })
              .onClick(() => { this.showLyrics = true; });
          } else if (this.ptCoverStyle() === 'ambient') {
            AmbientCover({
              path: this.current()?.coverUrl ?? null,
              discSize: this.vinylSize(),
              fallbackText: (this.current()?.title ?? '?').substring(0, 1),
              isPlaying: this.view.isPlaying,
              rhythmSeedText: (this.current()?.coverUrl ?? '') + (this.current()?.title ?? ''),
              accentHex: this.coverColor !== null ? rgbToHex(this.coverColor) : '#B08080',
              trackId: this.current()?.id ?? '',
              positionMs: this.view.currentMs,
            })
              .onClick(() => { this.showLyrics = true; });
          } else {
            CoverImage({
              path: this.current()?.coverUrl ?? null,
              imgWidth: 200,
              imgHeight: 200,
              radius: this.ptCoverRadius(20),
              fallbackText: (this.current()?.title ?? '?').substring(0, 1),
            })
              .onClick(() => { this.showLyrics = true; });
          }
          // 有声书模式：操作按钮组贴在封面正下方（与封面同在一个弹性 Column 内，
          // 随封面一起居中，保证按钮组紧贴封面而非悬在中缝）
          if (this.current()?.contentType === 'AUDIOBOOK') {
            this.audiobookQuickActions();
          }
        }
      }
      .layoutWeight(1)
      .width('100%')
      .justifyContent(FlexAlign.Center);

      // 控制组底部偏移（对齐 mobile player.tsx L1406 <View style={{ marginBottom: controlsBottomOffset }}>）
      Column() {
        this.controls();
      }
      .width('100%')
      .margin({ bottom: this.controlBottomOffset });
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ left: 30, right: 30 });
  }

  /**
   * 有声书模式封面下方置顶操作按钮组（片头/-15s/倍速/+15s/片尾）。
   * 简约样式：图标 + 右下角小角标展示状态；前进/后退纯文本数字、无文字标签。
   * 功能与 moreSheet() 内的有声书控制组完全一致，复用同一组 handler。
   * 不复用 SkipEdgeBtn/AudiobookCtrlBtn（它们带整行文字标签，且被 moreSheet 占用）。
   * 对齐：所有按钮统一 56x56 等高盒子 + 内容居中，保证图标/数字基线一致。
   */
  @Builder audiobookQuickActions() {
    Row() {
      // 片头：图标 + 右下角 秒数/关 角标，激活时主题色
      this.QuickIconBadge(
        'skip-back-outline',
        this.skipIntroSec > 0 ? `${this.skipIntroSec}s` : t('playerMore.turnOff'),
        this.skipIntroSec > 0,
        (): void => this.openSkipSheet('intro')
      )
      // 后退 15s：纯数字当图标
      this.QuickTextBtn('-15', (): void => this.skipBackward15())
      // 倍速：图标 + 右下角倍率角标（绑定独立 @State speed，避开带参 @Builder 快照坑）。
      // 图标比片头/片尾略小，视觉更精致。
      this.QuickIconBadge('speedometer', `${this.speed}x`, false, (): void => this.togglePlaybackRate(), 20)
      // 前进 15s：纯数字当图标
      this.QuickTextBtn('+15', (): void => this.skipForward15())
      // 片尾：图标 + 右下角 秒数/关 角标，激活时主题色
      this.QuickIconBadge(
        'skip-forward-outline',
        this.skipOutroSec > 0 ? `${this.skipOutroSec}s` : t('playerMore.turnOff'),
        this.skipOutroSec > 0,
        (): void => this.openSkipSheet('outro')
      )
    }
    .width('100%')
    .justifyContent(FlexAlign.SpaceAround)
    .alignItems(VerticalAlign.Center)
    .opacity(0.6)
    .margin({ top: 24 });
  }

  /**
   * 简约操作按钮：56x56 盒子，Stack 居中放图标，角标用绝对偏移叠在图标右下角。
   * 主内容（图标）固定在盒子几何中心，与 ±15 数字按钮的中心严格对齐。
   * active 时图标与角标都用主题色，否则次要色。
   */
  @Builder
  QuickIconBadge(icon: AppIconName, badge: string, active: boolean, onTap: () => void, iconSize: number = 26) {
    Stack({ alignContent: Alignment.Center }) {
      AppIcon({
        name: icon,
        iconSize: iconSize,
        color: active ? this.theme.colors.primary : this.theme.colors.textSecondary,
      })
      // 角标：从中心向右下偏移，贴在图标右下角
      Text(badge)
        .fontSize(10)
        .fontWeight(FontWeight.Bold)
        .fontColor(active ? this.theme.colors.primary : this.theme.colors.textSecondary)
        .translate({ x: 14, y: 10 })
    }
    .width(56)
    .height(56)
    .onClick(onTap)
  }

  /** 纯文本数字按钮（前进/后退 ±15），与图标按钮同高、内容同中心对齐。 */
  @Builder
  QuickTextBtn(label: string, onTap: () => void) {
    Stack({ alignContent: Alignment.Center }) {
      Text(label)
        .fontSize(18)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.theme.colors.textSecondary)
    }
    .width(56)
    .height(56)
    .onClick(onTap)
  }


  // ─── 歌词手动滚动接管（对齐 mobile LyricsScrollArea 的交互语义） ───
  private clearLyricIdleTimer(): void {
    if (this.lyricIdleTimerId !== -1) {
      clearTimeout(this.lyricIdleTimerId);
      this.lyricIdleTimerId = -1;
    }
  }

  private resetLyricInteraction(): void {
    this.clearLyricIdleTimer();
    this.lyricInteractingRef = false;
    this.lyricInteracting = false;
    this.lyricCenteredIndex = -1;
    this.lyricCenteredIndexRef = -1;
    this.lyricTouchingRef = false;
    this.lyricDragActiveRef = false;
  }

  /** LRCParser 的 time 单位是毫秒，显示时换算成分秒 */
  private formatLyricClock(ms: number): string {
    const total: number = Math.max(0, Math.floor(ms / 1000));
    const hours: number = Math.floor(total / 3600);
    const mins: number = Math.floor((total % 3600) / 60);
    const secs: number = total % 60;
    const secStr: string = secs < 10 ? `0${secs}` : `${secs}`;
    if (hours > 0) {
      const minStr: string = mins < 10 ? `0${mins}` : `${mins}`;
      return `${hours}:${minStr}:${secStr}`;
    }
    return `${mins}:${secStr}`;
  }

  private lyricCenteredTime(): string {
    const idx: number = this.lyricCenteredIndex;
    if (idx < 0 || idx >= this.view.lyrics.length) return '0:00';
    return this.formatLyricClock(this.view.lyrics[idx].time);
  }

  /** 确认是拖动后才接管：自动跟随让位 + 起 2s 回弹计时 */
  private beginLyricInteract(): void {
    this.clearLyricIdleTimer();
    this.lyricInteractingRef = true;
    this.lyricInteracting = true;
    if (this.lyricCenteredIndexRef < 0) {
      const idx: number = this.view.activeLyricIndex >= 0 ? this.view.activeLyricIndex : 0;
      this.lyricCenteredIndexRef = idx;
      this.lyricCenteredIndex = idx;
    }
    this.scheduleLyricIdleReset();
  }

  /** 滚动停止后 2s 没点播放，显式回弹到当前播放行（暂停时也生效，不依赖 timeUpdate） */
  private scheduleLyricIdleReset(): void {
    if (!this.lyricInteractingRef) return;
    this.clearLyricIdleTimer();
    this.lyricIdleTimerId = setTimeout((): void => {
      this.lyricIdleTimerId = -1;
      this.lyricInteractingRef = false;
      this.lyricInteracting = false;
      this.lyricCenteredIndex = -1;
      this.lyricCenteredIndexRef = -1;
      const target: number = this.view.activeLyricIndex >= 0 ? this.view.activeLyricIndex : 0;
      this.lastLyricIndex = target;
      this.lyricScroller.scrollToIndex(target, true, ScrollAlign.CENTER);
    }, 2000) as number;
  }

  /** 点中心行右侧播放按钮：seek 到该行时间并恢复播放 */
  private async handleLyricSeekPlay(): Promise<void> {
    const idx: number = this.lyricCenteredIndexRef;
    if (idx < 0 || idx >= this.view.lyrics.length) return;
    const line: LyricLine = this.view.lyrics[idx];
    this.clearLyricIdleTimer();
    this.lyricInteractingRef = false;
    this.lyricInteracting = false;
    this.lyricCenteredIndex = -1;
    this.lyricCenteredIndexRef = -1;
    this.lyricSeekPlayAt = Date.now();
    this.lastLyricIndex = idx;
    this.lyricScroller.scrollToIndex(idx, true, ScrollAlign.CENTER);
    try {
      await playerStore.seek(line.time);
      if (!this.view.isPlaying) {
        await playerStore.resume();
      }
    } catch (e) {
      Logger.w('PlayerPage', `seek from lyric failed: ${String(e)}`);
    }
  }

  /**
   * 轻点歌词始终切回封面（横屏歌词常驻，不做切换）。
   * 拖动抬手、点播放按钮的冒泡用时间戳挡掉，避免误切。
   */
  private onLyricsBackgroundClick(): void {
    if (Date.now() - this.lyricDragEndAt < 400) return;
    if (Date.now() - this.lyricSeekPlayAt < 400) return;
    if (this.isLandscape) return;
    this.resetLyricInteraction();
    // 下次进入歌词时让 subscribe 重新滚到当前播放行
    this.lastLyricIndex = -1;
    this.showLyrics = false;
  }

  /**
   * 轻点 / 拖动判别。不能一按下就接管：竖屏点歌词原本是切回封面，
   * 立刻置 interactingRef 会弹出时间条并把切封面的点击一起挡掉。
   */
  private handleLyricTouch(event: TouchEvent): void {
    if (event.type === TouchType.Down) {
      this.lyricTouchStartY = event.touches.length > 0 ? event.touches[0].y : 0;
      this.lyricTouchingRef = true;
      this.lyricDragActiveRef = false;
      return;
    }
    if (event.type === TouchType.Move) {
      if (!this.lyricDragActiveRef && this.lyricTouchingRef &&
          event.touches.length > 0 &&
          Math.abs(event.touches[0].y - this.lyricTouchStartY) > 8) {
        this.lyricDragActiveRef = true;
        this.beginLyricInteract();
      }
      return;
    }
    // Up / Cancel：拖动抬起记时间戳，防止抬手被识别成点击切回封面
    if (this.lyricDragActiveRef) this.lyricDragEndAt = Date.now();
    this.lyricTouchingRef = false;
    this.lyricDragActiveRef = false;
  }

  @Builder lyricsView() {
    if (this.view.lyrics.length === 0) {
      Text(t('player.noLyrics'))
        .fontSize(16)
        .fontColor(this.theme.colors.textSecondary)
        .onClick(() => { this.onLyricsBackgroundClick(); });
    } else {
      // Stack 兄弟层承载中心操作条（悬浮层不进 List 的滚动内容）
      Stack() {
        List({ scroller: this.lyricScroller }) {
          ForEach(this.view.lyrics, (line: LyricLine, index: number) => {
            ListItem() {
              Text(line.text)
                // 修复：之前用硬编码 17/15，导致即使 lyricFontSize 已持久化、弹层里 +/- 也实际不会改变歌词大小
                // 现在以 lyricFontSize 为基线，活动行 +1、非活动行 -1，对齐 mobile player.tsx 的 ActiveLyricLine.fontSize 处理
                .fontSize(index === this.view.activeLyricIndex
                  ? this.ptLyricBase() + 1
                  : this.ptLyricBase() - 1)
                .fontWeight(index === this.view.activeLyricIndex ? FontWeight.Bold : FontWeight.Medium)
                .fontColor(index === this.view.activeLyricIndex
                  ? this.ptLyricActive()
                  : this.ptLyric())
                .opacity(index === this.view.activeLyricIndex ? 1 : 0.4)
                .textAlign(this.ptLyricAlign())
                .width('100%')
                .padding({ top: 10, bottom: 10, left: 20, right: 20 });
            }
          }, (line: LyricLine, index: number) => `${index}_${line.time}`);
        }
        .width('100%')
        .height('100%')
        .scrollBar(BarState.Off)
        // List 直接上报视口中心 item 索引，省掉逐行布局测量
        .onScrollIndex((_start: number, _end: number, center: number): void => {
          // 手指仍按着且列表确实滚动了：Move 被 List 手势吞掉时的兜底接管
          if (this.lyricTouchingRef && !this.lyricInteractingRef) this.beginLyricInteract();
          if (this.lyricInteractingRef && center >= 0 && center < this.view.lyrics.length) {
            this.lyricCenteredIndexRef = center;
            this.lyricCenteredIndex = center;
          }
        })
        .onScrollStop(() => { this.scheduleLyricIdleReset(); })
        .onTouch((event: TouchEvent): void => {
          this.handleLyricTouch(event);
        })
        .onClick(() => { this.onLyricsBackgroundClick(); });

        if (this.lyricInteracting && this.lyricCenteredIndex >= 0) {
          Row() {
            Text(this.lyricCenteredTime())
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor('#FFFFFFFF')
              .padding({ left: 8, right: 8, top: 4, bottom: 4 })
              .borderRadius(6)
              .backgroundColor('#59000000');
            Blank();
            Stack() {
              AppIcon({ name: 'play', iconSize: 18, color: '#FFFFFFFF' });
            }
            .width(36)
            .height(36)
            .borderRadius(18)
            .backgroundColor('#40FFFFFF')
            .border({ width: 1, color: '#73FFFFFF' })
            .onClick(() => {
              this.handleLyricSeekPlay().catch((): void => undefined);
            });
          }
          .width('100%')
          .height(56)
          .padding({ left: 16, right: 16 })
          // None 只禁 Row 自身、子组件仍可点击，避免整条覆盖层挡住 List 的滚动手势
          .hitTestBehavior(HitTestMode.None);
        }
      }
      .width('100%')
      .height('100%');
    }
  }

  @Builder controls() {
    Column() {
      // 标题独占一行（对齐 mobile：标题全宽跑马灯，功能按钮下沉到艺术家同行）
      Text(this.current()?.title ?? '')
        .fontSize(22)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.ptTitle())
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%');

      // 艺术家 + 音质标签 + 功能按钮同一行（对齐 mobile trackMetaRow：按钮右对齐）
      Row({ space: 8 }) {
        Text(this.current()?.artist ?? '')
          .fontSize(13)
          .fontColor(this.ptArtist())
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .flexShrink(1);
        // 音质标签：方角紧凑描边、颜色与艺术家一致（对齐 mobile fontSize 10 / fontWeight 500）
        if (this.current()?.contentType !== 'AUDIOBOOK' && this.qualityLabel.length > 0) {
          Row() {
            Text(this.qualityLabel)
              .fontSize(10)
              .fontWeight(FontWeight.Normal)
              .fontColor(this.ptArtist());
          }
          .padding({ left: 7, right: 7, top: 3, bottom: 3 })
          .borderRadius(4)
          .border({ width: 1, color: this.theme.colors.border })
          .backgroundColor(this.theme.colors.card)
          .opacity(this.qualityOptionCount <= 1 ? 0.65 : 1)
          .onClick((): void => this.handleCycleQuality());
        }

        // 功能按钮：靠右并与艺术家同一水平线；颜色统一 ptArtist()，激活态保留主题色反馈
        // 顺序对齐 mobile：同步 → MV → 喜欢 → 设备列表 → 更多
        Row({ space: 8 }) {
          // 1. 同步播放（对齐 mobile Ionicons people / people-outline）
          // 非会员点击时 handleSyncPress 内部弹"请开通 Plus"对话框
          Row() {
            AppIcon({
              name: this.syncView.isSynced ? 'person-fill' : 'person',
              iconSize: 22,
              color: this.syncView.isSynced ? this.theme.colors.primary : this.ptArtist(),
            });
          }
          .width(24).height(24)
          .justifyContent(FlexAlign.Center)
          .onClick((): void => {
            this.handleSyncPress().catch((e: Error): void => {
              Logger.w('PlayerPage', `handleSyncPress rejected: ${String(e)}`);
            });
          });

          // 2. MV（非有声书且当前曲目有 MV 时展示）
          if (isMvSupported() && this.current()?.contentType !== 'AUDIOBOOK' && this.hasMv) {
            Row() {
              AppIcon({ name: 'video', iconSize: 22, color: this.ptArtist() });
            }
            .width(24).height(24)
            .justifyContent(FlexAlign.Center)
            .onClick(() => this.handleOpenMv());
          }

          // 3. 喜欢
          Row() {
            AppIcon({
              name: this.liked ? 'heart-fill' : 'heart',
              iconSize: 22,
              color: this.liked ? this.theme.colors.primary : this.ptArtist(),
            });
          }
          .width(24).height(24)
          .justifyContent(FlexAlign.Center)
          .onClick(() => this.toggleLike());

          // 4. 设备列表（小爱投放 + 在线设备流转）
          Row() {
            XiaoAiIcon({
              iconSize: 22,
              color: this.miLoggedIn ? this.theme.colors.primary : this.ptArtist(),
            });
          }
          .width(24).height(24)
          .justifyContent(FlexAlign.Center)
          .onClick(() => { this.handleOpenMiCast(); });

          // 5. 更多选项入口（放大：三个点比其他功能键更醒目）
          Row() {
            Text('⋮')
              .fontSize(28)
              .fontColor(this.ptArtist())
              .textAlign(TextAlign.Center)
              // ⋮ 字形基线偏下，上移抵消使其视觉中心与其他图标对齐
              .offset({ y: -6 });
          }
          .width(28).height(28)
          .justifyContent(FlexAlign.Center)
          .onClick(() => { this.showMore = true; });
        }
        .layoutWeight(1)
        .justifyContent(FlexAlign.End);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      .margin({ bottom: 20 });

      // 进度行
      Row({ space: 10 }) {
        Text(formatDuration(this.view.currentMs))
          .fontSize(12)
          .fontColor(this.theme.colors.textSecondary);
        // 进度条三段式：底轨 + 缓存层自绘（Stack 垫底），Slider trackColor 设透明。
        // 注意 ArkUI Slider 的轨道两端内缩半个滑块宽（滑块始终完整处于轨道内），
        // 因此自定义层必须用 padding 内缩 8vp 对齐（blockSize 显式固定为 16 保持 inset 可预期）。
        Stack() {
          Stack() {
            Row()
              .width('100%')
              .height(4)
              .borderRadius(2)
              .backgroundColor(this.theme.colors.border);
            Row()
              .width(`${this.view.bufferedPercent}%`)
              .height(4)
              .borderRadius(2)
              .backgroundColor(this.ptBuffered());
          }
          .width('100%')
          .height(4)
          .padding({ left: 8, right: 8 });
          Slider({
            value: this.view.currentMs,
            min: 0,
            max: Math.max(1, this.view.durationMs),
          })
            .width('100%')
            .trackColor(Color.Transparent)
            .trackThickness(4)
            .blockSize({ width: 16, height: 16 })
            .selectedColor(this.ptProgress())
            .blockColor(this.ptProgress())
            .onChange((value: number, mode: SliderChangeMode) => {
              // 对齐 mobile：松手/点击才 seek，拖动中不打断播放
              if (mode === SliderChangeMode.End || mode === SliderChangeMode.Click) {
                playerStore.seek(value).catch(() => undefined);
              }
            });
        }
        .layoutWeight(1)
        .alignContent(Alignment.Center);
        Text(formatDuration(this.view.durationMs))
          .fontSize(12)
          .fontColor(this.theme.colors.textSecondary);
      }
      .width('100%')
      .margin({ bottom: 20 });

      // 控制行：模式 | 上一首 播放 下一首 | 播放列表
      Row() {
        if (!this.view.radioMode) {
          // 循环/随机属于次要操作：与艺术家同色弱化（对齐 mobile renderPlayModeIcon）
          AppIcon({ name: this.playModeIcon(), iconSize: 24, color: this.ptArtist() })
            .onClick(() => playerStore.togglePlayMode());
        }

        Row({ space: 30 }) {
          AppIcon({ name: 'skip-back', iconSize: 32, color: this.ptControl(this.theme.colors.text) })
            .onClick(() => playerStore.playPrevious().catch(() => undefined));
          Stack() {
            AppIcon({
              name: this.view.isPlaying ? 'pause' : 'play',
              iconSize: 28,
              color: this.ptPlayIconColor(),
            });
          }
          .width(50).height(50)
          .borderRadius(25)
          .backgroundColor(this.ptProgress())
          .onClick(() => playerStore.togglePlay().catch(() => undefined));
          AppIcon({ name: 'skip-forward', iconSize: 32, color: this.ptControl(this.theme.colors.text) })
            .onClick(() => playerStore.playNext().catch(() => undefined));
        }
        .alignItems(VerticalAlign.Center);

        if (!this.view.radioMode) {
          AppIcon({ name: 'list', iconSize: 24, color: this.ptArtist() })
            .onClick(() => { this.showPlaylist = true; });
        }
      }
      .width('100%')
      .justifyContent(this.view.radioMode ? FlexAlign.Center : FlexAlign.SpaceBetween)
      .margin({ bottom: 30 });
    }
    .width('100%');
  }

  @Builder playlistSheet() {
    Column() {
      Text(t('player.playlistTitle'))
        .fontSize(16)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.theme.colors.text)
        .margin({ top: 8, bottom: 8 });

      // 修复 3：Tab 切换行（当前 / 听过 / 收藏），对齐 mobile PlaylistModal L234-268
      Row({ space: 16 }) {
        this.PlaylistTabBtn('current', t('player.playlistTitle'));
        this.PlaylistTabBtn('history', t('common.listened'));
        this.PlaylistTabBtn('favorites', t('common.favorites'));
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 4, bottom: 12 })

      // 列表内容（按 tab 切换数据源）
      if (this.playlistTab === 'current') {
        List() {
          ForEach(this.view.queue, (track: Track, index: number) => {
            ListItem() {
              Row({ space: 10 }) {
                if (index === this.view.currentIndex && this.view.isPlaying) {
                  PlayingIndicator({ color: this.theme.colors.primary })
                    .width(30);
                } else {
                  Text(`${index + 1}`)
                    .fontSize(14)
                    .fontColor(index === this.view.currentIndex
                      ? this.theme.colors.primary
                      : this.theme.colors.textSecondary)
                    .width(30)
                    .textAlign(TextAlign.Center);
                }
                CoverImage({
                  path: track.coverUrl ?? null,
                  imgWidth: 20,
                  imgHeight: 20,
                  radius: 2,
                  fallbackText: (track.title ?? '?').substring(0, 1),
                });
                Column({ space: 2 }) {
                  Text(track.title)
                    .fontSize(15)
                    .fontColor(index === this.view.currentIndex
                      ? this.theme.colors.primary
                      : this.theme.colors.text)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  Text(track.artist ?? '')
                    .fontSize(12)
                    .fontColor(this.theme.colors.textSecondary)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);
              }
              .width('100%')
              .padding({ top: 10, bottom: 10, left: 16, right: 16 })
              .onClick(() => {
                this.showPlaylist = false;
                playerStore.playTrackList(this.view.queue, index).catch(() => undefined);
              });
            }
          }, (track: Track, index: number) => `${index}_${track.id}`);
        }
        .layoutWeight(1)
        .scrollBar(BarState.Off);
      } else if (this.playlistTab === 'history') {
        List() {
          ForEach(this.view.historyTracks, (track: Track) => {
            ListItem() {
              Row({ space: 10 }) {
                CoverImage({
                  path: track.coverUrl ?? null,
                  imgWidth: 20,
                  imgHeight: 20,
                  radius: 2,
                  fallbackText: (track.title ?? '?').substring(0, 1),
                });
                Column({ space: 2 }) {
                  Text(track.title)
                    .fontSize(15)
                    .fontColor(this.theme.colors.text)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  Text(track.artist ?? '')
                    .fontSize(12)
                    .fontColor(this.theme.colors.textSecondary)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);
              }
              .width('100%')
              .padding({ top: 10, bottom: 10, left: 16, right: 16 })
              .onClick(() => {
                this.showPlaylist = false;
                playerStore.playTrackList([track], 0).catch(() => undefined);
              });
            }
          }, (track: Track): string => track.id);
        }
        .layoutWeight(1)
        .scrollBar(BarState.Off);
      } else {
        // favorites
        List() {
          ForEach(this.view.favoritesTracks, (track: Track) => {
            ListItem() {
              Row({ space: 10 }) {
                CoverImage({
                  path: track.coverUrl ?? null,
                  imgWidth: 20,
                  imgHeight: 20,
                  radius: 2,
                  fallbackText: (track.title ?? '?').substring(0, 1),
                });
                Column({ space: 2 }) {
                  Text(track.title)
                    .fontSize(15)
                    .fontColor(this.theme.colors.text)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  Text(track.artist ?? '')
                    .fontSize(12)
                    .fontColor(this.theme.colors.textSecondary)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);
              }
              .width('100%')
              .padding({ top: 10, bottom: 10, left: 16, right: 16 })
              .onClick(() => {
                this.showPlaylist = false;
                playerStore.playTrackList([track], 0).catch(() => undefined);
              });
            }
          }, (track: Track): string => track.id);
        }
        .layoutWeight(1)
        .scrollBar(BarState.Off);
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 4, right: 4 });
  }

  /** 修复 3：播放列表 Tab 按钮（带 active 高亮 + 首次切到该 tab 时按需拉数据） */
  @Builder
  PlaylistTabBtn(key: 'current' | 'history' | 'favorites', label: string) {
    Column() {
      Text(label)
        .fontSize(14)
        .fontWeight(this.playlistTab === key ? FontWeight.Bold : FontWeight.Normal)
        .fontColor(this.playlistTab === key ? this.theme.colors.primary : this.theme.colors.textSecondary)
      if (this.playlistTab === key) {
        Text('')
          .width(20)
          .height(2)
          .backgroundColor(this.theme.colors.primary)
          .margin({ top: 4 })
      }
    }
    .alignItems(HorizontalAlign.Center)
    .padding({ top: 4, bottom: 4 })
    .onClick(() => { this.selectPlaylistTab(key); });
  }

  /**
   * 切 tab 时按需触发懒加载（避免冷启动慢；切到 history/favorites 才调 API）。
   * 对齐 mobile PlaylistModal useEffect onTabChange。
   */
  private selectPlaylistTab(key: 'current' | 'history' | 'favorites'): void {
    this.playlistTab = key;
    if (this.playlistTabLoaded[key]) return;
    this.playlistTabLoaded[key] = true;
    if (key === 'history') {
      playerStore.loadHistory().catch((e: Error): void => {
        Logger.w('PlayerPage', `loadHistory rejected: ${String(e)}`);
      });
    } else if (key === 'favorites') {
      playerStore.loadFavorites().catch((e: Error): void => {
        Logger.w('PlayerPage', `loadFavorites rejected: ${String(e)}`);
      });
    }
  }

  @Builder moreSheet() {
    Column() {
      Text(t('playerMore.moreOptions'))
        .fontSize(16)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.theme.colors.text)
        .margin({ top: 8, bottom: 8 });
      // 有声书控制组（对齐 mobile PlayerMoreModal audiobookControls：
      // 仅当前曲目为 AUDIOBOOK 时显示，5 键横排 + 底部分隔线）
      if (this.current()?.contentType === 'AUDIOBOOK') {
        Row() {
          this.SkipEdgeBtn('intro')
          this.AudiobookCtrlBtn('skip-back', t('playerMore.back15s'), '', (): void => this.skipBackward15())
          // ⚠️ 倍速按钮不能走带参 @Builder（label 按值快照不重绘），
          // 也不能绑定 view.speed（@State 对嵌套对象属性不做深度观察）——
          // 绑定独立的 @State speed 字段，subscribe 里显式同步。
          Column() {
            AppIcon({ name: 'speedometer', iconSize: 30, color: this.theme.colors.text })
            Text(`${this.speed}x`)
              .fontSize(12)
              .fontColor(this.theme.colors.textSecondary)
              .margin({ top: 8 })
              .maxLines(1)
          }
          .alignItems(HorizontalAlign.Center)
          .onClick((): void => this.togglePlaybackRate())
          this.AudiobookCtrlBtn('skip-forward', t('playerMore.forward15s'), '', (): void => this.skipForward15())
          this.SkipEdgeBtn('outro')
        }
        .width('100%')
        .justifyContent(FlexAlign.SpaceAround)
        .alignItems(VerticalAlign.Top)
        .padding({ left: 20, right: 20, top: 20, bottom: 20 })
        .border({ width: { bottom: 1 }, color: { bottom: this.theme.colors.border } })
        .margin({ bottom: 8 });
      }
      // 选项列表：手机横屏高度有限，竖排列表会挤出屏幕 → 改宫格；其余保持竖排列表
      // （对齐 mobile PlayerMoreModal：竖屏图标 + 标签 + › chevron，行间 0.5px 分隔线）
      if (this.isPhoneLandscape()) {
        this.MoreOptionsGrid(this.getMoreOptions())
      } else {
        List() {
          ForEach(this.getMoreOptions(), (opt: MoreOption) => {
            ListItem() {
              Row({ space: 16 }) {
                AppIcon({
                  name: opt.icon,
                  iconSize: 22,
                  color: opt.disabled ? this.theme.colors.textSecondary : this.theme.colors.text,
                })
                Text(opt.label)
                  .fontSize(16)
                  .fontColor(opt.disabled ? this.theme.colors.textSecondary : this.theme.colors.text)
                  .layoutWeight(1)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                AppIcon({ name: 'arrow-forward', iconSize: 18, color: this.theme.colors.textSecondary })
              }
              .width('100%')
              .padding({ top: 16, bottom: 16, left: 20, right: 20 })
              .opacity(opt.disabled ? 0.5 : 1)
              .onClick(() => {
                if (!opt.disabled) this.onMoreOption(opt.key);
              });
            }
          }, (opt: MoreOption) => opt.key)
        }
        .width('100%')
        .divider({
          strokeWidth: 0.5,
          color: this.theme.colors.border,
          startMargin: 58,
          endMargin: 20,
        })
        .scrollBar(BarState.Off);
      }
    }
    .width('100%')
    .padding({ left: 4, right: 4 });
  }

  /** 手机横屏「更多」弹窗：5 列宫格，图标在上标签在下，去掉 chevron 与分隔线 */
  @Builder
  MoreOptionsGrid(opts: MoreOption[]) {
    Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Center }) {
      ForEach(opts, (opt: MoreOption) => {
        Column() {
          AppIcon({
            name: opt.icon,
            iconSize: 26,
            color: opt.disabled ? this.theme.colors.textSecondary : this.theme.colors.primary,
          })
          Text(opt.label)
            .fontSize(12)
            .fontColor(opt.disabled ? this.theme.colors.textSecondary : this.theme.colors.text)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .textAlign(TextAlign.Center)
            .margin({ top: 8 });
        }
        .width('20%')
        .padding({ top: 12, bottom: 12, left: 4, right: 4 })
        .margin({ bottom: 8 })
        .borderRadius(12)
        .backgroundColor(this.theme.colors.background)
        .opacity(opt.disabled ? 0.5 : 1)
        .onClick(() => {
          if (!opt.disabled) this.onMoreOption(opt.key);
        });
      }, (opt: MoreOption) => opt.key)
    }
    .width('100%')
    .padding({ left: 8, right: 8, bottom: 8 });
  }

  /** 播放器样式设置面板（对齐 desktop SkinSettings：实时预览卡片网格 + 歌词对齐/字号 + 底部操作） */
  private skinStyleOptions(): SkinStyleOption[] {
    return [
      new SkinStyleOption('square', 'player.styleDefault'),
      new SkinStyleOption('vinyl', 'player.styleVinyl'),
      new SkinStyleOption('cd', 'player.styleCd'),
      new SkinStyleOption('cassette', 'player.styleCassette'),
      new SkinStyleOption('polaroid', 'player.stylePolaroid'),
      new SkinStyleOption('ambient', 'player.styleAmbient'),
    ];
  }

  /** 面板内当前选中样式：会员过期后的本地残留 ambient 按方形展示（对齐 desktop） */
  private selectedSkinStyle(): CoverStyle {
    if (this.skinCoverStyle === 'ambient' && !this.isPlusVip) return 'square';
    return this.skinCoverStyle;
  }

  private canUseSkinStyle(v: CoverStyle): boolean {
    return v !== 'ambient' || this.isPlusVip;
  }

  private applySkinStyle(v: CoverStyle): void {
    if (!this.canUseSkinStyle(v)) {
      promptAction.showToast({ message: t('settings.playerThemeVipOnly') });
      return;
    }
    const skinMeta: Record<string, Object> = {};
    skinMeta['setting'] = 'coverStyle';
    skinMeta['value'] = v;
    trackEvent(TE.THEME_SKIN_CHANGE, skinMeta).catch((): void => undefined);
    playerSkinStore.setCoverStyle(v);
  }

  private skinPreviewUrl(width: number): string {
    return getImageUrl(this.current()?.coverUrl, width);
  }

  private skinPreviewAccent(): string {
    return this.coverColor !== null ? rgbToHex(this.coverColor) : '#B08080';
  }

  private skinPreviewPlaying(v: CoverStyle): boolean {
    return v === this.selectedSkinStyle() && this.view.isPlaying;
  }

  /** 卡片缩略图：用当前封面实时渲染该样式（选中且播放中才带动效，其余静止） */
  @Builder
  skinThumb(style: CoverStyle, playing: boolean) {
    if (style === 'vinyl') {
      VinylCover({
        path: this.current()?.coverUrl ?? null,
        discSize: 56,
        fallbackText: (this.current()?.title ?? '?').substring(0, 1),
        isPlaying: playing,
        tonearm: false,
      })
    } else if (style === 'cd') {
      CdCover({
        path: this.current()?.coverUrl ?? null,
        discSize: 56,
        fallbackText: (this.current()?.title ?? '?').substring(0, 1),
        isPlaying: playing,
      })
    } else if (style === 'cassette') {
      CassetteCover({
        path: this.current()?.coverUrl ?? null,
        discSize: 64,
        fallbackText: (this.current()?.title ?? '?').substring(0, 1),
        isPlaying: playing,
        title: this.current()?.title ?? '',
        accentHex: this.skinPreviewAccent(),
      })
    } else if (style === 'polaroid') {
      PolaroidCover({
        path: this.current()?.coverUrl ?? null,
        discSize: 56,
        fallbackText: (this.current()?.title ?? '?').substring(0, 1),
        title: this.current()?.title ?? '',
        artist: this.current()?.artist ?? '',
      })
    } else if (style === 'ambient') {
      AmbientCover({
        path: this.current()?.coverUrl ?? null,
        discSize: 56,
        fallbackText: (this.current()?.title ?? '?').substring(0, 1),
        isPlaying: playing,
        rhythmSeedText: (this.current()?.coverUrl ?? '') + (this.current()?.title ?? ''),
        accentHex: this.skinPreviewAccent(),
        trackId: this.current()?.id ?? '',
        positionMs: this.view.currentMs,
      })
    } else {
      CoverImage({
        path: this.current()?.coverUrl ?? null,
        imgWidth: 56,
        imgHeight: 56,
        radius: this.ptCoverRadius(15),
        fallbackText: (this.current()?.title ?? '?').substring(0, 1),
      })
    }
  }

  @Builder
  skinStyleCard(style: CoverStyle, labelKey: string) {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        Stack() {
          this.skinThumb(style, this.skinPreviewPlaying(style))
        }
        .width('100%')
        .height(64)
        .alignContent(Alignment.Center)
        Text(t(labelKey))
          .fontSize(12)
          .fontColor(style === this.selectedSkinStyle()
            ? this.theme.colors.text : this.theme.colors.textSecondary)
          .fontWeight(style === this.selectedSkinStyle() ? FontWeight.Medium : FontWeight.Regular)
          .margin({ top: 4 })
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .padding({ top: 14, bottom: 10, left: 4, right: 4 })
      .alignItems(HorizontalAlign.Center)

      if (style === 'ambient') {
        Row({ space: 2 }) {
          AppIcon({ name: 'crown', iconSize: 9, color: '#4A2D00' })
          Text(t('settings.playerThemeVipBadge'))
            .fontSize(9)
            .fontWeight(FontWeight.Bold)
            .fontColor('#FF4A2D00')
        }
        .height(16)
        .padding({ left: 5, right: 5 })
        .borderRadius(8)
        .linearGradient({ angle: 135, colors: [['#FFFFE9A8', 0.0], ['#FFF6B93B', 1.0]] })
        .position({ x: 4, y: 6 })
      }

      if (style === this.selectedSkinStyle()) {
        Stack() {
          AppIcon({ name: 'checkbox', iconSize: 11, color: '#FFFFFFFF' })
        }
        .width(18)
        .height(18)
        .borderRadius(9)
        .backgroundColor(this.theme.colors.primary)
        .position({ x: 4, y: 4 })
      }
    }
    .width('100%')
    .borderRadius(14)
    .border({
      width: 1.5,
      color: style === this.selectedSkinStyle() ? this.theme.colors.primary : this.theme.colors.border,
    })
    .backgroundColor(style === this.selectedSkinStyle()
      ? this.theme.colors.surface : this.theme.colors.background)
    .onClick((): void => this.applySkinStyle(style))
  }

  private skinPreviewLine(): string {
    if (this.view.lyrics.length === 0) return t('player.skinNoLyrics');
    if (this.view.currentLyric.length > 0) return this.view.currentLyric;
    return '…';
  }

  private skinPreviewFontSize(): number {
    return Math.round(this.skinLyricsFontSize * 0.72 * 10) / 10;
  }

  private skinPreviewTextAlign(): TextAlign {
    if (this.skinLyricsAlign === 'left') return TextAlign.Start;
    if (this.skinLyricsAlign === 'right') return TextAlign.End;
    return TextAlign.Center;
  }

  @Builder
  skinAlignBtn(value: LyricsAlign, labelKey: string) {
    Text(t(labelKey))
      .fontSize(12)
      .fontWeight(FontWeight.Medium)
      .fontColor(this.skinLyricsAlign === value ? '#FFFFFFFF' : this.theme.colors.textSecondary)
      .textAlign(TextAlign.Center)
      .height(30)
      .width(56)
      .borderRadius(8)
      .backgroundColor(this.skinLyricsAlign === value ? this.theme.colors.primary : Color.Transparent)
      .onClick((): void => {
        const skinMeta: Record<string, Object> = {};
        skinMeta['setting'] = 'lyricsAlign';
        skinMeta['value'] = value;
        trackEvent(TE.THEME_SKIN_CHANGE, skinMeta).catch((): void => undefined);
        playerSkinStore.setLyricsAlign(value);
      })
  }

  @Builder playerStyleSheet() {
    Column() {
      // 头部：标题 + 提示 + 关闭
      Row() {
        Column() {
          Text(t('player.playerStyle'))
            .fontSize(17)
            .fontWeight(FontWeight.Bold)
            .fontColor(this.theme.colors.text)
          Text(t('player.skinApplyHint'))
            .fontSize(12)
            .fontColor(this.theme.colors.textSecondary)
            .margin({ top: 3 })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        AppIcon({ name: 'close', iconSize: 18, color: this.theme.colors.textSecondary })
          .onClick((): void => { this.showPlayerStyle = false; })
      }
      .width('100%')
      .padding({ top: 8, bottom: 8 })

      Scroll() {
        Column() {
          // 样式区
          Row() {
            Text(t('player.playerStyle'))
              .fontSize(12).fontWeight(FontWeight.Medium)
              .fontColor(this.theme.colors.textSecondary)
              .layoutWeight(1)
            Text(t('player.skinCoverHint', [['count', this.skinStyleOptions().length]]))
              .fontSize(11)
              .fontColor(this.theme.colors.textSecondary)
          }
          .width('100%')
          .margin({ top: 6, bottom: 8 })

          Grid() {
            ForEach(this.skinStyleOptions(), (opt: SkinStyleOption) => {
              GridItem() {
                this.skinStyleCard(opt.value, opt.labelKey)
              }
            }, (opt: SkinStyleOption) => opt.value)
          }
          .columnsTemplate('1fr 1fr 1fr')
          .columnsGap(10)
          .rowsGap(10)
          .height(244)
          .width('100%')

          // 歌词区
          Row() {
            Text(t('player.skinLyrics'))
              .fontSize(12).fontWeight(FontWeight.Medium)
              .fontColor(this.theme.colors.textSecondary)
              .layoutWeight(1)
            Text(t('player.skinLyricsPreview'))
              .fontSize(11)
              .fontColor(this.theme.colors.textSecondary)
          }
          .width('100%')
          .margin({ top: 18, bottom: 8 })

          Column() {
            Text(this.skinPreviewLine())
              .fontSize(this.skinPreviewFontSize())
              .fontColor(this.view.lyrics.length === 0 || this.view.currentLyric.length === 0
                ? this.theme.colors.textSecondary : this.theme.colors.text)
              .fontWeight(this.view.currentLyric.length > 0 ? FontWeight.Medium : FontWeight.Regular)
              .textAlign(this.skinPreviewTextAlign())
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
          }
          .width('100%')
          .constraintSize({ minHeight: 46 })
          .padding({ top: 12, bottom: 12, left: 14, right: 14 })
          .borderRadius(12)
          .backgroundColor(this.theme.colors.surface)

          // 对齐
          Row({ space: 12 }) {
            Text(t('player.skinAlign'))
              .fontSize(13)
              .fontColor(this.theme.colors.textSecondary)
              .width(36)
            Row({ space: 2 }) {
              this.skinAlignBtn('left', 'player.alignLeft')
              this.skinAlignBtn('center', 'player.alignCenter')
              this.skinAlignBtn('right', 'player.alignRight')
            }
            .padding(3)
            .borderRadius(11)
            .backgroundColor(this.theme.colors.surface)
          }
          .width('100%')
          .margin({ top: 14 })
          .alignItems(VerticalAlign.Center)

          // 字号
          Row({ space: 12 }) {
            Text(t('player.skinFontSize'))
              .fontSize(13)
              .fontColor(this.theme.colors.textSecondary)
              .width(36)
            Slider({
              value: this.skinLyricsFontSize,
              min: 12,
              max: 28,
              step: 1,
              style: SliderStyle.OutSet,
            })
              .layoutWeight(1)
              .trackColor(this.theme.colors.border)
              .selectedColor(this.theme.colors.primary)
              .blockColor(this.theme.colors.primary)
              .onChange((v: number, mode: SliderChangeMode) => {
                if (mode === SliderChangeMode.End || mode === SliderChangeMode.Click) {
                  const skinMeta: Record<string, Object> = {};
                  skinMeta['setting'] = 'lyricsFontSize';
                  skinMeta['value'] = v;
                  trackEvent(TE.THEME_SKIN_CHANGE, skinMeta).catch((): void => undefined);
                  playerSkinStore.setLyricsFontSize(v);
                }
              })
            Text(`${playerSkinStore.getLyricsFontSize()}px`)
              .fontSize(12)
              .fontColor(this.theme.colors.textSecondary)
              .width(38)
              .textAlign(TextAlign.End)
          }
          .width('100%')
          .margin({ top: 8 })
          .alignItems(VerticalAlign.Center)
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      }
      .scrollBar(BarState.Off)
      .layoutWeight(1)
      .width('100%')

      // 底部操作
      Row() {
        Text(t('player.skinSavedHint'))
          .fontSize(11)
          .fontColor(this.theme.colors.textSecondary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        Row({ space: 8 }) {
          Text(t('player.skinReset'))
            .fontSize(13)
            .fontColor(this.theme.colors.text)
            .height(34)
            .padding({ left: 16, right: 16 })
            .borderRadius(10)
            .border({ width: 1, color: this.theme.colors.border })
            .textAlign(TextAlign.Center)
            .onClick((): void => playerSkinStore.resetDefaults())
          Text(t('player.skinDone'))
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor('#FFFFFFFF')
            .height(34)
            .padding({ left: 16, right: 16 })
            .borderRadius(10)
            .backgroundColor(this.theme.colors.primary)
            .textAlign(TextAlign.Center)
            .onClick((): void => { this.showPlayerStyle = false; })
        }
      }
      .width('100%')
      .padding({ top: 12, bottom: 8 })
      .border({ width: { top: 1 }, color: this.theme.colors.border })
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .height('100%')
    .padding({ left: 20, right: 20, bottom: 8 })
  }

  /**
   * 有声书控制组中间三键：图标 + 标签（对齐 mobile controlButton）。
   * icon 用 AppIcon；speed 档位的 key 传 'speedometer'。
   * sub 为预留的小字（片头/片尾显示当前秒数用，中间三键传 ''）。
   */
  @Builder
  AudiobookCtrlBtn(icon: AppIconName, label: string, sub: string, onTap: () => void) {
    Column() {
      AppIcon({ name: icon, iconSize: 30, color: this.theme.colors.text })
      Text(label)
        .fontSize(12)
        .fontColor(this.theme.colors.textSecondary)
        .margin({ top: 8 })
        .maxLines(1)
      if (sub.length > 0) {
        Text(sub)
          .fontSize(10)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.theme.colors.primary)
          .margin({ top: 2 })
      }
    }
    .alignItems(HorizontalAlign.Center)
    .onClick(onTap)
  }

  /**
   * 有声书控制组两端：片头/片尾跳过设置（对齐 mobile skipButton：
   * 图标激活时变 primary 色 + 标签 + 当前秒数/关 小字）。
   */
  @Builder
  SkipEdgeBtn(type: 'intro' | 'outro') {
    Column() {
      AppIcon({
        name: type === 'intro' ? 'skip-back-outline' : 'skip-forward-outline',
        iconSize: 30,
        color: (type === 'intro' ? this.view.skipIntroDuration : this.view.skipOutroDuration) > 0
          ? this.theme.colors.primary : this.theme.colors.text,
      })
      Text(type === 'intro' ? t('playerMore.intro') : t('playerMore.outro'))
        .fontSize(12)
        .fontColor(this.theme.colors.textSecondary)
        .margin({ top: 8 })
      Text((type === 'intro' ? this.view.skipIntroDuration : this.view.skipOutroDuration) > 0
        ? `${type === 'intro' ? this.view.skipIntroDuration : this.view.skipOutroDuration}s`
        : t('playerMore.turnOff'))
        .fontSize(10)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.theme.colors.primary)
        .margin({ top: 2 })
    }
    .alignItems(HorizontalAlign.Center)
    .onClick((): void => this.openSkipSheet(type))
  }

  private getMoreOptions(): MoreOption[] {
    const cur = this.current();
    // 对齐 mobile PlayerMoreModal.tsx standardOptions 的顺序/图标/disabled：
    // 艺人 → 专辑 → 曲目详情 → 定时关闭 → 加入歌单 → 下载 → 歌词大小 → 控制位置
    const hasArtist = !!cur && !!cur.artist;
    const hasAlbum = !!cur && !!cur.album;
    const dlLabel: string = this.isDownloading
      ? t('playerMore.downloading', [['name', cur?.title ?? '']])
      : this.isDownloaded
        ? t('playerMore.downloaded')
        : t('playerMore.download');
    const opts: MoreOption[] = [
      new MoreOption('artist', t('playerMore.artistDetails'), 'person', !hasArtist),
      new MoreOption('album', t('playerMore.albumDetails'), 'list', !hasAlbum),
      new MoreOption('track', t('playerMore.trackDetails'), 'document', !cur),
      // 对齐 mobile PlayerMoreModal L310：激活时显示剩余 mm:ss（来自 playerStore 全局定时器）
      new MoreOption('sleepTimer', this.view.sleepTimerRemainingSec > 0
        ? t('playerMore.sleepTimerWithTime', [['time', this.formatSleepRemaining(this.view.sleepTimerRemainingSec)]])
        : t('playerMore.sleepTimer'), 'time-outline'),
      new MoreOption('addToPlaylist', t('playerMore.addToPlaylist'), 'plus', !cur),
      // 修复 1：更多选项-下载入口（历史 bug：菜单根本没渲染 download 项）
      new MoreOption('download', dlLabel,
        this.isDownloaded ? 'cloud-download' : 'cloud-download-outline',
        this.isDownloaded || this.isDownloading),
      new MoreOption('controlPosition', t('playerMore.controlPosition'), 'swap-vertical-outline'),
      new MoreOption('playerStyle', t('playerMore.playerStyle'), 'settings-outline'),
    ];
    return opts;
  }

  private onMoreOption(key: string): void {
    this.showMore = false;
    const cur = this.current();
    if (key === 'artist') {
      if (!cur || !cur.artist) { promptAction.showToast({ message: t('common.unknownArtist') }); return; }
      this.navigateToArtist(cur.artist);
    } else if (key === 'album') {
      if (!cur || !cur.album) { promptAction.showToast({ message: t('common.unknownAlbum') }); return; }
      this.navigateToAlbum(cur.album);
    } else if (key === 'track') {
      if (!cur) return;
      promptAction.showDialog({
        title: `${t('playerMore.trackDetails')} · ${cur.title}`,
        message: `ID: ${cur.id}\n${cur.artist ? t('common.artists') + ': ' + cur.artist + '\n' : ''}${cur.album ? t('playerMore.albumDetails') + ': ' + cur.album + '\n' : ''}${cur.duration ? t('player.sleepTimer') + ': ' + formatDuration((cur.duration) * 1000) : ''}`,
        buttons: [{ text: t('common.close'), color: this.theme.colors.primary }],
      });
    } else if (key === 'download') {
      // 修复 1：点击"下载" → 调 downloadService.downloadTrack
      if (!cur || this.isDownloaded || this.isDownloading) return;
      this.handleDownloadCurrent().catch((e: Error): void => {
        Logger.w('PlayerPage', `handleDownloadCurrent failed: ${String(e)}`);
      });
    } else if (key === 'sleepTimer') {
      setTimeout(() => { this.showSleepTimer = true; }, 150);
    } else if (key === 'addToPlaylist') {
      if (!cur) return;
      this.loadPlaylists();
      setTimeout(() => { this.showAddToPlaylist = true; }, 150);
    } else if (key === 'controlPosition') {
      setTimeout(() => { this.showControlPos = true; }, 150);
    } else if (key === 'playerStyle') {
      setTimeout(() => { this.showPlayerStyle = true; }, 150);
    }
  }

  private async navigateToArtist(name: string): Promise<void> {
    try {
      // 历史 bug：用 latest(50) + find 命中率极低（曲目艺人不在最近 50 则永远 toast unknown）。
      // 改用 search API，按名字精确匹配；limit=10 是兜底（搜索结果按相关度排，取首条最稳）。
      const results = await artistApi.search(name, 10);
      // 优先取完全同名；否则取第一条非空
      const found: ArtistDto | undefined =
        results.find((a: ArtistDto): boolean => a.name === name) ?? results[0];
      if (found && found.id) {
        // ArtistDetailPage 已迁入 NavDestination；PlayerPage 是独立 Page 没法直接持有 pathStack，
        // 用 pendingNavDest + router.back() 桥接：RootShellPage.onPageShow 会读取并 pushPath
        AppStorage.setOrCreate('pendingNavDest', { name: 'ArtistDetail', id: String(found.id) });
        router.back();
      } else {
        promptAction.showToast({ message: t('common.unknownArtist') });
      }
    } catch (e) {
      Logger.w('PlayerPage', `navigateToArtist failed: ${String(e)}`);
      promptAction.showToast({ message: t('common.operationFailed') });
    }
  }

  private async navigateToAlbum(name: string): Promise<void> {
    try {
      // 同 navigateToArtist：改用 albumApi.search 而非 latest(50) + find
      const results = await albumApi.search(name, 10);
      const found: AlbumDto | undefined =
        results.find((a: AlbumDto): boolean => a.name === name) ?? results[0];
      if (found && found.id) {
        // 同 navigateToArtist：pendingNavDest + router.back() 桥接
        AppStorage.setOrCreate('pendingNavDest', { name: 'AlbumDetail', id: String(found.id) });
        router.back();
      } else {
        promptAction.showToast({ message: t('common.unknownAlbum') });
      }
    } catch (e) {
      Logger.w('PlayerPage', `navigateToAlbum failed: ${String(e)}`);
      promptAction.showToast({ message: t('common.operationFailed') });
    }
  }

  /** 定时关闭剩余秒数 → mm:ss 展示（对齐 mobile remainingTime 格式） */
  private formatSleepRemaining(sec: number): string {
    const m: number = Math.floor(sec / 60);
    const s: number = sec % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  /**
   * 定时关闭改由 playerStore 全局管理（对齐 mobile PlayerContext.sleepTimer），
   * 页面关闭后继续计时，到点自动 pause。这里只负责下发指令 + toast。
   */
  private setSleepTimer(minutes: number): void {
    const sleepTimerMeta: Record<string, Object> = {};
    sleepTimerMeta['minutes'] = minutes;
    trackEvent(TE.PLAYER_SLEEP_TIMER_SET, sleepTimerMeta).catch((): void => undefined);
    if (minutes <= 0) {
      playerStore.setSleepTimer(0);
      promptAction.showToast({ message: t('player.cancelTimer') });
      return;
    }
    playerStore.setSleepTimer(minutes);
    promptAction.showToast({ message: t('player.sleepTimerSet', [['time', minutes]]) });
  }

  // ─── 有声书控制组（对齐 mobile PlayerMoreModal audiobookControls） ───

  /** 倍速循环：0.5 → 1 → 1.25 → 1.5 → 2（对齐 mobile handleTogglePlaybackRate） */
  private togglePlaybackRate(): void {
    const rates: number[] = [0.5, 1, 1.25, 1.5, 2];
    const cur: number = rates.indexOf(this.speed);
    const next: number = rates[(cur + 1) % rates.length];
    playerStore.setSpeed(next).catch((e: Error): void => {
      Logger.w('PlayerPage', `setSpeed failed: ${String(e)}`);
    });
  }

  /** 后退 15s（对齐 mobile handleSkipBackward：seekTo(max(0, position-15))） */
  private skipBackward15(): void {
    const seekMeta: Record<string, Object> = {};
    seekMeta['direction'] = 'backward';
    trackEvent(TE.PLAYER_SEEK, seekMeta).catch((): void => undefined);
    const targetMs: number = Math.max(0, this.view.currentMs - 15000);
    playerStore.seek(targetMs).catch(() => undefined);
  }

  /** 前进 15s（对齐 mobile handleSkipForward：seekTo(position+15)，不超出总时长） */
  private skipForward15(): void {
    const seekMeta: Record<string, Object> = {};
    seekMeta['direction'] = 'forward';
    trackEvent(TE.PLAYER_SEEK, seekMeta).catch((): void => undefined);
    let targetMs: number = this.view.currentMs + 15000;
    if (this.view.durationMs > 0) targetMs = Math.min(targetMs, this.view.durationMs);
    playerStore.seek(targetMs).catch(() => undefined);
  }

  /** 打开跳过片头/片尾设置：读取当前全局值到临时态（对齐 mobile openPendingModal skip 分支） */
  private openSkipSheet(type: 'intro' | 'outro'): void {
    this.skipSheetType = type;
    const curVal: number = type === 'intro' ? this.view.skipIntroDuration : this.view.skipOutroDuration;
    this.tempSkipTime = curVal === 0 ? 30 : curVal;
    this.showSkipSheet = true;
  }

  /** 确认：临时态写入 playerStore 全局（对齐 mobile confirmSkip） */
  private confirmSkip(): void {
    if (this.skipSheetType === 'intro') playerStore.setSkipIntroDuration(this.tempSkipTime);
    else playerStore.setSkipOutroDuration(this.tempSkipTime);
    this.showSkipSheet = false;
  }

  /** 关闭/清零（对齐 mobile clearSkip） */
  private clearSkip(): void {
    if (this.skipSheetType === 'intro') playerStore.setSkipIntroDuration(0);
    else playerStore.setSkipOutroDuration(0);
    this.showSkipSheet = false;
  }

  /** 秒 → m:ss 大字号显示（对齐 mobile formatTime） */
  private formatSkipClock(sec: number): string {
    const m: number = Math.floor(sec / 60);
    const s: number = sec % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  private async loadPlaylists(): Promise<void> {
    try {
      this.playlists = await playlistApi.list('MUSIC');
    } catch (e) {
      Logger.w('PlayerPage', `loadPlaylists failed: ${String(e)}`);
    }
  }

  private async addToPlaylist(playlistId: string): Promise<void> {
    const cur = this.current();
    if (!cur) return;
    this.showAddToPlaylist = false;
    try {
      await playlistApi.addTrack(playlistId, cur.id);
      promptAction.showToast({ message: t('player.addedToPlaylist') });
    } catch (e) {
      promptAction.showToast({ message: t('player.addToPlaylistFailed') });
    }
  }

  @Builder sleepTimerSheet() {
    Column() {
      Text(t('playerMore.sleepTimer'))
        .fontSize(16).fontWeight(FontWeight.Bold)
        .fontColor(this.theme.colors.text)
        .margin({ top: 8, bottom: 16 });
      if (this.view.sleepTimerRemainingSec > 0) {
        Row() {
          Text(`${t('player.cancelTimer')} (${this.formatSleepRemaining(this.view.sleepTimerRemainingSec)})`)
            .fontSize(15).fontColor('#FF3B30')
        }
        .width('100%').padding({ top: 14, bottom: 14, left: 20, right: 20 })
        .onClick(() => { this.showSleepTimer = false; this.setSleepTimer(0); })
      }
      ForEach([15, 20, 30, 45, 60, 120], (min: number) => {
        Row() {
          Text(`${min} ${t('common.minutes')}`)
            .fontSize(15).fontColor(this.theme.colors.text)
        }
        .width('100%').padding({ top: 14, bottom: 14, left: 20, right: 20 })
        .onClick(() => { this.showSleepTimer = false; this.setSleepTimer(min); })
      }, (min: number) => `st-${min}`)
    }
    .width('100%').padding({ left: 4, right: 4 })
  }

  /**
   * 跳过片头/片尾设置半模态（对齐 mobile PlayerMoreModal skip modal）：
   * 大字号时间 + 加减按钮（±1/±10）+ 预设快捷键（30/60/90/120s）+ 关闭/确认。
   * 全局配置，对所有有声书生效。
   */
  @Builder skipSheet() {
    Column() {
      Text(this.skipSheetType === 'intro' ? t('playerMore.setAutoSkipIntro') : t('playerMore.setAutoSkipOutro'))
        .fontSize(16).fontWeight(FontWeight.Bold)
        .fontColor(this.theme.colors.text)
        .margin({ top: 8, bottom: 4 });
      Text(t('playerMore.appliesToAllAudiobooks'))
        .fontSize(12).fontColor(this.theme.colors.textSecondary)
        .margin({ bottom: 10 });

      // 大字号时间显示（对齐 mobile fontSize:48 primary tabular-nums）
      Text(this.formatSkipClock(this.tempSkipTime))
        .fontSize(48).fontWeight(FontWeight.Bold)
        .fontColor(this.theme.colors.primary)
        .margin({ top: 10, bottom: 10 });

      // 加减控制栏（对齐 mobile AdjustButton -10/-1 | +1/+10）
      Row({ space: 16 }) {
        this.SkipAdjustBtn(-10, '-10')
        this.SkipAdjustBtn(-1, '-1')
        Column()
          .width(1).height(20)
          .backgroundColor(this.theme.colors.border)
        this.SkipAdjustBtn(1, '+1')
        this.SkipAdjustBtn(10, '+10')
      }
      .margin({ top: 10, bottom: 8 });

      // 常用预设快捷键（对齐 mobile TimePresetChip 30/60/90/120）
      Row({ space: 10 }) {
        ForEach([30, 60, 90, 120], (sec: number) => {
          Text(`${sec}s`)
            .fontSize(12).fontWeight(FontWeight.Medium)
            .fontColor(this.tempSkipTime === sec ? '#FFFFFF' : this.theme.colors.text)
            .padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .borderRadius(16)
            .border({
              width: 1,
              color: this.tempSkipTime === sec ? this.theme.colors.primary : this.theme.colors.border,
            })
            .backgroundColor(this.tempSkipTime === sec ? this.theme.colors.primary : '#19969696')
            .onClick(() => { this.tempSkipTime = sec; })
        }, (sec: number) => `preset-${sec}`)
      }
      .margin({ top: 16, bottom: 16 });

      // 底部操作按钮（对齐 mobile：左 关（红底） flex:1 / 右 完成（primary） flex:2）
      Row({ space: 12 }) {
        Text(t('playerMore.turnOff'))
          .fontSize(15).fontWeight(FontWeight.Medium)
          .fontColor('#FF3B30')
          .textAlign(TextAlign.Center)
          .layoutWeight(1)
          .padding(14)
          .borderRadius(12)
          .backgroundColor('#19FF3B30')
          .onClick(() => this.clearSkip())
        Text(t('common.done'))
          .fontSize(15).fontWeight(FontWeight.Bold)
          .fontColor('#FFFFFF')
          .textAlign(TextAlign.Center)
          .layoutWeight(2)
          .padding(14)
          .borderRadius(12)
          .backgroundColor(this.theme.colors.primary)
          .onClick(() => this.confirmSkip())
      }
      .width('100%')
      .padding({ left: 20, right: 20, top: 10 });
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center)
    .padding({ left: 4, right: 4 });
  }

  /** 加减按钮：44 圆形灰底（对齐 mobile AdjustButton） */
  @Builder
  SkipAdjustBtn(delta: number, label: string) {
    Text(label)
      .fontSize(14).fontWeight(FontWeight.Medium)
      .fontColor(this.theme.colors.text)
      .textAlign(TextAlign.Center)
      .width(44).height(44)
      .borderRadius(22)
      .backgroundColor('#19969696')
      .onClick(() => {
        const next: number = this.tempSkipTime + delta;
        this.tempSkipTime = next < 0 ? 0 : next;
      })
  }

  @Builder addToPlaylistSheet() {
    Column() {
      Text(t('playerMore.addToPlaylist'))
        .fontSize(16).fontWeight(FontWeight.Bold)
        .fontColor(this.theme.colors.text)
        .margin({ top: 8, bottom: 16 });
      List() {
        ForEach(this.playlists, (pl: PlaylistDto) => {
          ListItem() {
            Row() {
              Text(pl.name).fontSize(15).fontColor(this.theme.colors.text).layoutWeight(1)
              Text('›').fontSize(18).fontColor(this.theme.colors.textSecondary)
            }
            .width('100%').padding({ top: 14, bottom: 14, left: 20, right: 20 })
            .onClick(() => this.addToPlaylist(pl.id))
          }
        }, (pl: PlaylistDto) => pl.id)
      }
      .layoutWeight(1).scrollBar(BarState.Off)
    }
    .width('100%').height('100%').padding({ left: 4, right: 4 })
  }

  @Builder controlPosSheet() {
    Column() {
      Text(t('playerMore.controlPosition'))
        .fontSize(16).fontWeight(FontWeight.Bold)
        .fontColor(this.theme.colors.text)
        .margin({ top: 8, bottom: 16 });
      Slider({ value: this.controlBottomOffset, min: 0, max: 120, step: 1 })
        .width('80%')
        .trackColor(this.theme.colors.border)
        .selectedColor(this.theme.colors.primary)
        .blockColor(this.theme.colors.primary)
        .onChange((v: number, mode: SliderChangeMode) => {
          // 实时更新（对齐 mobile onValueChange 实时反馈）；松手/点击时落盘
          this.controlBottomOffset = v;
          if (mode === SliderChangeMode.End || mode === SliderChangeMode.Click) {
            this.saveControlOffset(v);
          }
        });
      Text(`${this.controlBottomOffset}`)
        .fontSize(13).fontColor(this.theme.colors.textSecondary)
        .margin({ top: 8, bottom: 16 });
      Button(t('common.reset'))
        .backgroundColor(this.theme.colors.primary).fontColor('#FFFFFF').borderRadius(18)
        .onClick(() => { this.controlBottomOffset = 0; this.saveControlOffset(0); })
    }
    .width('100%').padding(20).alignItems(HorizontalAlign.Center)
  }

  @Builder miCastSheet() {
    Column() {
      Text(t('player.miSpeakerTitle'))
        .fontSize(16).fontWeight(FontWeight.Bold)
        .fontColor(this.theme.colors.text)
        .margin({ top: 8, bottom: 16 });

      // 我的在线设备（播放流转）
      if (this.onlineDevices.length > 0) {
        Text(t('player.onlineDevices'))
          .fontSize(12)
          .fontColor(this.theme.colors.textSecondary)
          .margin({ bottom: 6 })
          .alignSelf(ItemAlign.Start);
        List() {
          ForEach(this.onlineDevices, (d: OnlineDevice) => {
            ListItem() {
              Row({ space: 12 }) {
                Column() {
                  AppIcon({ name: this.platformIcon(d.platform ?? 'phone'), iconSize: 20, color: '#FFFFFFFF' });
                }
                .width(36).height(36).borderRadius(18)
                .backgroundColor('#FF34C759')
                .justifyContent(FlexAlign.Center);

                Column({ space: 2 }) {
                  Text(d.name && d.name.length > 0 ? d.name : t(`player.platform_${d.platform ?? 'web'}`))
                    .fontSize(15).fontWeight(FontWeight.Medium)
                    .fontColor(this.theme.colors.text)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                  Text(t(`player.platform_${d.platform ?? 'web'}`))
                    .fontSize(12).fontColor(this.theme.colors.textSecondary)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                .layoutWeight(1).alignItems(HorizontalAlign.Start);

                if (this.transferringId === (d.deviceId ?? '')) {
                  LoadingProgress().width(18).height(18).color(this.theme.colors.textSecondary);
                } else {
                  AppIcon({ name: 'cast', iconSize: 18, color: this.theme.colors.textSecondary });
                }
              }
              .width('100%')
              .padding({ top: 12, bottom: 12, left: 16, right: 16 })
              .opacity(this.transferringId !== '' ? 0.5 : 1)
              .onClick(() => {
                if (this.transferringId === '') this.handleTransferToDevice(d);
              });
            }
          }, (d: OnlineDevice) => String(d.deviceId ?? d.id));
        }
        .height(Math.min(this.onlineDevices.length * 64, 320))
        .scrollBar(BarState.Off);

        Text(t('player.miSpeakerSection'))
          .fontSize(12)
          .fontColor(this.theme.colors.textSecondary)
          .margin({ top: 8, bottom: 6 })
          .alignSelf(ItemAlign.Start);
      }

      if (this.miLoading) {
        Column({ space: 12 }) {
          LoadingProgress().width(32).height(32).color(this.theme.colors.primary);
          Text(t('common.loading'))
            .fontSize(14).fontColor(this.theme.colors.textSecondary);
        }
        .width('100%').layoutWeight(1).justifyContent(FlexAlign.Center);
      } else if (this.miLoggedIn) {
        if (this.miDevices.length === 0) {
          Column({ space: 12 }) {
            XiaoAiIcon({ iconSize: 40, color: this.theme.colors.textSecondary });
            Text(t('player.noMiDevices'))
              .fontSize(14).fontColor(this.theme.colors.textSecondary);
          }
          .width('100%').layoutWeight(1).justifyContent(FlexAlign.Center);
        } else {
          List() {
            ForEach(this.miDevices, (device: MiDevice) => {
              ListItem() {
                Row({ space: 12 }) {
                  Column() {
                    XiaoAiIcon({ iconSize: 20, color: '#FFFFFFFF' });
                  }
                  .width(36).height(36).borderRadius(18)
                  .backgroundColor(this.theme.colors.primary)
                  .justifyContent(FlexAlign.Center);

                  Column({ space: 2 }) {
                    Text(device.name)
                      .fontSize(15).fontWeight(FontWeight.Medium)
                      .fontColor(this.theme.colors.text)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                    if ((device.model ?? '').length > 0) {
                      Text(device.model ?? '')
                        .fontSize(12).fontColor(this.theme.colors.textSecondary)
                        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                    }
                  }
                  .layoutWeight(1).alignItems(HorizontalAlign.Start);

                  Text('›').fontSize(20).fontColor(this.theme.colors.textSecondary);
                }
                .width('100%')
                .padding({ top: 12, bottom: 12, left: 16, right: 16 })
                .opacity(this.miCasting ? 0.5 : 1)
                .onClick(() => {
                  if (!this.miCasting) this.handleCastToMi(device.device_id, device.name);
                });
              }
            }, (device: MiDevice) => device.device_id);
          }
          .layoutWeight(1).scrollBar(BarState.Off);
        }
      } else if (this.miQRCodeUrl !== '') {
        Column({ space: 8 }) {
          Text(t('player.miLoginRequired'))
            .fontSize(14).fontColor(this.theme.colors.textSecondary);
          Image(this.miQRCodeUrl)
            .width(180).height(180).borderRadius(8)
            .backgroundColor('#FFFFFFFF')
            .objectFit(ImageFit.Contain);
          Text(t('player.miScanQRCode'))
            .fontSize(12).fontColor(this.theme.colors.textSecondary);
        }
        .width('100%').layoutWeight(1).justifyContent(FlexAlign.Center);
      } else {
        Column({ space: 12 }) {
          XiaoAiIcon({ iconSize: 40, color: this.theme.colors.textSecondary });
          Text(t('player.miLoginRequired'))
            .fontSize(14).fontColor(this.theme.colors.textSecondary);
        }
        .width('100%').layoutWeight(1).justifyContent(FlexAlign.Center);
      }

      Row() {
        Text(t('common.close'))
          .fontSize(15).fontWeight(FontWeight.Medium)
          .fontColor(this.theme.colors.text);
      }
      .width('100%').padding({ top: 12, bottom: 12 })
      .margin({ top: 12 })
      .borderRadius(8)
      .backgroundColor(this.theme.colors.border)
      .justifyContent(FlexAlign.Center)
      .onClick(() => this.handleCloseMiCast());
    }
    .width('100%').height('100%')
    .padding({ left: 16, right: 16, bottom: 12 });
  }

  @Builder syncInviteSheet() {
    SyncInviteModal({
      visible: this.showSyncInvite,
      onClose: (): void => { this.showSyncInvite = false; },
    });
  }

  private saveControlOffset(v: number): void {
    kvStore.set('player_controls_bottom_offset', String(v)).catch(() => undefined);
  }

  // ─── 修复 1：当前曲目下载相关 ───

  /**
   * 刷新当前曲目的"是否已下载"状态。
   * 异步探测 FileCache.hasAudio(trackId, ext)，多种 ext 任意命中即 true。
   */
  /**
   * 刷新当前曲目的 MV 可用性（对齐 mobile player.tsx checkMvStatus）：
   * 有声书/无曲目时 hasMv=false；否则 mvApi.byTrack 命中即缓存 dto 供跳转。
   */
  private refreshMvStatus(): void {
    // 飞牛音乐没有 MV 能力，直接跳过探测请求
    if (!isMvSupported()) {
      this.hasMv = false;
      this.mvDto = null;
      return;
    }
    const cur = this.current();
    if (!cur || cur.contentType === 'AUDIOBOOK') {
      this.hasMv = false;
      this.mvDto = null;
      return;
    }
    const trackId: string = cur.id;
    mvApi.byTrack(trackId)
      .then((mv: MVDto | null): void => {
        // 防止慢响应覆盖新曲目状态
        const now = this.current();
        if (!now || now.id !== trackId) return;
        this.hasMv = mv !== null;
        this.mvDto = mv;
      })
      .catch((): void => {
        const now = this.current();
        if (!now || now.id !== trackId) return;
        this.hasMv = false;
        this.mvDto = null;
      });
  }

  /** 跳转 MV 详情（对齐 mobile player.tsx 信息行 videocam 按钮：setPlaylist 后 push MVDetailPage）。 */
  private handleOpenMv(): void {
    if (!isMvSupported()) return;
    const mv: MVDto | null = this.mvDto;
    if (!mv) return;
    const list: MVDto[] = [mv];
    mvPlaylistStore.setPlaylist(list, 0);
    router.pushUrl({ url: 'pages/MVDetailPage', params: { id: mv.id } });
  }

  /**
   * 拉当前曲目的音质档位（对齐 mobile syncTrackQuality effect）：
   * 选中值 = 设置页按当前内外网推导的偏好档，曲目无此档时回落 defaultQuality
   * —— 与起播时 trackResolver 选 URL 的口径一致，徽标显示的就是实际在播的档位。
   */
  private refreshQualityProfile(): void {
    const cur = this.current();
    if (!cur || cur.contentType === 'AUDIOBOOK') {
      this.qualityOptions = [];
      this.qualityOptionCount = 0;
      this.qualityLabel = '';
      return;
    }
    const trackId: string = cur.id;
    trackApi.playbackQualities(trackId)
      .then((profile: PlaybackQualityProfile) => {
        return getCurrentQuality().then((preferred: Quality): void => {
          // 防止慢响应覆盖新曲目状态（对齐 refreshMvStatus 的竞态处理）
          const now = this.current();
          if (!now || now.id !== trackId) return;
          const options: PlaybackQualityOption[] = profile.options ?? [];
          this.qualityOptions = options;
          this.qualityOptionCount = options.length;
          let selected: string = profile.defaultQuality;
          if (options.some((o: PlaybackQualityOption): boolean => o.quality === preferred)) {
            selected = preferred;
          }
          this.currentQuality = selected;
          const opt = options.find((o: PlaybackQualityOption): boolean => o.quality === selected);
          this.qualityLabel = opt ? opt.label : '无损';
        });
      })
      .catch((e: Error): void => {
        Logger.w('PlayerPage', `refreshQualityProfile failed: ${String(e)}`);
        const now = this.current();
        if (!now || now.id !== trackId) return;
        // 失败兜底：展示静态「无损」，禁用切档（对齐 mobile getFallbackAudioQualityProfile）
        this.qualityOptions = [];
        this.qualityOptionCount = 0;
        this.qualityLabel = '无损';
      });
  }

  /**
   * 点击品质胶囊循环切档（对齐 mobile cycleAudioQuality）：
   * 立即用新档位的 /track/stream URL 重载当前曲目并恢复进度。
   */
  private handleCycleQuality(): void {
    const cur = this.current();
    if (!cur || this.qualityOptions.length <= 1) return;
    const idx: number = this.qualityOptions.findIndex(
      (o: PlaybackQualityOption): boolean => o.quality === this.currentQuality);
    const next: PlaybackQualityOption =
      this.qualityOptions[(idx + 1) % this.qualityOptions.length];
    this.currentQuality = next.quality;
    this.qualityLabel = next.label;
    const newUrl: string = trackApi.streamUrl(cur.id, next.quality);
    const resumeMs: number = this.view.currentMs;
    this.resetHideTimer();
    playerStore.reloadCurrentWithUrl(newUrl, resumeMs)
      .catch((e: Error): void => {
        Logger.w('PlayerPage', `reloadCurrentWithUrl failed: ${String(e)}`);
      });
  }

  private refreshDownloadStatus(): void {
    const cur = this.current();
    if (!cur) {
      this.isDownloaded = false;
      return;
    }
    isTrackDownloaded(cur.id)
      .then((yes: boolean): void => { this.isDownloaded = yes; })
      .catch((e: Error): void => {
        Logger.w('PlayerPage', `isTrackDownloaded(${cur.id}) failed: ${String(e)}`);
      });
  }

  /**
   * 下载当前曲目（对齐 mobile PlayerMoreModal.handleDownload）。
   * 入口：onMoreOption('download') 或 controls 区未来扩展的下载图标。
   * 修复：Track 没有 path 字段，用 trackApi.getById 拿 TrackDto（含 path）再传。
   */
  private async handleDownloadCurrent(): Promise<void> {
    const cur = this.current();
    if (!cur) return;
    if (this.isDownloaded || this.isDownloading) return;
    this.isDownloading = true;
    try {
      // 优先用当前 Track 上已有的 url/title/artist/album/coverUrl 兜底；
      // 再用 trackApi.getById 补 path（外部源 URL）或覆盖 title。
      let dto: TrackDto | null = null;
      try {
        dto = await trackApi.getById(cur.id);
      } catch (e) {
        Logger.w('PlayerPage', `getById(${cur.id}) failed: ${String(e)}`);
      }
      const trackDto: TrackDto = dto ?? {
        id: cur.id,
        name: cur.title,
        artist: cur.artist,
        album: cur.album,
        duration: cur.duration,
        cover: cur.coverUrl,
        path: cur.url,
        ext: cur.ext,
        lyrics: cur.lyrics,
        type: cur.contentType,
      };
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      await downloadTrack(ctx, trackDto);
      this.isDownloaded = true;
      promptAction.showToast({
        message: t('common.downloadSuccess', [['name', cur.title]]),
      });
    } catch (e) {
      Logger.w('PlayerPage', `download track failed: ${String(e)}`);
      promptAction.showToast({
        message: t('common.downloadFailed', [['name', cur.title]]),
      });
    } finally {
      this.isDownloading = false;
    }
  }

  private loadSingle(trackId: string): void {
    trackApi.getById(trackId)
      .then((dto) => resolveTrackToPlayer(dto))
      .then((track) => playerStore.playTrack(track))
      .catch(() => undefined);
  }

  pageTransition() {
    PageTransitionEnter({ duration: 300, curve: Curve.EaseOut })
      .slide(SlideEffect.Bottom)
    PageTransitionExit({ duration: 300, curve: Curve.EaseIn })
      .slide(SlideEffect.Bottom)
  }
}
