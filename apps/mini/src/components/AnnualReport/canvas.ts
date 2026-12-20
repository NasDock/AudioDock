import Taro from "@tarojs/taro";
import type { PagePalette, ReportPage } from "./model";

/**
 * 小程序年报导出：用旧版 CanvasContext 直接绘制当前页。
 *
 * 不用 html2canvas（小程序没有 DOM），也不画封面（远程图片跨域/未加载完会截到空白），
 * 与 mobile 的完整长图导出策略一致——长图不带封面，单页才带。
 */

export const CANVAS_ID = "annual-report-export";
export const CANVAS_WIDTH = 375;
export const CANVAS_HEIGHT = 667;

const PADDING = 30;
const CONTENT_WIDTH = CANVAS_WIDTH - PADDING * 2;

/** 旧版 CanvasContext 没有 measureText，中文按 1em、ASCII 按 0.55em 估算 */
const wrapText = (text: string, fontSize: number, maxWidth: number): string[] => {
  const lines: string[] = [];
  text.split("\n").forEach((paragraph) => {
    let line = "";
    let width = 0;
    for (const char of paragraph) {
      const charWidth = /[\x00-\xff]/.test(char) ? fontSize * 0.55 : fontSize;
      if (line && width + charWidth > maxWidth) {
        lines.push(line);
        line = char;
        width = charWidth;
      } else {
        line += char;
        width += charWidth;
      }
    }
    lines.push(line);
  });
  return lines;
};

const drawWrapped = (
  ctx: Taro.CanvasContext,
  text: string,
  x: number,
  y: number,
  fontSize: number,
  maxWidth: number,
  lineHeight: number,
): number => {
  const lines = wrapText(text, fontSize, maxWidth);
  lines.forEach((line, index) => ctx.fillText(line, x, y + index * lineHeight));
  return y + lines.length * lineHeight;
};

const setFont = (ctx: Taro.CanvasContext, size: number, color: string, bold = false) => {
  ctx.setFontSize(size);
  ctx.setFillStyle(color);
  ctx.setTextAlign("left");
  // 旧版 CanvasContext 没有 setFontWeight，粗体用描边模拟
  if (bold) {
    ctx.setStrokeStyle(color);
    ctx.setLineWidth(0.4);
  }
};

