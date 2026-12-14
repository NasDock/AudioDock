/**
 * 播放页扩展封面样式（1:1 对齐 mobile src/components/CoverStyles.tsx）：
 * CD 镭射光盘 / 复古卡带 / 拍立得 / 沉浸光晕。
 *
 * - cd：整张封面铺满圆盘 + 银色同心反光环 + 中心孔，播放时整盘 8s/圈 旋转；
 * - cassette：主题色外壳 + 浅色标签（小封面 + SIDE A · 60 MIN + 歌名）+ 黑色带窗内
 *   8 辐条双转轴，播放时 3.2s/圈 旋转（转轴按中心点定位，旧版误把中心坐标当左上角导致歪斜）；
 * - polaroid：三张相纸堆叠（-9°/7°/-2°）+ 底部手写体歌名/歌手/日期（静态，不随播放动）；
 * - ambient：中心圆形封面呼吸 + 56 根环形频谱条 + 24 束放射光线，
 *   左右镜像对称取同一路频段；真实包络走差值映射、不叠公共拍点、不做人声解析，
 *   仅合成回退混入拍点（对齐 desktop，切歌换种子）。
 *
 * 动效：暂停停表/冻结时钟，恢复从同一帧续接（对齐 mobile useSpin / timeRef）。
 * 颜色：cassette / ambient 全部取封面主题色（accentHex，PlayerPage 本地取色传入，兜底 #B08080）。
 *
 * ArkTS 约束：禁对象 spread / as const；@Builder 内无 const/if（分支用函数值或独立 Builder）；
 * 颜色一律 8 位 #AARRGGBB；封面统一走 CoverImage（含飞牛鉴权/预热落盘）。
 */
import { CoverImage } from './CoverImage';
import { barEnergy, beatEnvelope, energyWithBeatFloor, rhythmSeed } from '../utils/AudioRhythm';
import { alphaHex, rgbToHex, shade, tint } from '../utils/dominantColor';
import type { Rgb } from '../utils/dominantColor';
import {
  loadRhythmForTrack,
  sampleEnvelopeRhythm,
} from '../services/rhythmEnvelope';
import type { EnvelopeRhythm } from '../services/rhythmEnvelope';
import {
  ensureVisualizerStarted,
  resetVisualizerForTrack,
  sampleRealtimeRhythm,
  pauseVisualizer,
} from '../services/audioVisualizer';

/** 取色未就绪时的中性兜底（与 mobile FALLBACK_ACCENT = {176,128,128} 一致） */
const FALLBACK_ACCENT_HEX: string = '#B08080';

const AMBIENT_BARS: number = 56;
/** 放射光线束数（与频谱条错开采样：barEnergy 的 index 取 i*2+1） */
const AMBIENT_RAYS: number = 24;
/** 每路频段数（左右镜像取同一频段，与 desktop 一致） */
const HALF_BARS: number = AMBIENT_BARS / 2;

/**
 * 环形元素的频段映射（左右镜像对称，与 desktop 一致）。
 * 镜像对（i, total-1-i）共享同一频段，左右两侧严格镜像对称；
 * 频段按「低频在底部、高频在顶部」排布。
 * harmony 只有服务端包络（单路），左右两半取同一路，等价于 desktop 单声道表现。
 */
function ringSlot(i: number, total: number, bandCount: number): number {
  const half: number = total / 2;
  const slot: number = i < half ? i : total - 1 - i;
  return Math.min(
    bandCount - 1,
    Math.round(((half - 1 - slot) / Math.max(1, half - 1)) * (bandCount - 1)),
  );
}

function hexToRgb(hex: string): Rgb {
  const out: Rgb = {
    r: parseInt(hex.substring(1, 3), 16),
    g: parseInt(hex.substring(3, 5), 16),
    b: parseInt(hex.substring(5, 7), 16),
  };
  return out;
}

// ─────────────────────────────────────────────────────────────────
// CD 镭射光盘：整张封面作圆盘 + 银色同心反光环 + 中心孔（播放时整盘旋转）
@Component
export struct CdCover {
  @Prop path: string | null = null;
  @Prop discSize: number = 290;
  @Prop fallbackText: string = '?';
  @Prop @Watch('onPlayingChange') isPlaying: boolean = false;

  @State private spinAngle: number = 0;
  private spinTimer: number = -1;

  aboutToAppear(): void {
    if (this.isPlaying) this.startSpin();
  }

