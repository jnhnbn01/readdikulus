import katex from 'katex'

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const TOKEN = /⟦M(\d+)⟧/g
const MAX_TEX_CACHE = 4000
const cache = new Map<string, string>()

function cacheSet(key: string, val: string) {
  if (cache.size >= MAX_TEX_CACHE) {
    // Evict the oldest 20% in insertion order to keep KaTeX memory bounded across long sessions.
    let drop = Math.floor(MAX_TEX_CACHE * 0.2)
    for (const k of cache.keys()) {
      cache.delete(k)
      if (--drop <= 0) break
    }
  }
  cache.set(key, val)
}

const KATEX_MACROS: Record<string, string> = {
  '\\mathds': '\\mathbb',
  '\\llbracket': '[\\![',
  '\\rrbracket': ']\\!]',
  '\\xspace': '',
  '\\protect': '',
  '\\mbox': '\\text',
}

function clampByte(n: number): string {
  const v = Number.isFinite(n) ? Math.max(0, Math.min(255, Math.round(n))) : 0
  return v.toString(16).padStart(2, '0')
}

function colorModelToCss(model: string, spec: string): string | null {
  const m = model.trim()
  const s = spec.trim()
  if (m === 'rgb') {
    const parts = s.split(',').map(v => parseFloat(v.trim()))
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      return `#${clampByte(parts[0]! * 255)}${clampByte(parts[1]! * 255)}${clampByte(parts[2]! * 255)}`
    }
  } else if (m === 'RGB') {
    const parts = s.split(',').map(v => parseFloat(v.trim()))
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      return `#${clampByte(parts[0]!)}${clampByte(parts[1]!)}${clampByte(parts[2]!)}`
    }
  } else if (m === 'gray') {
    const g = parseFloat(s)
    if (Number.isFinite(g)) {
      const hex = clampByte(g * 255)
      return `#${hex}${hex}${hex}`
    }
  } else if (m === 'HTML') {
    const clean = s.replace(/^#/, '')
    if (/^[0-9a-fA-F]{3,6}$/.test(clean)) return `#${clean}`
  } else if (m === 'cmyk') {
    const parts = s.split(',').map(v => parseFloat(v.trim()))
    if (parts.length === 4 && parts.every(Number.isFinite)) {
      const [c, mag, y, k] = parts as [number, number, number, number]
      const r = (1 - c) * (1 - k) * 255
      const g = (1 - mag) * (1 - k) * 255
      const b = (1 - y) * (1 - k) * 255
      return `#${clampByte(r)}${clampByte(g)}${clampByte(b)}`
    }
  } else if (m === 'named') {
    if (/^[a-zA-Z]+$/.test(s)) return s
  }
  return null
}

/** The `{…}` group that starts at `at`, without its braces, and where it ends. */
function group(s: string, at: number): { body: string; end: number } | null {
  if (s[at] !== '{') return null
  let depth = 0
  for (let i = at; i < s.length; i++) {
    if (s[i] === '\\') i++
    else if (s[i] === '{') depth++
    else if (s[i] === '}' && --depth === 0) return { body: s.slice(at + 1, i), end: i + 1 }
  }
  return null
}

/** An array's columns in the letters KaTeX knows: `*{3}{c}` is written out, `p{2cm}` is a left column, `@{…}` goes. */
function plainColumns(spec: string): string {
  let out = ''
  for (let i = 0; i < spec.length; i++) {
    const c = spec[i]!
    const next = () => {
      while (spec[i + 1] === ' ') i++
      const g = group(spec, i + 1)
      if (g) i = g.end - 1
      return g?.body ?? ''
    }
    if (c === '*') {
      const times = Math.min(40, Number(next()) || 1)
      out += plainColumns(next()).repeat(times)
    } else if ('@!><'.includes(c)) next()
    else if ('pmbwW'.includes(c)) {
      next()
      if (c === 'w' || c === 'W') next()
      out += 'l'
    } else if ('lcr|:'.includes(c)) out += c
    else if (/[A-Za-z]/.test(c)) out += 'l'
  }
  return out
}

/**
 * What LaTeX allows after `\\begin{array}` and KaTeX doesn't: a vertical position (`[t]`, or the empty
 * `[]` that LaTeXML writes for every array) and column types beyond l, c and r.
 */
function plainEnvironments(source: string): string {
  // `[t]` would show as text in these.
  let s = source.replace(/(\\begin\s*\{(?:aligned|alignedat|gathered|split)\})\s*\[\s*[tbc]?\s*\]/g, '$1')
  s = s.replace(/\\(begin|end)\s*\{(?:tabular|tabularx|array)\*?\}/g, '\\$1{array}')
  const open = /\\begin\{array\}\s*(?:\[[^\]]*\]\s*)?(?=\{)/g
  let out = ''
  let at = 0
  for (let m = open.exec(s); m; m = open.exec(s)) {
    const cols = group(s, open.lastIndex)
    if (!cols) break
    out += `${s.slice(at, m.index)}\\begin{array}{${plainColumns(cols.body)}}`
    at = open.lastIndex = cols.end
  }
  return out + s.slice(at)
}

