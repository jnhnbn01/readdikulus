import { Glyph } from './Glyph'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api'
import { copyText } from './clipboard'
import { highlightCode } from './highlightCode'
import { t } from './i18n'
import { isPicture, isTableSep } from './markdownLines'
import { NOTE_PICTURE, notePicture, withoutPictures } from './notePictures'
import { esc, tex } from './render'
import { fitting } from './pictures'

/** Matches grounded citation chips like `[§3.2]`, `[Sec. 3.2]`, `[Eq. 4]`, `[Eq. (4)]`, `[Table 2]`, `[Fig. 3]`, `[그림 2]`, `[표 1]`, `[식 4]`, `[3.2절]`, `[Appendix A]`, `[p. 5]`. */
export const GROUNDED_CITE_RE =
  /\[((?:§\s*(?:\d+(?:\.\d+)*|[A-Z](?:\.\d+)*)|(?:Sec(?:tion)?s?\.?|Appendix|App\.?|부록)\s+(?:\d+(?:\.\d+)*|[A-Z](?:\.\d+)*)|(?:\d+(?:\.\d+)*)절|(?:Eq(?:uation)?s?\.?|수?식)\s*\(?\d+(?:\.\d+)?\)?|(?:Fig(?:ure)?s?\.?|그림|Tab(?:le)?s?\.?|표)\s*[A-Z]?\d+(?:[.-]\d+)?|p\.?\s*\d+))\]/gi

/** Renders inline Markdown + KaTeX (`$...$`, `\(...\)`) + clickable grounded citation chips. */
function renderInline(raw: string, onJumpRef?: boolean): string {
  const placeholders: string[] = []
  const stash = (html: string) => {
    const i = placeholders.length
    placeholders.push(html)
    return `\uE010${i}\uE011`
  }

  // A picture within a line is named only.
  let s = withoutPictures(raw, '$1')
  // 1. Inline code spans first so math/markdown inside code isn't touched.
  s = s.replace(/`([^`\n]+)`/g, (_m, body: string) => stash(`<code class="rm-icode">${esc(body)}</code>`))

  // 2. Inline display math `$$...$$` on a single line or inline math `$...$` / `\(...\)`.
  s = s.replace(/\$\$([^$\n]+?)\$\$/g, (_m, expr: string) => stash(`<span class="rm-math-inline">${tex(expr.trim(), false)}</span>`))
  s = s.replace(/\\\((.+?)\\\)/g, (_m, expr: string) => stash(`<span class="rm-math-inline">${tex(expr.trim(), false)}</span>`))
  s = s.replace(/(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)\$/g, (_m, expr: string) => {
    // Avoid currency like `$100 and $200` when the match starts with digits followed by space/word.
    if (/^\d[\d,.]*\s+[a-zA-Z]/.test(expr)) return _m
    return stash(`<span class="rm-math-inline">${tex(expr.trim(), false)}</span>`)
  })

  // 3. Markdown links `[label](https://...)`
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) =>
    stash(`<a class="ext-link" href="#" data-href="${esc(url)}" title="${esc(url)}">${esc(label)}</a>`)
  )

  // 4. Grounded citation chips `[§3.2]`, `[Eq. 4]`, `[Table 2]`, `[Fig. 3]`, etc.
  if (onJumpRef) {
    s = s.replace(GROUNDED_CITE_RE, (_m, label: string) => {
      const clean = label.trim()
      return stash(`<button type="button" class="cite-chip" data-cite-ref="${esc(clean)}">${esc(clean)}</button>`)
    })
  } else {
    s = s.replace(GROUNDED_CITE_RE, (_m, label: string) =>
      stash(`<span class="cite-chip static">${esc(label.trim())}</span>`)
    )
  }

  // 5. Escape remaining plain text, then apply bold / italic / bare URLs.
  s = esc(s)
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
  s = s.replace(/(https?:\/\/[^\s<>"')]+)/g, url => {
    const clean = url.replace(/[.,;:!?]+$/, '')
    const tail = url.slice(clean.length)
    return `<a class="ext-link" href="#" data-href="${clean}" title="${clean}">${clean}</a>${tail}`
  })

  return s.replace(/\uE010(\d+)\uE011/g, (_m, i: string) => placeholders[Number(i)] ?? '')
}

type MdBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'para'; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'code'; lang: string; code: string; open?: boolean }
  | { kind: 'math'; expr: string }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'quote'; alert?: 'NOTE' | 'TIP' | 'WARNING' | 'IMPORTANT'; lines: string[] }
  | { kind: 'hr' }
  | { kind: 'image'; name: string; id: string }

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  // `\|` is a bar within a cell.
  return trimmed.split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'))
}

