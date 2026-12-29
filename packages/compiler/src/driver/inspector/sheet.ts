// Contact sheets for a vision encoder: the long edge never exceeds 2048 px (a larger image is silently
// downsampled by the encoder and 12 px UI text turns to mush). A sheet is a fixed grid, 2 columns x 3 rows for a
// landscape window and 4 x 2 for a portrait one. The cell size comes from the grid alone: more frames than cells means
// more pages, never smaller cells. Every cell carries a 24 px black title bar with white text.
import { glyph, GLYPH_H } from "./sheet-font.ts";
import type { Raster } from "./png.ts";

export const SHEET_MAX = 2048;
export const BAR = 24;
export const SEP = 2;
const TEXT_SCALE = 2;

function textWidth(text: string, scale: number): number {
  let w = 0;
  for (const ch of text) {
    const g = glyph(ch);
    if (g) w += (g.w + 1) * scale;
  }
  return w;
}

export interface Layout {
  cols: number;
  rows: number;
  /** Frames per sheet. */
  per: number;
  /** The video area of one cell (the bar sits above it). */
  cellW: number;
  cellH: number;
  width: number;
  height: number;
}

/** Pick the grid from the window shape. Frames are never upscaled; a big window is scaled down to the grid's cell. */
export function chooseLayout(frameW: number, frameH: number): Layout {
  const landscape = frameW >= frameH;
  const cols = landscape ? 2 : 4, rows = landscape ? 3 : 2;
  const fit = Math.min(
    (SHEET_MAX - SEP * (cols + 1)) / (cols * frameW),
    (SHEET_MAX - SEP * (rows + 1) - BAR * rows) / (rows * frameH),
    1);
  const cellW = Math.max(1, Math.floor(frameW * fit)), cellH = Math.max(1, Math.floor(frameH * fit));
  return {
    cols, rows, per: cols * rows, cellW, cellH,
    width: cols * cellW + (cols + 1) * SEP,
    height: rows * (cellH + BAR) + (rows + 1) * SEP,
  };
}

export function paginate<T>(items: readonly T[], per: number): T[][] {
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += per) pages.push(items.slice(i, i + per));
  return pages;
}

/** Box (area) average. Exact copy when the size is unchanged. */
export function resize(src: Raster, dw: number, dh: number): Raster {
  if (src.w === dw && src.h === dh) return src;
  const out = new Uint8Array(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor(y * src.h / dh), y1 = Math.max(y0 + 1, Math.ceil((y + 1) * src.h / dh));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor(x * src.w / dw), x1 = Math.max(x0 + 1, Math.ceil((x + 1) * src.w / dw));
      let r = 0, g = 0, b = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const i = (sy * src.w + sx) * 4;
          r += src.data[i]!; g += src.data[i + 1]!; b += src.data[i + 2]!;
        }
      }
      const n = (y1 - y0) * (x1 - x0), o = (y * dw + x) * 4;
      out[o] = Math.round(r / n); out[o + 1] = Math.round(g / n); out[o + 2] = Math.round(b / n); out[o + 3] = 255;
    }
  }
  return { w: dw, h: dh, data: out };
}

function fill(r: Raster, x: number, y: number, w: number, h: number, rgb: number): void {
  const R = (rgb >> 16) & 255, G = (rgb >> 8) & 255, B = rgb & 255;
  for (let yy = Math.max(0, y); yy < Math.min(r.h, y + h); yy++) {
    for (let xx = Math.max(0, x); xx < Math.min(r.w, x + w); xx++) {
      const i = (yy * r.w + xx) * 4;
      r.data[i] = R; r.data[i + 1] = G; r.data[i + 2] = B; r.data[i + 3] = 255;
    }
  }
}

/** White text, clipped to the box `[x, x + maxW)`. Returns the end of the drawn run. */
export function drawText(r: Raster, x: number, y: number, maxW: number, text: string, rgb = 0xffffff, scale = TEXT_SCALE): number {
  let at = x;
  for (const ch of text) {
    const g = glyph(ch);
    if (!g) continue;
    const advance = (g.w + 1) * scale;
    if (at + advance > x + maxW) break;
    for (let row = 0; row < GLYPH_H; row++) {
      const cells = g.rows[row]!;
      for (let col = 0; col < g.w; col++) {
        if (cells[col] === "#") fill(r, at + col * scale, y + row * scale, scale, scale, rgb);
      }
    }
    at += advance;
  }
  return at;
}

export function pad(n: number, width: number): string {
  let s = String(Math.max(0, Math.round(n)));
  while (s.length < width) s = "0" + s;
  return s;
}

/** `#NNN  +TTTTms  <action -> @eK>  [⚠️ ANOMALY]`. */
export function titleText(n: number, atMs: number, action: string, anomaly: boolean): string {
  return "#" + pad(n, 3) + "  +" + pad(atMs, 4) + "ms  " + action + (anomaly ? "  [⚠️ ANOMALY]" : "");
}

export interface Cell {
  frame: Raster;
  title: string;
}

/** Cell `i` (row-major) of the grid: its top-left corner, bar included. */
export function cellOrigin(l: Layout, i: number): { x: number; y: number } {
  const col = i % l.cols, row = Math.floor(i / l.cols);
  return { x: SEP + col * (l.cellW + SEP), y: SEP + row * (l.cellH + BAR + SEP) };
}

export function renderSheet(l: Layout, cells: readonly Cell[]): Raster {
  if (cells.length > l.per) throw Error("Too many frames for one sheet");
  const sheet: Raster = { w: l.width, h: l.height, data: new Uint8Array(l.width * l.height * 4) };
  fill(sheet, 0, 0, l.width, l.height, 0x808080);
  for (let i = 0; i < cells.length; i++) {
    const { x, y } = cellOrigin(l, i);
    const cell = cells[i]!;
    fill(sheet, x, y, l.cellW, BAR + l.cellH, 0x000000);
    // Double-size text unless the title would not fit the cell; then single size rather than a cut-off title.
    const scale = textWidth(cell.title, TEXT_SCALE) <= l.cellW - 12 ? TEXT_SCALE : 1;
    drawText(sheet, x + 6, y + Math.floor((BAR - GLYPH_H * scale) / 2), l.cellW - 12, cell.title, 0xffffff, scale);
    // Keep the aspect when a frame is not the size the grid was chosen for.
    const fit = Math.min(l.cellW / cell.frame.w, l.cellH / cell.frame.h);
    const w = Math.max(1, Math.min(l.cellW, Math.floor(cell.frame.w * fit)));
    const h = Math.max(1, Math.min(l.cellH, Math.floor(cell.frame.h * fit)));
    const scaled = resize(cell.frame, w, h);
    const ox = x + Math.floor((l.cellW - w) / 2), oy = y + BAR;
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        const s = (yy * w + xx) * 4, d = ((oy + yy) * sheet.w + ox + xx) * 4;
        sheet.data[d] = scaled.data[s]!; sheet.data[d + 1] = scaled.data[s + 1]!; sheet.data[d + 2] = scaled.data[s + 2]!; sheet.data[d + 3] = 255;
      }
    }
  }
  return sheet;
}
