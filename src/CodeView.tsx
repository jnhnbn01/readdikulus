import { AskLogo } from './BlockCopy'
// The lines of a paper's repository: a few of them in a link, or a whole file to walk around in.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api, errorText, type CodeFound, type CodeMap, type CodePart, type CodeTree, type Lang } from './api'
import { closeFile, goInCode, openFile, placeOf, useCodeView, type CodeSpot } from './aids'
import { askAboutBlock } from './BlockCopy'
import { Note } from './GuidePanel'
import { highlightCode } from './highlightCode'
import { ChevronRightIcon, CloseIcon, ExternalIcon } from './Icons'
import { t } from './i18n'

const extensionOf = (path: string) => path.split('.').pop()?.toLowerCase() ?? ''
const fileOf = (path: string) => path.split('/').pop() ?? path

/** A file's lines as HTML. Coloured whole, so a comment or string that starts above the lines shown is still one. */
export function useLines(file: string, path: string, names?: ReadonlySet<string>): string[] {
  return useMemo(() => {
    let open = ''
    return highlightCode(file, extensionOf(path), names)
      .split('\n')
      .map(l => {
        const line = open + l
        // A colour that runs over the line's end is closed here and opened again below.
        for (const m of l.matchAll(/<span class="[^"]*">|<\/span>/g)) open = m[0] === '</span>' ? '' : m[0]
        return open ? `${line}</span>` : line
      })
  }, [file, path, names])
}

type Layer = { add(r: Range): void; clear(): void }
/** Paints every occurrence of some words in the code, without touching its elements. */
function paint(name: string, root: HTMLElement | null, words: string[]) {
  const registry = (window as unknown as { CSS?: { highlights?: { get(n: string): Layer | undefined; set(n: string, h: Layer): void } } }).CSS?.highlights
  const Ctor = (window as unknown as { Highlight?: new () => Layer }).Highlight
  if (!registry || !Ctor) return
  if (!registry.get(name)) registry.set(name, new Ctor())
  const layer = registry.get(name)!
  layer.clear()
  if (!root || !words.length) return
  for (const line of root.querySelectorAll('.at > code')) {
    const nodes: Text[] = []
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) nodes.push(walker.currentNode as Text)
    const text = nodes.map(n => n.data).join('')
    const place = (at: number): [Text, number] => {
      for (const n of nodes) {
        if (at <= n.length) return [n, at]
        at -= n.length
      }
      const last = nodes[nodes.length - 1]!
      return [last, last.length]
    }
    for (const w of words) {
      for (let i = text.indexOf(w); i >= 0; i = text.indexOf(w, i + w.length)) {
        // `x` is not the x of `max`.
        if ((/\w/.test(w[0]!) && /\w/.test(text[i - 1] ?? '')) || (/\w/.test(w.at(-1)!) && /\w/.test(text[i + w.length] ?? ''))) continue
        const range = document.createRange()
        range.setStart(...place(i))
        range.setEnd(...place(i + w.length))
        layer.add(range)
      }
    }
  }
}

/** Shows which names in the code stand for the paper's symbols; the one pointed at stands out. */
export function useTerms(root: React.RefObject<HTMLElement | null>, words: string[], strong: string | null, redraw: unknown) {
  const all = words.join('\n')
  useEffect(() => {
    paint('cl-term', root.current, all ? all.split('\n') : [])
    paint('cl-term-on', root.current, strong ? [strong] : [])
    return () => {
      paint('cl-term', null, [])
      paint('cl-term-on', null, [])
    }
  }, [root, all, strong, redraw])
}

/** A piece of a file, moved left by the indentation all its lines share. */
export function Lines({ lines, from, to, on }: { lines: string[]; from: number; to: number; on: (n: number) => boolean }) {
  const shown = useMemo(() => {
    const piece = lines.slice(from - 1, to)
    const indents = piece.map(l => /^(?:<span[^>]*>)?([\t ]*)(?=[^\t ])/.exec(l)).filter(m => m && !m.input.startsWith('</span>', m[0].length)).map(m => m![1]!.length)
    const shared = indents.length ? Math.min(...indents) : 0
    return shared ? piece.map(l => l.replace(new RegExp(`^(<span[^>]*>)?[\\t ]{0,${shared}}`), '$1')) : piece
  }, [lines, from, to])
  return (
    <>
      {shown.map((l, i) => (
        <div key={from + i} data-l={from + i} className={on(from + i) ? 'at' : ''}>
          <i>{from + i}</i>
          <code dangerouslySetInnerHTML={{ __html: l || ' ' }} />
        </div>
      ))}
    </>
  )
}

