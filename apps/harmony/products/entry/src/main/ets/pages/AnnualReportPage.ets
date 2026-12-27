import router from '@ohos.router';
import promptAction from '@ohos.promptAction';
import { componentSnapshot } from '@kit.ArkUI';
import { image } from '@kit.ImageKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { fileIo } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { annualReportApi, type AnnualReportDto } from 'features_network';
import { Logger } from 'audiodock_common';
import {
  AR_PALETTES, buildArPages,
  type ArPage, type ArPalette, type ArStat, type ArHBar, type ArRank, type ArHighlight,
  type ArBars as ArBarsData,
} from '../models/AnnualReportModel';

/**
 * 年度收听报告（ArkTS）：竖向 Swiper 柔彩卡片 + 当前页保存相册。
 *
 * 与 mobile/desktop/mini 同一套页面顺序与口径；ArkTS 禁对象展开/解构，
 * 页面模型单独在 models/AnnualReportModel.ets 里维护。
 * BGM 不在本端提供：AVPlayer 需独立请求头且会抢主播放器音频焦点。
 */
@Entry
@Component
struct AnnualReportPage {
  @State private loading: boolean = true;
  @State private errorText: string = '';
  @State private pages: ArPage[] = [];
  @State private pageIndex: number = 0;
  @State private saving: boolean = false;
  /** 已进入过的页面：首次进入播放递进动画，返回时保持终态 */
  @State private revealedPageKeys: string[] = [];
  private revealTimer: number = -1;
  private revealStartTimes: Map<string, number> = new Map<string, number>();
  private year: number = new Date().getFullYear();

  aboutToAppear(): void {
    void this.load();
  }

  aboutToDisappear(): void {
    this.clearRevealTimer();
  }

  clearRevealTimer(): void {
    if (this.revealTimer >= 0) {
      clearTimeout(this.revealTimer);
      this.revealTimer = -1;
    }
  }

  isPageRevealed(key: string): boolean {
    return this.revealedPageKeys.indexOf(key) >= 0;
  }

  revealPage(page: ArPage): void {
    if (this.isPageRevealed(page.key)) return;
    this.clearRevealTimer();
    this.revealStartTimes.set(page.key, Date.now());
    this.revealedPageKeys = this.revealedPageKeys.concat(page.key);
  }

  scheduleReveal(page: ArPage): void {
    if (this.isPageRevealed(page.key)) return;
    this.clearRevealTimer();
    this.revealTimer = setTimeout((): void => {
      this.revealTimer = -1;
      if (this.pages.length > this.pageIndex && this.pages[this.pageIndex].key === page.key) {
        this.revealPage(page);
      }
    }, 50);
  }

  pageAnimationMs(page: ArPage): number {
    let duration: number = 0;
    if (page.bars !== null && page.bars.values.length > 0) {
      duration = Math.max(duration, 560 + (page.bars.values.length - 1) * 24);
    }
    if (page.hbars.length > 0) {
      duration = Math.max(duration, 600 + (page.hbars.length - 1) * 70);
    }
    if (page.ranks.length > 0) {
      duration = Math.max(duration, 460 + (page.ranks.length - 1) * 70);
    }
    return duration;
  }

  async waitForPageAnimation(page: ArPage): Promise<void> {
    if (!this.isPageRevealed(page.key)) this.revealPage(page);
    const startedAt: number | undefined = this.revealStartTimes.get(page.key);
    if (startedAt === undefined) return;
    const remaining: number = this.pageAnimationMs(page) - (Date.now() - startedAt);
    if (remaining > 0) {
      // 多等一帧，确保最后一项的终态已提交到渲染树再截图。
      await new Promise<void>((resolve) => setTimeout(resolve, remaining + 34));
    }
  }

  async load(): Promise<void> {
    this.clearRevealTimer();
    this.loading = true;
    this.errorText = '';
    try {
      const tzOffset: number = -new Date().getTimezoneOffset();
      const report: AnnualReportDto = await annualReportApi.get(this.year, tzOffset);
      this.revealedPageKeys = [];
      this.revealStartTimes.clear();
      this.pages = buildArPages(report);
      this.pageIndex = 0;
      if (this.pages.length > 0) this.scheduleReveal(this.pages[0]);
    } catch (e) {
      this.errorText = e instanceof Error ? e.message : '获取年度报告失败';
      Logger.e('AnnualReportPage', `load failed: ${String(e)}`);
    } finally {
      this.loading = false;
    }
  }

  paletteOf(index: number): ArPalette {
    return AR_PALETTES[index % AR_PALETTES.length];
  }

  currentPalette(): ArPalette {
    return this.paletteOf(this.pageIndex);
  }

