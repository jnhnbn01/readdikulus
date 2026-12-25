// The text side of the live Markdown editor (liveEditor.tsx): which lines belong together, what Enter and Tab do
// in a list, and where in the source a place in the rendered text is.

export type SegKind = 'blank' | 'para' | 'heading' | 'item' | 'hr' | 'quote' | 'callout' | 'code' | 'math' | 'table' | 'image'
/** A piece of the text that is shown as one: a line, or the lines of a block. `end` is before its line break. */
export type Seg = { start: number; end: number; kind: SegKind }

const ITEM = /^(\s*)([-*•]|\d+\.)(\s+)(.*)$/
const FENCE = /^\s*```/

/** A line that is a picture, and nothing else. */
export const isPicture = (line: string) => /^!\[[^\]]*\]\(note-image:\w+\)$/.test(line.trim())

export function isTableSep(line: string): boolean {
  const t = line.trim()
  if (!t.includes('-')) return false
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(t)
}

function lineKind(line: string): SegKind {
  const s = line.trim()
  if (!s) return 'blank'
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(s)) return 'hr'
  if (isPicture(s)) return 'image'
  if (/^#{1,4}\s+\S/.test(s)) return 'heading'
  if (ITEM.test(line)) return 'item'
  return 'para'
}

/** The text as pieces, in order and without gaps. A code or math block that is not closed yet is only its lines. */
export function split(text: string): Seg[] {
  const lines = text.split('\n')
  const out: Seg[] = []
  let at = 0
  for (let i = 0; i < lines.length; ) {
    const s = lines[i]!.trim()
    let last = i
    let kind = lineKind(lines[i]!)
    const math = s.startsWith('$$') ? '$$' : s.startsWith('\\[') ? '\\]' : null
    if (FENCE.test(s)) {
      const close = lines.findIndex((l, j) => j > i && /^\s*```\s*$/.test(l))
      if (close > 0) {
        last = close
        kind = 'code'
      } else kind = 'para'
    } else if (math) {
      if (s.length > 4 && s.endsWith(math)) kind = 'math'
      else {
        const close = lines.findIndex((l, j) => j > i && l.trim().endsWith(math))
        if (close > 0) {
          last = close
          kind = 'math'
        }
      }
    } else if (s.startsWith('>')) {
      kind = 'quote'
      if (/^>\s*\[!\w+\]/.test(s)) kind = 'callout'
      while (kind === 'callout' && last + 1 < lines.length && lines[last + 1]!.trim().startsWith('>')) last++
    } else if (s.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]!)) {
      kind = 'table'
      last = i + 1
      while (last + 1 < lines.length && lines[last + 1]!.includes('|')) last++
    }
    let end = at
    for (let j = i; j <= last; j++) end += lines[j]!.length + (j < last ? 1 : 0)
    out.push({ start: at, end, kind })
    at = end + 1
    i = last + 1
  }
  return out
}

/** The marks a line starts with: the bullet and what is before it, the `#` of a heading, the `>` of a quote. */
export function prefixOf(line: string, kind: SegKind): string {
  if (kind === 'heading') return /^\s*#+\s+/.exec(line)?.[0] ?? ''
  if (kind === 'quote') return /^\s*>\s?/.exec(line)?.[0] ?? ''
  if (kind === 'item') return /^\s*(?:[-*•]|\d+\.)\s+/.exec(line)?.[0] ?? ''
  return ''
}

const segAt = (segs: Seg[], pos: number): Seg => segs.find(s => pos <= s.end) ?? segs[segs.length - 1]!

const lineStart = (text: string, pos: number) => text.lastIndexOf('\n', pos - 1) + 1
const lineEnd = (text: string, pos: number) => {
  const e = text.indexOf('\n', pos)
  return e < 0 ? text.length : e
}

export type Edit = { text: string; pos: number }

/** Counts the numbered items of the list around `pos` again. */
function renumber({ text, pos }: Edit): Edit {
  const lines = text.split('\n')
  const here = text.slice(0, pos).split('\n').length - 1
  if (!ITEM.test(lines[here]!)) return { text, pos }
  const fromEnd = lineEnd(text, pos) - pos
  let first = here
  let last = here
  while (first > 0 && ITEM.test(lines[first - 1]!)) first--
  while (last + 1 < lines.length && ITEM.test(lines[last + 1]!)) last++
  const open: { indent: number; n: number }[] = []
  for (let i = first; i <= last; i++) {
    const [, indent, mark, gap, body] = ITEM.exec(lines[i]!)!
    while (open.length && open[open.length - 1]!.indent > indent!.length) open.pop()
    let level = open[open.length - 1]
    const numbered = /\d/.test(mark!)
    if (!level || level.indent < indent!.length) {
      level = { indent: indent!.length, n: open.length || !numbered ? 1 : parseInt(mark!) }
      open.push(level)
    } else level.n++
    if (numbered) lines[i] = `${indent}${level.n}.${gap}${body}`
  }
  const start = lines.slice(0, here).reduce((n, l) => n + l.length + 1, 0)
  return { text: lines.join('\n'), pos: start + lines[here]!.length - fromEnd }
}

