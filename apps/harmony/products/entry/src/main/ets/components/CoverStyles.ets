/**
 * 播放页扩展封面样式（对齐 mobile CoverStyles.tsx）：CD 镭射光盘 / 复古卡带 / 拍立得 / 沉浸光晕。
 *
 * 写法约束（ArkTS）：
 * - 旋转用 setInterval 驱动角度（与 VinylCover 一致），暂停停表不清角，恢复从同一帧续转；
 * - 禁对象 spread / as const / 索引签名 / @Builder 内 const / if；@Builder 内分支用辅助函数值为参数；
 * - 渐变颜色用 8 位 #AARRGGBB；封面统一走 CoverImage（含飞牛鉴权/预热落盘）。
 */
import { CoverImage } from './CoverImage';
import { beatEnvelope, rhythmSeed } from '../utils/AudioRhythm';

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
    // 6s/360° → 每 50ms 走 3°
    this.spinTimer = setInterval((): void => {
      this.spinAngle = (this.spinAngle + 3) % 360;
    }, 50);
  }

  private stopSpin(): void {
    if (this.spinTimer !== -1) {
      clearInterval(this.spinTimer);
      this.spinTimer = -1;
    }
  }

  private k(): number {
    return this.discSize / 320;
  }

  private labelSize(): number {
    return this.discSize * 0.35;
  }

  /** 彩虹扇区的角度列表（@Builder 内禁 const，用函数返回） */
  private rainbowAngles(): number[] {
    return [0, 45, 90, 135, 180, 225, 270, 315];
  }

  private rainbowColor(index: number): string {
    const colors: string[] = ['#47FF7A96', '#47FFD67A', '#478CFFBE', '#477AD6FF', '#47AA96FF', '#47FF7AD6', '#47FFD67A', '#478CFFBE'];
    return colors[index];
  }

  build() {
    Stack() {
      // 银灰底盘
      Column()
        .width(this.discSize)
        .height(this.discSize)
        .borderRadius(this.discSize / 2)
        .radialGradient({
          center: [this.discSize / 2, this.discSize / 2],
          radius: this.discSize / 2,
          colors: [['#FFEEF1F5', 0.0], ['#FFD8DDE4', 0.7], ['#FFB9C0C9', 1.0]],
        })
        .shadow({ radius: 30 * this.k(), color: '#59000000', offsetX: 0, offsetY: 10 * this.k() })

      // 旋转层：彩虹折射扇区 + 内圈高光 + 封面标签
      Stack() {
        ForEach(this.rainbowAngles(), (angle: number, idx: number) => {
          Column()
            .width(this.discSize)
            .height(this.discSize)
            .borderRadius(this.discSize / 2)
            .linearGradient({
              angle: 90,
              colors: [['#00FFFFFF', 0.0], [this.rainbowColor(idx), 0.5], ['#00FFFFFF', 1.0]],
            })
            .rotate({ angle: angle })
        }, (angle: number) => angle.toString())

        Circle()
          .width(this.discSize * 0.82)
          .height(this.discSize * 0.82)
          .fillOpacity(0)
          .stroke('#66FFFFFF')
          .strokeWidth(1.5 * this.k())

        CoverImage({
          path: this.path,
          imgWidth: this.labelSize(),
          imgHeight: this.labelSize(),
          radius: this.labelSize() / 2,
          fallbackText: this.fallbackText,
        })
      }
      .width(this.discSize)
      .height(this.discSize)
      .rotate({ angle: this.spinAngle })
      .clip(true)
      .borderRadius(this.discSize / 2)

      // 中心孔（静止）
      Circle()
        .width(this.discSize * 0.055)
        .height(this.discSize * 0.055)
        .fill('#FF111111')
        .stroke('#B3FFFFFF')
        .strokeWidth(2 * this.k())
    }
    .width(this.discSize)
    .height(this.discSize)
  }
}

