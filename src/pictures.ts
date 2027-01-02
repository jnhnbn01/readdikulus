/** Pictures of a paper: `data:` URLs, or addresses under which Rust gives one out of the paper's file (`pictures.rs`). */

export const isPicture = (src: string) => /^(data:image\/|rdpic:)/.test(src)

export const isDrawing = (src: string) => /^data:image\/svg|^rdpic:.*\/svg/.test(src)

/** Its width and height, when the address tells them, so that its place is kept until it is there. */
export function pictureSize(src: string): [number, number] | null {
  const m = /^rdpic:.*\/(\d+)x(\d+)\/[^/]+$/.exec(src)
  return m && Number(m[1]) && Number(m[2]) ? [Number(m[1]), Number(m[2])] : null
}

/** The same picture, no longer than `most` pixels: some papers hold one of 10,000, which takes half a gigabyte and seconds to draw. */
export function fitting(src: string, most = 2000): string {
  const size = pictureSize(src)
  return size && !isDrawing(src) && Math.max(...size) > most * 1.2 ? `${src}?most=${most}` : src
}

/** Loaded, and allowed to be drawn on a canvas that is read out again. */
export async function loadPicture(src: string): Promise<HTMLImageElement> {
  const img = new Image()
  img.decoding = 'async'
  if (src.startsWith('rdpic:')) img.crossOrigin = 'anonymous'
  img.src = src
  await img.decode()
  return img
}