  barsView(barsData: ArBarsData): ArBarsView {
    const view: ArBarsView = {
      values: barsData.values,
      labels: barsData.labels,
      highlight: barsData.highlightIndex,
      labelStep: barsData.labelStep,
      max: barsData.values.reduce((a: number, b: number): number => Math.max(a, b), 1),
    };
    return view;
  }

  hbarsMax(items: ArHBar[]): number {
    const values: number[] = items.map((item: ArHBar): number => item.value);
    return values.reduce((a: number, b: number): number => Math.max(a, b), 1);
  }

  barHeight(value: number, max: number, total: number): number {
    const ratio: number = value / max;
    const h: number = Math.max(value > 0 ? 4 : 2, ratio * (total - 12));
    return h;
  }

  async savePage(): Promise<void> {
    if (this.saving || this.pages.length === 0) return;
    this.saving = true;
    try {
      const pageIndex: number = this.pageIndex;
      const page: ArPage = this.pages[pageIndex];
      await this.waitForPageAnimation(page);
      const pixelMap: PixelMap = await componentSnapshot.get(`ar-page-${pageIndex}`);
      const context = getContext(this) as common.UIAbilityContext;
      const helper = photoAccessHelper.getPhotoAccessHelper(context);
      const config: photoAccessHelper.PhotoCreationConfig = {
        title: `AudioDock年度报告${this.year}-${pageIndex + 1}`,
        fileNameExtension: 'png',
        photoType: photoAccessHelper.PhotoType.IMAGE,
        subtype: photoAccessHelper.PhotoSubtype.DEFAULT,
      };
      const configs: photoAccessHelper.PhotoCreationConfig[] = [config];
      const sources: string[] = [];
      const uris: string[] = await helper.showAssetsCreationDialog(sources, configs);
      if (uris.length > 0) {
        const option: image.PackingOption = { format: 'image/png', quality: 100 };
        const data: ArrayBuffer = await image.createImagePacker().packing(pixelMap, option);
        const file = fileIo.openSync(uris[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.CREATE);
        fileIo.writeSync(file.fd, data);
        fileIo.closeSync(file);
        promptAction.showToast({ message: '已保存到相册' });
      }
      pixelMap.release();
    } catch (e) {
      Logger.e('AnnualReportPage', `save failed: ${String(e)}`);
      promptAction.showToast({ message: '保存失败，请重试' });
    } finally {
      this.saving = false;
    }
  }

  @Builder
  StatTiles(stats: ArStat[], palette: ArPalette) {
    Row({ space: 12 }) {
      ForEach(stats, (stat: ArStat) => {
        Column() {
          Text(stat.value)
            .fontSize(24)
            .fontWeight(FontWeight.Bold)
            .fontColor(palette.text)
          Text(stat.label)
            .fontSize(12)
            .fontColor(palette.sub)
            .margin({ top: 6 })
        }
        .layoutWeight(1)
        .padding({ top: 18, bottom: 18 })
        .borderRadius(16)
        .backgroundColor(palette.bar)
      }, (stat: ArStat, index: number): string => stat.label + index)
    }
    .width('100%')
    .margin({ top: 12 })
  }

  @Builder
  VerticalBars(bars: ArBarsView, palette: ArPalette, revealed: boolean) {
    Column() {
      Row({ space: 4 }) {
        ForEach(bars.values, (value: number, index: number) => {
          Column() {
            Column()
              .width('100%')
              .height(this.barHeight(value, bars.max, 160))
              .borderRadius(4)
              .backgroundColor(index === bars.highlight ? palette.accent
                : value > 0 ? palette.sub : palette.bar)
              .scale({ x: 1, y: revealed ? 1 : 0, centerX: '50%', centerY: '100%' })
              .animation({ duration: 560, delay: index * 24, curve: Curve.EaseOut })
          }
          .layoutWeight(1)
          .justifyContent(FlexAlign.End)
          .height(160)
        }, (value: number, index: number): string => `${index}-${value}`)
      }
      .width('100%')

      Row({ space: 4 }) {
        ForEach(bars.labels, (label: string, index: number) => {
          Column() {
            Text(index % bars.labelStep === 0 ? label : '')
              .fontSize(10)
              .fontColor(palette.faint)
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Center)
        }, (label: string, index: number): string => `${index}-${label}`)
      }
      .width('100%')
      .margin({ top: 8 })
    }
    .margin({ top: 18 })
  }

  @Builder
  HorizontalBars(items: ArHBar[], palette: ArPalette, max: number, revealed: boolean) {
    Column({ space: 12 }) {
      ForEach(items, (item: ArHBar, index: number) => {
        Row({ space: 10 }) {
          Text(item.label)
            .fontSize(13)
            .fontColor(palette.sub)
            .width(52)
          Stack({ alignContent: Alignment.Start }) {
            Column()
              .width('100%')
              .height(10)
              .borderRadius(5)
              .backgroundColor(palette.bar)
            Column()
              .width(`${item.value > 0 ? Math.max(2, item.value / max * 100) : 0}%`)
              .height(10)
              .borderRadius(5)
              .backgroundColor(palette.accent)
              .scale({ x: revealed ? 1 : 0, y: 1, centerX: 0, centerY: '50%' })
              .animation({ duration: 600, delay: index * 70, curve: Curve.EaseOut })
          }
          .layoutWeight(1)
          .height(10)
          Text(item.valueText)
            .fontSize(12)
            .fontColor(palette.text)
            .width(84)
            .textAlign(TextAlign.End)
        }
        .width('100%')
      }, (item: ArHBar, index: number): string => item.label + index)
    }
    .width('100%')
    .margin({ top: 18 })
  }

  @Builder
  RankRows(rows: ArRank[], palette: ArPalette, revealed: boolean) {
    Column() {
      ForEach(rows, (row: ArRank, index: number) => {
        Row({ space: 12 }) {
          if (row.showIndex) {
            Text(`${index + 1}`)
              .fontSize(15)
              .fontWeight(FontWeight.Bold)
              .fontColor(index < 3 ? palette.accent : palette.faint)
              .width(20)
          }
          Column()
            .width(40)
            .height(40)
            .borderRadius(8)
            .backgroundColor(palette.bar)
          Column() {
            Text(row.title)
              .fontSize(15)
              .fontWeight(FontWeight.Medium)
              .fontColor(palette.text)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            if (row.subtitle.length > 0) {
              Text(row.subtitle)
                .fontSize(12)
                .fontColor(palette.sub)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .margin({ top: 2 })
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
          if (row.right.length > 0) {
            Text(row.right)
              .fontSize(12)
              .fontColor(palette.sub)
          }
        }
        .width('100%')
        .padding({ top: 9, bottom: 9 })
        .borderWidth({ bottom: 0.5 })
        .borderColor(palette.divider)
        .opacity(revealed ? 1 : 0)
        .translate({ x: 0, y: revealed ? 0 : 14 })
        .animation({ duration: 460, delay: index * 70, curve: Curve.EaseOut })
      }, (row: ArRank, index: number): string => row.title + index)
    }
    .width('100%')
    .margin({ top: 8 })
  }

  @Builder
  Highlights(blocks: ArHighlight[], palette: ArPalette) {
    Column({ space: 12 }) {
      ForEach(blocks, (block: ArHighlight, index: number) => {
        Column() {
          Text(block.label)
            .fontSize(12)
            .fontColor(palette.accent)
            .margin({ bottom: 8 })
          Text(block.title)
            .fontSize(18)
            .fontWeight(FontWeight.Bold)
            .fontColor(palette.text)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (block.description.length > 0) {
            Text(block.description)
              .fontSize(13)
              .fontColor(palette.sub)
              .margin({ top: 6 })
          }
        }
        .width('100%')
        .padding(18)
        .borderRadius(16)
        .backgroundColor(palette.bar)
      }, (block: ArHighlight, index: number): string => block.label + index)
    }
    .margin({ top: 12 })
  }

  @Builder
  PageBody(page: ArPage, palette: ArPalette, revealed: boolean) {
    Column() {
      Text(page.kicker)
        .fontSize(13)
        .fontWeight(FontWeight.Medium)
        .fontColor(palette.accent)
        .margin({ bottom: 10 })

      if (page.isCover) {
        Text(`${page.coverYear}`)
          .fontSize(84)
          .fontWeight(FontWeight.Bolder)
          .fontColor(palette.text)
        Text(page.coverSubtitle)
          .fontSize(20)
          .fontColor(palette.sub)
          .margin({ top: 8 })
      } else {
        Text(page.title)
          .fontSize(28)
          .fontWeight(FontWeight.Bold)
          .fontColor(palette.text)
          .margin({ bottom: 14 })
        if (page.narrative.length > 0) {
          Text(page.narrative)
            .fontSize(15)
            .fontColor(palette.sub)
            .lineHeight(24)
            .margin({ bottom: 20 })
        }
      }

      if (page.stats.length > 0) {
        this.StatTiles(page.stats, palette)
      }

      if (page.bars !== null) {
        this.VerticalBars(this.barsView(page.bars), palette, revealed)
      }

      if (page.hbars.length > 0) {
        this.HorizontalBars(page.hbars, palette, this.hbarsMax(page.hbars), revealed)
      }

      if (page.ranks.length > 0) {
        this.RankRows(page.ranks, palette, revealed)
      }

      if (page.devices.length > 0) {
        Column({ space: 10 }) {
          if (page.showDeviceTitle) {
            Text('收听设备')
              .fontSize(12)
              .fontColor(palette.accent)
              .margin({ bottom: 6 })
          }
          ForEach(page.devices, (device: ArHBar, index: number) => {
            Row() {
              Text(device.label)
                .fontSize(14)
                .fontColor(palette.text)
                .layoutWeight(1)
              Text(device.valueText)
                .fontSize(12)
                .fontColor(palette.sub)
            }
            .width('100%')
            .padding({ top: 8, bottom: 8 })
            .borderWidth({ bottom: 0.5 })
        .borderColor(palette.divider)
          }, (device: ArHBar, index: number): string => device.label + index)
        }
        .width('100%')
        .margin({ top: 28 })
      }

      if (page.highlights.length > 0) {
        this.Highlights(page.highlights, palette)
      }

      if (page.notes.length > 0) {
        Column({ space: 12 }) {
          ForEach(page.notes, (note: string, index: number) => {
            Row({ space: 10 }) {
              Text('•').fontSize(14).fontColor(palette.accent)
              Text(note).fontSize(14).fontColor(palette.sub).layoutWeight(1)
            }
            .width('100%')
          }, (note: string, index: number): string => note + index)
        }
      }

      if (page.footnote.length > 0) {
        Text(page.footnote)
          .fontSize(12)
          .fontColor(palette.faint)
          .lineHeight(18)
          .margin({ top: 18 })
      }

      if (page.copyrightNotice.length > 0) {
        Text(page.copyrightNotice)
          .fontSize(10)
          .fontColor(palette.faint)
          .lineHeight(16)
          .margin({ top: 16 })
      }
    }
    .width('100%')
    .padding({ left: 28, right: 28, top: 72, bottom: 56 })
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  PageShell(page: ArPage, index: number) {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.PageBody(page, this.paletteOf(index), this.isPageRevealed(page.key))
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.paletteOf(index).bg)

      Circle()
        .width(320)
        .height(320)
        .fill(this.paletteOf(index).glow)
        .offset({ x: 160, y: -90 })
        .hitTestBehavior(HitTestMode.None)
      Circle()
        .width(240)
        .height(240)
        .fill(this.paletteOf(index).glow)
        .offset({ x: -90, y: 520 })
        .hitTestBehavior(HitTestMode.None)
    }
    .width('100%')
    .height('100%')
    .id(`ar-page-${index}`)
    .clip(true)
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (this.loading) {
        Column() {
          LoadingProgress().width(48).height(48).color(AR_PALETTES[0].accent)
          Text('正在生成你的年度报告…')
            .fontSize(14)
            .fontColor(AR_PALETTES[0].sub)
            .margin({ top: 16 })
        }
        .width('100%')
        .height('100%')
        .backgroundColor(AR_PALETTES[0].bg)
        .justifyContent(FlexAlign.Center)
      } else if (this.errorText.length > 0) {
        Column() {
          Text(this.errorText).fontSize(14).fontColor(AR_PALETTES[0].sub)
          Button('重试').margin({ top: 20 }).onClick(() => { void this.load(); })
        }
        .width('100%')
        .height('100%')
        .backgroundColor(AR_PALETTES[0].bg)
        .justifyContent(FlexAlign.Center)
      } else {
        Swiper() {
          ForEach(this.pages, (page: ArPage, index: number) => {
            this.PageShell(page, index)
          }, (page: ArPage, index: number): string => page.key)
        }
        .vertical(true)
        .loop(false)
        .index(this.pageIndex)
        .onChange((index: number): void => {
          this.pageIndex = index;
          if (this.pages.length > index) this.scheduleReveal(this.pages[index]);
        })
        .width('100%')
        .height('100%')
        .backgroundColor(AR_PALETTES[0].bg)
      }

      Row() {
        Row() {
          Text('‹')
            .fontSize(30)
            .fontColor(this.currentPalette().text)
        }
        .width(44)
        .height(44)
        .justifyContent(FlexAlign.Center)
        .onClick(() => { router.back(); })

        Text(`${this.pageIndex + 1} / ${this.pages.length}`)
          .fontSize(13)
          .fontColor(this.currentPalette().faint)
          .layoutWeight(1)
          .textAlign(TextAlign.Center)

        Row() {
          Text(this.saving ? '保存中' : '保存')
            .fontSize(14)
            .fontColor(this.currentPalette().accent)
        }
        .height(44)
        .padding({ left: 12, right: 12 })
        .onClick(() => { void this.savePage(); })
      }
      .width('100%')
      .height(60)
      .padding({ left: 16, right: 16, top: 8 })
      .hitTestBehavior(HitTestMode.Default)
    }
    .width('100%')
    .height('100%')
  }
}

/** @Builder 参数必须是有显式接口的对象，不能在 Builder 体内声明常量 */
interface ArBarsView {
  values: number[];
  labels: string[];
  highlight: number;
  labelStep: number;
  max: number;
}