  aboutToDisappear(): void {
    this.stopSpin();
  }

  onPlayingChange(): void {
    if (this.isPlaying) this.startSpin();
    else this.stopSpin();
  }

  private startSpin(): void {
    if (this.spinTimer !== -1) return;
    // 8s/360° → 每 50ms 走 2.25°（对齐 mobile useSpin(isPlaying, 8000)）
    this.spinTimer = setInterval((): void => {
      this.spinAngle = (this.spinAngle + 2.25) % 360;
    }, 50);
  }

  private stopSpin(): void {
    if (this.spinTimer !== -1) {
      clearInterval(this.spinTimer);
      this.spinTimer = -1;
    }
  }

  build() {
    Stack() {
      // 旋转层：封面圆盘 + 银色同心环 + 中心孔（mobile 中心孔也在旋转层内）
      Stack() {
        // 封面铺满整个圆盘
        CoverImage({
          path: this.path,
          imgWidth: this.discSize,
          imgHeight: this.discSize,
          radius: this.discSize / 2,
          fallbackText: this.fallbackText,
        })
        // 银色 CD 反光环（mobile 的 sheen 渐变描边 → 径向渐变近似）
        Circle()
          .width(this.discSize * 0.415)
          .height(this.discSize * 0.415)
          .radialGradient({
            center: [this.discSize * 0.2075, this.discSize * 0.2075],
            radius: this.discSize * 0.2075,
            colors: [['#33FFFFFF', 0.0], ['#59C9D2DC', 0.35], ['#B3FFFFFF', 0.6], ['#4D9AA5B1', 1.0]],
          })
        Circle()
          .width(this.discSize * 0.36)
          .height(this.discSize * 0.36)
          .fillOpacity(0)
          .stroke('#47FFFFFF')
          .strokeWidth(1)
        Circle()
          .width(this.discSize * 0.23)
          .height(this.discSize * 0.23)
          .fill('#1FFFFFFF')
          .stroke('#80FFFFFF')
          .strokeWidth(this.discSize * 0.01)
        Circle()
          .width(this.discSize * 0.13)
          .height(this.discSize * 0.13)
          .fillOpacity(0)
          .stroke('#4DFFFFFF')
          .strokeWidth(this.discSize * 0.007)
        // 中心孔
        Circle()
          .width(this.discSize * 0.056)
          .height(this.discSize * 0.056)
          .fill('#FF1B1B1B')
          .stroke('#CCFFFFFF')
          .strokeWidth(this.discSize * 0.007)
      }
      .width(this.discSize)
      .height(this.discSize)
      .rotate({ angle: this.spinAngle })
      .clip(true)
      .borderRadius(this.discSize / 2)
    }
    .width(this.discSize)
    .height(this.discSize)
  }
}

// ─────────────────────────────────────────────────────────────────
// 复古卡带：外壳/标签/转轴颜色均取封面主题色（播放时转轴旋转）
@Component
export struct CassetteCover {
  @Prop path: string | null = null;
  @Prop discSize: number = 290;
  @Prop fallbackText: string = '?';
  @Prop @Watch('onPlayingChange') isPlaying: boolean = false;
  /** 标签上的歌名 */
  @Prop title: string = '';
  /** 封面主题色 '#RRGGBB'（PlayerPage 本地取色，未就绪用兜底） */
  @Prop accentHex: string = FALLBACK_ACCENT_HEX;

  @State private reelAngle: number = 0;
  private spinTimer: number = -1;

  aboutToAppear(): void {
    if (this.isPlaying) this.startSpin();
  }

  aboutToDisappear(): void {
    this.stopSpin();
  }

  onPlayingChange(): void {
    if (this.isPlaying) this.startSpin();
    else this.stopSpin();
  }

  private startSpin(): void {
    if (this.spinTimer !== -1) return;
    // 3.2s/360° → 每 50ms 走 5.625°（对齐 mobile useSpin(isPlaying, 3200)）
    this.spinTimer = setInterval((): void => {
      this.reelAngle = (this.reelAngle + 5.625) % 360;
    }, 50);
  }

  private stopSpin(): void {
    if (this.spinTimer !== -1) {
      clearInterval(this.spinTimer);
      this.spinTimer = -1;
    }
  }

  private accent(): Rgb {
    return hexToRgb(this.accentHex);
  }

  private w(): number {
    return this.discSize;
  }