/**
 * Normalizes LaTeXML / xcolor / PGF macros that KaTeX does not understand (such as
 * `\color[rgb]{.5,.5,.5}`, `\definecolor[named]{...}{...}{...}`, and `\pgfsys@color@...{...}`)
 * into standard KaTeX-compatible TeX while preserving the author's intended colors.
 */
export function sanitizeTex(source: string): string {
  let s = source
  // Strip `\definecolor[opt]{name}{model}{spec}` emitted by LaTeXML/xcolor.
  s = s.replace(/\\definecolor(?:\[[^\]]*\])?\s*\{[^{}]*\}\s*\{[^{}]*\}\s*\{[^{}]*\}/g, '')
  // Strip PGF/TikZ driver color macros (`\pgfsys@color@gray@stroke{.5}`, etc.).
  s = s.replace(/\\pgfsys@[a-zA-Z@]+(?:\s*\{[^{}]*\})*/g, '')
  // Convert `\color[model]{spec}` and `\textcolor[model]{spec}` to KaTeX `\color{#rrggbb}`.
  s = s.replace(/\\(text)?color\s*\[([^\]]+)\]\s*\{([^{}]+)\}/g, (_m, textPrefix: string | undefined, model: string, spec: string) => {
    const css = colorModelToCss(model, spec)
    if (!css) return ''
    return `\\${textPrefix ?? ''}color{${css}}`
  })
  // Normalize `\hspace*{...}` and drop `\vspace*{...}` inside math.
  s = s.replace(/\\hspace\*\s*(\{[^{}]*\})/g, '\\hspace$1')
  s = s.replace(/\\vspace\*?\s*\{[^{}]*\}/g, '')
  // Line-breaking hints, and boxes that only change the size of what is in them.
  s = s.replace(/\\(?:penalty|hskip|kern)(?![a-zA-Z])(?=\s*(?:\\|\}|$))/g, '').replace(/\\penalty\s*-?\d+/g, '')
  s = s.replace(/\\(?:scalebox\s*\{[^{}]*\}(?:\s*\[[^\]]*\])?|resizebox\*?\s*\{[^{}]*\}\s*\{[^{}]*\})\s*(?=\{)/g, '\\text')
  // Leftovers of PDF fonts: control characters, private-use glyphs and variation selectors.
  s = s.replace(/[\t\n\r]/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f\ue000-\uf8ff\ufe00-\ufe0f]/g, '')
  return plainEnvironments(s)
}

/** Draws TeX; a second `_` or `^` on one symbol, an error in TeX, goes on an empty one after it. */
function draw(source: string, options: katex.KatexOptions): string {
  let s = source
  for (let tries = 0; ; tries++) {
    try {
      return katex.renderToString(s, { ...options, throwOnError: true, macros: { ...KATEX_MACROS } })
    } catch (e) {
      const { message = '', position } = e as { message?: string; position?: number }
      if (tries >= 12 || position === undefined || !/Double (?:sub|super)script/.test(message)) throw e
      s = `${s.slice(0, position)}{}${s.slice(position)}`
    }
  }
}

export function tex(source: string, display: boolean): string {
  const key = `${display ? 'D' : 'I'}${source}`
  let html = cache.get(key)
  if (html === undefined) {
    const cleaned = sanitizeTex(source)
    try {
      html = draw(cleaned, { displayMode: display, output: 'html', strict: 'ignore' })
    } catch {
      // Fallback: strip any remaining internal LaTeX `@`-macros (e.g. `\foo@bar{...}`) before giving up.
      const stripped = cleaned.replace(/\\[a-zA-Z]*@[a-zA-Z@]*(?:\[[^\]]*\])?(?:\s*\{[^{}]*\})*/g, '')
      html = katex.renderToString(stripped, {
        displayMode: display,
        throwOnError: false,
        output: 'html',
        strict: 'ignore',
        macros: { ...KATEX_MACROS },
      })
    }
    cacheSet(key, html)
  }
  return html
}

function trimUrlTrailing(raw: string): { url: string; tail: string } {
  let url = raw
  let tail = ''
  while (url.length > 0) {
    const ch = url[url.length - 1]!
    if (ch === '.' || ch === ',' || ch === ';' || ch === ':' || ch === '!' || ch === '?' || ch === ']' || ch === '}') {
      tail = ch + tail
      url = url.slice(0, -1)
    } else if (ch === ')') {
      const opens = (url.match(/\(/g) ?? []).length
      const closes = (url.match(/\)/g) ?? []).length
      if (closes > opens) {
        tail = ch + tail
        url = url.slice(0, -1)
      } else {
        break
      }
    } else {
      break
    }
  }
  return { url, tail }
}

function unescapeHref(escaped: string): string {
  return escaped.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}

/**
 * Renders lightweight inline Markdown (`**bold**`, `*italic*`, `` `code` ``, `[label](url)`)
 * and bare `http(s)://` URLs on already-escaped text, keeping inline code and math sentinels intact.
 */