@Component
export struct CassetteCover {
  @Prop path: string | null = null;
  @Prop discSize: number = 290;
  @Prop fallbackText: string = '?';
  @Prop @Watch('onPlayingChange') isPlaying: boolean = false;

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
    // 3.2s/360° → 每 50ms 走 5.625°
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

  private k(): number {
    return this.discSize / 320;
  }

  private shellHeight(): number {
    return this.discSize * 0.64;
  }

  private reelSize(): number {
    return this.discSize * 0.23;
  }

  private screwPositions(): number[] {
    return [0, 1, 2, 3];
  }

  private screwX(index: number): number {
    const xs: number[] = [this.discSize * 0.05, this.discSize * 0.95, this.discSize * 0.05, this.discSize * 0.95];
    return xs[index];
  }

  private screwY(index: number): number {
    const ys: number[] = [this.shellHeight() * 0.12, this.shellHeight() * 0.12, this.shellHeight() * 0.88, this.shellHeight() * 0.88];
    return ys[index];
  }

  build() {
    Stack() {
      // 磁带外壳
      Column()
        .width(this.discSize)
        .height(this.shellHeight())
        .borderRadius(this.discSize * 0.05)
        .linearGradient({
          angle: 110,
          colors: [['#FF3A3D44', 0.0], ['#FF212329', 0.5], ['#FF17181C', 1.0]],
        })
        .shadow({ radius: 28 * this.k(), color: '#66000000', offsetX: 0, offsetY: 12 * this.k() })

      // 标签窗口（承载封面）
      CoverImage({
        path: this.path,
        imgWidth: this.discSize * 0.86,
        imgHeight: this.shellHeight() * 0.47,
        radius: 4 * this.k(),
        fallbackText: this.fallbackText,
      })
        .position({ x: this.discSize * 0.07, y: this.shellHeight() * 0.1 })

      // 中央卷轴窗口
      Column()
        .width(this.discSize * 0.38)
        .height(this.shellHeight() * 0.3)
        .borderRadius(this.shellHeight() * 0.15)
        .backgroundColor('#73000000')
        .position({ x: this.discSize * 0.31, y: this.shellHeight() * 0.62 })

      // 两个旋转卷轴
      this.reelView(this.discSize * 0.31)
      this.reelView(this.discSize * 0.69)

      // 四角螺丝
      ForEach(this.screwPositions(), (i: number) => {
        Circle()
          .width(this.discSize * 0.028)
          .height(this.discSize * 0.028)
          .fill('#FF0C0D10')
          .stroke('#FF5A5D64')
          .strokeWidth(1)
          .position({ x: this.screwX(i), y: this.screwY(i) })
      }, (i: number) => i.toString())
    }
    .width(this.discSize)
    .height(this.shellHeight())
  }

  @Builder
  reelView(x: number) {
    Stack() {
      Circle()
        .width(this.reelSize())
        .height(this.reelSize())
        .radialGradient({
          center: [this.reelSize() / 2, this.reelSize() / 2],
          radius: this.reelSize() / 2,
          colors: [['#FF1A1A1A', 0.0], ['#FF1A1A1A', 0.35], ['#FFC9CCD2', 0.36], ['#FF8F939B', 1.0]],
        })
        .stroke('#FF55585F')
        .strokeWidth(2 * this.k())
      Circle()
        .width(this.reelSize() * 0.36)
        .height(this.reelSize() * 0.36)
        .fill('#FF111111')
    }
    .width(this.reelSize())
    .height(this.reelSize())
    .position({ x: x, y: this.shellHeight() * 0.7 - this.reelSize() / 2 })
    .rotate({ angle: this.reelAngle })
  }
}

@Component
export struct PolaroidCover {
  @Prop path: string | null = null;
  @Prop discSize: number = 290;
  @Prop fallbackText: string = '?';

  private k(): number {
    return this.discSize / 320;
  }

  private pad(): number {
    return this.discSize * 0.055;
  }

  private foot(): number {
    return this.discSize * 0.16;
  }

