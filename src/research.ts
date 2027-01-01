// Cards, Questions and Ideas as the Markdown of their notes. That text is all there is of them: it reads well in Zotero, can
// be changed there, and whatever was added to it by hand stays. Nothing of the app is used here, so that it can be tested alone.

export type CardText = { claim: string; doubt: string; forMe: string; extra: string }

export const SIDES = ['For', 'Against', 'Method', 'Gap'] as const
export type Side = (typeof SIDES)[number]
/** One line of evidence, and where it is from. */
export type Evidence = { side: Side | null; text: string; quote: string; paper: string; url: string }

export type QuestionStatus = 'Open' | 'Answered'
export type Question = { kind: 'question'; title: string; status: QuestionStatus; answer: string; evidence: Evidence[]; terms: string[]; extra: string }

export const IDEA_STATUSES = ['Seed', 'Active', 'Parked', 'Dropped'] as const
export type IdeaStatus = (typeof IDEA_STATUSES)[number]
/** The paper that comes close to an idea, and what it leaves open. */
export type NearWork = { title: string; url: string; text: string }
export type Idea = {
  kind: 'idea'
  title: string
  status: IdeaStatus
  hypothesis: string
  from: Evidence[]
  nearest: NearWork[]
  experiment: string
  dropIf: string
  why: string
  wake: string
  terms: string[]
  extra: string
}
export type Item = Question | Idea

// ---- Sections of a note ----
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
type Sections = { head: string; parts: Map<string, string>; extra: string }

/** Splits at the `## ` headings named in `known`; what stands under any other is `extra`, as it is. */
function sections(markdown: string, known: readonly string[]): Sections {
  const parts = new Map<string, string>()
  const extra: string[] = []
  let head = ''
  for (const block of markdown.replace(/\r\n/g, '\n').split(/^(?=## )/m)) {
    const m = /^## +([^\n]+)\n?([\s\S]*)$/.exec(block)
    const name = m && known.find(k => k.toLowerCase() === m[1]!.trim().toLowerCase())
    if (m && name && !parts.has(name)) parts.set(name, m[2]!.trim())
    else if (m) extra.push(block.trim())
    else head = block
  }
  return { head, parts, extra: extra.join('\n\n') }
}
const join = (...blocks: string[]) => blocks.map(b => b.replace(/^\s*\n|\s+$/g, '')).filter(Boolean).join('\n\n')
/** What was added by hand without a heading goes back before the sections, or it would end up in the last one. */
const apart = (extra: string): [loose: string, rest: string] => {
  const at = extra.search(/^## /m)
  return at < 0 ? [extra, ''] : [extra.slice(0, at), extra.slice(at)]
}
const section = (name: string, body: string) => (body.trim() ? `## ${name}\n\n${body.trim()}` : '')

// ---- The Card of a paper ----
const CARD = ['Claim', 'Doubt', 'For me'] as const
export const isCard = (markdown: string) => /^\s*# Card *(\n|$)/.test(markdown)
export const emptyCard = (): CardText => ({ claim: '', doubt: '', forMe: '', extra: '' })

export function readCard(markdown: string): CardText {
  const { head, parts, extra } = sections(markdown, CARD)
  const loose = head.replace(/^\s*# Card *\n?/, '').trim()
  return { claim: parts.get('Claim') ?? '', doubt: parts.get('Doubt') ?? '', forMe: parts.get('For me') ?? '', extra: join(loose, extra) }
}
export function writeCard(c: CardText): string {
  const [loose, rest] = apart(c.extra)
  return join('# Card', loose.trim(), section('Claim', c.claim), section('Doubt', c.doubt), section('For me', c.forMe), rest.trim())
}
export const cardIsEmpty = (c: CardText) => !join(c.claim, c.doubt, c.forMe)

// ---- Lists ----
const linkText = (s: string) => oneLine(s).replace(/\[/g, '(').replace(/\]/g, ')')
const LINK = / ?\[([^\]]*)\]\(([^)\s]+)\)\s*$/

function writeEvidence(e: Evidence): string {
  // These marks tell the quote from the rest.
  const plainly = (s: string) => oneLine(s).replace(/[“”]/g, '"')
  const quote = plainly(e.quote)
  return ['-', e.side && `**${e.side}**`, plainly(e.text), quote && `“${quote}”`, e.url && `[${linkText(e.paper) || e.url}](${e.url})`].filter(Boolean).join(' ')
}
function readEvidence(line: string): Evidence | null {
  let rest = oneLine(line.replace(/^\s*[-*•] +/, ''))
  if (!rest) return null
  const link = LINK.exec(rest)
  if (link) rest = rest.slice(0, link.index).trim()
  const quote = /“([^”]*)”$/.exec(rest)
  if (quote) rest = rest.slice(0, quote.index).trim()
  const side = /^\*\*(\w+)\*\* */.exec(rest)
  const known = side && SIDES.find(s => s === side[1])
  if (side && known) rest = rest.slice(side[0].length)
  return { side: known || null, text: rest, quote: quote?.[1] ?? '', paper: link?.[1] ?? '', url: link?.[2] ?? '' }
}
const items = <T>(body: string | undefined, read: (line: string) => T | null): T[] =>
  (body ?? '')
    .split('\n')
    .filter(l => /^\s*[-*•] +\S/.test(l))
    .map(read)
    .filter((x): x is T => x !== null)

const writeNear = (n: NearWork) => `- [${linkText(n.title) || n.url}](${n.url})${n.text ? ` ${oneLine(n.text)}` : ''}`
function readNear(line: string): NearWork | null {
  const m = /^\s*[-*•] +\[([^\]]*)\]\(([^)\s]+)\)\s*(.*)$/.exec(line)
  return m && { title: m[1]!, url: m[2]!, text: m[3]!.trim() }
}
const readTerms = (s: string | undefined) => [...new Set((s ?? '').split(/[,\n]/).map(t => oneLine(t).toLowerCase()).filter(Boolean))]