function formatInlineEscaped(escaped: string): string {
  const codeSpans: string[] = []
  let s = escaped.replace(/`([^`\n]+)`/g, (_m, body: string) => {
    const idx = codeSpans.length
    codeSpans.push(`<code class="inline-code">${body}</code>`)
    return `\u0001C${idx}\u0001`
  })
  const linkSpans: string[] = []
  const formatLabel = (label: string) =>
    label
      .replace(/\*\*\*([^\s*\n](?:[^\n]*?[^\s*\n])?)\*\*\*/g, '<strong><em>$1</em></strong>')
      .replace(/\*\*([^\s*\n](?:[^\n]*?[^\s*\n])?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^\s*\n](?:[^\n]*?[^\s*\n])?)\*(?!\*)/g, '$1<em>$2</em>')
  // 1a. Internal HTML anchor links preserved from arXiv LaTeXML: `[Fig. 2](#S3.F2)`
  s = s.replace(/\[([^\]\n]+)\]\(#([A-Za-z0-9._:-]+)\)/g, (_m, label: string, anchor: string) => {
    const safeAnchor = esc(anchor)
    const idx = linkSpans.length
    linkSpans.push(`<a class="int-link" href="#${safeAnchor}" data-anchor="${safeAnchor}">${formatLabel(label)}</a>`)
    return `\u0001L${idx}\u0001`
  })
  // 1b. External Markdown links: `[label](https://...)`
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)\u0000\u0001]+)\)/g, (_m, label: string, rawHref: string) => {
    const cleanHref = unescapeHref(rawHref)
    const safeHref = esc(cleanHref)
    const idx = linkSpans.length
    linkSpans.push(`<a class="ext-link" href="${safeHref}" data-href="${safeHref}" title="${safeHref}" rel="noopener noreferrer">${formatLabel(label)}</a>`)
    return `\u0001L${idx}\u0001`
  })
  // 2. Bare `https://...` or `http://...` URLs (works for cached papers, tables, and references too)
  s = s.replace(/https?:\/\/[^\s<>"'*\u0000\u0001]+/g, (raw: string) => {
    const { url, tail } = trimUrlTrailing(raw)
    if (url.length <= 8) return raw
    const cleanHref = unescapeHref(url)
    const safeHref = esc(cleanHref)
    const idx = linkSpans.length
    linkSpans.push(`<a class="ext-link" href="${safeHref}" data-href="${safeHref}" title="${safeHref}" rel="noopener noreferrer">${url}</a>`)
    return `\u0001L${idx}\u0001${tail}`
  })
  s = s.replace(/\*\*\*([^\s*\n](?:[^\n]*?[^\s*\n])?)\*\*\*/g, '<strong><em>$1</em></strong>')
  s = s.replace(/\*\*([^\s*\n](?:[^\n]*?[^\s*\n])?)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/(^|[^*])\*([^\s*\n](?:[^\n]*?[^\s*\n])?)\*(?!\*)/g, '$1<em>$2</em>')
  if (linkSpans.length) {
    s = s.replace(/\u0001L(\d+)\u0001/g, (_m, idx: string) => linkSpans[Number(idx)] ?? '')
  }
  if (codeSpans.length) {
    s = s.replace(/\u0001C(\d+)\u0001/g, (_m, idx: string) => codeSpans[Number(idx)] ?? '')
  }
  return s
}

const MAX_INLINE_CACHE = 4000
const inlineCache = new WeakMap<string[], Map<string, string>>()
const PLAIN_NEEDS_FORMAT = /[*`[\]⟦]|https?:\/\//

/** Escapes text, renders basic inline HTML/Markdown emphasis, and renders `⟦M<n>⟧` placeholders as inline KaTeX. */
export function inline(text: string, math: string[]): string {
  if (!text) return ''
  let perDoc = inlineCache.get(math)
  if (perDoc) {
    const hit = perDoc.get(text)
    if (hit !== undefined) return hit
  }
  let formatted: string
  if (!PLAIN_NEEDS_FORMAT.test(text)) {
    formatted = esc(text)
  } else {
    const mathSlots: string[] = []
    const withSentinels = text.includes('⟦')
      ? text.replace(TOKEN, (full, idxStr: string) => {
          const source = math[Number(idxStr)]
          const rendered = source === undefined ? esc(full) : tex(source, false)
          const slot = mathSlots.length
          mathSlots.push(rendered)
          return `\u0000M${slot}\u0000`
        })
      : text
    const out = formatInlineEscaped(esc(withSentinels))
    formatted = mathSlots.length
      ? out.replace(/\u0000M(\d+)\u0000/g, (_m, slotStr: string) => mathSlots[Number(slotStr)] ?? '')
      : out
  }
  if (!perDoc) {
    perDoc = new Map()
    inlineCache.set(math, perDoc)
  } else if (perDoc.size >= MAX_INLINE_CACHE) {
    perDoc.clear()
  }
  perDoc.set(text, formatted)
  return formatted
}
