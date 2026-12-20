import type { PagePalette, ReportPage } from "./model";

/**
 * 年度报告图片导出（纯 Canvas 2D）。
 *
 * 不用 html2canvas：DOM 截图要处理远程封面跨域、主题变量与滚动裁切，
 * 而报告页面本身就是一组纯数据描述符，直接绘制更稳，导出结果也和页面一致。
 * 导出图省略封面缩略图（远程图片可能未加载完，截到空白更糟）。
 */

export const PAGE_WIDTH = 720;
export const PAGE_HEIGHT = 1080;

const HORIZONTAL_PADDING = 64;
const CONTENT_WIDTH = PAGE_WIDTH - HORIZONTAL_PADDING * 2;

const wrapLines = (
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] => {
  const lines: string[] = [];
  text.split("\n").forEach((paragraph) => {
    let line = "";
    for (const char of paragraph) {
      if (line && ctx.measureText(line + char).width > maxWidth) {
        lines.push(line);
        line = char;
      } else {
        line += char;
      }
    }
    lines.push(line);
  });
  return lines;
};

const drawWrapped = (
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
): number => {
  const lines = wrapLines(ctx, text, maxWidth);
  lines.forEach((line, index) => ctx.fillText(line, x, y + index * lineHeight));
  return y + lines.length * lineHeight;
};

const roundedRect = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) => {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
};

const drawGlow = (
  ctx: CanvasRenderingContext2D,
  palette: PagePalette,
  top: number,
) => {
  const gradientTop = ctx.createRadialGradient(
    PAGE_WIDTH - 40,
    top + 90,
    10,
    PAGE_WIDTH - 40,
    top + 90,
    320,
  );
  gradientTop.addColorStop(0, palette.glow);
  gradientTop.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = gradientTop;
  ctx.fillRect(PAGE_WIDTH - 400, top, 400, 400);

  const gradientBottom = ctx.createRadialGradient(20, top + 980, 10, 20, top + 980, 260);
  gradientBottom.addColorStop(0, palette.glow);
  gradientBottom.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = gradientBottom;
  ctx.fillRect(0, top + 720, 320, 360);
};