  build() {
    Column() {
      CoverImage({
        path: this.path,
        imgWidth: this.discSize,
        imgHeight: this.discSize,
        radius: 2 * this.k(),
        fallbackText: this.fallbackText,
      })
    }
    .width(this.discSize + this.pad() * 2)
    .padding({ left: this.pad(), right: this.pad(), top: this.pad(), bottom: this.foot() })
    .backgroundColor('#FFF6F6F3')
    .borderRadius(4)
    .rotate({ angle: -3 })
    .shadow({ radius: 18 * this.k(), color: '#66000000', offsetX: 0, offsetY: 12 * this.k() })
  }
}

@Component
export struct AmbientCover {
  @Prop path: string | null = null;
  @Prop discSize: number = 290;
  @Prop fallbackText: string = '?';
  @Prop @Watch('onPlayingChange') isPlaying: boolean = false;
  /** 曲目标识（封面 URL / 歌名），切歌换种子 → 波纹节奏随之变化 */
  @Prop rhythmSeedText: string = '';

  @State private breath: number = 0;
  private breathTimer: number = -1;
  private seed: number = 7;
  private startTime: number = 0;

  aboutToAppear(): void {
    this.seed = rhythmSeed(this.rhythmSeedText.length > 0 ? this.rhythmSeedText : this.fallbackText);
    this.startTime = Date.now();
    if (this.isPlaying) this.startBreath();
  }

  aboutToDisappear(): void {
    this.stopBreath();
  }

  onPlayingChange(): void {
    if (this.isPlaying) this.startBreath();
    else this.stopBreath();
  }

  private startBreath(): void {
    if (this.breathTimer !== -1) return;
    this.breathTimer = setInterval((): void => {
      // 本地音律包络：拍点衰减 + 小节起伏，随播放时钟起伏（不再固定 4.5s 周期）
      const t: number = (Date.now() - this.startTime) / 1000;
      this.breath = beatEnvelope(t, this.seed, 0);
    }, 50);
  }

  private stopBreath(): void {
    if (this.breathTimer !== -1) {
      clearInterval(this.breathTimer);
      this.breathTimer = -1;
    }
  }

  private glowScale(): number {
    // 1.02 ↔ 1.18
    return 1.02 + this.breath * 0.16;
  }

  private glowOpacity(): number {
    return 0.45 + this.breath * 0.25;
  }

  build() {
    Stack() {
      // 波纹环：随本地拍点缩放/显隐，三层错峰（镜像 desktop 的 ambientRipple）
      Column()
        .width(this.discSize * 1.18)
        .height(this.discSize * 1.18)
        .borderRadius(this.discSize * 0.59)
        .border({ width: 1, color: '#59FFFFFF' })
        .opacity(0.05 + this.breath * 0.22)
        .scale({ x: 0.88 + this.breath * 0.18, y: 0.88 + this.breath * 0.18 })
      Column()
        .width(this.discSize * 1.36)
        .height(this.discSize * 1.36)
        .borderRadius(this.discSize * 0.68)
        .border({ width: 1, color: '#3DFFFFFF' })
        .opacity(0.03 + this.breath * 0.14)
        .scale({ x: 0.92 + this.breath * 0.14, y: 0.92 + this.breath * 0.14 })

      // 光晕层：放大的封面副本 + 呼吸缩放/透明度
      CoverImage({
        path: this.path,
        imgWidth: this.discSize,
        imgHeight: this.discSize,
        radius: this.discSize / 2,
        fallbackText: this.fallbackText,
      })
        .width(this.discSize)
        .height(this.discSize)
        .opacity(this.glowOpacity())
        .scale({ x: this.glowScale(), y: this.glowScale() })
        .blur(28)

      // 主封面
      CoverImage({
        path: this.path,
        imgWidth: this.discSize * 0.76,
        imgHeight: this.discSize * 0.76,
        radius: this.discSize * 0.08,
        fallbackText: this.fallbackText,
      })
        .shadow({ radius: 26, color: '#8C000000', offsetX: 0, offsetY: 16 })
    }
    .width(this.discSize)
    .height(this.discSize)
  }
}