/** Puts a block after the line or block at `pos`, with an empty line around it; the place given is the line after it. */
export function insertBlock(text: string, pos: number, block: string): Edit {
  const seg = segAt(split(text), pos)
  const before = text.slice(0, seg.kind === 'blank' ? seg.start : seg.end)
  const after = text.slice(seg.end)
  const lead = !before.trim() || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
  const trail = after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n'
  const head = before + lead + block
  return { text: head + trail + after, pos: head.length + (after.trim() ? 1 : 2) }
}

/** After a line break was put in just before `pos`: goes on with the list or quote, or ends it on an empty line. */
export function continueLine(before: string, text: string, pos: number): Edit {
  const plain = { text, pos }
  const kind = segAt(split(before), pos - 1).kind
  if (kind === 'code' || kind === 'math' || kind === 'table' || kind === 'hr' || kind === 'image') return plain
  const from = lineStart(text, pos - 1)
  const line = text.slice(from, pos - 1)
  const put = (s: string, after = '') => ({ text: text.slice(0, pos) + s + after + text.slice(pos), pos: pos + s.length })
  const rest = text.slice(pos, lineEnd(text, pos))
  if (!rest && FENCE.test(line) && /^\s*```[\w+#.-]*$/.test(line)) return put('', '\n```')
  if (!rest && line.trim() === '$$') return put('', '\n$$')
  const item = ITEM.exec(line)
  const quote = /^(\s*>\s?)(.*)$/.exec(line)
  if (!item && !quote) return plain
  if (!(item ? item[4] : quote![2])!.trim() && !rest.trim()) {
    return { text: text.slice(0, from) + text.slice(pos), pos: from }
  }
  if (quote) return put('> ')
  const mark = /\d/.test(item![2]!) ? `${parseInt(item![2]!) + 1}.` : item![2]!
  return renumber(put(`${item![1]}${mark} `))
}

/** Moves a list item one level in or out. Null when the line is not a list item. */
export function indentItem(text: string, pos: number, out: boolean): Edit | null {
  const from = lineStart(text, pos)
  const item = ITEM.exec(text.slice(from, lineEnd(text, pos)))
  if (!item) return null
  // Three spaces: what notes from Zotero use.
  const by = out ? -Math.min(3, item[1]!.length) : 3
  const next = by < 0 ? text.slice(0, from) + text.slice(from - by) : text.slice(0, from) + '   ' + text.slice(from)
  return renumber({ text: next, pos: Math.max(from, pos + by) })
}

/** The source with everything that the rendered text does not show as it is blanked out. */
const shownOnly = (src: string) =>
  src
    .replace(/\$\$[\s\S]+?\$\$|(?<!\\)\$(?!\s)[^$\n]+?(?<!\s)\$|\\\(.+?\\\)|\\\[[\s\S]+?\\\]/g, m => '\0'.repeat(m.length))
    .replace(/\]\(https?:[^\s)]+\)/g, m => '\0'.repeat(m.length))
    .replace(/⟦\d+: /g, m => '\0'.repeat(m.length))
    .replace(/<\/?(?:u|s|sub|sup)>/g, m => '\0'.repeat(m.length))

const NOT_SOURCE = '.katex, .rm-code-head, .rm-alert-title'

/** The place in `src` for a place in `el`, where it is shown rendered. */
export function sourceOffset(src: string, el: Element, node: Node, offset: number): number {
  const at = document.createRange()
  at.setStart(node, offset)
  let before = ''
  let all = ''
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    if (n.parentElement?.closest(NOT_SOURCE)) continue
    all += n.data
    if (n === node) before += n.data.slice(0, offset)
    else if (at.comparePoint(n, 0) < 0) before += n.data
  }
  const from = shownOnly(src)
  const find = (s: string, start: number) => {
    let i = start
    for (const ch of s) {
      if (/\s/.test(ch)) {
        if (/\s/.test(from[i] ?? '')) i++
        continue
      }
      const next = from.indexOf(ch, i)
      if (next >= 0) i = next + ch.length
    }
    return i
  }
  if (before === all && !src.includes('\n')) return src.length
  if (before.trim()) return find(before, 0)
  const first = all.trim()[0]
  return first ? Math.max(0, find(first, 0) - first.length) : src.length
}
