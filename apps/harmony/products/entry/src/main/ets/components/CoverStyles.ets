/**
 * 播放页扩展封面样式（1:1 对齐 mobile src/components/CoverStyles.tsx）：
 * CD 镭射光盘 / 复古卡带 / 拍立得 / 沉浸光晕。
 *
 * - cd：整张封面铺满圆盘 + 银色同心反光环 + 中心孔，播放时整盘 8s/圈 旋转；
 * - cassette：主题色外壳 + 浅色标签（小封面 + SIDE A · 60 MIN + 歌名）+ 黑色带窗内
 *   8 辐条双转轴，播放时 3.2s/圈 旋转（转轴按中心点定位，旧版误把中心坐标当左上角导致歪斜）；
 * - polaroid：三张相纸堆叠（-9°/7°/-2°）+ 底部手写体歌名/歌手/日期（静态，不随播放动）；
 * - ambient：中心圆形封面呼吸 + 三圈主题色光环脉动 + 三块模糊光斑飘移 + 56 根环形
 *   音频频谱条随节奏跳动（本地音律包络，切歌换种子）。
 *
 * 动效：暂停停表/冻结时钟，恢复从同一帧续接（对齐 mobile useSpin / usePingPong / timeRef）。
 * 颜色：cassette / ambient 全部取封面主题色（accentHex，PlayerPage 本地取色传入，兜底 #B08080）。
 *
 * ArkTS 约束：禁对象 spread / as const；@Builder 内无 const/if（分支用函数值或独立 Builder）；
 * 颜色一律 8 位 #AARRGGBB；封面统一走 CoverImage（含飞牛鉴权/预热落盘）。
 */
import { CoverImage } from './CoverImage';
import { barEnergy, beatEnvelope, rhythmSeed } from '../utils/AudioRhythm';
import { alphaHex, rgbToHex, shade, tint } from '../utils/dominantColor';
import type { Rgb } from '../utils/dominantColor';
import {
  loadRhythmForTrack,
  sampleEnvelopeRhythm,
} from '../services/rhythmEnvelope';
import type { EnvelopeRhythm } from '../services/rhythmEnvelope';

/** 取色未就绪时的中性兜底（与 mobile FALLBACK_ACCENT = {176,128,128} 一致） */
const FALLBACK_ACCENT_HEX: string = '#B08080';

