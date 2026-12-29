import { askForCode, CODE_ICON, useHasCode } from './aids'
import { createContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { api, errorText, isWebReading, type Block, type Doc } from './api'
import { copyText } from './clipboard'
import { floatPieces, stillOf } from './floatPieces'
import { Glyph } from './Glyph'
import { CheckIcon } from './Icons'
import { t, useT } from './i18n'
import { Logo, type LogoId } from './logos'
import { keepPicture } from './notePictures'
import { useNoteTarget } from './noteTarget'
import { pictureToPng, toPng } from './pdfCrop'

/** Table rows as GitHub Markdown; the first row is the header. Pipes and line breaks are escaped. */
export function tableToMarkdown(rows: string[][], math: string[]): string {
  if (!rows.length) return ''
  const width = Math.max(...rows.map(r => r.length))
  // A bar in a formula would end the cell.
  const noBars = math.map(x => (x.includes('\\begin{') ? x : x.replace(/\\\|/g, '\\Vert ').replace(/\|/g, '\\vert ')))
  const cell = (s: string) => cleanCell(s, noBars).replace(/\|/g, '\\|')
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => cell(r[i] ?? '')).join(' | ')} |`
  const [head, ...body] = rows
  return [line(head!), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...body.map(line)].join('\n')
}

/** Table rows as CSV (RFC 4180 quoting). */
export function tableToCsv(rows: string[][], math: string[]): string {
  const width = Math.max(0, ...rows.map(r => r.length))
  const q = (s: string) => {
    const v = cleanCell(s, math)
    return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
  }
  return rows.map(r => Array.from({ length: width }, (_, i) => q(r[i] ?? '')).join(',')).join('\n')
}

const TEX_SPECIAL: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
  '↑': '$\\uparrow$',
  '↓': '$\\downarrow$',
  '→': '$\\rightarrow$',
  '±': '$\\pm$',
  '×': '$\\times$',
  '✓': '\\checkmark{}',
}

/** Text with formulas and bold as LaTeX source, everything else escaped. */
function toLatex(raw: string, math: string[]): string {
  return raw
    .replace(/⟦(IMG|ICON):[^⟧]*⟧/g, '')
    .split(/(⟦M\d+⟧|\*\*.+?\*\*)/)
    .map(part => {
      const m = /^⟦M(\d+)⟧$/.exec(part)
      if (m) return `$${math[Number(m[1])] ?? ''}$`
      if (/^\*\*.+\*\*$/.test(part)) return `\\textbf{${toLatex(part.slice(2, -2), math)}}`
      return part.replace(/[&%$#_{}]/g, c => `\\${c}`).replace(/[\\~^↑↓→±×✓](?![&%$#_{}])/g, c => TEX_SPECIAL[c] ?? c)
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
}

/** A complete `table` environment (booktabs rules); the first row is the header. */
export function tableToLatex(rows: string[][], math: string[], caption?: string): string {
  if (!rows.length) return ''
  const width = Math.max(...rows.map(r => r.length))
  const line = (r: string[]) => `    ${Array.from({ length: width }, (_, i) => toLatex(r[i] ?? '', math)).join(' & ')} \\\\`
  const [head, ...body] = rows
  return [
    '\\begin{table}[t]',
    '  \\centering',
    // "Table 3:" is added by LaTeX itself.
    ...(caption?.trim() ? [`  \\caption{${toLatex(caption.replace(/^\s*\*{0,2}Table\s+[\w.]+\s*[:.|]?\*{0,2}\s*/i, ''), math)}}`] : []),
    `  \\begin{tabular}{l${'c'.repeat(Math.max(0, width - 1))}}`,
    '    \\toprule',
    line(head!),
    '    \\midrule',
    ...body.map(line),
    '    \\bottomrule',
    '  \\end{tabular}',
    '\\end{table}',
  ].join('\n')
}

function cleanCell(s: string, math: string[]): string {
  return s
    .replace(/⟦(IMG|ICON):[^⟧]*⟧/g, '')
    .replace(/⟦M(\d+)⟧/g, (_, n: string) => `$${math[Number(n)] ?? ''}$`)
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/** `text` is copied; `run` does something else (copies a picture, opens a larger view) and says whether it worked. */
export type CopyOption = { label: string; title?: string; icon?: 'image' | 'enlarge' } & ({ text: () => string } | { run: () => Promise<boolean> | boolean })

/** Sent to the app when "Ask" on a figure, table or equation is clicked; App passes it to the AI chat. */
export const ASK_BLOCK_EVENT = 'readdikulus-ask-block'
/** `images`: the figure's pictures (data or web URLs), shrunk and sent to models that can see them. */
export type AskBlockDetail = { question: string; quote: string; images?: string[] }

const MAX_IMAGE_SIDE = 1568

/**
 * Turns figure pictures into JPEG/PNG data URLs no larger than the models accept (longest side
 * 1568px). SVGs are rasterized; a picture that can't be read is left out.
 */
export async function prepareImages(srcs: string[], max = 3): Promise<string[]> {
  const out: string[] = []
  for (const src of srcs.slice(0, max)) {
    try {
      const img = new Image()
      img.decoding = 'async'
      img.src = src
      await img.decode()
      const w = img.naturalWidth || 800
      const h = img.naturalHeight || 600
      const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(w, h))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(w * scale))
      canvas.height = Math.max(1, Math.round(h * scale))
      const ctx = canvas.getContext('2d')
      if (!ctx) continue
      // Transparent figures (often line plots) need a white page behind them.
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      out.push(canvas.toDataURL('image/jpeg', 0.9))
    } catch {
      // Unreadable or cross-origin picture: skip it; the caption still goes with the question.
    }
  }
  return out
}

export function askAboutBlock(detail: AskBlockDetail) {
  window.dispatchEvent(new CustomEvent<AskBlockDetail>(ASK_BLOCK_EVENT, { detail }))
}

/** Finds an equation in the paper's repository, once that is linked. */
function FindCode({ docId, index }: { docId: string; index: number }) {
  if (!useHasCode(docId)) return null
  return <button type="button" className="block-code" onClick={() => askForCode(docId, `b:${index}`)} title={t('Find this in the code')} aria-label={t('Find this in the code')} dangerouslySetInnerHTML={{ __html: CODE_ICON }} />
}

/** Puts it into the note that is open beside the paper. Only there while one is. */
function NoteAdd({ make }: { make: () => Promise<string> }) {
  const target = useNoteTarget()
  const [state, setState] = useState<'busy' | 'done' | { why: string } | null>(null)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  if (!target) return null
  const add = async () => {
    setState('busy')
    try {
      if (!target.insert(await make())) return setState({ why: t('The note was closed') })
      setState('done')
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setState(null), 1400)
    } catch (e) {
      setState({ why: errorText(e) })
    }
  }
  const failed = state && typeof state === 'object' ? state.why : null
  return (
    <button type="button" className={`block-icon block-note${state === 'busy' ? ' busy' : ''}${failed ? ' failed' : ''}`} disabled={state === 'busy'} onClick={() => void add()} title={failed ?? t('Add to the note')} aria-label={t('Add to the note')}>
      {state === 'done' ? <CheckIcon size={14} /> : <Glyph name="noteAdd" size={14} />}
    </button>
  )
}

/** A block to be held over the paper. `pictures`: null to hold it as it stands in the text. `near`: where it is, if not around the button. */
type Hold = { docId: string; index: number; label: string; pictures: (() => Promise<string[]>) | null; paper?: boolean; near?: DOMRect }

/** Holds the block over the paper, so that it stays in sight while the paper is read on. */
function HoldButton({ docId, index, label, pictures, paper, near }: Hold) {
  const [state, setState] = useState<'busy' | { why: string } | null>(null)
  const hold = async (button: HTMLElement) => {
    const host = button.closest('.block-copyable')
    const at = near ?? (host ?? button).getBoundingClientRect()
    const html = pictures || !host ? undefined : stillOf(host)
    setState('busy')
    try {
      const drawn = (await pictures?.()) ?? []
      setState(null)
      if (drawn.length || html) floatPieces.add({ docId, label, pictures: drawn, html, paper, from: `block:${index}` }, at)
    } catch (e) {
      setState({ why: errorText(e) })
    }
  }
  const failed = state && typeof state === 'object' ? state.why : null
  const name = t('Hold it over the paper')
  return (
    <button type="button" className={`block-icon block-hold${state === 'busy' ? ' busy' : ''}${failed ? ' failed' : ''}`} disabled={state === 'busy'} onClick={e => void hold(e.currentTarget)} title={failed ?? name} aria-label={name}>
      <Glyph name="float" size={14} />
    </button>
  )
}
const holdLabel = (block: Block) => nameOf(block) || (block.kind === 'equation' ? t('Equation') : block.kind === 'table' ? t('Table') : t('Figure'))
/** For the text view, which has a figure's pictures and shows the rest as text. */
export const holdBlock = (docId: string | null, index: number, block: Block): Hold | undefined =>
  docId === null ? undefined : { docId, index, label: holdLabel(block), pictures: block.kind === 'figure' && block.images.length ? async () => block.images : null }

/** "Figure 2" or "Table 3", as its caption starts. */
const nameOf = (block: Block) =>
  block.kind === 'figure' || block.kind === 'table'
    ? (/^[\s*]*((?:Figure|Fig\.?|Table|Tab\.?)\s+[A-Z]?\d+(?:[.-]\d+)?)/i.exec(block.caption?.sentences[0] ?? '')?.[1]?.replace(/\s+/g, ' ') ?? '')
    : ''

/**
 * A figure, a table or equations as Markdown for a note. `pictures`: what they look like, for a figure, and for what
 * cannot be said in text.
 */
export async function blockForNote(blocks: Block[], math: string[], from: { docId: string; indices: number[] } | null, pictures: () => Promise<Blob[]>): Promise<string> {
  const first = blocks[0]!
  const name = nameOf(first)
  const drawn = async () => {
    const all = await pictures()
    if (!all.length) throw new Error(t('That picture could not be read'))
    return (await Promise.all(all.map(p => keepPicture(p, name || (first.kind === 'equation' ? 'Equation' : first.kind === 'table' ? 'Table' : 'Figure'))))).join('\n\n')
  }
  if (first.kind === 'equation') {
    if (from && equationPictures(blocks).length) {
      try {
        await readEquations(from.docId, blocks.map((block, i) => ({ block, index: from.indices[i]! })))
      } catch {
        return drawn()
      }
    } else if (equationPictures(blocks).length) return drawn()
    return blocks.flatMap(b => (b.kind === 'equation' ? b.tex : []))
      .map(x => {
        // Its number goes under it: in a narrow note it would lie over the end of the equation.
        const tag = /\\tag\*?\{\(?([^{}()]*)\)?\}/.exec(x)
        const body = x.replace(tag?.[0] ?? '', '').replace(/^\s*\\displaystyle\s*/, '').trim()
        return `$$\n${body}\n$$${tag?.[1]?.trim() ? `\n\n[Eq. ${tag[1].trim()}]` : ''}`
      })
      .join('\n\n')
  }
  const inText = first.kind === 'table' && Math.max(0, ...first.rows.map(r => r.length)) > 1 && !first.rows.flat().some(c => c.includes('⟦IMG:'))
  const body = inText ? tableToMarkdown(first.rows, math) : await drawn()
  return name ? `${body}\n\n[${name}]` : body
}

/** The logo of the model that answers, on the button that asks it. */
let askLogo: LogoId = 'claude'
const logoListeners = new Set<() => void>()
export function AskLogo({ size = 15 }: { size?: number }) {
  return <Logo id={useAskLogo()} size={size} />
}
export function setAskLogo(next: LogoId) {
  if (next === askLogo) return
  askLogo = next
  for (const f of logoListeners) f()
}
const useAskLogo = () =>
  useSyncExternalStore(
    f => {
      logoListeners.add(f)
      return () => logoListeners.delete(f)
    },
    () => askLogo
  )

export function OptionIcon({ icon }: { icon: 'image' | 'enlarge' }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {icon === 'image' ? (
        <>
          <rect x="2" y="2.8" width="12" height="10.4" rx="1.8" />
          <circle cx="5.6" cy="6.2" r="1.1" />
          <path d="m2.5 11.6 3.3-3 2.2 2 2.7-2.8 2.9 2.9" />
        </>
      ) : (
        <path d="M9.6 2.700h3.700v3.700M13.1 2.9 9.3 6.700M6.4 13.300H2.700V9.600M2.9 13.100l3.8-3.8" />
      )}
    </svg>
  )
}

/**
 * Small control shown on hover over an equation, table or figure: copy it in a format, and
 * (with `ask`) have the AI explain it. `code`: the equation's block, to be found in the paper's repository.
 */
export function BlockCopy({ options, title, ask, code, note, hold, icons = false }: { hold?: Hold; options: CopyOption[]; title: string; /** It as Markdown, for the open note. */ note?: () => Promise<string>; ask?: { label: string; run: () => void }; /** Beside a PDF: icons in place of words where one says it. */ icons?: boolean; code?: { docId: string; index: number } | null }) {
  useT()
  const logo = useAskLogo()
  const [done, setDone] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState<{ label: string; why: string } | null>(null)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = async (o: CopyOption) => {
    if (busy) return
    setFailed(null)
    // Shown only when it takes a moment.
    const slow = window.setTimeout(() => setBusy(o.label), 150)
    try {
      if (await ('text' in o ? copyText(o.text()) : o.run())) {
        setDone(o.label)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setDone(null), 1400)
      }
    } catch (e) {
      setFailed({ label: o.label, why: errorText(e) })
    } finally {
      window.clearTimeout(slow)
      setBusy(null)
    }
  }
  return (
    <div className={`block-copy${options.length ? '' : ' ask-only'}${icons ? ' with-icons' : ''}`} role="group" aria-label={title} onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
      {options.some(o => !icons || !o.icon) && (
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <rect x="5" y="5" width="8.5" height="8.5" rx="1.8" />
          <path d="M10.5 5V3.8A1.3 1.3 0 0 0 9.2 2.5H3.8a1.3 1.3 0 0 0-1.3 1.3v5.4a1.3 1.3 0 0 0 1.3 1.3H5" />
        </svg>
      )}
      {options.map(o => (
        <button
          key={o.label}
          type="button"
          className={icons && o.icon ? `block-icon${busy === o.label ? ' busy' : ''}${failed?.label === o.label ? ' failed' : ''}` : undefined}
          onClick={() => void copy(o)}
          disabled={busy !== null}
          title={failed?.label === o.label ? failed.why : (o.title ?? t('Copy as {format}', { format: o.label }))}
          aria-label={icons && o.icon ? (o.title ?? o.label) : undefined}
        >
          {icons && o.icon ? done === o.label ? <CheckIcon size={14} /> : <OptionIcon icon={o.icon} /> : done === o.label ? t('Copied') : busy === o.label ? t('Reading…') : failed?.label === o.label ? t('Try again') : o.label}
        </button>
      ))}
      {ask && (
        <>
          {options.length > 0 && <span className="block-copy-sep" aria-hidden="true" />}
          <button type="button" className={icons ? 'block-icon' : 'block-ask'} onClick={ask.run} title={ask.label} aria-label={ask.label}>
            {icons ? <Logo id={logo} size={14} /> : <><svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M8 1.2l1.5 4.1 4.3 1.5-4.3 1.5L8 12.4 6.5 8.3 2.2 6.8l4.3-1.5z" />
              <path d="M12.8 10.6l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z" />
            </svg>
            {t('Ask')}</>}
          </button>
        </>
      )}
      {code && <FindCode {...code} />}
      {hold && <HoldButton {...hold} />}
      {note && <NoteAdd make={note} />}
    </div>
  )
}

/** The paper the blocks below belong to. */
export const PaperId = createContext<string | null>(null)
/** That paper's own figure pictures (see `webFigures`). */
export const WebFigures = createContext<WebPictures | null>(null)

/** Copies a picture that is still being made: WebKit only allows the copy inside the click, so the promise goes in as it is. */
export async function copyPicture(png: Promise<Blob>): Promise<boolean> {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
    return true
  } catch {
    return false
  }
}

/** The pictures of each figure, by block index. */
type WebPictures = ReadonlyMap<number, string[]>
const webFigureCache = new WeakMap<Doc, WebPictures>()

/**
 * The figures' own pictures from the paper's web version; null for a paper read from its PDF, and for one
 * whose pictures haven't been checked yet (`Doc.pictures`).
 */
export function webFigures(doc: Doc): WebPictures | null {
  if (!isWebReading(doc) || !doc.pictures) return null
  const known = webFigureCache.get(doc)
  if (known) return known
  const out = new Map<number, string[]>()
  doc.blocks.forEach((b, i) => {
    if (b.kind === 'figure' && b.images.length && b.images.every(s => s.startsWith('data:'))) out.set(i, b.images)
  })
  webFigureCache.set(doc, out)
  return out
}

/** Copies text that is still being made. WebKit only allows it when the promise is handed over inside the click. */
async function copyLater(text: Promise<string>): Promise<boolean> {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then(s => new Blob([s], { type: 'text/plain' })) })])
    return true
  } catch {
    return copyText(await text)
  }
}

/** The LaTeX of equations of which some are known only by their picture: the AI reads those. */
async function readEquations(docId: string, blocks: { block: Block; index: number }[]): Promise<string> {
  const lines = await Promise.all(
    blocks.map(async ({ block, index }) => {
      if (block.kind !== 'equation') return []
      if (block.image && !block.read) {
        block.tex = await api.equationTex(docId, index)
        // Kept with the paper too; this copy of it is the one on screen.
        block.read = true
      }
      return block.tex
    })
  )
  return lines.flat().join('\n')
}

/**
 * How equations can be copied. One known only by its picture is copied as that picture, or as LaTeX
 * that the AI reads from it (`from`: where the blocks are).
 */
export function equationCopies(blocks: Block[], from: { docId: string; indices: number[] } | null, withPicture = true): CopyOption[] {
  const equations = blocks.filter(b => b.kind === 'equation')
  const image = equations.find(b => b.image)?.image
  if (!image) {
    const tex = equations.flatMap(b => b.tex)
    return [
      { label: 'LaTeX', text: () => tex.join('\n') },
      { label: '$$', text: () => tex.map(x => `$$\n${x}\n$$`).join('\n\n') },
    ]
  }
  const latex: CopyOption[] = from
    ? [
        {
          label: 'LaTeX',
          title: t('Read the equation with AI and copy it as LaTeX'),
          run: () => copyLater(readEquations(from.docId, blocks.map((block, i) => ({ block, index: from.indices[i]! })))),
        },
      ]
    : []
  if (!withPicture) return latex
  return [
    ...latex,
    {
      label: t('Image'),
      icon: 'image',
      title: t('Copy as an image'),
      run: () => copyPicture(pictureToPng(image)),
    },
  ]
}

/** Pictures to send along when the LaTeX isn't reliable. */
export const equationPictures = (blocks: Block[]) => blocks.flatMap(b => (b.kind === 'equation' && b.image && !b.read ? [b.image] : []))

/**
 * What can be done with a figure, a table or equations shown from the PDF. `picture` draws it at a
 * scale; without one it can't be enlarged. `pieces`: the figure's pictures in the web version, if any.
 * A figure that is one such picture is copied from there, since the place found for it in the PDF can
 * be a little off. One in several pieces is cut from the PDF, the only place that has them laid out.
 */
export function blockTools(
  blocks: Block[],
  math: string[],
  picture: ((scale: number) => Promise<HTMLCanvasElement>) | null,
  enlarge: () => Promise<void>,
  from: { docId: string; indices: number[] } | null,
  pieces: string[] = [],
  near?: DOMRect
): Parameters<typeof BlockCopy>[0] {
  const first = blocks[0]!
  const whole = pieces.length === 1 ? pieces[0]! : null
  const tex = blocks.flatMap(b => (b.kind === 'equation' ? b.tex : []))
  const caption = first.kind === 'figure' || first.kind === 'table' ? (first.caption?.sentences.join(' ').trim() ?? '') : ''
  const options: CopyOption[] =
    first.kind === 'equation'
      ? equationCopies(blocks, from, !picture)
      : first.kind === 'table'
        ? [
            { label: 'LaTeX', text: () => tableToLatex(first.rows, math, caption) },
            { label: 'Markdown', text: () => tableToMarkdown(first.rows, math) },
            { label: 'CSV', text: () => tableToCsv(first.rows, math) },
          ]
        : []
  const fromPdf = picture && (() => picture(4).then(toPng))
  if (whole || fromPdf)
    options.push({
      label: t('Image'),
      icon: 'image',
      title: t('Copy as an image'),
      run: () => copyPicture(whole ? pictureToPng(whole).catch(e => (fromPdf ? fromPdf() : Promise.reject(e))) : fromPdf!()),
    })
  if (picture) {
    if (first.kind !== 'equation')
      options.push({
        label: t('Enlarge'),
        icon: 'enlarge',
        title: t('Click to enlarge'),
        run: async () => {
          await enlarge()
          return false
        },
      })
  }
  const held: Hold | undefined = from
    ? {
        docId: from.docId,
        index: from.indices[0]!,
        label: holdLabel(first),
        near,
        paper: !whole && !!picture,
        pictures: whole ? async () => [whole] : picture ? async () => [(await picture(3)).toDataURL('image/png')] : (holdBlock(from.docId, from.indices[0]!, first)?.pictures ?? null),
      }
    : undefined
  const note = () =>
    blockForNote(blocks, math, from, async () => {
      if (whole) {
        try {
          return [await pictureToPng(whole)]
        } catch (e) {
          if (!fromPdf) throw e
        }
      }
      if (fromPdf) return [await fromPdf()]
      return Promise.all((first.kind === 'figure' ? first.images : equationPictures(blocks)).map(pictureToPng))
    })
  if (first.kind === 'equation')
    return {
      note,
      hold: held,
      title: t('Copy equation'),
      icons: true,
      options,
      code: from && { docId: from.docId, index: from.indices[0]! },
      ask: {
        label: t('Ask AI about this equation'),
        run: () =>
          askAboutBlock({
            question: t('Explain this equation: what each symbol means, the intuition behind it, and its role in the paper.'),
            quote: tex.map(x => `$$\n${x}\n$$`).join('\n'),
            images: equationPictures(blocks),
          }),
      },
    }
  if (first.kind === 'table')
    return {
      note,
      hold: held,
      title: t('Copy table'),
      icons: true,
      options,
      ask: {
        label: t('Ask AI about this table'),
        run: () => {
          const md = tableToMarkdown(first.rows, math)
          askAboutBlock({
            question: t('Explain this table: what is compared, the key numbers, and what conclusion it supports.'),
            // Long tables are cut so the question stays within the model's budget.
            quote: `${caption ? `${caption}\n\n` : ''}${md.length > 6000 ? `${md.slice(0, 6000)}\n…` : md}`,
          })
        },
      },
    }
  return {
    note,
    hold: held,
    title: t('Figure'),
    icons: true,
    options,
    ask: {
      label: t('Ask AI about this figure'),
      run: async () =>
        askAboutBlock({
          question: t('Explain this figure: what it shows, how to read it, and what it means for the paper.'),
          quote: caption || t('(figure without a caption)'),
          images: whole ? [whole] : picture ? [(await picture(2.5)).toDataURL('image/png')] : first.kind === 'figure' ? first.images : [],
        }),
    },
  }
}