/** The files and functions of the repository, read once per paper and commit. */
const trees = new Map<string, Promise<CodeTree>>()
export function useTree(docId: string, lang: Lang, map: CodeMap, wanted: boolean) {
  const key = `${docId}|${map.repo}|${map.commit}`
  const [state, setState] = useState<{ key: string; tree: CodeTree | null; error: string | null }>({ key: '', tree: null, error: null })
  const [again, setAgain] = useState(0)
  useEffect(() => {
    if (!wanted) return
    let off = false
    let read = trees.get(key)
    if (!read) trees.set(key, (read = api.codeTree(docId, lang)))
    read.then(
      tree => !off && setState({ key, tree, error: null }),
      e => {
        trees.delete(key)
        if (!off) setState({ key, tree: null, error: errorText(e) })
      }
    )
    return () => void (off = true)
  }, [key, docId, lang, wanted, again])
  const now = state.key === key ? state : { tree: null, error: null }
  return { tree: now.tree, error: now.error, retry: () => setAgain(n => n + 1) }
}

/** Selected code can be asked about, with the lines it is from. */
function useSelectedCode(root: React.RefObject<HTMLElement | null>) {
  const [picked, setPicked] = useState<{ from: number; to: number; text: string } | null>(null)
  useEffect(() => {
    const read = () => {
      const sel = window.getSelection()
      const el = root.current
      if (!sel || sel.isCollapsed || !el || !el.contains(sel.anchorNode) || !el.contains(sel.focusNode)) return setPicked(null)
      const line = (n: Node | null) => Number((n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>('[data-l]')?.dataset.l ?? 0)
      const ends = [line(sel.anchorNode), line(sel.focusNode)].filter(Boolean)
      if (ends.length < 2 || !sel.toString().trim()) return setPicked(null)
      setPicked({ from: Math.min(...ends), to: Math.max(...ends), text: sel.toString() })
    }
    document.addEventListener('selectionchange', read)
    return () => document.removeEventListener('selectionchange', read)
  }, [root])
  return picked
}

export function askAboutCode(path: string, from: number, to: number, text: string) {
  askAboutBlock({
    question: t('Explain what this code does, and which part of the paper it carries out.'),
    quote: `${path}:${from}${to > from ? `-${to}` : ''}\n\n${text.length > 6000 ? `${text.slice(0, 6000)}\n…` : text}`,
  })
}

const CHUNK = 80

/** One file. Lines the paper is linked to say so above them; a name goes to its definition. */
function File({ docId, lang, map, spot, names, onJump, onName }: { docId: string; lang: Lang; map: CodeMap; spot: CodeSpot; names: ReadonlySet<string>; onJump: (target: string) => void; onName: (name: string, line: number) => void }) {
  const [text, setText] = useState<{ path: string; file: string } | null>(() => (map.files[spot.path] === undefined ? null : { path: spot.path, file: map.files[spot.path]! }))
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const file = text?.path === spot.path ? text.file : null
  useEffect(() => {
    if (file !== null) return
    let off = false
    setError(null)
    const kept = map.files[spot.path]
    if (kept !== undefined) return setText({ path: spot.path, file: kept })
    api.codeFile(docId, lang, spot.path).then(
      f => !off && setText({ path: spot.path, file: f }),
      e => !off && setError(errorText(e))
    )
    return () => void (off = true)
  }, [docId, lang, spot.path, file, map])
  const lines = useLines(file ?? '', spot.path, names)
  const links = useMemo(() => {
    const at = new Map<number, { what: string; key: string; to: number }[]>()
    for (const l of map.links) if (l.path === spot.path) at.set(l.from, [...(at.get(l.from) ?? []), { what: l.what, key: l.at.key, to: l.to }])
    return at
  }, [map, spot.path])
  const linked = useMemo(() => {
    const out = new Set<number>()
    for (const [from, list] of links) for (const l of list) for (let n = from; n <= l.to; n++) out.add(n)
    return out
  }, [links])
  useLayoutEffect(() => {
    if (file === null) return
    const el = box.current
    const line = el?.querySelector<HTMLElement>(`[data-l="${Math.max(1, spot.from)}"]`)
    if (!el || !line) return
    if (!spot.from) el.scrollTop = 0
    else line.scrollIntoView({ block: 'start' })
    if (spot.from) el.scrollTop -= Math.min(120, el.clientHeight / 4)
  }, [file, spot])
  const picked = useSelectedCode(box)
  if (error) return <p className="gd-error">{error}</p>
  if (file === null) return <div className="cv-wait" />
  const rows: { from: number; to: number }[] = []
  for (let n = 1; n <= lines.length; n += CHUNK) rows.push({ from: n, to: Math.min(lines.length, n + CHUNK - 1) })
  const here = (n: number) => spot.from > 0 && n >= spot.from && n <= spot.to
  return (
    <>
      <div
        ref={box}
        className="cl-code cv-file"
        onClick={e => {
          const def = (e.target as HTMLElement).closest<HTMLElement>('.rm-tok-def')
          if (def && window.getSelection()?.isCollapsed) onName(def.textContent!, Number(def.closest<HTMLElement>('[data-l]')?.dataset.l ?? 0))
        }}
      >
        <pre>
          {rows.map(r => {
            // Split where a passage of the paper is named above its lines.
            const starts = [...links.keys()].filter(n => n > r.from && n <= r.to).sort((a, b) => a - b)
            const cuts = [r.from, ...starts]
            return (
              <section key={r.from} style={{ containIntrinsicHeight: `auto ${(r.to - r.from + 1) * 18.4}px` }}>
                {cuts.map((from, i) => (
                  <div key={from} className="cv-run">
                    {links.get(from)?.map(l => (
                      <button key={l.key} type="button" className="cv-paper" onClick={() => onJump(placeOf(l.key))} title={t('Show it in the paper')}>
                        ← <Note text={l.what} />
                      </button>
                    ))}
                    {lines.slice(from - 1, (cuts[i + 1] ?? r.to + 1) - 1).map((l, k) => {
                      const n = from + k
                      return (
                        <div key={n} data-l={n} className={`${here(n) ? 'here ' : ''}${linked.has(n) ? 'linked' : ''}`}>
                          <i>{n}</i>
                          <code dangerouslySetInnerHTML={{ __html: l || ' ' }} />
                        </div>
                      )
                    })}
                  </div>
                ))}
              </section>
            )
          })}
        </pre>
      </div>
      {picked && (
        <button type="button" className="cv-ask" title={t('Ask about the selected code')} aria-label={t('Ask about the selected code')} onMouseDown={e => e.preventDefault()} onClick={() => askAboutCode(spot.path, picked.from, picked.to, picked.text)}>
          <AskLogo size={17} />
        </button>
      )}
    </>
  )
}

const Rows = ({ list, onOpen }: { list: CodeFound[]; onOpen: (s: CodeSpot) => void }) => (
  <ul className="cv-rows">
    {list.map(f => (
      <li key={`${f.path}:${f.line}`}>
        <button type="button" onClick={() => onOpen({ path: f.path, from: f.line, to: f.line })} title={`${f.path}:${f.line}`}>
          <small>
            {fileOf(f.path)}:{f.line}
          </small>
          <code>{f.text}</code>
        </button>
      </li>
    ))}
  </ul>
)

/** The repository, to be walked around in: the order a run goes through it, its files, names and words. */
export function CodeBrowser({ docId, lang, map, onJump }: { docId: string; lang: Lang; map: CodeMap; onJump: (target: string) => void }) {
  const view = useCodeView(docId)
  const spot = view.been[view.at] ?? null
  const { tree, error, retry } = useTree(docId, lang, map, true)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<{ query: string; list: CodeFound[] } | null>(null)
  /** A name that was clicked and leads to more than one place. */
  const [name, setName] = useState<{ name: string; parts: CodePart[]; uses: CodeFound[] | null } | null>(null)
  const byName = useMemo(() => {
    const out = new Map<string, CodePart[]>()
    for (const p of tree?.parts ?? []) if (/^\w+$/.test(p.name)) out.set(p.name, [...(out.get(p.name) ?? []), p])
    return out
  }, [tree])
  const names = useMemo(() => new Set(byName.keys()), [byName])
  const open = (s: CodeSpot) => {
    setName(null)
    openFile(docId, s)
  }
  const q = query.trim()
  useEffect(() => {
    if (q.length < 2) return
    let off = false
    const timer = window.setTimeout(() => {
      api.codeSearch(docId, lang, q, false).then(list => !off && setFound({ query: q, list }), () => {})
    }, 220)
    return () => {
      off = true
      window.clearTimeout(timer)
    }
  }, [q, docId, lang])
  useEffect(() => setName(null), [spot])
  const follow = (n: string, line: number) => {
    const parts = byName.get(n) ?? []
    const elsewhere = parts.filter(p => p.path !== spot?.path || p.from !== line)
    // On its own definition, the interesting thing is who uses it.
    if (elsewhere.length === 1 && elsewhere.length === parts.length) return open(elsewhere[0]!)
    setName({ name: n, parts: elsewhere, uses: null })
    const isDefinition = (f: CodeFound) => parts.some(p => p.path === f.path && p.from === f.line)
    api.codeSearch(docId, lang, n, true).then(
      uses => setName(now => (now?.name === n ? { ...now, uses: uses.filter(f => !isDefinition(f)) } : now)),
      () => {}
    )
  }
  if (error)
    return (
      <div className="gd-empty">
        <p className="gd-error">{error}</p>
        <button type="button" className="tr-easy" onClick={retry}>
          {t('Try again')}
        </button>
      </div>
    )
  if (spot)
    return (
      <div className="cv">
        <div className="cv-head">
          <button type="button" className="ann-card-icon-btn cv-back" onClick={() => goInCode(docId, -1)} title={t('Back')} aria-label={t('Back')}>
            <ChevronRightIcon size={13} />
          </button>
          <button type="button" className="ann-card-icon-btn" disabled={view.at >= view.been.length - 1} onClick={() => goInCode(docId, 1)} title={t('Forward')} aria-label={t('Forward')}>
            <ChevronRightIcon size={13} />
          </button>
          <span className="cv-path" title={spot.path}>
            {spot.path.includes('/') && <small>{spot.path.slice(0, spot.path.lastIndexOf('/') + 1)}</small>}
            {fileOf(spot.path)}
          </span>
          <button type="button" className="ann-card-icon-btn" onClick={() => void api.openExternalUrl(githubUrl(map, spot)).catch(() => {})} title={t('Open on GitHub')} aria-label={t('Open on GitHub')}>
            <ExternalIcon size={12} />
          </button>
          <button type="button" className="ann-card-icon-btn" onClick={() => closeFile(docId)} title={t('All files')} aria-label={t('All files')}>
            <CloseIcon size={12} />
          </button>
        </div>
        <File key={spot.path} docId={docId} lang={lang} map={map} spot={spot} names={names} onJump={onJump} onName={follow} />
        {name && (
          <div className="cv-name">
            <div>
              <code>{name.name}</code>
              <button type="button" className="ann-card-icon-btn" onClick={() => setName(null)} title={t('Close')} aria-label={t('Close')}>
                <CloseIcon size={11} />
              </button>
            </div>
            {name.parts.length > 0 && <h4>{t('Defined here')}</h4>}
            <Rows list={name.parts.map(p => ({ path: p.path, line: p.from, text: p.head }))} onOpen={s => open(partSpot(name.parts, s))} />
            {name.uses && name.uses.length > 0 && <h4>{t('Used here ({n})', { n: name.uses.length })}</h4>}
            {name.uses && <Rows list={name.uses.slice(0, 80)} onOpen={open} />}
            {name.uses?.length === 0 && !name.parts.length && <p>{t('Not used anywhere else')}</p>}
          </div>
        )}
      </div>
    )
  const low = q.toLowerCase()
  const parts = q ? (tree?.parts.filter(p => p.name.toLowerCase().includes(low)).slice(0, 12) ?? []) : []
  const files = tree?.files.filter(([p]) => !q || p.toLowerCase().includes(low)) ?? []
  const linkedFiles = new Set(map.links.map(l => l.path))
  const lines = q.length >= 2 && found?.query === q ? found.list : []
  return (
    <div className="cv-list">
      <input className="cv-search" value={query} onChange={e => setQuery(e.target.value)} placeholder={t('Find a file, a function or text')} aria-label={t('Find a file, a function or text')} spellCheck={false} autoCapitalize="off" autoCorrect="off" />
      {!q && map.flow.length > 0 && (
        <section>
          <h3>{t('The order the code runs in')}</h3>
          <ol className="cv-flow">
            {map.flow.map(s => (
              <li key={`${s.path}:${s.from}`}>
                <button type="button" onClick={() => open({ path: s.path, from: s.from, to: s.to })}>
                  <Note text={s.what} />
                  <code>
                    {fileOf(s.path)} · {s.name}
                  </code>
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}
      {parts.length > 0 && (
        <section>
          <h3>{t('Functions')}</h3>
          <Rows list={parts.map(p => ({ path: p.path, line: p.from, text: p.head }))} onOpen={s => open(partSpot(parts, s))} />
        </section>
      )}
      {files.length > 0 && (
        <section>
          <h3>{t('Files')}</h3>
          <Files files={files} linked={linkedFiles} flat={!!q} onOpen={path => open({ path, from: 0, to: 0 })} />
        </section>
      )}
      {lines.length > 0 && (
        <section>
          <h3>{t('In the text ({n})', { n: lines.length })}</h3>
          <Rows list={lines.slice(0, 80)} onOpen={open} />
        </section>
      )}
      {!tree && <p className="cv-note">{t('Downloading the repository…')}</p>}
      {tree && q && !parts.length && !files.length && !lines.length && found?.query === q && <p className="cv-note">{t('Nothing found')}</p>}
    </div>
  )
}

/** A function's whole span, for the row that names its first line. */
const partSpot = (parts: CodePart[], s: CodeSpot): CodeSpot => ({ ...s, to: parts.find(p => p.path === s.path && p.from === s.from)?.to ?? s.to })

/** Files under their folders. Folders with a linked file come first and are open. */
function Files({ files, linked, flat, onOpen }: { files: [string, number][]; linked: ReadonlySet<string>; flat: boolean; onOpen: (path: string) => void }) {
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set())
  const folders = useMemo(() => {
    const out = new Map<string, string[]>()
    for (const [p] of files) {
      const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
      out.set(dir, [...(out.get(dir) ?? []), p])
    }
    const has = (list: string[]) => list.some(p => linked.has(p))
    return [...out].map(([dir, list]) => ({ dir, list, has: has(list) })).sort((a, b) => Number(b.has) - Number(a.has) || a.dir.localeCompare(b.dir))
  }, [files, linked])
  const file = (p: string) => (
    <li key={p}>
      <button type="button" className={linked.has(p) ? 'linked' : ''} onClick={() => onOpen(p)} title={p}>
        {fileOf(p)}
      </button>
    </li>
  )
  if (flat && files.length <= 60) return <ul className="cv-files">{files.map(([p]) => file(p))}</ul>
  return (
    <div className="cv-folders">
      {folders.map(f => {
        const open = (f.has || !f.dir || folders.length < 4) !== toggled.has(f.dir)
        return (
          <div key={f.dir}>
            {f.dir && (
              <button
                type="button"
                className={`cv-folder${open ? ' open' : ''}`}
                aria-expanded={open}
                onClick={() =>
                  setToggled(prev => {
                    const next = new Set(prev)
                    if (!next.delete(f.dir)) next.add(f.dir)
                    return next
                  })
                }
              >
                <ChevronRightIcon size={11} />
                {f.dir}
              </button>
            )}
            {open && <ul className={`cv-files${f.dir ? ' in' : ''}`}>{f.list.map(file)}</ul>}
          </div>
        )
      })}
    </div>
  )
}

export function githubUrl(map: CodeMap, spot: CodeSpot) {
  const lines = spot.from > 0 && !spot.path.endsWith('.ipynb') ? `#L${spot.from}-L${spot.to}` : ''
  return `https://github.com/${map.repo}/blob/${map.commit || 'HEAD'}/${spot.path.split('/').map(encodeURIComponent).join('/')}${lines}`
}