// ---- Questions and Ideas ----
const QUESTION = ['My answer', 'Evidence', 'Key terms'] as const
const IDEA = ['Hypothesis', 'From', 'Nearest work', 'Smallest experiment', 'Drop if', 'Parked because', 'Wake when', 'Key terms'] as const

export const newQuestion = (title: string, evidence: Evidence[] = []): Question => ({ kind: 'question', title: oneLine(title), status: 'Open', answer: '', evidence, terms: [], extra: '' })
export const newIdea = (title: string, from: Evidence[] = [], hypothesis = ''): Idea => ({
  kind: 'idea', title: oneLine(title), status: 'Seed', hypothesis, from, nearest: [], experiment: '', dropIf: '', why: '', wake: '', terms: [], extra: '',
})

export function writeItem(i: Item): string {
  const head = `# ${oneLine(i.title)}`
  const terms = section('Key terms', i.terms.join(', '))
  const [loose, rest] = apart(i.extra).map(s => s.trim()) as [string, string]
  if (i.kind === 'question') return join(head, `Question · ${i.status}`, loose, section('My answer', i.answer), section('Evidence', i.evidence.map(writeEvidence).join('\n')), terms, rest)
  return join(
    head,
    `Idea · ${i.status}`,
    loose,
    section('Hypothesis', i.hypothesis),
    section('From', i.from.map(writeEvidence).join('\n')),
    section('Nearest work', i.nearest.map(writeNear).join('\n')),
    section('Smallest experiment', i.experiment),
    section('Drop if', i.dropIf),
    section('Parked because', i.why),
    section('Wake when', i.wake),
    terms,
    rest
  )
}

/** A note that says nothing of what it is, such as one that was tagged in Zotero, is taken for a Question. */
export function readItem(markdown: string): Item {
  const title = /^\s*# +(.+)/.exec(markdown)
  const body = title ? markdown.slice(title[0].length) : markdown
  const kind = /^\s*(Question|Idea) *· *(\w+)[ \t]*(?:\n|$)/.exec(body)
  const rest = kind ? body.slice(kind[0].length) : body
  const firstLine = oneLine(markdown.trim().split('\n')[0] ?? '')
  const name = title ? oneLine(title[1]!) : firstLine
  if (kind?.[1] === 'Idea') {
    const { head, parts, extra } = sections(rest, IDEA)
    return {
      kind: 'idea',
      title: name,
      status: IDEA_STATUSES.find(s => s === kind[2]) ?? 'Seed',
      hypothesis: parts.get('Hypothesis') ?? '',
      from: items(parts.get('From'), readEvidence),
      nearest: items(parts.get('Nearest work'), readNear),
      experiment: parts.get('Smallest experiment') ?? '',
      dropIf: parts.get('Drop if') ?? '',
      why: parts.get('Parked because') ?? '',
      wake: parts.get('Wake when') ?? '',
      terms: readTerms(parts.get('Key terms')),
      extra: join(head, extra),
    }
  }
  const { head, parts, extra } = sections(rest, QUESTION)
  const loose = title ? head : head.trim().split('\n').slice(1).join('\n')
  return {
    kind: 'question',
    title: name,
    status: kind?.[2] === 'Answered' ? 'Answered' : 'Open',
    answer: parts.get('My answer') ?? '',
    evidence: items(parts.get('Evidence'), readEvidence),
    terms: readTerms(parts.get('Key terms')),
    extra: join(loose, extra),
  }
}

