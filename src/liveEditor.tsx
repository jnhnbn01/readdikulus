// Markdown shown rendered and written in the same place. The page holds the rendered text, and every element of it
// knows the source it stands for: the marks around a bold word are in `data-a` and `data-z`, the source of a formula in
// `data-src`. Only what the text cursor or the selection touches has its marks written out. So a place on the page and
// a place in the source can always be told from each other, and the text stays the only thing that is edited.

import { createRoot, type Root } from 'react-dom/client'
import { GROUNDED_CITE_RE, RichMarkdown } from './RichMarkdown'
import { continueLine, indentItem, insertBlock, prefixOf, sourceOffset, split, type SegKind } from './markdownLines'
import { MathPeek, mathAt } from './mathPeek'
import { tex } from './render'

type Sel = { anchor: number; head: number }
const low = (s: Sel) => Math.min(s.anchor, s.head)
const high = (s: Sel) => Math.max(s.anchor, s.head)

// ---- What is in a line ----

type TokenKind = 'code' | 'math' | 'link' | 'kept' | 'cite' | 'strong' | 'em' | 'tag' | 'url'
/** `a` + `inner` + `z` is the source of it, from `start`. */
type Token = { kind: TokenKind; start: number; end: number; a: string; inner: string; z: string; arg?: string }

