// Pictures of a part of a PDF page: link previews, and figures, tables and equations to copy or enlarge.

import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { boxIn, type Rect } from './pdfGeometry'
import { isDrawing, loadPicture } from './pictures'

/** Longest side of a picture, so a poster-size page can't exhaust memory. */
const MAX_SIDE = 4096

export async function cropPage(pdf: PDFDocumentProxy, pageIndex: number, rect: Rect, wantedScale: number): Promise<HTMLCanvasElement> {
  const page = await pdf.getPage(pageIndex + 1)
  const scale = Math.min(wantedScale, MAX_SIDE / Math.max(rect[2] - rect[0], rect[3] - rect[1], 1))
  const [x0, y0, x1, y1] = boxIn(page.getViewport({ scale }), rect)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(x1 - x0))
  canvas.height = Math.max(1, Math.round(y1 - y0))
  const viewport = page.getViewport({ scale, offsetX: -x0, offsetY: -y0 })
  // 0: without the PDF's own annotations (link boxes).
  await page.render({ canvas, viewport, background: '#fff', annotationMode: 0 }).promise
  return canvas
}

/** Bounds of what is drawn, in canvas pixels, or null for an empty picture. */
export function inkBounds(canvas: HTMLCanvasElement): { x: number; y: number; w: number; h: number } | null {
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const { width: w, height: h } = canvas
  const px = ctx.getImageData(0, 0, w, h).data
  let x0 = w
  let y0 = h
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      if (px[i]! > 246 && px[i + 1]! > 246 && px[i + 2]! > 246) continue
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
  }
  return x1 < x0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

/** `rect` without the empty paper around its content; null when there is nothing in it. */
export async function trimToInk(pdf: PDFDocumentProxy, pageIndex: number, rect: Rect): Promise<Rect | null> {
  const canvas = await cropPage(pdf, pageIndex, rect, 1)
  const b = inkBounds(canvas)
  if (!b) return null
  const sx = (rect[2] - rect[0]) / canvas.width
  const sy = (rect[3] - rect[1]) / canvas.height
  const pad = 3
  return [
    Math.max(rect[0], rect[0] + b.x * sx - pad),
    Math.max(rect[1], rect[3] - (b.y + b.h) * sy - pad),
    Math.min(rect[2], rect[0] + (b.x + b.w) * sx + pad),
    Math.min(rect[3], rect[3] - b.y * sy + pad),
  ]
}

/** Longest side given to a drawing that has no pixels of its own. */
const SVG_SIDE = 2400

/** A saved picture of any format as PNG, the one format the clipboard takes, on white paper. */
export async function pictureToPng(src: string): Promise<Blob> {
  const img = await loadPicture(src)
  const w = img.naturalWidth || 800
  const h = img.naturalHeight || 600
  const scale = isDrawing(src) ? SVG_SIDE / Math.max(w, h) : 1
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w * scale))
  canvas.height = Math.max(1, Math.round(h * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no canvas')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  return toPng(canvas)
}

export const toPng = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('empty picture'))), 'image/png'))
