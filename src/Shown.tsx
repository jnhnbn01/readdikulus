import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, type Doc } from './api'
import { t } from './i18n'
import { tex } from './render'
import { fitting } from './pictures'

/** "Figure 3" or "Table 4" in any of the ways it is written, as the paper's own captions begin. */
const NAMED = /\b(Fig(?:ure)?s?\.?|Tab(?:le)?s?\.?)\s*(\d+)|(그림|표|図|图|表)\s*(\d+)/gi
export function namedIn(text: string, most = 2): string[] {
  const found = new Set<string>()
  for (const m of text.matchAll(NAMED)) {
    const word = (m[1] ?? m[3])!
    found.add(`${/^(f|그림|図|图)/i.test(word) ? 'Figure' : 'Table'} ${m[2] ?? m[4]}`)
    if (found.size >= most) break
  }
  return [...found]
}

const cuts = new Map<string, Promise<string | null>>()
const KEEP = 120

function pictureOf(doc: Doc, label: string): Promise<string | null> {
  const key = `${doc.id}|${label}`
  let cut = cuts.get(key)
  if (cut) return cut
  const begins = new RegExp(`^${label.replace(' ', '\\s*')}(?!\\d)`, 'i')
  const inText = () => {
    const b = doc.blocks.find(b => b.kind === 'figure' && begins.test(b.caption?.sentences[0]?.trim() ?? ''))
    return (b?.kind === 'figure' && b.images[0]) || null
  }
  cut = api.paperFloat(doc.id, label, 760).then(url => url ?? inText(), inText)
  cuts.set(key, cut)
  if (cuts.size > KEEP) cuts.delete(cuts.keys().next().value!)
  return cut
}

/** The picture of one figure or table, fetched once its place can be seen. */
export function usePicture(doc: Doc, label: string) {
  const box = useRef<HTMLButtonElement>(null)
  const [got, setGot] = useState<{ key: string; url: string | null }>({ key: '', url: null })
  const key = `${doc.id}|${label}`
  useEffect(() => {
    if (!box.current) return
    let live = true
    const watch = new IntersectionObserver(seen => {
      if (!seen.some(s => s.isIntersecting)) return
      watch.disconnect()
      void pictureOf(doc, label).then(url => live && setGot({ key, url }))
    }, { rootMargin: '160px' })
    watch.observe(box.current)
    return () => {
      live = false
      watch.disconnect()
    }
  }, [doc, label, key])
  return { box, url: got.key === key ? got.url : null }
}

/** What is being talked about, as the paper prints it: a figure or a table, right where it is named. Nothing when it isn't found. */
export function Shown({ doc, labels, onJump }: { doc: Doc | null | undefined; labels: string[]; onJump?: (target: string) => void }) {
  const key = labels.join('|')
  const [got, setGot] = useState<{ key: string; list: [string, string][] }>({ key: '', list: [] })
  useEffect(() => {
    if (!doc || !key) return
    let live = true
    void Promise.all(key.split('|').map(async l => [l, await pictureOf(doc, l)] as const)).then(
      all => live && setGot({ key, list: all.filter((x): x is [string, string] => !!x[1]) })
    )
    return () => void (live = false)
  }, [doc, key])
  if (got.key !== key || !got.list.length) return null
  return (
    <div className={`shown${got.list.length > 1 ? ' two' : ''}`}>
      {got.list.map(([label, url]) => (
        <button key={label} type="button" onClick={e => { e.stopPropagation(); onJump?.(`ref:${label}`) }} title={t('Go to {place}', { place: label })}>
          <img src={fitting(url, 1400)} alt={label} draggable={false} decoding="async" />
          <span>{label}</span>
        </button>
      ))}
    </div>
  )
}

/** An equation of the paper on a strip of its page, drawn smaller where it would not fit. One with colours of its own, like a
 * picture, keeps the white it was set for. */
export function PrintedEquation({ doc, at }: { doc: Doc; at: string }) {
  const box = useRef<HTMLSpanElement>(null)
  const block = at.startsWith('b:') ? doc.blocks[Number(at.slice(2))] : undefined
  const source = block?.kind === 'equation' ? block.tex.join(' ').replace(/\\(?:tag|label)\{[^}]*\}/g, '').trim() : ''
  useLayoutEffect(() => {
    const el = box.current
    const math = el?.firstElementChild as HTMLElement | null
    if (!el || !math || !source) return
    const fit = () => {
      math.style.fontSize = ''
      const room = el.clientWidth - parseFloat(getComputedStyle(el).paddingLeft) * 2
      const wide = math.scrollWidth
      // Smaller than this nobody reads it: then its end fades out.
      const share = room > 0 && wide > room ? Math.max(0.58, room / wide) : 1
      math.style.fontSize = share < 1 ? `${(share * 100).toFixed(1)}%` : ''
      math.classList.toggle('cut', math.scrollWidth > room + 2)
    }
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(el)
    return () => watch.disconnect()
  }, [source])
  if (block?.kind !== 'equation' || (!source && !block.image)) return null
  return <span className={`printed-eq${source && !/\\color/.test(source) ? '' : ' pic'}`} ref={box} aria-hidden="true">{source ? <span dangerouslySetInnerHTML={{ __html: tex(source, false) }} /> : <img src={block.image} alt="" />}</span>
}