const PATTERNS: { kind: TokenKind; re: RegExp; read: (m: RegExpExecArray) => { a: string; inner: string; z: string; arg?: string } | null }[] = [
  { kind: 'code', re: /`([^`\n]+)`/g, read: m => ({ a: '`', inner: m[1]!, z: '`' }) },
  { kind: 'math', re: /\$\$([^$\n]+?)\$\$/g, read: m => ({ a: '$$', inner: m[1]!, z: '$$' }) },
  { kind: 'math', re: /\\\((.+?)\\\)/g, read: m => ({ a: '\\(', inner: m[1]!, z: '\\)' }) },
  // "$100 and $200" is money.
  { kind: 'math', re: /(?<![\\$])\$(?![\s$])([^$\n]+?)(?<!\s)\$(?!\$)/g, read: m => (/^\d[\d,.]*\s+[a-zA-Z]/.test(m[1]!) ? null : { a: '$', inner: m[1]!, z: '$' }) },
  { kind: 'link', re: /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, read: m => ({ a: '[', inner: m[1]!, z: `](${m[2]})`, arg: m[2]! }) },
  { kind: 'kept', re: /!\[([^\]\n]+)\](\(note-image:\w+\))/g, read: m => ({ a: '![', inner: m[1]!, z: `]${m[2]}` }) },
  { kind: 'kept', re: /(⟦\d+: )([^⟧\n]*)⟧/g, read: m => ({ a: m[1]!, inner: m[2]!, z: '⟧' }) },
  { kind: 'cite', re: new RegExp(GROUNDED_CITE_RE.source, 'gi'), read: m => ({ a: '[', inner: m[1]!, z: ']' }) },
  { kind: 'strong', re: /\*\*(?!\s)([^*\n]+)(?<!\s)\*\*/g, read: m => ({ a: '**', inner: m[1]!, z: '**' }) },
  { kind: 'em', re: /(?<!\*)\*(?![\s*])([^*\n]+)(?<!\s)\*(?!\*)/g, read: m => ({ a: '*', inner: m[1]!, z: '*' }) },
  { kind: 'tag', re: /<(u|s|sub|sup)>(.+?)<\/\1>/g, read: m => ({ a: `<${m[1]}>`, inner: m[2]!, z: `</${m[1]}>`, arg: m[1]! }) },
  { kind: 'url', re: /https?:\/\/[^\s<>"')\]]*[^\s<>"')\].,;:!?]/g, read: m => ({ a: '', inner: m[0], z: '', arg: m[0] }) },
]

export function tokens(src: string): Token[] {
  const out: Token[] = []
  const next = PATTERNS.map(() => -1 as number)
  const found: (Token | null)[] = PATTERNS.map(() => null)
  for (let at = 0; at < src.length; ) {
    let best: Token | null = null
    PATTERNS.forEach((p, i) => {
      if (next[i]! < at) {
        found[i] = null
        next[i] = Infinity
        p.re.lastIndex = at
        for (let m = p.re.exec(src); m; m = p.re.exec(src)) {
          const got = p.read(m)
          if (!got) continue
          found[i] = { kind: p.kind, start: m.index, end: m.index + m[0].length, ...got }
          next[i] = m.index
          break
        }
      }
      const t = found[i]
      if (t && (!best || t.start < best.start)) best = t
    })
    if (!best) break
    out.push(best)
    at = (best as Token).end
  }
  return out
}

// ---- The page for it ----

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', ...children: (Node | string)[]) => {
  const e = document.createElement(tag)
  if (className) e.className = className
  e.append(...children)
  return e
}

/** Puts `src` into `into`; `open` tells which part of it (from, to) has its marks written out. */
function fill(into: HTMLElement, src: string, open: (from: number, to: number) => boolean) {
  let at = 0
  for (const t of tokens(src)) {
    if (t.start > at) into.append(src.slice(at, t.start))
    at = t.end
    const shown = t.a + t.z !== '' && open(t.start, t.end)
    if (t.kind === 'math') {
      if (shown) into.append(el('span', 'lm-raw', src.slice(t.start, t.end)))
      else {
        const m = el('span', 'lm-math')
        m.contentEditable = 'false'
        m.dataset.src = src.slice(t.start, t.end)
        m.innerHTML = tex(t.inner.trim(), false)
        into.append(m)
      }
      continue
    }
    const body =
      t.kind === 'strong' ? el('strong')
      : t.kind === 'em' ? el('em')
      : t.kind === 'code' ? el('code', 'rm-icode')
      : t.kind === 'tag' ? document.createElement(t.arg!)
      : t.kind === 'cite' ? el('span', 'cite-chip static')
      : t.kind === 'link' || t.kind === 'url' ? el('span', 'lm-link')
      : el('span')
    if (t.kind === 'link' || t.kind === 'url') {
      body.dataset.href = t.arg!
      if (!shown) body.title = t.arg!
    }
    if (t.kind === 'strong' || t.kind === 'em' || t.kind === 'tag') {
      const from = t.start + t.a.length
      fill(body, t.inner, (a, b) => open(from + a, from + b))
    } else body.append(t.inner)
    if (shown) into.append(el('span', 'lm-mk', t.a), body, el('span', 'lm-mk', t.z))
    else {
      if (t.a) body.dataset.a = t.a
      if (t.z) body.dataset.z = t.z
      into.append(body)
    }
  }
  if (at < src.length) into.append(src.slice(at))
}

/** A row of the page: a line, or a block that is shown as one until the cursor goes into it. */
type Row = { el: HTMLElement; key: string; start: number; end: number; block: boolean; kind: SegKind }
type Plan = { key: string; start: number; end: number; block: boolean; kind: SegKind; make: () => HTMLElement }

const BLOCKS = new Set<SegKind>(['code', 'math', 'table', 'callout', 'hr', 'image'])

function planLine(src: string, start: number, kind: SegKind, sel: Sel | null): Plan {
  const end = start + src.length
  const here = sel && low(sel) <= end && high(sel) >= start ? { from: low(sel) - start, to: high(sel) - start } : null
  const base = { start, end, block: false, kind }
  if (BLOCKS.has(kind)) {
    return { ...base, key: `raw ${kind} ${src}`, make: () => el('div', `lm-line lm-source${kind === 'hr' || kind === 'image' ? '' : ' lm-code'}`, src || el('br')) }
  }
  const prefix = prefixOf(src, kind)
  // A bullet gives way to its dash only when the cursor is at the dash; the marks of a heading or quote are seen
  // from anywhere in the line.
  const bare = !!prefix && !!here && (kind === 'item' ? here.from < prefix.length : true)
  const body = src.slice(prefix.length)
  const open = (a: number, b: number) => !!here && here.from <= prefix.length + b && here.to >= prefix.length + a
  const shown = here ? tokens(body).map(t => (open(t.start, t.end) ? (t.kind === 'strong' || t.kind === 'em' || t.kind === 'tag' ? tokens(t.inner).map(n => (open(t.start + t.a.length + n.start, t.start + t.a.length + n.end) ? 1 : 0)).join('') + '!' : 1) : 0)).join() : ''
  return {
    ...base,
    key: `${kind} ${bare} ${/[^0,]/.test(shown) ? shown : ''} ${src}`,
    make: () => {
      const row = el('div', 'lm-line')
      if (kind === 'heading') row.classList.add(`lm-h${prefix.trim().length}`)
      else if (kind === 'quote') row.classList.add('lm-quote')
      else if (kind === 'blank') row.classList.add('lm-blank')
      else if (kind === 'item') {
        row.classList.add('lm-item')
        const mark = prefix.trim()
        row.dataset.mark = /\d/.test(mark) ? mark : '•'
        row.style.setProperty('--in', `${(prefix.length - prefix.trimStart().length) * 0.5}em`)
      }
      if (bare) {
        row.classList.add('lm-bare')
        row.append(el('span', 'lm-mk', prefix))
      } else if (prefix) row.dataset.a = prefix
      fill(row, body, open)
      if (!body) row.append(el('br'))
      return row
    },
  }
}

const mounted = new WeakMap<HTMLElement, Root>()

function planBlock(src: string, start: number, kind: SegKind): Plan {
  return {
    start,
    end: start + src.length,
    block: true,
    kind,
    key: `block ${kind} ${src}`,
    make: () => {
      const row = el('div', `lm-line lm-block${kind === 'hr' ? ' lm-rule' : ''}`)
      row.contentEditable = 'false'
      row.dataset.src = src
      if (kind === 'hr') row.append(el('hr', 'rm-hr'))
      else {
        const root = createRoot(row)
        mounted.set(row, root)
        root.render(<RichMarkdown text={src.replace(/⟦\d+: ([^⟧]*)⟧/g, '$1')} />)
      }
      return row
    },
  }
}

function plan(text: string, sel: Sel | null): Plan[] {
  const out: Plan[] = []
  for (const s of split(text)) {
    const src = text.slice(s.start, s.end)
    if (BLOCKS.has(s.kind) && !(sel && low(sel) <= s.end && high(sel) >= s.start)) {
      out.push(planBlock(src, s.start, s.kind))
      continue
    }
    let at = s.start
    for (const line of src.split('\n')) {
      out.push(planLine(line, at, s.kind, sel))
      at += line.length + 1
    }
  }
  return out
}

// ---- Places on the page and in the source ----

const length = (n: Node): number => {
  if (n instanceof Text) return n.length
  if (!(n instanceof HTMLElement) || n.tagName === 'BR') return 0
  if (n.dataset.src !== undefined) return n.dataset.src.length
  let sum = (n.dataset.a?.length ?? 0) + (n.dataset.z?.length ?? 0)
  for (const c of n.childNodes) sum += length(c)
  return sum
}
const read = (n: Node): string => {
  if (n instanceof Text) return n.data
  if (!(n instanceof HTMLElement) || n.tagName === 'BR') return ''
  if (n.dataset.src !== undefined) return n.dataset.src
  return (n.dataset.a ?? '') + Array.from(n.childNodes, read).join('') + (n.dataset.z ?? '')
}

function locate(e: HTMLElement, n: number): [Node, number] {
  n = Math.max(0, n - (e.dataset.a?.length ?? 0))
  for (let i = 0; i < e.childNodes.length; i++) {
    const c = e.childNodes[i]!
    const len = length(c)
    if (c instanceof Text) {
      if (n <= len) return [c, n]
    } else if (c instanceof HTMLElement && n <= len) {
      if (c.tagName === 'BR') return [e, i]
      if (c.dataset.src !== undefined) {
        if (n < len) return [e, i]
        if (i === e.childNodes.length - 1) return [e, i + 1]
      } else return locate(c, n)
    }
    n -= len
  }
  return [e, e.childNodes.length]
}

type Snap = { text: string; sel: Sel }
export type EditHistory = { past: Snap[]; future: Snap[]; last: number }
export const newHistory = (): EditHistory => ({ past: [], future: [], last: 0 })

const chars = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** The editor: the rendered page of a text, and what the keys and the mouse do in it. */
export class LivePage {
  private rows: Row[] = []
  private sel: Sel = { anchor: 0, head: 0 }
  private focused = false
  /** The text cursor has been here. */
  private been = false
  private composing = false
  private pressed = false
  private off: (() => void)[] = []
  private peek = new MathPeek()

  constructor(
    private root: HTMLElement,
    public text: string,
    private edit: { onChange: (text: string) => void; onSubmit: () => void; onLink: (url: string) => void; history: EditHistory }
  ) {
    this.draw()
    this.listen()
  }

  destroy() {
    for (const f of this.off) f()
    this.peek.hide()
    for (const r of this.rows) this.drop(r.el)
    this.rows = []
  }

  /** Where the text cursor is, if it is here. */
  get caret(): number | undefined {
    return this.focused ? this.sel.head : undefined
  }

  private drop(row: HTMLElement) {
    const root = mounted.get(row)
    mounted.delete(row)
    row.remove()
    if (root) window.setTimeout(() => root.unmount())
  }

  /** Makes the page say what `text` and the selection ask for, leaving alone the rows that already do. */
  private draw() {
    this.been ||= this.focused
    const next = plan(this.text, this.focused ? this.sel : null)
    const old = this.rows
    let head = 0
    while (head < old.length && head < next.length && old[head]!.key === next[head]!.key) head++
    let tail = 0
    while (tail < old.length - head && tail < next.length - head && old[old.length - 1 - tail]!.key === next[next.length - 1 - tail]!.key) tail++
    const after = tail ? old[old.length - tail]!.el : null
    const spare = old.slice(head, old.length - tail)
    const rows = next.map((p, i): Row => {
      const { make, ...rest } = p
      if (i < head) return { ...rest, el: old[i]!.el }
      if (i >= next.length - tail) return { ...rest, el: old[old.length - next.length + i]!.el }
      const e = make()
      // While text is composed the page is changed by the system: a row that came out right stays as it is.
      const same = spare.findIndex(r => !r.block && r.el.isEqualNode(e))
      if (same >= 0 && !p.block) {
        const [r] = spare.splice(same, 1)
        this.root.insertBefore(r!.el, after)
        return { ...rest, el: r!.el }
      }
      this.root.insertBefore(e, after)
      return { ...rest, el: e }
    })
    for (const r of spare) this.drop(r.el)
    this.rows = rows
    this.root.toggleAttribute('data-empty', !this.text)
  }

  /** The place in the source for a place on the page. */
  offset(node: Node | null, offset: number): number | null {
    if (!node) return null
    if (node === this.root) {
      const row = this.rows[offset]
      return row ? row.start : this.text.length
    }
    const row = this.rows.find(r => r.el.contains(node))
    if (!row) return null
    if (row.block) return row.start + (row.kind === 'hr' ? 0 : sourceOffset(this.text.slice(row.start, row.end), row.el, node, offset))
    const inside = (node instanceof Element ? node : node.parentElement)!.closest<HTMLElement>('[data-src]')
    if (inside && inside !== node) {
      offset = Array.prototype.indexOf.call(inside.parentNode!.childNodes, inside)
      node = inside.parentNode!
    }
    let n = 0
    if (node instanceof Text) n = offset
    else {
      n = (node as HTMLElement).dataset.a?.length ?? 0
      for (let i = 0; i < offset && i < node.childNodes.length; i++) n += length(node.childNodes[i]!)
    }
    for (let e: Node = node; e !== row.el; e = e.parentNode!) {
      for (let s = e.previousSibling; s; s = s.previousSibling) n += length(s)
      n += (e.parentNode as HTMLElement).dataset.a?.length ?? 0
    }
    return row.start + Math.min(n, row.end - row.start)
  }

  private rowAt(pos: number) {
    return this.rows.find(r => pos <= r.end) ?? this.rows[this.rows.length - 1]!
  }

  private pageSel(): Sel | null {
    const s = window.getSelection()
    if (!s?.anchorNode || !this.root.contains(s.anchorNode) || !this.root.contains(s.focusNode)) return null
    const anchor = this.offset(s.anchorNode, s.anchorOffset)
    const head = this.offset(s.focusNode, s.focusOffset)
    return anchor === null || head === null ? null : { anchor, head }
  }

  private showSel() {
    const at = (pos: number): [Node, number] => {
      const row = this.rowAt(pos)
      return row.block ? [this.root, this.rows.indexOf(row) + (pos > row.start ? 1 : 0)] : locate(row.el, pos - row.start)
    }
    const [a, ao] = at(this.sel.anchor)
    const [h, ho] = at(this.sel.head)
    const s = window.getSelection()
    if (!s || (s.anchorNode === a && s.anchorOffset === ao && s.focusNode === h && s.focusOffset === ho)) return
    s.setBaseAndExtent(a, ao, h, ho)
  }

  private caretBox(): DOMRect {
    const row = this.rowAt(this.sel.head)
    const s = window.getSelection()
    if (s?.focusNode && row.el.contains(s.focusNode) && s.focusNode instanceof Text) {
      const r = document.createRange()
      r.setStart(s.focusNode, s.focusOffset)
      const box = r.getClientRects()[0]
      if (box && box.height) return box
    }
    return row.el.getBoundingClientRect()
  }

  private inView() {
    let box: HTMLElement | null = this.root.parentElement
    while (box && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
    if (!box) return
    const at = this.caretBox()
    const view = box.getBoundingClientRect()
    if (at.top < view.top + 40) box.scrollTop -= view.top + 40 - at.top
    else if (at.bottom > view.bottom - 28) box.scrollTop += at.bottom - view.bottom + 28
  }

  /** Puts the text cursor, or a selection, somewhere. */
  place(anchor: number, head = anchor) {
    const fit = (n: number) => Math.max(0, Math.min(this.text.length, n))
    this.sel = { anchor: fit(anchor), head: fit(head) }
    if (document.activeElement !== this.root) this.root.focus({ preventScroll: true })
    this.focused = true
    this.draw()
    this.showSel()
    this.inView()
    this.showMath()
  }

  /** Shows the formula the cursor is in, below it. */
  private showMath() {
    const math = this.focused && this.sel.anchor === this.sel.head ? mathAt(this.text, this.sel.head) : null
    // A block's is below its last line, not over the lines still to be written; of a long one, below the cursor.
    const at = () => {
      const caret = this.caretBox()
      const end = math?.end === undefined ? caret.bottom : this.rowAt(math.end).el.getBoundingClientRect().bottom
      return end - caret.bottom < 180 ? new DOMRect(caret.x, caret.y, caret.width, Math.max(caret.bottom, end) - caret.y) : caret
    }
    if (math) this.peek.show(math, at, this.root)
    else this.peek.hide()
  }

  /** Text that came from elsewhere, such as Zotero. The cursor stays with the words it is at. False while text is composed. */
  adopt(text: string): boolean {
    if (this.composing) return false
    const { text: was, sel } = this
    if (text === was) return true
    let head = 0
    while (head < was.length && head < text.length && was[head] === text[head]) head++
    let tail = 0
    while (tail < was.length - head && tail < text.length - head && was[was.length - 1 - tail] === text[text.length - 1 - tail]) tail++
    const moved = (n: number) => (n <= head ? n : n >= was.length - tail ? n + text.length - was.length : Math.min(n, text.length - tail))
    this.remember(true)
    this.text = text
    this.sel = { anchor: moved(sel.anchor), head: moved(sel.head) }
    this.draw()
    if (this.focused) this.showSel()
    return true
  }

  /** Keeps the text as it is, for undo. What is typed in one go is undone in one go. */
  private remember(fresh: boolean) {
    const h = this.edit.history
    const t = Date.now()
    if (fresh || t - h.last > 700 || !h.past.length) {
      h.past.push({ text: this.text, sel: this.sel })
      if (h.past.length > 300) h.past.shift()
    }
    h.last = fresh ? 0 : t
    h.future = []
  }

  private travel(from: Snap[], to: Snap[]) {
    const s = from.pop()
    if (!s) return
    to.push({ text: this.text, sel: this.sel })
    this.edit.history.last = 0
    this.write(s.text, s.sel.anchor, s.sel.head)
  }

  private write(text: string, anchor: number, head = anchor) {
    const changed = text !== this.text
    this.text = text
    this.place(anchor, head)
    if (changed) this.edit.onChange(text)
  }

  private replace(from: number, to: number, put: string, fresh = false) {
    this.remember(fresh || put.includes('\n') || to - from > 1)
    this.write(this.text.slice(0, from) + put + this.text.slice(to), from + put.length)
  }

  /** Puts a block of Markdown after the line the cursor was last in, or at the end. Who is reading goes on reading. */
  insert(block: string) {
    const done = insertBlock(this.text, this.been ? this.sel.head : this.text.length, block)
    this.remember(true)
    if (this.focused) return this.write(done.text, done.pos)
    this.text = done.text
    this.sel = { anchor: done.pos, head: done.pos }
    this.been = true
    this.draw()
    this.inView()
    this.edit.onChange(done.text)
  }

  /** `**` or `*` around the selection, or taken away from it. */
  private wrap(mark: string) {
    const [from, to] = [low(this.sel), high(this.sel)]
    const { text } = this
    const n = mark.length
    this.remember(true)
    if (text.slice(from - n, from) === mark && text.slice(to, to + n) === mark) {
      this.write(text.slice(0, from - n) + text.slice(from, to) + text.slice(to + n), from - n, to - n)
    } else this.write(text.slice(0, from) + mark + text.slice(from, to) + mark + text.slice(to), from + n, to + n)
  }

  /** After the system changed the page itself, as it does while Korean, Japanese or Chinese text is composed. */
  private takeFromPage() {
    const nodes = Array.from(this.root.childNodes)
    const texts = nodes.map(read)
    const starts: number[] = []
    let at = 0
    for (const s of texts) {
      starts.push(at)
      at += s.length + 1
    }
    const text = texts.join('\n')
    const was = this.rows
    this.rows = nodes.map((n, i): Row => {
      const known = was.find(r => r.el === n)
      const end = starts[i]! + texts[i]!.length
      if (known && known.end - known.start === texts[i]!.length && this.text.slice(known.start, known.end) === texts[i]) return { ...known, start: starts[i]!, end }
      return { el: n as HTMLElement, key: '', start: starts[i]!, end, block: false, kind: 'para' }
    })
    const before = this.text
    this.text = text
    const sel = this.pageSel()
    if (sel) this.sel = sel
    // Text can end up outside any row.
    this.rows = this.rows.filter(r => r.el instanceof HTMLElement || (r.el as Node as ChildNode).remove())
    this.draw()
    this.showSel()
    this.inView()
    this.showMath()
    if (text !== before) this.edit.onChange(text)
  }

  private listen() {
    const { root } = this
    const { edit } = this
    const on = <E extends Event>(target: EventTarget, type: string, f: (e: E) => void, capture = false) => {
      target.addEventListener(type, f as EventListener, capture)
      this.off.push(() => target.removeEventListener(type, f as EventListener, capture))
    }
    const took = (e: Event) => {
      e.preventDefault()
      e.stopPropagation()
    }
    /** The cursor was moved by the system: shows the marks it now touches. */
    const moved = () => {
      if (this.composing || this.pressed || document.activeElement !== root) return
      const sel = this.pageSel()
      if (!sel || (this.focused && sel.anchor === this.sel.anchor && sel.head === this.sel.head)) return
      this.sel = sel
      this.focused = true
      this.draw()
      this.showSel()
      this.showMath()
    }

    on<InputEvent>(root, 'beforeinput', e => {
      const type = e.inputType
      if (/Composition/.test(type)) return
      e.preventDefault()
      if (type === 'historyUndo') return this.travel(edit.history.past, edit.history.future)
      if (type === 'historyRedo') return this.travel(edit.history.future, edit.history.past)
      const now = this.pageSel()
      if (now) this.sel = now
      let [from, to] = [low(this.sel), high(this.sel)]
      const none = from === to
      const target = e.getTargetRanges()[0]
      const aimed = target && { from: this.offset(target.startContainer, target.startOffset), to: this.offset(target.endContainer, target.endOffset) }
      if (type.startsWith('insert')) {
        if (type === 'insertFromPaste' || type === 'insertFromDrop') return
        if (type === 'insertParagraph' || type === 'insertLineBreak') {
          this.remember(true)
          const was = this.text.slice(0, from) + this.text.slice(to)
          const done = continueLine(was, was.slice(0, from) + '\n' + was.slice(from), from + 1)
          return this.write(done.text, done.pos)
        }
        const put = e.data ?? e.dataTransfer?.getData('text/plain')
        if (put == null) return
        // A correction, or a syllable put in place of the one before it.
        if (none && aimed && aimed.from !== null && aimed.to !== null && aimed.to >= aimed.from) [from, to] = [aimed.from, aimed.to]
        return this.replace(from, to, put.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' '))
      }
      if (type === 'formatBold') return this.wrap('**')
      if (type === 'formatItalic') return this.wrap('*')
      if (!type.startsWith('delete')) return
      if (none) {
        if (type === 'deleteContentBackward') {
          const row = this.rowAt(from)
          const prefix = row.block ? '' : prefixOf(this.text.slice(row.start, row.end), row.kind)
          // At the start of a list item or quote, the bullet goes first.
          if (prefix && from === row.start + prefix.length && row.kind !== 'heading') from = row.start
          else from -= [...chars.segment(this.text.slice(Math.max(0, from - 40), from))].pop()?.segment.length ?? 0
        } else if (type === 'deleteContentForward') to += [...chars.segment(this.text.slice(to, to + 40))][0]?.segment.length ?? 0
        else if (aimed && aimed.from !== null && aimed.to !== null && aimed.from < aimed.to) [from, to] = [aimed.from, aimed.to]
        else if (/Backward/.test(type)) from = Math.max(0, from - 1)
        else to = Math.min(this.text.length, to + 1)
      }
      if (from < to) this.replace(from, to, '', !none)
    })

    on(root, 'compositionstart', () => {
      const sel = this.pageSel()
      if (sel) this.sel = sel
      this.remember(false)
      this.composing = true
    })
    on(root, 'compositionend', () => {
      this.composing = false
      this.takeFromPage()
    })
    // Anything that changed the page without asking first.
    on<InputEvent>(root, 'input', () => {
      if (!this.composing) this.takeFromPage()
    })
    on<ClipboardEvent>(root, 'paste', e => {
      took(e)
      const put = e.clipboardData?.getData('text/plain').replace(/\r\n?/g, '\n')
      if (put) this.replace(low(this.sel), high(this.sel), put, true)
    })
    const copy = (e: ClipboardEvent) => {
      const [from, to] = [low(this.sel), high(this.sel)]
      if (from === to) return
      took(e)
      e.clipboardData?.setData('text/plain', this.text.slice(from, to))
      if (e.type === 'cut') this.replace(from, to, '', true)
    }
    on(root, 'copy', copy)
    on(root, 'cut', copy)
    on(root, 'drop', took)
    on(root, 'dragstart', took)

    on<KeyboardEvent>(root, 'keydown', e => {
      if (e.isComposing || this.composing) return
      if (e.keyCode === 229) {
        // Text is about to be composed over a selection: takes that away in the source, not on the page.
        if (this.sel.anchor !== this.sel.head) this.replace(low(this.sel), high(this.sel), '', true)
        return
      }
      const now = this.pageSel()
      if (now) this.sel = now
      const { anchor, head } = this.sel
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        const key = e.key.toLowerCase()
        if (key === 'enter' || (key === 's' && !e.shiftKey)) {
          took(e)
          edit.onSubmit()
        } else if (key === 'z') {
          took(e)
          if (e.shiftKey) this.travel(edit.history.future, edit.history.past)
          else this.travel(edit.history.past, edit.history.future)
        } else if (key === 'a') {
          took(e)
          this.place(0, this.text.length)
        } else if (key === 'b' || key === 'i') {
          took(e)
          this.wrap(key === 'b' ? '**' : '*')
        }
        return
      }
      if (e.key === 'Tab') {
        const done = indentItem(this.text, head, e.shiftKey)
        if (!done) return
        took(e)
        if (done.text === this.text) return
        this.remember(true)
        this.write(done.text, done.pos)
        return
      }
      // Into a block that is shown rendered: the system would step over it.
      const way = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : 0
      if (!way || e.altKey) return
      const i = this.rows.indexOf(this.rowAt(head))
      const row = this.rows[i]!
      const next = this.rows[i + way]
      if (!next?.block) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const prefix = row.block ? 0 : (row.el.dataset.a?.length ?? 0)
        if (way < 0 ? head > row.start + prefix : head < row.end) return
      } else {
        const caret = this.caretBox()
        const box = row.el.getBoundingClientRect()
        const line = parseFloat(getComputedStyle(row.el).lineHeight) || 20
        if (way < 0 ? caret.top - box.top > line : box.bottom - caret.bottom > line) return
      }
      took(e)
      const lastLine = this.text.lastIndexOf('\n', next.end - 1) + 1
      const to = way > 0 ? next.start : e.key === 'ArrowUp' ? Math.max(next.start, lastLine) : next.end
      this.place(e.shiftKey ? anchor : to, to)
    })

    on(document, 'selectionchange', moved)
    on<MouseEvent>(root, 'mousedown', e => {
      const link = (e.target as Element).closest<HTMLElement>('.lm-link[data-href]')
      // Where the cursor already is, a link is text.
      if (link?.title && e.button === 0) {
        took(e)
        edit.onLink(link.dataset.href!)
        return
      }
      this.pressed = true
    })
    on<MouseEvent>(window, 'mouseup', e => {
      if (!this.pressed) return
      window.setTimeout(() => {
        this.pressed = false
        if (this.composing) return
        const at = e.target as Element
        const s = window.getSelection()
        if (s?.isCollapsed !== false || !this.root.contains(s.anchorNode)) {
          if (at.closest?.('button, a')) return
          const block = this.rows.find(r => r.block && r.el.contains(at))
          const last = this.rows[this.rows.length - 1]!
          if (block) {
            const spot = document.caretRangeFromPoint(e.clientX, e.clientY)
            const inside = spot && block.el.contains(spot.startContainer)
            return this.place(inside ? this.offset(spot.startContainer, spot.startOffset)! : block.end)
          }
          if (at === root && e.clientY > last.el.getBoundingClientRect().bottom) return this.place(this.text.length)
        }
        moved()
      })
    }, true)
    on(root, 'focus', () => window.setTimeout(moved))
    on(root, 'blur', () => {
      // Another app came to the front: the cursor is still here.
      if (document.activeElement === root) return
      const leave = () => {
        if (document.activeElement === root || !this.focused) return
        this.focused = false
        this.draw()
        this.peek.hide()
      }
      // The page must not move under a click that is being made.
      window.setTimeout(leave, 180)
    })
  }
}