const AMBIENT_BARS: number = 56;
/** 放射光线束数（与频谱条错开采样：barEnergy 的 index 取 i*2+1） */
const AMBIENT_RAYS: number = 24;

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
// 沉浸光晕（1:1 对齐 mobile AmbientCover）：中心圆形封面呼吸 + 三圈主题色光环脉动 +
// 三块模糊光斑飘移 + 56 根环形音频频谱条随节奏跳动。颜色全部取自封面主题色。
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
  /** 每帧（按 t 变化）只采样一次包络：56 条 + 24 束 + 光环/呼吸共用 */
  private envCacheT: number = -1;
  private envCache: EnvelopeRhythm | null = null;

  onTrackIdChange(): void {
    if (this.trackId.length > 0) loadRhythmForTrack(this.trackId);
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
    if (this.isPlaying) this.startClock();
  }

  /**
   * 本帧包络采样（按 t 变化 memo 一次）：返回 null 表示无包络，走合成节奏。
   * 估计位置 = 位置锚点 + 组件时钟增量（t 暂停时冻结，位置也随之冻结）。
   */
  private envelopeSample(): EnvelopeRhythm | null {
    if (this.envCacheT === this.t) return this.envCache;
    const estSec = (this.posAnchorMs + (this.t - this.posAnchorT) * 1000) / 1000;
    this.envCacheT = this.t;
    this.envCache = sampleEnvelopeRhythm(AMBIENT_BARS, estSec);
    return this.envCache;
  }

  aboutToDisappear(): void {
    this.stopClock();
  }

  onPlayingChange(): void {
    if (this.isPlaying) this.startClock();
    else this.stopClock();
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
    return this.discSize * 0.14;
  }

  // ─── 光斑飘移（mobile usePingPong 的 0→1→0 正弦等价，相位对应初值 0 / 0.6 / 0.25）
  private blobV(i: number): number {
    if (i === 0) {
      return 0.5 + 0.5 * Math.sin(Math.PI * this.t / 9 - Math.PI / 2);
    }
    if (i === 1) {
      return 0.5 + 0.5 * Math.sin(Math.PI * this.t / 11 + 0.2014);
    }
    return 0.5 + 0.5 * Math.sin(Math.PI * this.t / 8 - Math.PI / 6);
  }

  private blobD(i: number): number {
    const ds: number[] = [this.discSize * 0.605, this.discSize * 0.512, this.discSize * 0.419];
    return ds[i];
  }

  private blobColor(i: number): Rgb {
    if (i === 0) return this.deep();
    if (i === 1) return this.accent();
    return shade(this.accent(), 0.75);
  }

  private blobX(i: number): number {
    const s: number = this.discSize;
    const left: number[] = [s * 0.06, s * 0.428, s * 0.465];
    const dx: number[] = [s * 0.065, -s * 0.056, s * 0.037];
    return left[i] + dx[i] * this.blobV(i);
  }

  private blobY(i: number): number {
    const s: number = this.discSize;
    const top: number[] = [s * 0.05, s * 0.437, s * 0.279];
    const dy: number[] = [-s * 0.05, s * 0.06, s * 0.07];
    return top[i] + dy[i] * this.blobV(i);
  }

  // ─── 三圈光环（错峰 beatEnvelope，mobile offset 0 / 0.33 / 0.66）
  private ringD(i: number): number {
    const ds: number[] = [this.discSize * 0.767, this.discSize * 0.912, this.discSize * 0.623];
    return ds[i];
  }

  private ringA(i: number): number {
    const alphas: number[] = [0.26, 0.15, 0.18];
    return alphas[i];
  }

  private ringV(i: number): number {
    // 服务端包络优先：三圈光环共用低频拍点（与 mobile 实时/包络模式一致）
    const env = this.envelopeSample();
    if (env !== null) return env.beat;
    if (i === 0) return beatEnvelope(this.t, this.seed, 0);
    if (i === 1) return beatEnvelope(this.t, this.seed, 0.33);
    return beatEnvelope(this.t, this.seed, 0.66);
  }

  private ringOpacity(i: number): number {
    return 0.85 + this.ringV(i) * 0.15;
  }

  private ringScale(i: number): number {
    return 1 + this.ringV(i) * 0.05;
  }

  // ─── 56 根环形频谱条
  private barRad(i: number): number {
    return (i * 2 * Math.PI) / AMBIENT_BARS;
  }  private barX(i: number): number {
    return this.c() + this.ringRadius() * Math.sin(this.barRad(i)) - this.barW() / 2;
  }

  private barY(i: number): number {
    return this.c() - this.ringRadius() * Math.cos(this.barRad(i)) - this.barH() / 2;
  }

  private barE(i: number): number {
    // 服务端包络优先（按播放位置采样）；无包络回退本地合成节奏
    const env = this.envelopeSample();
    if (env !== null) return env.bars[i];
    return barEnergy(this.t, this.seed, i, AMBIENT_BARS);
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
    return (i * 2 * Math.PI) / AMBIENT_RAYS;
  }

  private rayX(i: number): number {
    return this.c() + this.rayRadius() * Math.sin(this.rayRad(i)) - this.rayW() / 2;
  }

  private rayY(i: number): number {
    return this.c() - this.rayRadius() * Math.cos(this.rayRad(i)) - this.rayH() / 2;
  }

  private rayE(i: number): number {
    // 服务端包络优先：放射线与频谱条错开采样（与 mobile 一致取 i*2+1）
    const env = this.envelopeSample();
    if (env !== null) return env.bars[(i * 2 + 1) % env.bars.length];
    return barEnergy(this.t, this.seed, i * 2 + 1, AMBIENT_RAYS);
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

  // ─── 中心封面呼吸（mobile breathe = beatEnvelope(t, seed, 0.15)，scale 1~1.05）
  private coverScale(): number {
    // 服务端包络优先：呼吸共用低频拍点（与 mobile 一致）
    const env = this.envelopeSample();
    if (env !== null) return 1 + env.beat * 0.05;
    return 1 + beatEnvelope(this.t, this.seed, 0.15) * 0.05;
  }

  build() {
    Stack() {
      // 三块模糊光斑：径向渐变模拟 blur，播放时缓慢飘移
      ForEach([0, 1, 2], (i: number) => {
        Column()
          .width(this.blobD(i))
          .height(this.blobD(i))
          .borderRadius(this.blobD(i) / 2)
          .radialGradient({
            center: [this.blobD(i) / 2, this.blobD(i) / 2],
            radius: this.blobD(i) / 2,
            colors: [
              [alphaHex(this.blobColor(i), 0.95), 0.0],
              [alphaHex(this.blobColor(i), 0.5), 0.55],
              [alphaHex(this.blobColor(i), 0), 1.0],
            ],
          })
          .opacity(0.5)
          .position({ x: this.blobX(i), y: this.blobY(i) })
      }, (i: number) => i.toString())

      // 三圈光环：主题色细环，缩放 + 透明度脉动（错峰）
      ForEach([0, 1, 2], (i: number) => {
        Column()
          .width(this.ringD(i))
          .height(this.ringD(i))
          .borderRadius(this.ringD(i) / 2)
          .border({ width: 1, color: alphaHex(this.accent(), this.ringA(i)) })
          .opacity(this.ringOpacity(i))
          .scale({ x: this.ringScale(i), y: this.ringScale(i) })
      }, (i: number) => i.toString())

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
          .rotate({ angle: (i * 360) / AMBIENT_RAYS })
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
          .rotate({ angle: (i * 360) / AMBIENT_BARS })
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
      .scale({ x: this.coverScale(), y: this.coverScale() })
      .shadow({ radius: this.discSize * 0.12, color: alphaHex(this.accent(), 0.65), offsetX: 0, offsetY: 0 })
    }
    .width(this.discSize)
    .height(this.discSize)
  }
}