/**
 * Incremental streaming-safe Markdown parser: handles unclosed fenced code blocks and unclosed
 * `$$` display math gracefully while the LLM is still streaming tokens.
 */
function parseMarkdown(text: string): MdBlock[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: MdBlock[] = []
  let i = 0

  while (i < lines.length) {
    const raw = lines[i]!
    const trimmed = raw.trim()
    if (!trimmed) {
      i++
      continue
    }

    // Fenced code block ```lang ... ```
    const fence = /^```(\w*)/.exec(trimmed)
    if (fence) {
      const lang = fence[1] ?? ''
      const buf: string[] = []
      i++
      let closed = false
      while (i < lines.length) {
        if (/^```\s*$/.test(lines[i]!.trim())) {
          closed = true
          i++
          break
        }
        buf.push(lines[i]!)
        i++
      }
      blocks.push({ kind: 'code', lang, code: buf.join('\n'), open: !closed })
      continue
    }

    // Display math block `$$ ... $$` or `\[ ... \]`
    if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) {
      const isDollar = trimmed.startsWith('$$')
      const closeTok = isDollar ? '$$' : '\\]'
      const afterOpen = trimmed.slice(2).trim()
      if (afterOpen.endsWith(closeTok) && afterOpen.length > 2) {
        blocks.push({ kind: 'math', expr: afterOpen.slice(0, -2).trim() })
        i++
        continue
      }
      const buf: string[] = []
      if (afterOpen) buf.push(afterOpen)
      i++
      while (i < lines.length) {
        const cur = lines[i]!.trim()
        if (cur.endsWith(closeTok)) {
          const head = cur.slice(0, -closeTok.length).trim()
          if (head) buf.push(head)
          i++
          break
        }
        buf.push(lines[i]!)
        i++
      }
      if (buf.length) blocks.push({ kind: 'math', expr: buf.join('\n').trim() })
      continue
    }

    if (isPicture(trimmed)) {
      const [, name, id] = NOTE_PICTURE.exec(trimmed) ?? []
      if (id) {
        blocks.push({ kind: 'image', name: name ?? '', id })
        i++
        continue
      }
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: 'hr' })
      i++
      continue
    }

    // ATX Headings (# .. ####)
    const head = /^(#{1,4})\s+(.+)$/.exec(trimmed)
    if (head) {
      blocks.push({ kind: 'heading', level: head[1]!.length, text: head[2]!.trim() })
      i++
      continue
    }

    // GFM Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]!)) {
      const headers = splitTableRow(raw)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i]!.trim().includes('|') && lines[i]!.trim() !== '') {
        rows.push(splitTableRow(lines[i]!))
        i++
      }
      blocks.push({ kind: 'table', headers, rows })
      continue
    }

    // Blockquote / Callout (`> [!NOTE] ...`)
    if (/^>\s?/.test(trimmed)) {
      const qLines: string[] = []
      let alert: 'NOTE' | 'TIP' | 'WARNING' | 'IMPORTANT' | undefined
      while (i < lines.length && /^>\s?/.test(lines[i]!.trim())) {
        const body = lines[i]!.trim().replace(/^>\s?/, '')
        const mAlert = /^\[!(NOTE|TIP|WARNING|IMPORTANT)\]\s*(.*)$/i.exec(body)
        if (mAlert && qLines.length === 0 && !alert) {
          alert = mAlert[1]!.toUpperCase() as 'NOTE' | 'TIP' | 'WARNING' | 'IMPORTANT'
          if (mAlert[2]) qLines.push(mAlert[2])
        } else {
          qLines.push(body)
        }
        i++
      }
      blocks.push({ kind: 'quote', alert, lines: qLines })
      continue
    }

    // Unordered list (`- `, `* `, `• `)
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^[-*•]\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^[-*•]\s+/, ''))
        i++
      }
      blocks.push({ kind: 'ul', items })
      continue
    }

    // Ordered list (`1. `, `2. `)
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^\d+\.\s+/, ''))
        i++
      }
      blocks.push({ kind: 'ol', items })
      continue
    }

    // Paragraph (join consecutive plain lines until blank or next block starter)
    const pLines: string[] = [trimmed]
    i++
    while (i < lines.length) {
      const next = lines[i]!.trim()
      if (
        !next ||
        isPicture(next) ||
        /^```/.test(next) ||
        next.startsWith('$$') ||
        next.startsWith('\\[') ||
        /^#{1,4}\s+/.test(next) ||
        /^[-*•]\s+/.test(next) ||
        /^\d+\.\s+/.test(next) ||
        /^>\s?/.test(next) ||
        (next.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]!))
      ) {
        break
      }
      pLines.push(next)
      i++
    }
    blocks.push({ kind: 'para', text: pLines.join('\n') })
  }

  return blocks
}

/** A picture of a note; its name stands in until it is here, or when it cannot be had. */
function NotePicture({ id, name }: { id: string; name: string }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let on = true
    notePicture(id).then(url => on && setSrc(url), () => on && setSrc(null))
    return () => {
      on = false
    }
  }, [id])
  return src ? <img className="rm-picture" src={fitting(src)} alt={name} draggable={false} /> : <span className="rm-picture-name">{name || t('Image')}</span>
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const html = useMemo(() => highlightCode(code, lang), [code, lang])
  return (
    <div className="rm-code-wrap">
      <div className="rm-code-head">
        <span>{lang || 'code'}</span>
        <button
          type="button"
          className="rm-code-copy ico"
          onClick={() => {
            void copyText(code).then(ok => {
              if (!ok) return
              setCopied(true)
              window.clearTimeout(timer.current)
              timer.current = window.setTimeout(() => setCopied(false), 1400)
            })
          }} title={copied ? t('Copied') : t('Copy')} aria-label={copied ? t('Copied') : t('Copy')}><Glyph name={copied ? 'check' : 'copy'} /></button>
      </div>
      <pre className="rm-code-pre">
        <code dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  )
}

/**
 * Rich AI Research Markdown renderer: supports GFM tables, syntax-highlighted code blocks,
 * KaTeX inline & display equations, callouts, links, and clickable grounded citation chips.
 */
export const RichMarkdown = memo(function RichMarkdown({
  text,
  onJumpRef,
  className,
}: {
  text: string
  onJumpRef?: (refLabel: string) => void
  className?: string
}) {
  const blocks = useMemo(() => parseMarkdown(text), [text])
  const clickableRef = !!onJumpRef

  const handleClick = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement
    const chip = el.closest<HTMLElement>('button.cite-chip[data-cite-ref]')
    if (chip?.dataset.citeRef && onJumpRef) {
      e.preventDefault()
      e.stopPropagation()
      onJumpRef(chip.dataset.citeRef)
      return
    }
    const ext = el.closest<HTMLElement>('a.ext-link[data-href]')
    if (ext?.dataset.href) {
      e.preventDefault()
      e.stopPropagation()
      void api.openExternalUrl(ext.dataset.href).catch(() => {})
    }
  }

  return (
    <div className={`rich-md${className ? ` ${className}` : ''}`} onClick={handleClick}>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case 'heading': {
            const Tag = b.level <= 2 ? 'h4' : 'h5'
            return <Tag key={i} className={`rm-h rm-h${b.level}`} dangerouslySetInnerHTML={{ __html: renderInline(b.text, clickableRef) }} />
          }
          case 'para':
            return (
              <p
                key={i}
                className="rm-p"
                dangerouslySetInnerHTML={{
                  __html: b.text
                    .split('\n')
                    .map(line => renderInline(line, clickableRef))
                    .join('<br/>'),
                }}
              />
            )
          case 'ul':
            return (
              <ul key={i} className="rm-list">
                {b.items.map((item, j) => (
                  <li key={j} dangerouslySetInnerHTML={{ __html: renderInline(item, clickableRef) }} />
                ))}
              </ul>
            )
          case 'ol':
            return (
              <ol key={i} className="rm-list rm-olist">
                {b.items.map((item, j) => (
                  <li key={j} dangerouslySetInnerHTML={{ __html: renderInline(item, clickableRef) }} />
                ))}
              </ol>
            )
          case 'code':
            return <CodeBlock key={i} lang={b.lang} code={b.code} />
          case 'math':
            return (
              <div
                key={i}
                className="rm-math-block"
                dangerouslySetInnerHTML={{ __html: tex(b.expr, true) }}
              />
            )
          case 'table':
            return (
              <div key={i} className="rm-table-wrap">
                <table className="rm-table">
                  <thead>
                    <tr>
                      {b.headers.map((h, j) => (
                        <th key={j} dangerouslySetInnerHTML={{ __html: renderInline(h, clickableRef) }} />
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, r) => (
                      <tr key={r}>
                        {b.headers.map((_h, c) => (
                          <td key={c} dangerouslySetInnerHTML={{ __html: renderInline(row[c] ?? '', clickableRef) }} />
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          case 'quote':
            return (
              <blockquote key={i} className={`rm-quote${b.alert ? ` rm-alert-${b.alert.toLowerCase()}` : ''}`}>
                {b.alert && <div className="rm-alert-title">{b.alert}</div>}
                <div
                  dangerouslySetInnerHTML={{
                    __html: b.lines.map(l => renderInline(l, clickableRef)).join('<br/>'),
                  }}
                />
              </blockquote>
            )
          case 'image':
            return <NotePicture key={i} id={b.id} name={b.name} />
          case 'hr':
            return <hr key={i} className="rm-hr" />
        }
      })}
    </div>
  )
})