  private h(): number {
    return this.discSize * 0.65;
  }

  private reelR(): number {
    return this.discSize * 0.115;
  }

  private reelY(): number {
    return this.h() * 0.71;
  }

  // 外壳 = 主题色压暗，标签 = 主题色提亮到近白，转轴 = 主题色提亮，辐条 = 主题色压暗
  private shellLight(): string {
    return rgbToHex(shade(this.accent(), 0.52));
  }

  private shellMid(): string {
    return rgbToHex(shade(this.accent(), 0.36));
  }

  private shellDark(): string {
    return rgbToHex(shade(this.accent(), 0.21));
  }

  private labelBg(): string {
    return rgbToHex(tint(this.accent(), 0.86));
  }

  private labelSub(): string {
    return rgbToHex(shade(this.accent(), 0.62));
  }

  private labelText(): string {
    return rgbToHex(shade(this.accent(), 0.3));
  }

  private reelLight(): string {
    return rgbToHex(tint(this.accent(), 0.62));
  }

  private reelMid(): string {
    return rgbToHex(tint(this.accent(), 0.34));
  }

  private reelEdge(): string {
    return rgbToHex(shade(this.accent(), 0.55));
  }

  private spokeColor(): string {
    return rgbToHex(shade(this.accent(), 0.26));
  }

  private hubColor(): string {
    return rgbToHex(shade(this.accent(), 0.12));
  }

  private spokeIndexes(): number[] {
    return [0, 1, 2, 3, 4, 5, 6, 7];
  }

  private screwIndexes(): number[] {
    return [0, 1, 2, 3];
  }

  private screwX(index: number): number {
    const xs: number[] = [this.w() * 0.045, this.w() * 0.955, this.w() * 0.045, this.w() * 0.955];
    return xs[index];
  }

  private screwY(index: number): number {
    const ys: number[] = [this.h() * 0.1, this.h() * 0.1, this.h() * 0.9, this.h() * 0.9];
    return ys[index];
  }

