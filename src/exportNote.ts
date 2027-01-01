import type { Annotation, Doc, PaperNote, ZoteroItem } from './api'
import { generateCitekey, zoteroToCitation } from './citations'
import { roleOf } from './roles'

function stripMathPlaceholders(s: string, math: string[]): string {
  return s.replace(/⟦M(\d+)⟧/g, (_m, idx) => {
    const tex = math[Number(idx)]
    return tex ? `$${tex}$` : ''
  })
}

/** Builds a clean Obsidian / Notion compatible Markdown study note for a paper. */
export function buildStudyNoteMarkdown({
  doc,
  tr,
  annotations,
  notes,
  zoteroItem,
}: {
  doc: Doc
  tr: Record<string, string[]>
  annotations: Annotation[]
  notes: PaperNote[]
  zoteroItem?: ZoteroItem | null
}): string {
  const citeInput = zoteroItem
    ? zoteroToCitation(zoteroItem)
    : { title: doc.title, url: doc.source.startsWith('http') ? doc.source : undefined }
  const citekey = generateCitekey(citeInput)
  const today = new Date().toISOString().slice(0, 10)

  const lines: string[] = ['---']
  lines.push(`title: "${doc.title.replace(/"/g, '\\"')}"`)
  if (zoteroItem?.shortTitle) lines.push(`short_title: "${zoteroItem.shortTitle.replace(/"/g, '\\"')}"`)
  if (zoteroItem?.authors.length) {
    lines.push(`authors: [${zoteroItem.authors.map(a => `"${a.replace(/"/g, '\\"')}"`).join(', ')}]`)
  }
  if (zoteroItem?.year) lines.push(`year: ${zoteroItem.year}`)
  if (zoteroItem?.publicationTitle) {
    lines.push(`venue: "${zoteroItem.publicationTitle.replace(/"/g, '\\"')}"`)
  }
  lines.push(`citekey: ${citekey}`)
  if (zoteroItem?.doi) lines.push(`doi: "${zoteroItem.doi}"`)
  if (zoteroItem?.url) lines.push(`url: "${zoteroItem.url}"`)
  if (zoteroItem?.tags.length) {
    lines.push(`tags: [${zoteroItem.tags.map(t => `"${t.replace(/"/g, '\\"')}"`).join(', ')}]`)
  }
  lines.push(`exported: ${today}`)
  lines.push('---', '')

  lines.push(`# ${doc.title}`, '')
  const metaBits: string[] = []
  if (zoteroItem?.authors.length) metaBits.push(zoteroItem.authors.join(', '))
  if (zoteroItem?.year) metaBits.push(zoteroItem.year)
  if (zoteroItem?.publicationTitle) metaBits.push(`*${zoteroItem.publicationTitle}*`)
  if (metaBits.length) lines.push(metaBits.join(' · '), '')

  if (notes.length > 0) {
    lines.push('## Notes', '')
    notes.forEach((n, idx) => {
      if (notes.length > 1) lines.push(`### Note ${idx + 1}`, '')
      lines.push(n.markdown.trim(), '')
    })
  }

  if (annotations.length > 0) {
    lines.push('## Highlights & Annotations', '')
    for (const ann of annotations) {
      const page = ann.pageLabel ? `p.${ann.pageLabel}` : ''
      const kind = { highlight: 'Highlight', underline: 'Underline', note: 'Note', text: 'Text box', image: 'Area', ink: 'Drawing' }[ann.annotationType]
      const header = [roleOf(ann), kind, page].filter(Boolean).join(' · ')
      if (ann.text.trim()) {
        lines.push(`> ${stripMathPlaceholders(ann.text.trim(), doc.math)}`)
        // Include paired translation sentence when anchored!
        if (ann.anchor) {
          const trSents = tr[String(ann.anchor.unitId)]
          const trLine = trSents?.[ann.anchor.sentenceIndex]
          if (trLine?.trim()) {
            lines.push(`> — *${stripMathPlaceholders(trLine.trim(), doc.math)}*`)
          }
        }
        lines.push(`— ${header}`, '')
      } else if (header) {
        lines.push(`**${header}**`, '')
      }
      if (ann.comment.trim()) {
        lines.push(ann.comment.trim(), '')
      }
    }
  }

  return lines.join('\n').trim() + '\n'
}
