import { useEffect, useState } from 'react'
import { api, type Doc } from './api'
import { t } from './i18n'
import { tex } from './render'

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
const KEEP = 60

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
          <img src={url} alt={label} draggable={false} decoding="async" />
          <span>{label}</span>
        </button>
      ))}
    </div>
  )
}

/** An equation of the paper on a strip of its page. */
export function PrintedEquation({ doc, at }: { doc: Doc; at: string }) {
  const block = at.startsWith('b:') ? doc.blocks[Number(at.slice(2))] : undefined
  if (block?.kind !== 'equation') return null
  const source = block.tex.join(' ').replace(/\\(?:tag|label)\{[^}]*\}/g, '')
  return <span className="printed-eq" aria-hidden="true">{source.trim() ? <span dangerouslySetInnerHTML={{ __html: tex(source, false) }} /> : block.image ? <img src={block.image} alt="" /> : null}</span>
}