/** 绘制单页，offsetY 用于长图拼版 */
export const drawReportPage = (
  ctx: CanvasRenderingContext2D,
  page: ReportPage,
  palette: PagePalette,
  offsetY: number,
) => {
  ctx.save();
  ctx.translate(0, offsetY);
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
  drawGlow(ctx, palette, 0);
  ctx.textBaseline = "alphabetic";

  const isCover = page.key === "cover";
  let y = isCover ? 220 : 170;

  ctx.fillStyle = palette.accent;
  ctx.font = "600 24px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
  ctx.fillText(page.kicker, HORIZONTAL_PADDING, y);
  y += isCover ? 170 : 90;

  if (isCover) {
    ctx.fillStyle = palette.text;
    ctx.font = "800 180px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillText(`${page.coverYear ?? ""}`, HORIZONTAL_PADDING - 6, y + 160);
    y += 240;
    ctx.fillStyle = palette.sub;
    ctx.font = "36px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillText(page.coverSubtitle ?? "", HORIZONTAL_PADDING, y);
  } else {
    ctx.fillStyle = palette.text;
    ctx.font = "700 62px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    y = drawWrapped(ctx, page.title, HORIZONTAL_PADDING, y, CONTENT_WIDTH, 84);
    y += 28;

    if (page.narrative) {
      ctx.fillStyle = palette.sub;
      ctx.font = "27px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
      y = drawWrapped(ctx, page.narrative, HORIZONTAL_PADDING, y, CONTENT_WIDTH, 42);
      y += 30;
    }

    if (page.stats) {
      const gap = 18;
      const tileWidth = (CONTENT_WIDTH - gap * (page.stats.length - 1)) / page.stats.length;
      page.stats.forEach((stat, index) => {
        const x = HORIZONTAL_PADDING + index * (tileWidth + gap);
        ctx.fillStyle = palette.bar;
        roundedRect(ctx, x, y, tileWidth, 150, 24);
        ctx.fill();
        ctx.textAlign = "center";
        ctx.fillStyle = palette.text;
        ctx.font = "700 46px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(stat.value, x + tileWidth / 2, y + 76);
        ctx.fillStyle = palette.sub;
        ctx.font = "22px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(stat.label, x + tileWidth / 2, y + 118);
        ctx.textAlign = "left";
      });
      y += 180;
    }

    if (page.bars) {
      const { values, labels, highlightIndex, labelStep } = page.bars;
      const chartHeight = 300;
      const max = Math.max(1, ...values);
      const slot = CONTENT_WIDTH / values.length;
      const barWidth = Math.max(6, slot - 8);
      values.forEach((value, index) => {
        const h = Math.max(value > 0 ? 5 : 2, (value / max) * (chartHeight - 20));
        ctx.fillStyle =
          index === highlightIndex ? palette.accent : value > 0 ? palette.sub : palette.bar;
        roundedRect(
          ctx,
          HORIZONTAL_PADDING + index * slot + 4,
          y + chartHeight - h,
          barWidth,
          h,
          5,
        );
        ctx.fill();
        ctx.fillStyle = palette.faint;
        ctx.font = "17px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.textAlign = "center";
        if (index % labelStep === 0) {
          ctx.fillText(labels[index], HORIZONTAL_PADDING + index * slot + slot / 2, y + chartHeight + 32);
        }
        ctx.textAlign = "left";
      });
      y += chartHeight + 60;
    }

    if (page.hbars) {
      const max = Math.max(1, ...page.hbars.map((item) => item.value));
      page.hbars.forEach((item) => {
        ctx.fillStyle = palette.sub;
        ctx.font = "24px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(item.label, HORIZONTAL_PADDING, y + 8);
        const trackX = HORIZONTAL_PADDING + 120;
        const trackW = CONTENT_WIDTH - 260;
        ctx.fillStyle = palette.bar;
        roundedRect(ctx, trackX, y - 8, trackW, 16, 8);
        ctx.fill();
        ctx.fillStyle = palette.accent;
        const fillW = Math.max(item.value > 0 ? 4 : 0, (item.value / max) * trackW);
        if (fillW > 0) {
          roundedRect(ctx, trackX, y - 8, fillW, 16, 8);
          ctx.fill();
        }
        ctx.fillStyle = palette.text;
        ctx.font = "21px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.textAlign = "right";
        ctx.fillText(item.valueText, PAGE_WIDTH - HORIZONTAL_PADDING, y + 8);
        ctx.textAlign = "left";
        y += 62;
      });
      y += 16;
    }

    if (page.ranks) {
      page.ranks.forEach((row, index) => {
        ctx.fillStyle = index < 3 ? palette.accent : palette.faint;
        ctx.font = "700 26px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        if (row.showIndex) ctx.fillText(`${index + 1}`, HORIZONTAL_PADDING, y + 10);
        const textX = HORIZONTAL_PADDING + (row.showIndex ? 54 : 0);
        ctx.fillStyle = palette.bar;
        roundedRect(ctx, textX, y - 22, 48, 48, row.roundCover ? 24 : 10);
        ctx.fill();
        ctx.fillStyle = palette.text;
        ctx.font = "600 27px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(row.title, textX + 64, y + 2, CONTENT_WIDTH - 280);
        if (row.subtitle) {
          ctx.fillStyle = palette.sub;
          ctx.font = "20px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
          ctx.fillText(row.subtitle, textX + 64, y + 32, CONTENT_WIDTH - 280);
        }
        if (row.right) {
          ctx.fillStyle = palette.sub;
          ctx.font = "21px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
          ctx.textAlign = "right";
          ctx.fillText(row.right, PAGE_WIDTH - HORIZONTAL_PADDING, y + 10);
          ctx.textAlign = "left";
        }
        ctx.strokeStyle = palette.divider;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(HORIZONTAL_PADDING, y + 42);
        ctx.lineTo(PAGE_WIDTH - HORIZONTAL_PADDING, y + 42);
        ctx.stroke();
        y += 86;
      });
      y += 16;
    }

    if (page.devices) {
      if (page.footnote) {
        ctx.fillStyle = palette.accent;
        ctx.font = "600 22px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(page.footnote, HORIZONTAL_PADDING, y);
        y += 44;
      }
      page.devices.forEach((device) => {
        ctx.fillStyle = palette.text;
        ctx.font = "24px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(device.name, HORIZONTAL_PADDING, y, CONTENT_WIDTH - 220);
        ctx.fillStyle = palette.sub;
        ctx.font = "20px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.textAlign = "right";
        ctx.fillText(device.value, PAGE_WIDTH - HORIZONTAL_PADDING, y);
        ctx.textAlign = "left";
        y += 48;
      });
      y += 12;
    }

    if (page.highlights) {
      page.highlights.forEach((block) => {
        ctx.fillStyle = palette.bar;
        roundedRect(ctx, HORIZONTAL_PADDING, y - 22, CONTENT_WIDTH, 160, 24);
        ctx.fill();
        ctx.fillStyle = palette.accent;
        ctx.font = "600 20px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(block.label, HORIZONTAL_PADDING + 28, y + 10);
        ctx.fillStyle = palette.text;
        ctx.font = "700 30px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(block.title, HORIZONTAL_PADDING + 28, y + 52, CONTENT_WIDTH - 56);
        ctx.fillStyle = palette.sub;
        ctx.font = "21px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(block.description, HORIZONTAL_PADDING + 28, y + 92, CONTENT_WIDTH - 56);
        y += 184;
      });
    }

    if (page.notes) {
      page.notes.forEach((note) => {
        ctx.fillStyle = palette.accent;
        ctx.font = "26px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText("•", HORIZONTAL_PADDING, y + 4);
        ctx.fillStyle = palette.sub;
        ctx.font = "24px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        y = drawWrapped(ctx, note, HORIZONTAL_PADDING + 28, y, CONTENT_WIDTH - 28, 38);
        y += 20;
      });
    }
  }

  if (page.footnote && (!page.devices || !page.key.startsWith("composition"))) {
    ctx.fillStyle = palette.faint;
    ctx.font = "20px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    const footnoteY = page.copyrightNotice ? y + 24 : PAGE_HEIGHT - 72;
    y = drawWrapped(ctx, page.footnote, HORIZONTAL_PADDING, footnoteY, CONTENT_WIDTH, 30);
  }

  if (page.copyrightNotice) {
    y += 24;
    ctx.fillStyle = palette.faint;
    ctx.font = "16px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    drawWrapped(ctx, page.copyrightNotice, HORIZONTAL_PADDING, y, CONTENT_WIDTH, 25);
  }

  ctx.restore();
};

export const renderReportCanvas = (
  pages: ReportPage[],
  palettes: PagePalette[],
  includeAll: boolean,
): HTMLCanvasElement => {
  const canvas = document.createElement("canvas");
  canvas.width = PAGE_WIDTH;
  canvas.height = includeAll ? PAGE_HEIGHT * pages.length : PAGE_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const count = includeAll ? pages.length : 1;
  for (let i = 0; i < count; i++) {
    drawReportPage(ctx, pages[i], palettes[i % palettes.length], i * PAGE_HEIGHT);
  }
  return canvas;
};

export const downloadReportCanvas = (canvas: HTMLCanvasElement, fileName: string): Promise<void> =>
  new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("图片生成失败"));
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${fileName}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      resolve();
    }, "image/png");
  });