  build() {
    Stack() {
      // 磁带外壳（主题色压暗渐变）
      Column()
        .width(this.w())
        .height(this.h())
        .borderRadius(this.discSize * 0.045)
        .linearGradient({
          angle: 165,
          colors: [[this.shellLight(), 0.0], [this.shellMid(), 0.45], [this.shellDark(), 1.0]],
        })
        .border({ width: 1, color: this.shellLight() })
        .shadow({ radius: 28, color: '#66000000', offsetX: 0, offsetY: 12 })

      // 黑色带窗
      Column()
        .width(this.w() * 0.76)
        .height(this.h() * 0.44)
        .borderRadius(this.discSize * 0.03)
        .backgroundColor('#FF14110E')
        .border({ width: 1, color: '#99000000' })
        .position({ x: this.w() * 0.12, y: this.h() * 0.47 })

      // 标签：左侧小封面 + SIDE A · 60 MIN + 歌名
      Row() {
        CoverImage({
          path: this.path,
          imgWidth: this.h() * 0.27,
          imgHeight: this.h() * 0.27,
          radius: this.discSize * 0.006,
          fallbackText: this.fallbackText,
        })
        Column() {
          Text('SIDE A · 60 MIN')
            .fontSize(this.discSize * 0.031)
            .fontColor(this.labelSub())
            .letterSpacing(1.2)
          Text(this.title)
            .fontSize(this.discSize * 0.045)
            .fontColor(this.labelText())
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .margin({ top: this.discSize * 0.012 })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        .margin({ left: this.discSize * 0.028 })
      }
      .width(this.w() * 0.86)
      .height(this.h() * 0.35)
      .backgroundColor(this.labelBg())
      .borderRadius(this.discSize * 0.012)
      .padding({ left: this.discSize * 0.022, right: this.discSize * 0.022 })
      .position({ x: this.w() * 0.07, y: this.h() * 0.07 })

      // 两个旋转卷轴（中心点定位：x = 中心 - 半径）
      this.reelView(this.w() * 0.31)
      this.reelView(this.w() * 0.69)

      // 四角螺丝
      ForEach(this.screwIndexes(), (i: number) => {
        Circle()
          .width(this.discSize * 0.028)
          .height(this.discSize * 0.028)
          .fill(this.hubColor())
          .stroke(this.shellLight())
          .strokeWidth(1)
          .position({
            x: this.screwX(i) - this.discSize * 0.014,
            y: this.screwY(i) - this.discSize * 0.014,
          })
      }, (i: number) => i.toString())
    }
    .width(this.w())
    .height(this.h())
  }

  @Builder
  reelView(cx: number) {
    Stack() {
      // 转轴盘：主题色径向渐变
      Circle()
        .width(this.reelR() * 2)
        .height(this.reelR() * 2)
        .radialGradient({
          center: [this.reelR(), this.reelR()],
          radius: this.reelR(),
          colors: [[this.reelLight(), 0.0], [this.reelMid(), 0.75], [this.reelEdge(), 1.0]],
        })
        .stroke(this.reelEdge())
        .strokeWidth(1.5)
      // 8 根辐条：绕转轴中心旋转（centerX/centerY 相对辐条自身左上角）
      ForEach(this.spokeIndexes(), (i: number) => {
        Column()
          .width(this.discSize * 0.018)
          .height(this.reelR() * 0.6)
          .backgroundColor(this.spokeColor())
          .borderRadius(this.discSize * 0.004)
          .position({ x: this.reelR() - this.discSize * 0.009, y: this.reelR() * 0.18 })
          .rotate({ angle: i * 45, centerX: this.discSize * 0.009, centerY: this.reelR() * 0.82 })
      }, (i: number) => i.toString())
      // 中心轴毂
      Circle()
        .width(this.reelR() * 0.4)
        .height(this.reelR() * 0.4)
        .fill(this.hubColor())
        .stroke(this.reelLight())
        .strokeWidth(1.5)
    }
    .width(this.reelR() * 2)
    .height(this.reelR() * 2)
    // 圆盘渐变走通用属性会铺满矩形边界，不裁剪就会在转轴外露出一圈正方形框；
    // 半径取 reelR（= 宽高一半）即裁成圆形，与 CD 样式的 clip + borderRadius 同理。
    .clip(true)
    .borderRadius(this.reelR())
    .position({ x: cx - this.reelR(), y: this.reelY() - this.reelR() })
    .rotate({ angle: this.reelAngle })
  }
}

// ─────────────────────────────────────────────────────────────────
// 拍立得：多张相纸堆叠 + 底部歌名 / 歌手 / 日期（静态，不随播放动）
@Component
export struct PolaroidCover {
  @Prop path: string | null = null;
  @Prop discSize: number = 290;
  @Prop fallbackText: string = '?';
  @Prop title: string = '';
  @Prop artist: string = '';

  @State private dateLabel: string = '';

  aboutToAppear(): void {
    const months: string[] = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    const d: Date = new Date();
    const day: number = d.getDate();
    this.dateLabel = months[d.getMonth()] + ' ' + (day < 10 ? '0' + day.toString() : day.toString());
  }

  private k(): number {
    return this.discSize / 320;
  }

  private photo(): number {
    return this.discSize * 0.8;
  }

  private pad(): number {
    return this.discSize * 0.045;
  }

  private foot(): number {
    return this.discSize * 0.16;
  }

  private caption(): string {
    return this.artist.length > 0 ? this.title + ' · ' + this.artist : this.title;
  }

  build() {
    Stack() {
      // 背板圆形衬底
      Circle()
        .width(this.discSize * 0.86)
        .height(this.discSize * 0.86)
        .fill('#FFE3C9B5')
        .opacity(0.1)
      this.paperBack(-9, 0.75)
      this.paperBack(7, 0.85)
      this.paperFront()
    }
    .width(this.discSize)
    .height(this.discSize)
  }

  /** 后排相纸：无文字、米色、半透明 */
  @Builder
  paperBack(angle: number, op: number) {
    Column() {
      CoverImage({
        path: this.path,
        imgWidth: this.photo(),
        imgHeight: this.photo(),
        radius: this.discSize * 0.004,
        fallbackText: this.fallbackText,
      })
    }
    .padding({ left: this.pad(), right: this.pad(), top: this.pad(), bottom: this.foot() })
    .backgroundColor('#FFE9E6DD')
    .borderRadius(this.discSize * 0.008)
    .rotate({ angle: angle })
    .opacity(op)
    .shadow({ radius: 16 * this.k(), color: '#40000000', offsetX: 0, offsetY: 10 * this.k() })
  }