// ---- Links to a paper and to a mark in it ----
export type Place = { itemKey: string | null; attachmentKey: string | null; docId: string }
/** An address that opens the paper in Zotero too, and here leads back to the mark it names. */
export function placeUrl(p: Place, markId?: string): string {
  if (p.attachmentKey && markId) return `zotero://open-pdf/library/items/${p.attachmentKey}?annotation=${encodeURIComponent(markId)}`
  const own = p.itemKey ? `zotero://select/library/items/${p.itemKey}` : p.docId.startsWith('arxiv-') ? `https://arxiv.org/abs/${p.docId.slice(6)}` : `readdikulus://paper/${encodeURIComponent(p.docId)}`
  return markId ? `${own}?annotation=${encodeURIComponent(markId)}` : own
}
export type Target = { key: string | null; arxiv: string | null; docId: string | null; mark: string | null }
export function readPlace(url: string): Target | null {
  const [path = '', query = ''] = url.split('?')
  const mark = new URLSearchParams(query).get('annotation')
  const key = /^zotero:\/\/(?:open-pdf|select)\/library\/items\/([A-Z0-9]{8})$/.exec(path)?.[1]
  if (key) return { key, arxiv: null, docId: null, mark }
  const arxiv = /^https:\/\/arxiv\.org\/abs\/(.+)$/.exec(path)?.[1]
  if (arxiv) return { key: null, arxiv, docId: null, mark }
  const docId = /^readdikulus:\/\/paper\/(.+)$/.exec(path)?.[1]
  return docId ? { key: null, arxiv: null, docId: decodeURIComponent(docId), mark } : null
}

// ---- Papers that fit a Question or an Idea ----
/** The words of a text without their endings, so that "evaluating robots" has "robot evaluation". Of short ones, such as GPUs, only the plural goes. */
function stem(word: string): string {
  const w = word.replace(/(?<=..[^s])s$/, '')
  return w.length < 5 ? w : w.replace(/ie$/, 'y').replace(/(?<=[a-z]{3})(?:ations?|ating|ated|ate|ators?|ings?|ion|ed|es|e)$/, '')
}
const words = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean).map(stem)
/** How many other words may stand between those of a term. */
const APART = 6
/** Keeps the title and the abstract that far apart. */
const GAP = Array<string>(APART).fill('.')
const wordsOf = (p: Paper) => ({ title: words(p.title), all: [...words(p.title), ...GAP, ...words(p.summary)] })
/** Whether all words of `term` are in `text` close to each other, in any order. */
function near(term: string[], text: string[]): boolean {
  if (term.length === 1) return text.includes(term[0]!)
  for (let i = 0; i < text.length; i++) {
    if (!term.includes(text[i]!)) continue
    const part = text.slice(i, i + term.length + APART)
    if (term.every(w => part.includes(w))) return true
  }
  return false
}
/** Terms that so large a part of the new papers has say what field one is of, and not what it is about. */
const COMMON = 0.03
export type Paper = { title: string; summary: string }
export function commonTerms(terms: string[], papers: Paper[]): string[] {
  const texts = papers.map(p => wordsOf(p).all)
  return [...new Set(terms)].filter(t => texts.filter(x => near(words(t), x)).length > Math.max(3, papers.length * COMMON))
}
/** What a term counts for: the more words it has the more it says, and it says more in the title and less when it is common. */
const weight = (term: string[], inTitle: boolean, common: boolean) => [0.5, 1, 2][Math.min(term.length, 3) - 1]! * (inTitle ? 2 : 1) * (common ? 0.5 : 1)
/**
 * The terms a paper's title and abstract have, when it fits: one of three words, one of two in the title, or two of two in the
 * abstract. Common ones alone are not enough, unless there are three. Tried on papers that were known to fit and on all of a day.
 */
export function fits(terms: string[], paper: Paper, common: ReadonlySet<string> = new Set()): string[] | null {
  const { title, all } = wordsOf(paper)
  let sum = 0
  const hit = terms.filter(t => {
    const w = words(t)
    if (!near(w, all)) return false
    sum += weight(w, near(w, title), common.has(t))
    return true
  })
  if (sum < (terms.length === 1 ? 1 : 2)) return null
  return hit.length > 2 || hit.some(t => !common.has(t)) ? hit : null
}
/** What waits for new papers: open Questions, and Ideas that are not dropped. */
export const waits = (i: Item) => (i.kind === 'question' ? i.status === 'Open' : i.status !== 'Dropped')

// ---- One Card a day ----
export type Recall = { at: number; step: number }
const DAY = 86_400_000
const STEPS = [3, 7, 21, 60, 150]
/** When a Card comes back: later each time it was remembered, and soon again when it was not. */
export const nextRecall = (was: Recall | undefined, knew: boolean, now: number): Recall => ({ at: now, step: knew ? Math.min((was?.step ?? -1) + 1, STEPS.length - 1) : 0 })
export function dueCard<T extends { docId: string; date: string }>(cards: T[], seen: Record<string, Recall>, now: number): T | null {
  const due = (c: T) => {
    const r = seen[c.docId]
    return r ? r.at + STEPS[Math.min(r.step, STEPS.length - 1)]! * DAY : Date.parse(c.date) + STEPS[0]! * DAY
  }
  return cards.filter(c => due(c) <= now).sort((a, b) => due(a) - due(b))[0] ?? null
}
