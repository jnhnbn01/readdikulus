import { useEffect, useRef, useState } from 'react'
import { copyText } from './clipboard'
import { t, useT } from './i18n'

/** Table rows as GitHub Markdown; the first row is the header. Pipes and line breaks are escaped. */
export function tableToMarkdown(rows: string[][]): string {
  if (!rows.length) return ''
  const width = Math.max(...rows.map(r => r.length))
  const cell = (s: string) => cleanCell(s).replace(/\|/g, '\\|')
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => cell(r[i] ?? '')).join(' | ')} |`
  const [head, ...body] = rows
  return [line(head!), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...body.map(line)].join('\n')
}

/** Table rows as CSV (RFC 4180 quoting). */
export function tableToCsv(rows: string[][]): string {
  const width = Math.max(0, ...rows.map(r => r.length))
  const q = (s: string) => {
    const v = cleanCell(s)
    return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
  }
  return rows.map(r => Array.from({ length: width }, (_, i) => q(r[i] ?? '')).join(',')).join('\n')
}

function cleanCell(s: string): string {
  return s
    .replace(/⟦(IMG|ICON):[^⟧]*⟧/g, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

type Option = { label: string; text: () => string }

/** Small copy control shown on hover over an equation or table. */
export function BlockCopy({ options, title }: { options: Option[]; title: string }) {
  useT()
  const [done, setDone] = useState<string | null>(null)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = async (o: Option) => {
    if (await copyText(o.text())) {
      setDone(o.label)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setDone(null), 1400)
    }
  }
  return (
    <div className="block-copy" role="group" aria-label={title} onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect x="5" y="5" width="8.5" height="8.5" rx="1.8" />
        <path d="M10.5 5V3.8A1.3 1.3 0 0 0 9.2 2.5H3.8a1.3 1.3 0 0 0-1.3 1.3v5.4a1.3 1.3 0 0 0 1.3 1.3H5" />
      </svg>
      {options.map(o => (
        <button key={o.label} type="button" onClick={() => void copy(o)} title={t('Copy as {format}', { format: o.label })}>
          {done === o.label ? t('Copied') : o.label}
        </button>
      ))}
    </div>
  )
}