  /** 最前相纸：白底 + 底部手写体歌名/歌手 + 日期 */
  @Builder
  paperFront() {
    Column() {
      CoverImage({
        path: this.path,
        imgWidth: this.photo(),
        imgHeight: this.photo(),
        radius: this.discSize * 0.004,
        fallbackText: this.fallbackText,
      })
      Row() {
        Text(this.caption())
          .fontSize(this.discSize * 0.04)
          .fontColor('#FF4A453E')
          .fontStyle(FontStyle.Italic)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        Text(this.dateLabel)
          .fontSize(this.discSize * 0.03)
          .fontColor('#FF9A9388')
          .margin({ left: this.discSize * 0.02 })
      }
      .width('100%')
      .height(this.foot())
      .alignItems(VerticalAlign.Center)
    }
    .padding({ left: this.pad(), right: this.pad(), top: this.pad() })
    .backgroundColor('#FFF8F7F3')
    .borderRadius(this.discSize * 0.008)
    .rotate({ angle: -2 })
    .shadow({ radius: 16 * this.k(), color: '#73000000', offsetX: 0, offsetY: 10 * this.k() })
  }
}

// ─────────────────────────────────────────────────────────────────
// 沉浸光晕（1:1 对齐 mobile AmbientCover）：中心圆形封面呼吸 +
// 56 根环形音频频谱条随节奏跳动。颜色全部取自封面主题色。
// 暂停：冻结本地时钟（t），所有动效停在当前帧；恢复从当前帧续接。
@Component
export struct AmbientCover {
  @Prop path: string | null = null;
  @Prop discSize: number = 290;
  @Prop fallbackText: string = '?';
  @Prop @Watch('onPlayingChange') isPlaying: boolean = false;
  /** 曲目标识（封面 URL / 歌名），切歌换种子 → 波纹节奏随之变化 */
  @Prop rhythmSeedText: string = '';
  /** 封面主题色 '#RRGGBB'（PlayerPage 本地取色，未就绪用兜底） */
  @Prop accentHex: string = FALLBACK_ACCENT_HEX;
  /** 当前曲 id（仅主封面传）：拉取服务端节奏包络，拉到前走本地合成节奏 */
  @Prop @Watch('onTrackIdChange') trackId: string = '';
  /** 播放位置毫秒（~1Hz 更新）：包络模式按位置采样，组件时钟插值补偿 */
  @Prop @Watch('onPositionChange') positionMs: number = 0;

  /** 播放时钟（秒）：仅播放时推进，暂停冻结（对齐 mobile timeRef） */
  @State private t: number = 0;
  private clockTimer: number = -1;
  private seed: number = 7;
  private barIdx: number[] = [];
  private rayIdx: number[] = [];
  /** 播放位置锚点：positionMs 更新时对齐组件时钟，渲染期内插值出估计位置 */
  private posAnchorMs: number = 0;
  private posAnchorT: number = 0;
  /** 每帧（按 t 变化）只采样一次节奏：56 条 + 24 束 + 呼吸共用 */
  private envCacheT: number = -1;
  private envCache: EnvelopeRhythm | null = null;

  onTrackIdChange(): void {
    if (this.trackId.length > 0) loadRhythmForTrack(this.trackId);
    // 切歌重置实时频谱的平滑/全零判定（与 mobile resetVisualizerForTrack 对齐）
    resetVisualizerForTrack();
    this.envCacheT = -1;
    this.envCache = null;
  }

  onPositionChange(): void {
    this.posAnchorMs = this.positionMs;
    this.posAnchorT = this.t;
  }

  aboutToAppear(): void {
    this.seed = rhythmSeed(this.rhythmSeedText.length > 0 ? this.rhythmSeedText : this.fallbackText);
    this.posAnchorMs = this.positionMs;
    this.posAnchorT = this.t;
    if (this.trackId.length > 0) loadRhythmForTrack(this.trackId);
    for (let i = 0; i < AMBIENT_BARS; i++) {
      this.barIdx.push(i);
    }
    for (let i = 0; i < AMBIENT_RAYS; i++) {
      this.rayIdx.push(i);
    }
    if (this.isPlaying) {
      ensureVisualizerStarted();
      this.startClock();
    }
  }