export const drawReportPage = (
  ctx: Taro.CanvasContext,
  page: ReportPage,
  palette: PagePalette,
) => {
  ctx.setFillStyle(palette.bg);
  ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

  // 柔光装饰：旧版 Canvas 没有径向渐变，用半透明圆近似
  ctx.setFillStyle(palette.glow);
  ctx.beginPath();
  ctx.arc(CANVAS_WIDTH - 10, 60, 140, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(10, CANVAS_HEIGHT - 40, 110, 0, Math.PI * 2);
  ctx.fill();

  const isCover = page.key === "cover";
  let y = isCover ? 130 : 105;

  setFont(ctx, 12, palette.accent, true);
  ctx.fillText(page.kicker, PADDING, y);
  y += isCover ? 90 : 54;

  if (isCover) {
    setFont(ctx, 92, palette.text, true);
    ctx.fillText(`${page.coverYear ?? ""}`, PADDING - 3, y + 80);
    y += 128;
    setFont(ctx, 18, palette.sub);
    ctx.fillText(page.coverSubtitle ?? "", PADDING, y);
  } else {
    setFont(ctx, 32, palette.text, true);
    y = drawWrapped(ctx, page.title, PADDING, y, 32, CONTENT_WIDTH, 44);
    y += 16;

    if (page.narrative) {
      setFont(ctx, 14, palette.sub);
      y = drawWrapped(ctx, page.narrative, PADDING, y, 14, CONTENT_WIDTH, 22);
      y += 18;
    }

    if (page.stats) {
      const gap = 8;
      const tileWidth = (CONTENT_WIDTH - gap * (page.stats.length - 1)) / page.stats.length;
      page.stats.forEach((stat, index) => {
        const x = PADDING + index * (tileWidth + gap);
        ctx.setFillStyle(palette.bar);
        ctx.fillRect(x, y, tileWidth, 76);
        setFont(ctx, 22, palette.text, true);
        ctx.setTextAlign("center");
        ctx.fillText(stat.value, x + tileWidth / 2, y + 38);
        setFont(ctx, 11, palette.sub);
        ctx.fillText(stat.label, x + tileWidth / 2, y + 62);
        ctx.setTextAlign("left");
      });
      y += 96;
    }

    if (page.bars) {
      const { values, labels, highlightIndex, labelStep } = page.bars;
      const chartHeight = 165;
      const max = Math.max(1, ...values);
      const slot = CONTENT_WIDTH / values.length;
      const barWidth = Math.max(3, slot - 4);
      values.forEach((value, index) => {
        const h = Math.max(value > 0 ? 3 : 1, (value / max) * (chartHeight - 12));
        ctx.setFillStyle(
          index === highlightIndex ? palette.accent : value > 0 ? palette.sub : palette.bar,
        );
        ctx.fillRect(PADDING + index * slot + 2, y + chartHeight - h, barWidth, h);
        if (index % labelStep === 0) {
          setFont(ctx, 9, palette.faint);
          ctx.setTextAlign("center");
          ctx.fillText(labels[index], PADDING + index * slot + slot / 2, y + chartHeight + 16);
          ctx.setTextAlign("left");
        }
      });
      y += chartHeight + 34;
    }

    if (page.hbars) {
      const max = Math.max(1, ...page.hbars.map((item) => item.value));
      page.hbars.forEach((item) => {
        setFont(ctx, 12, palette.sub);
        ctx.fillText(item.label, PADDING, y + 8);
        const trackX = PADDING + 56;
        const trackW = CONTENT_WIDTH - 150;
        ctx.setFillStyle(palette.bar);
        ctx.fillRect(trackX, y, trackW, 9);
        ctx.setFillStyle(palette.accent);
        ctx.fillRect(trackX, y, Math.max(item.value > 0 ? 3 : 0, (item.value / max) * trackW), 9);
        setFont(ctx, 11, palette.text);
        ctx.setTextAlign("right");
        ctx.fillText(item.valueText, CANVAS_WIDTH - PADDING, y + 8);
        ctx.setTextAlign("left");
        y += 32;
      });
      y += 10;
    }

    if (page.ranks) {
      page.ranks.forEach((row, index) => {
        setFont(ctx, 13, index < 3 ? palette.accent : palette.faint, true);
        if (row.showIndex) ctx.fillText(`${index + 1}`, PADDING, y + 10);
        const textX = PADDING + (row.showIndex ? 25 : 0);
        ctx.setFillStyle(palette.bar);
        ctx.fillRect(textX, y - 8, 26, 26);
        setFont(ctx, 14, palette.text, true);
        ctx.fillText(row.title, textX + 34, y + 4, CONTENT_WIDTH - 130);
        if (row.subtitle) {
          setFont(ctx, 10, palette.sub);
          ctx.fillText(row.subtitle, textX + 34, y + 20, CONTENT_WIDTH - 130);
        }
        if (row.right) {
          setFont(ctx, 11, palette.sub);
          ctx.setTextAlign("right");
          ctx.fillText(row.right, CANVAS_WIDTH - PADDING, y + 8);
          ctx.setTextAlign("left");
        }
        ctx.setFillStyle(palette.divider);
        ctx.fillRect(PADDING, y + 28, CONTENT_WIDTH, 0.5);
        y += 48;
      });
      y += 10;
    }

    if (page.devices) {
      if (page.footnote) {
        setFont(ctx, 11, palette.accent, true);
        ctx.fillText(page.footnote, PADDING, y);
        y += 24;
      }
      page.devices.forEach((device) => {
        setFont(ctx, 13, palette.text);
        ctx.fillText(device.name, PADDING, y, CONTENT_WIDTH - 100);
        setFont(ctx, 11, palette.sub);
        ctx.setTextAlign("right");
        ctx.fillText(device.value, CANVAS_WIDTH - PADDING, y);
        ctx.setTextAlign("left");
        y += 26;
      });
      y += 8;
    }

    if (page.highlights) {
      page.highlights.forEach((block) => {
        ctx.setFillStyle(palette.bar);
        ctx.fillRect(PADDING, y - 12, CONTENT_WIDTH, 84);
        setFont(ctx, 10, palette.accent, true);
        ctx.fillText(block.label, PADDING + 12, y + 4);
        setFont(ctx, 15, palette.text, true);
        ctx.fillText(block.title, PADDING + 12, y + 30, CONTENT_WIDTH - 24);
        setFont(ctx, 11, palette.sub);
        ctx.fillText(block.description, PADDING + 12, y + 54, CONTENT_WIDTH - 24);
        y += 98;
      });
    }

    if (page.notes) {
      page.notes.forEach((note) => {
        setFont(ctx, 14, palette.accent);
        ctx.fillText("•", PADDING, y + 2);
        setFont(ctx, 12, palette.sub);
        y = drawWrapped(ctx, note, PADDING + 16, y, 12, CONTENT_WIDTH - 16, 20);
        y += 10;
      });
    }

    if (page.footnote && !(page.devices && page.key === "composition")) {
      setFont(ctx, 10, palette.faint);
      const footnoteY = page.copyrightNotice ? y + 12 : CANVAS_HEIGHT - 34;
      y = drawWrapped(ctx, page.footnote, PADDING, footnoteY, 10, CONTENT_WIDTH, 16);
    }

    if (page.copyrightNotice) {
      y += 16;
      setFont(ctx, 9, palette.faint);
      drawWrapped(ctx, page.copyrightNotice, PADDING, y, 9, CONTENT_WIDTH, 14);
    }
  }
};

/** 绘制并保存到相册；未授权时引导开启，不阻断报告阅读 */
export const saveCurrentPage = async (page: ReportPage, palette: PagePalette): Promise<void> => {
  try {
    const setting = await Taro.getSetting();
    if (!setting.authSetting["scope.writePhotosAlbum"]) {
      const auth = await Taro.authorize({ scope: "scope.writePhotosAlbum" });
      if (!auth) return;
    }
  } catch {
    Taro.showToast({ title: "需要相册权限才能保存图片", icon: "none" });
    const setting = await Taro.openSetting();
    if (!setting.authSetting["scope.writePhotosAlbum"]) return;
  }

  const ctx = Taro.createCanvasContext(CANVAS_ID);
  drawReportPage(ctx, page, palette);

  await new Promise<void>((resolve) => ctx.draw(false, () => resolve()));
  const result = await Taro.canvasToTempFilePath({
    canvasId: CANVAS_ID,
    x: 0,
    y: 0,
    width: CANVAS_WIDTH,
    height: CANVAS_HEIGHT,
    destWidth: CANVAS_WIDTH * 2,
    destHeight: CANVAS_HEIGHT * 2,
    fileType: "png",
  });
  await Taro.saveImageToPhotosAlbum({ filePath: result.tempFilePath });
  Taro.showToast({ title: "已保存到相册", icon: "success" });
};
