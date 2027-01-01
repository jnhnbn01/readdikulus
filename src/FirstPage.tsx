import { useEffect, useRef, useSyncExternalStore } from 'react'
import { api } from './api'

/** Pages drawn so far, the last used last: null for a paper whose PDF is not on this Mac. */
const drawn = new Map<string, string | null>()
const KEEP = 400
const asked = new Set<string>()
const listeners = new Set<() => void>()
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
function ask(key: string, docId: string, attachment: string | null, width: number, arxivId?: string, page?: number) {
  if (asked.has(key)) return
  asked.add(key)
  const web = () => (arxivId ? fromWeb(arxivId, width > 400 ? 900 : 420) : null)
  const got = docId || attachment ? api.paperPage(docId, attachment, width, page).then(url => url ?? web()) : Promise.resolve(web())
  got.then(
    url => {
      drawn.set(key, url)
      const oldest = drawn.size > KEEP ? drawn.keys().next().value : undefined
      if (oldest !== undefined) {
        drawn.delete(oldest)
        asked.delete(oldest)
      }
      listeners.forEach(f => f())
    },
    () => asked.delete(key)
  )
}
/** One that is only on the web: without the arXiv stamp at its left and its empty margins, and no larger than it is shown. */
async function trimmed(url: string, width: number): Promise<string> {
  const img = new Image()
  img.src = url
  await img.decode()
  const [w, h] = [img.naturalWidth, img.naturalHeight]
  // Where there is ink, looked for in a small copy.
  const k = 200 / w
  const look = new OffscreenCanvas(200, Math.max(1, Math.round(h * k)))
  const c = look.getContext('2d', { willReadFrequently: true })!
  c.drawImage(img, 0, 0, look.width, look.height)
  const px = c.getImageData(0, 0, look.width, look.height).data
  const stamp = Math.round(look.width * 0.066)
  let [x0, y0, x1, y1] = [look.width, look.height, 0, 0]
  for (let y = 0; y < look.height; y++)
    for (let x = stamp; x < look.width; x++) {
      const i = (y * look.width + x) * 4
      if (px[i]! + px[i + 1]! + px[i + 2]! > 720) continue
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      y0 = Math.min(y0, y)
      y1 = Math.max(y1, y)
    }
  if (x1 - x0 < 40 || y1 - y0 < 40) [x0, y0, x1, y1] = [stamp, 0, look.width, look.height]
  const [sx, sy, sw, sh] = [(x0 - 1) / k, (y0 - 1) / k, (x1 - x0 + 3) / k, (y1 - y0 + 3) / k]
  const out = document.createElement('canvas')
  out.width = width
  out.height = Math.round((sh / sw) * width)
  const o = out.getContext('2d')!
  o.fillStyle = '#fff'
  o.fillRect(0, 0, out.width, out.height)
  o.imageSmoothingQuality = 'high'
  o.drawImage(img, sx, sy, sw, sh, 0, 0, out.width, out.height)
  return out.toDataURL('image/jpeg', 0.86)
}
/** A few at a time: a list asks for many at once. */
let busy = 0
const line: (() => void)[] = []
async function fromWeb(arxivId: string, width: number): Promise<string | null> {
  if (busy >= 4) await new Promise<void>(go => line.push(go))
  busy++
  try {
    const url = await api.paperFront(arxivId)
    return url && (await trimmed(url, width))
  } finally {
    busy--
    line.shift()?.()
  }
}
/** The first page of an arXiv paper found in a list. Until it is there, and when there is no picture of it, an empty sheet. */
export const FoundPage = ({ arxivId }: { arxivId: string | null }) =>
  arxivId ? <FirstPage docId="" arxivId={arxivId} mark="arXiv" /> : <FirstPage docId="" mark="" />

/**
 * A paper's first page, as one knows it: title, authors, teaser. Until it is there, and for a paper whose PDF is not on this Mac,
 * its place holds `mark`, such as the venue. Drawn only once it can be seen. `large` is for where it can be read.
 */
export function FirstPage({ docId, attachment = null, mark = '', large = false, arxivId, page }: { docId: string; arxivId?: string; /** Another page than the first. */ page?: number; attachment?: string | null; mark?: string; large?: boolean }) {
  const key = `${docId}|${arxivId ?? ''}|${large ? 'l' : 's'}${page ? `p${page}` : ''}`
  const url = useSyncExternalStore(subscribe, () => drawn.get(key))
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (url || !box.current) return
    // It had no PDF then; it may have one now.
    if (drawn.get(key) === null) {
      if (!docId) return
      asked.delete(key)
    }
    const watch = new IntersectionObserver(seen => {
      if (!seen.some(s => s.isIntersecting)) return
      watch.disconnect()
      ask(key, docId, attachment, large ? 640 : 240, arxivId, page)
    }, { rootMargin: '200px' })
    watch.observe(box.current)
    return () => watch.disconnect()
  }, [key, docId, attachment, large, arxivId, page, !url])
  return (
    <span ref={box} className={`page1${url ? ' drawn' : ''}`} aria-hidden="true">
      {url ? <img src={url} alt="" draggable={false} decoding="async" /> : <i>{mark}</i>}
    </span>
  )
}