  /**
   * 本帧节奏采样（按 t 变化 memo 一次）：返回 null 表示无任何真实数据，走合成节奏。
   * 优先级（对齐 mobile AmbientCover）：本地实时频谱（内录系统混音）→ 服务端包络 → 合成。
   */
  private rhythmSample(): EnvelopeRhythm | null {
    if (this.envCacheT === this.t) return this.envCache;
    this.envCacheT = this.t;
    // 1) 本地实时频谱：真机内录正在播放的音频，一定能拿到真实节拍
    const rt = sampleRealtimeRhythm(HALF_BARS);
    if (rt !== null) {
      // 显式构造，避免两个同构接口间的结构化赋值（arkts-no-structural-typing）
      const e: EnvelopeRhythm = { bars: rt.bars, beat: rt.beat };
      this.envCache = e;
      return this.envCache;
    }
    // 2) 服务端包络兜底：估计位置 = 位置锚点 + 组件时钟增量（t 暂停时冻结）
    const estSec = (this.posAnchorMs + (this.t - this.posAnchorT) * 1000) / 1000;
    this.envCache = sampleEnvelopeRhythm(HALF_BARS, estSec);
    return this.envCache;
  }

  aboutToDisappear(): void {
    this.stopClock();
    // 只暂停分析，不释放内录采集器：避免每次重进光晕都重新弹系统授权框
    pauseVisualizer();
  }

  onPlayingChange(): void {
    if (this.isPlaying) {
      // 播放时懒启动内录（已授权常驻时只恢复接收 PCM，不会再次授权）
      ensureVisualizerStarted();
      this.startClock();
    } else {
      this.stopClock();
      pauseVisualizer();
    }
  }

  private startClock(): void {
    if (this.clockTimer !== -1) return;
    this.clockTimer = setInterval((): void => {
      this.t += 0.05;
    }, 50);
  }

  private stopClock(): void {
    if (this.clockTimer !== -1) {
      clearInterval(this.clockTimer);
      this.clockTimer = -1;
    }
  }

  private accent(): Rgb {
    return hexToRgb(this.accentHex);
  }

  /** 暗斑 / 封面高光暗面 */
  private deep(): Rgb {
    return shade(this.accent(), 0.55);
  }

  /** 亮频谱条 */
  private soft(): string {
    return rgbToHex(tint(this.accent(), 0.35));
  }

  private c(): number {
    return this.discSize / 2;
  }

  private orbD(): number {
    return this.discSize * 0.5;
  }

  private ringRadius(): number {
    return this.discSize * 0.433;
  }

  private barW(): number {
    return Math.max(1.5, this.discSize * 0.007);
  }

  private barH(): number {
    return this.discSize * 0.12;
  }

  // ─── 56 根环形频谱条（半步错位让竖直中轴不落元素，左右严格镜像）
  private barRad(i: number): number {
    return ((i + 0.5) * 2 * Math.PI) / AMBIENT_BARS;
  }  private barX(i: number): number {
    return this.c() + this.ringRadius() * Math.sin(this.barRad(i)) - this.barW() / 2;
  }

  private barY(i: number): number {
    return this.c() - this.ringRadius() * Math.cos(this.barRad(i)) - this.barH() / 2;
  }

  /** 当前全局拍点：真实数据优先（实时频谱>包络），无数据回退合成（rhythmSample 已按 t memo） */
  private beatNow(): number {
    const env = this.rhythmSample();
    if (env !== null) return env.beat;
    return beatEnvelope(this.t, this.seed, 0);
  }

  private barE(i: number): number {
    // 服务端包络走差值映射，每条频段随自身起伏跳动，不叠公共拍点；
    // 仅合成回退混入拍点底噪。左右镜像：i 与 total-1-i 取同一频段。
    const env = this.rhythmSample();
    const band: number = ringSlot(i, AMBIENT_BARS, HALF_BARS);
    if (env !== null) return env.bars[band];
    return energyWithBeatFloor(barEnergy(this.t, this.seed, band, HALF_BARS), this.beatNow(), 0.35);
  }

  private barScale(i: number): number {
    return 0.14 + this.barE(i) * 0.86;
  }

  private barOpacity(i: number): number {
    return 0.32 + this.barE(i) * 0.66;
  }

  private barColor(i: number): string {
    return i % 3 === 0 ? this.soft() : rgbToHex(this.accent());
  }

  // ─── 24 束放射光线（束心半径 0.37：封面缘 0.25 与频谱环 0.433 之间，比频谱条更细更长）
  private rayRadius(): number {
    return this.discSize * 0.37;
  }

  private rayW(): number {
    return Math.max(2, this.discSize * 0.008);
  }

  private rayH(): number {
    return this.discSize * 0.18;
  }

  private rayRad(i: number): number {
    return ((i + 0.5) * 2 * Math.PI) / AMBIENT_RAYS;
  }

  private rayX(i: number): number {
    return this.c() + this.rayRadius() * Math.sin(this.rayRad(i)) - this.rayW() / 2;
  }

  private rayY(i: number): number {
    return this.c() - this.rayRadius() * Math.cos(this.rayRad(i)) - this.rayH() / 2;
  }

  private rayE(i: number): number {
    // 放射线从 HALF_BARS 段里抽样，与频谱条同频段体系。
    const env = this.rhythmSample();
    const band: number = ringSlot(i, AMBIENT_RAYS, HALF_BARS);
    if (env !== null) return env.bars[band];
    return energyWithBeatFloor(barEnergy(this.t, this.seed, band, HALF_BARS), this.beatNow(), 0.35);
  }

  private rayScale(i: number): number {
    return 0.3 + this.rayE(i) * 0.7;
  }

  private rayOpacity(i: number): number {
    return 0.18 + this.rayE(i) * 0.6;
  }

  private rayColor(i: number): Rgb {
    return i % 3 === 0 ? tint(this.accent(), 0.35) : this.accent();
  }

  // ─── 中心封面呼吸：只取低频段能量（无声道分离、不解析人声、不混拍点）
  private coverScale(): number {
    const env = this.rhythmSample();
    if (env !== null) return 1 + env.bars[0] * 0.05;
    return 1 + beatEnvelope(this.t, this.seed, 0.15) * 0.05;
  }

  build() {
    Stack() {
      // 放射光线：24 束从封面边缘向外辐射（内端亮、尖端透明），随音律伸缩/明暗（在频谱条下层）
      ForEach(this.rayIdx, (i: number) => {
        Column()
          .width(this.rayW())
          .height(this.rayH())
          .borderRadius(this.rayW() / 2)
          .linearGradient({
            angle: 0,
            colors: [
              [alphaHex(this.rayColor(i), 0.85), 0.0],
              [alphaHex(this.rayColor(i), 0), 1.0],
            ],
          })
          .opacity(this.rayOpacity(i))
          .position({ x: this.rayX(i), y: this.rayY(i) })
          .rotate({ angle: ((i + 0.5) * 360) / AMBIENT_RAYS })
          .scale({ x: 1, y: this.rayScale(i) })
      }, (i: number) => i.toString())

      // 环形音频频谱：56 根竖条环绕封面，播放时随节奏跳动
      ForEach(this.barIdx, (i: number) => {
        Column()
          .width(this.barW())
          .height(this.barH())
          .borderRadius(this.barW() / 2)
          .backgroundColor(this.barColor(i))
          .opacity(this.barOpacity(i))
          .position({ x: this.barX(i), y: this.barY(i) })
          .rotate({ angle: ((i + 0.5) * 360) / AMBIENT_BARS })
          .scale({ x: 1, y: this.barScale(i) })
      }, (i: number) => i.toString())

      // 中心圆形封面：主题色发光 + 斜向高光，播放时轻微呼吸
      Stack() {
        CoverImage({
          path: this.path,
          imgWidth: this.orbD(),
          imgHeight: this.orbD(),
          radius: this.orbD() / 2,
          fallbackText: this.fallbackText,
        })
        Column()
          .width(this.orbD())
          .height(this.orbD())
          .borderRadius(this.orbD() / 2)
          .linearGradient({
            angle: 135,
            colors: [['#33FFFFFF', 0.0], ['#00FFFFFF', 0.42], [alphaHex(this.deep(), 0.5), 1.0]],
          })
      }
      .width(this.orbD())
      .height(this.orbD())
      // shadow 沿组件边界投射：不加 borderRadius 会沿矩形边界发光，封面外露出一圈正方形框；
      // 半径取 orbD/2 裁成圆形，对齐 mobile AmbientCover 的 borderRadius: orbD/2。
      .borderRadius(this.orbD() / 2)
      .clip(true)
      .scale({ x: this.coverScale(), y: this.coverScale() })
      .shadow({ radius: this.discSize * 0.12, color: alphaHex(this.accent(), 0.65), offsetX: 0, offsetY: 0 })
    }
    .width(this.discSize)
    .height(this.discSize)
  }
}
