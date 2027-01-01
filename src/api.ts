import type { Piece, Spot } from './appWindow'
import { moveReading } from './moveReading'
import { tError } from './i18n'
import { Channel, invoke } from '@tauri-apps/api/core'
import { trackAi } from './activity'
import { defaultView } from './defaultView'

export type Unit = { id: number; sentences: string[] }

/** What the translation column shows: a faithful translation or an easy explanation of each sentence. */
export type Mode = 'plain' | 'easy'

/** Target language code, e.g. `ko`. The supported list comes from `api.languages()`. */
export type Lang = string

export type Language = { code: Lang; name: string; native: string }

export type Block =
  | { kind: 'heading'; level: number; unit: Unit }
  | { kind: 'para'; unit: Unit }
  | { kind: 'static'; text: string; code: boolean }
  | { kind: 'figure'; images: string[]; caption: Unit | null }
  | { kind: 'equation'; tex: string[]; /** The equation as the PDF prints it, when `tex` is only an approximation. */ image?: string; /** `tex` was read from the picture by the AI. */ read?: boolean }
  | { kind: 'table'; caption: Unit | null; rows: string[][] }

export type Doc = { id: string; title: string; source: string; blocks: Block[]; math: string[]; anchors?: Record<string, number>; reader?: number; /** Every picture is known to be with its own figure of the web version. */ pictures?: boolean }

/** `read`: checked as read in the sidebar. */
export type Meta = { id: string; title: string; source: string; addedAt: number; units: number; read?: boolean }

/** A sidebar folder; `papers` are paper ids in order, and the first one stays visible when folded. */
export type Folder = { id: string; name: string; papers: string[]; open: boolean }

export type Status = {
  total: number
  done: number
  running: boolean
  error: string | null
  /** Retranslating the whole paper in the current style. */
  redo: boolean
  /** Saved translation is in an older style. */
  outdated: boolean
  units: Record<string, string[]>
}

export type LibrarySource = { n: number; docId: string; title: string; unitId: number | null; sentenceIndex: number | null; text: string }

export type UsageTotals = { calls: number; tokensIn: number; tokensOut: number }
export type UsageEntry = {
  at: number
  doc: string | null
  kind: string
  model: string
  tokensIn: number
  tokensOut: number
  ms: number
  ok: boolean
}
export type UsageSummary = {
  session: UsageTotals
  allTime: UsageTotals
  byModel: Record<string, UsageTotals>
  byKind: Record<string, UsageTotals>
  doc: UsageTotals | null
  recent: UsageEntry[]
}

export type ActiveTranslation = {
  id: string
  title: string
  mode: Mode
  lang: Lang
  done: number
  total: number
  redo: boolean
}

/** Which model backend runs translation, questions, summaries and the AI finder. */
export type Provider = 'claude-code' | 'codex' | 'antigravity' | 'anthropic' | 'gemini' | 'openai'

export type LlmSettings = {
  provider: Provider
  /** OpenAI-compatible preset id, e.g. `openrouter`; `custom` uses `baseUrl`. */
  preset: string
  baseUrl: string
  /** Model per slot (`claude-code`, `codex`, `antigravity`, `anthropic`, `gemini`, `openai:<preset>`); missing means the default. */
  models: Record<string, string>
  /** Reasoning effort per slot (`none|low|medium|high|xhigh|max`); missing or empty means default. */
  efforts: Record<string, string>
  /** Backup slots, in order, that take over when the chosen backend hits a limit or can't run. */
  backups: string[]
  /** Kinds of work with a model of their own; the others use the choice above. */
  roles?: Partial<Record<Role, RoleChoice>>
}

/** Kinds of work that can have a model of their own, as in Rust's `llm::ROLES`. */
export type Role = 'ask' | 'translate' | 'guide' | 'code' | 'research'
/** An empty `model` or `effort` means the slot's default. */
export type RoleChoice = { slot: string; model: string; effort: string }
/** `''`: the main choice. */
export type RoleOrMain = Role | ''

/** `model` is used until one is picked; empty means the user must pick one. */
export type Preset = { id: string; name: string; base: string; needsKey: boolean; model: string }

export type LlmConfig = {
  settings: LlmSettings
  presets: Preset[]
  /** Last four characters of each saved key, by slot. */
  keyHints: Record<string, string>
}

export type LlmProblem = 'missing' | 'logged-out' | 'no-key' | 'no-model' | 'bad-url'

/** `model` is empty when the CLI picks its own default (Codex). */
/** A backup answering calls for now, and why the chosen backend didn't. */
export type LlmBackup = { provider: Provider; label: string; model: string; effort: string; preset: string; reason: string }
export type LlmStatus = {
  provider: Provider
  label: string
  model: string
  effort: string
  preset: string
  problem: LlmProblem | null
  backup: LlmBackup | null
  /** How many saved backups are set up and could take over. */
  backups: number
}
export type RoadmapStep = 'references' | 'citing' | 'ordering'
export type RoadmapRelation = 'key-reference' | 'reference' | 'citing' | 'recent-citing'
export type RoadmapItem = {
  id: string
  title: string
  year: number | null
  citations: number | null
  relation: RoadmapRelation
  why: string
  focus: string
}
/** `after`: read after the seed paper; otherwise before it. */
export type RoadmapStage = { after: boolean; name: string; goal: string; items: RoadmapItem[] }
export type Roadmap = {
  version: number
  seed: string
  lang: Lang
  createdAt: number
  title: string
  stages: RoadmapStage[]
  openalex: boolean
}

/** A model to pick. `name` and `note` come from Codex's own list; API lists have ids only. */
/** `efforts`: the reasoning efforts it takes, when the source says so. */
export type ModelOption = { id: string; name?: string; note?: string; efforts?: string[] }

/** Key and model slot of the current choice, as in Rust's `Settings::slot`. */
export function slotOf(s: LlmSettings): string {
  return s.provider === 'openai' ? `openai:${s.preset}` : s.provider
}

/** The settings as `role` uses them, with its own backend, model and effort when it has them. */
export function settingsFor(s: LlmSettings, role: RoleOrMain): LlmSettings {
  const own = role && s.roles?.[role]
  if (!own) return s
  const viaApi = own.slot.startsWith('openai:')
  return {
    ...s,
    provider: viaApi ? 'openai' : (own.slot as Provider),
    preset: viaApi ? own.slot.slice('openai:'.length) : s.preset,
    models: { ...s.models, [own.slot]: own.model },
    efforts: { ...s.efforts, [own.slot]: own.effort },
  }
}

/** `s` after `patch` was made to what `role` uses. A role that had no model of its own gets one. */
export function patchFor(s: LlmSettings, role: RoleOrMain, patch: Partial<LlmSettings>): LlmSettings {
  if (!role) return { ...s, ...patch }
  const was = settingsFor(s, role)
  const next = { ...was, ...patch }
  const slot = slotOf(next)
  // A backend picked anew starts with the model last used on it.
  const from = slot === slotOf(was) ? next : s
  return { ...s, baseUrl: next.baseUrl, roles: { ...s.roles, [role]: { slot, model: from.models[slot] ?? '', effort: from.efforts?.[slot] ?? '' } } }
}

export type Hit = {
  id: string
  title: string
  authors: string[]
  summary: string
  published: string
  category: string
}

/** The arXiv categories the arXiv screen covers, with arXiv's own names; the backend's `AI_TAGS` is the same list. */
export const AI_TAGS: Record<string, string> = {
  'cs.AI': 'Artificial Intelligence',
  'cs.LG': 'Machine Learning',
  'cs.CL': 'Computation and Language',
  'cs.CV': 'Computer Vision and Pattern Recognition',
  'cs.RO': 'Robotics',
  'cs.IR': 'Information Retrieval',
  'cs.NE': 'Neural and Evolutionary Computing',
  'cs.MA': 'Multiagent Systems',
  'cs.SD': 'Sound',
  'eess.AS': 'Audio and Speech Processing',
  'stat.ML': 'Machine Learning (Statistics)',
}
/** `day` is set when arXiv refused the search and this is its list of that day; pass it on for the next page. */
export type AiPapers = { total: number | null; hits: Hit[]; next: number | null; day: string | null }

export type ZoteroSettings = {
  userId: string
  username: string
  localDir: string
  autoSync: boolean
  webdavUrl: string
  webdavUsername: string
}

export type ListedPiece = { id: number; piece: Piece; folded: boolean }

export type ZoteroConfig = {
  settings: ZoteroSettings
  keyHint: string | null
  localStorageFound: boolean
  defaultLocalDir: string
  webdavPasswordSet: boolean
  webdavConfigured: boolean
}

export type ZoteroKeyInfo = {
  userId: string
  username: string
  canRead: boolean
  canWrite: boolean
}

export type ZoteroCollection = {
  key: string
  name: string
  parentCollection: string | null
  numItems: number
}

export type ZoteroItem = {
  key: string
  title: string
  shortTitle?: string
  publicationTitle?: string
  authors: string[]
  year: string
  itemType: string
  doi: string
  url: string
  arxivId: string | null
  tags: string[]
  collections: string[]
  attachmentKey: string | null
  attachmentFilename: string | null
  hasLocalPdf: boolean
  hasCloudPdf: boolean
  dateModified: string
  version?: number
}

export type ZoteroBatchModifyInput = {
  itemKeys: string[]
  addCollection?: string | null
  removeCollection?: string | null
  addTags?: string[]
  removeTags?: string[]
  renameTag?: [string, string] | null
}

export type ZoteroItemsPage = {
  items: ZoteroItem[]
  total: number
  start: number
}

export type ZoteroUpdateItemInput = {
  title?: string
  shortTitle?: string
  year?: string
  doi?: string
  url?: string
  tags?: string[]
  collections?: string[]
  expectedVersion?: number
  force?: boolean
  /** The same fields as they were before the edit: only what differs is written, on top of what Zotero has by then. */
  was?: ZoteroUpdateItemInput
}

/** Something made here that Zotero doesn't take as it is: it stays here, and `reason` says why. */
export type SyncProblem = { docId: string; title: string; id: string; note: boolean; text: string; reason: string }
export type NotesSync = { notes: PaperNote[]; waiting: number; keptBoth: number; error: string | null }
export type PendingSync = { annotations: string[]; notes: string[]; waiting: number; keptBoth: number; offline: boolean; error: string | null; problems: SyncProblem[] }

export type PaperNote = {
  id: string
  zoteroKey?: string | null
  zoteroVersion?: number | null
  markdown: string
  dateModified: string
  syncState: SyncState
  /** Why it can't go to Zotero. */
  problem?: string | null
}

/** Rectangles of a passage on one page of the PDF: `[left, bottom, right, top]`, from the page's bottom left. */
export type PdfPageRects = { pageIndex: number; rects: [number, number, number, number][] }

/** The figures and tables of a page, each with the first line of its caption, and the lines of text no figure reaches over. */
export type PdfAreas = { pageIndex: number; floats: { caption: string; rect: [number, number, number, number] }[]; text: [number, number, number, number][] }
/** A passage of the paper found in its PDF. */
export type PdfAligned = { key: string; spans: PdfPageRects[] }

export type FullTextHit = {
  docId: string
  title: string
  kind: 'title' | 'original' | 'translation' | 'annotation' | 'note'
  snippet: string
  sentenceKey?: string | null
  annId?: string | null
  score: number
}

export type GlossaryEntry = {
  term: string
  translation: string
}

export type CompareRequestPaper = {
  id: string
  title: string
  year?: string
  authors?: string[]
  venue?: string
  doi?: string
  url?: string
}

export type ZoteroLink = {
  userId: string
  itemKey: string
  attachmentKey: string
  collectionKeys: string[]
  libraryVersion: number | null
  lastSyncedAt: number | null
}

export type ZoteroImportResult = {
  meta: Meta
  link: ZoteroLink
  annotationsPulled: number
  usedLocalPdf: boolean
}

export type AnnotationType = 'highlight' | 'underline' | 'note' | 'text' | 'image' | 'ink'

export type SyncState = 'local' | 'synced' | 'pending-create' | 'pending-update' | 'pending-delete'

export type AnnotationPosition = {
  pageIndex: number
  rects?: [number, number, number, number][]
  paths?: number[][]
  width?: number
  /** Rectangles on page pageIndex + 1 for a highlight that runs over a page break. */
  nextPageRects?: [number, number, number, number][]
  /** Text boxes only: the size of the letters in points, and how far the box is turned in degrees. */
  fontSize?: number
  rotation?: number
}

export type TextAnchor = {
  unitId: number
  sentenceIndex: number
  startOffset: number
  endOffset: number
  context?: string
}

export type Annotation = {
  id: string
  /** The id it had before Zotero gave it a key; the app still accepts it. */
  localId?: string | null
  zoteroKey?: string | null
  zoteroVersion?: number | null
  parentAttachment?: string | null
  annotationType: AnnotationType
  color: string
  text: string
  comment: string
  pageLabel: string
  sortIndex: string
  position?: AnnotationPosition | null
  tags: string[]
  anchor?: TextAnchor | null
  contextHint?: string | null
  syncState: SyncState
  /** Why it can't go to Zotero. */
  problem?: string | null
  dateAdded: string
  dateModified: string
}

export type CreateAnnotationInput = {
  annotationType: AnnotationType
  color: string
  text: string
  comment: string
  tags?: string[]
  anchor?: TextAnchor | null
  pageHint?: number | null
  position?: AnnotationPosition | null
  pageLabel?: string | null
}

export type UpdateAnnotationInput = {
  annotationType?: AnnotationType
  color?: string
  comment?: string
  text?: string
  tags?: string[]
  /** Where a box, an area or a sticky note was moved to. */
  position?: AnnotationPosition | null
}

export type SyncSummary = {
  annotations: Annotation[]
  pushed: number
  pulled: number
  deleted: number
  /** Highlights whose text isn't in the PDF; they stay on this computer. */
  unplaced: number
  /** Annotations Zotero refused, and why the first one was. */
  failed: number
  /** Deleted here, but worked on in Zotero since: they are back. */
  restored: number
  /** Changes that could not be sent yet. */
  waiting: number
  error?: string | null
  /** The paper is now shown in another PDF of its Zotero item, with other places on the pages. */
  pdfChanged: boolean
  syncedAt: number
}

/** Changes to annotations are sent one after another: the app handles calls side by side, and two quick
    edits of the same one must not be saved in the wrong order. */
let annotationQueue: Promise<unknown> = Promise.resolve()
const inTurn = <T,>(call: () => Promise<T>): Promise<T> => {
  const next = annotationQueue.then(call, call)
  annotationQueue = next.catch(() => {})
  return next
}

/** Papers read lately, so going back to a tab doesn't load them again. Their pictures are not in them (`pictures.ts`). */
const keptDocs = new Map<string, { stamp: string; doc: Doc }>()
const KEPT_DOCS = 12

async function getDoc(id: string): Promise<Doc> {
  // Taken before the paper: if it changes in between, the next look sees another stamp and reloads.
  const stamp = await invoke<string>('library_stamp', { id })
  const kept = keptDocs.get(id)
  keptDocs.delete(id)
  if (kept?.stamp === stamp) {
    keptDocs.set(id, kept)
    return kept.doc
  }
  const doc = await invoke<Doc>('library_get', { id })
  keptDocs.set(id, { stamp, doc })
  for (const old of keptDocs.keys()) {
    if (keptDocs.size <= KEPT_DOCS) break
    keptDocs.delete(old)
  }
  return doc
}

/** A paper's text made again: bookmarks and the reading place follow their sentences. */
async function remade<T extends Doc | null>(id: string, fresh: Promise<T>): Promise<T> {
  const old = keptDocs.get(id)?.doc
  const doc = await fresh
  if (old && doc) moveReading(old, doc)
  return doc
}

/** Opened with its PDF alone, from Zotero or arXiv: the text is still to be read (Rust `zotero::UNREAD`). */
export const isUnread = (d: Doc) => d.source === 'zotero/unread.pdf' && d.blocks.length === 0

/** Papers whose text is being read right now. */
const readings = new Map<string, Promise<Doc>>()
/** Reads the text of a paper opened with its PDF alone; asked for twice, it is read once. */
function readText(id: string, from?: { arxivId: string | null; doi: string; url: string }): Promise<Doc> {
  const now = readings.get(id)
  if (now) return now
  const reading = remade(id, invoke<Doc>('zotero_read_text', { docId: id, arxivId: from?.arxivId ?? null, doi: from?.doi || null, url: from?.url || null })).finally(() => readings.delete(id))
  readings.set(id, reading)
  return reading
}
/** What the AI is asked about a paper waits until its text is there. */
const withText = async <T,>(id: string | null, call: () => Promise<T>): Promise<T> => {
  if (id) await readings.get(id)
  return call()
}

/** The version of the PDF reader (`READER` in pdf.rs). */
const PDF_READER = 4

/** Made from a PDF by an earlier reader that broke words and formulas or left out figures. */
export const isOldPdfReading = (d: Doc) =>
  !isUnread(d) &&
  (d.reader ?? 0) < PDF_READER &&
  (!!d.reader ||
    (d.id.startsWith('pdf-') && !d.source.startsWith('arXiv:')) ||
    d.source.startsWith('zotero/') ||
    d.source.endsWith('(PDF)'))

/** Made from the paper's web version, whose figures are the authors' own pictures, not cut from the PDF. */
export const isWebReading = (d: Doc) => !d.reader && /^arXiv:\S+$/.test(d.source)

/** Pictures were cleared, or never checked against the web version, where older versions of the app mixed them up. */
export const wantsPictures = (d: Doc) =>
  (isWebReading(d) && !d.pictures && d.blocks.some(b => b.kind === 'figure')) ||
  d.blocks.some(
    b =>
      // An algorithm or a table set as a figure has none to begin with.
      (b.kind === 'figure' && b.images.length === 0 && !(d.pictures && /^\W*(algorithm|table|listing)\b/i.test(b.caption?.sentences[0] ?? ''))) ||
      (b.kind === 'table' && b.rows.some(r => r.some(c => c.includes('⟦IMG:⟧'))))
  )

export const api = {
  languages: () => invoke<Language[]>('languages'),
  list: () => invoke<Meta[]>('library_list'),
  get: getDoc,
  readText,
  remove: (id: string) => invoke<void>('library_remove', { id }),
  setRead: (id: string, read: boolean) => invoke<Meta>('library_set_read', { id, read }),
  folders: () => invoke<Folder[]>('library_folders'),
  setFolders: (folders: Folder[]) => invoke<Folder[]>('library_set_folders', { folders }),
  /** Fetches a paper with its text. It goes into Zotero only with `addToZotero` (an explicit Add). */
  openArxiv: (input: string, collection?: string | null, collections?: string[], addToZotero = false) =>
    invoke<Meta>('open_arxiv', {
      input,
      collection: collection || null,
      collections: collections && collections.length ? collections : null,
      addToZotero,
    }),
  /** Opens a paper only to read it. An arXiv paper comes as its PDF first; `readText` gets the rest. */
  openToRead: (input: string, title?: string) =>
    invoke<Meta>('open_arxiv', { input, title: title || null, pdfFirst: defaultView() === 'pdf' }),
  /** Newest AI papers on arXiv, or those matching `query`, in any of `tags`; no tag is all of `AI_TAGS`. */
  arxivPapers: (query: string, tags: string[], relevance: boolean, start: number, daily: boolean) =>
    invoke<AiPapers>('arxiv_papers', { query, tags, relevance, start, daily }),
  llmStatus: (role: RoleOrMain = '') => invoke<LlmStatus>('llm_status', { role }),
  /** The main choice's status, under `''`, and that of every role with a model of its own. */
  /** Without `check` no CLI is started, so it isn't known whether one is missing or logged out. */
  llmStatuses: (check: boolean) => invoke<Partial<Record<RoleOrMain, LlmStatus>>>('llm_statuses', { check }),
  llmSettings: () => invoke<LlmConfig>('llm_settings'),
  llmSetSettings: (settings: LlmSettings) => invoke<LlmConfig>('llm_set_settings', { settings }),
  /** Saves the API key of the current choice; an empty key removes it. */
  llmSetKey: (key: string, role: RoleOrMain = '') => invoke<LlmConfig>('llm_set_key', { key, role }),
  llmModels: (role: RoleOrMain = '') => invoke<ModelOption[]>('llm_models', { role }),
  llmOpenKeyPage: (role: RoleOrMain = '') => invoke<void>('llm_open_key_page', { role }),
  llmBackup: (role: RoleOrMain = '') => invoke<LlmBackup | null>('llm_backup', { role }),
  /** Quick translation of a selected word or short passage, read in its sentence. */
  gloss: (text: string, context: string, lang: Lang) =>
    trackAi(
      { kind: 'gloss', doc: null, title: text },
      () => invoke<{ translation: string; note: string }>('gloss_selection', { text, context, lang }),
      r => [r.translation, r.note].filter(Boolean).join('\n\n')
    ),
  /** Boils an answer down to a short note to keep with the paper. */
  answerNote: (docId: string, from: { passage: string; before: string; question: string; answer: string }, lang: Lang) =>
    trackAi(
      { kind: 'note', doc: docId, title: from.question },
      () => invoke<{ title: string; note: string }>('answer_note', { docId, ...from, lang }),
      r => r.note
    ),
  llmTest: (role: RoleOrMain = '') => invoke<{ reply: string; ms: number }>('llm_test', { role }),
  recommend: (request: string, history: { role: string; text: string }[], lang: Lang) =>
    invoke<{ reply: string; picks: { hit: Hit; why: string }[] }>('ai_recommend', { request, history, lang }),
  /** The saved roadmap of a paper unless `fresh`, else a new one; `onStep` reports progress. */
  roadmap: (docId: string, lang: Lang, fresh: boolean, onStep: (step: RoadmapStep) => void) => {
    const onEvent = new Channel<{ event: 'step'; data: { step: RoadmapStep } }>()
    onEvent.onmessage = m => onStep(m.data.step)
    return withText(docId, () => invoke<Roadmap>('paper_roadmap', { docId, lang, fresh, onEvent }))
  },
  /** The roadmap made before, or null: asking never starts one. */
  roadmapSaved: (docId: string, lang: Lang) => invoke<Roadmap | null>('paper_roadmap_saved', { docId, lang }),
  openArxivPage: (id: string) => invoke<void>('open_arxiv_page', { id }),
  openExternalUrl: (url: string) => invoke<void>('open_external_url', { url }),
  openPdf: (collection?: string | null, collections?: string[]) =>
    invoke<Meta | null>('open_pdf', {
      collection: collection || null,
      collections: collections && collections.length ? collections : null,
    }),
  translate: (id: string, mode: Mode, lang: Lang) => invoke<void>('translation_start', { id, mode, lang }),
  retranslate: (id: string, lang: Lang, mode: Mode = 'plain') =>
    invoke<Doc>('translation_redo', { id, mode, lang }),
  status: (id: string, mode: Mode, lang: Lang) => invoke<Status>('translation_status', { id, mode, lang }),
  translationActive: () => invoke<ActiveTranslation[]>('translation_active'),
  cancel: (id: string, mode: Mode, lang: Lang) => invoke<void>('translation_cancel', { id, mode, lang }),
  updateCheck: () => invoke<{ current: string; latest: string | null; available: boolean }>('update_check'),
  /** Downloads the new version, telling the percentage; then the app quits and opens again as that version. */
  updateInstall: (onPercent: (percent: number) => void) => {
    const onProgress = new Channel<number>()
    onProgress.onmessage = onPercent
    return invoke<void>('update_install', { onProgress })
  },
  /** Explainer post about a saved paper in `lang`: the saved one unless `fresh`, else a new one streamed over `onDelta`. */
  /** Stops an answer being written; `request` is the id its question was sent with. */
  askStop: (request: string) => invoke<void>('ask_stop', { request }),
  summarize: (docId: string, fresh: boolean, lang: Lang, onDelta: (text: string) => void, request?: string) => {
    const onEvent = new Channel<{ kind: 'delta'; text: string }>()
    onEvent.onmessage = e => {
      if (e.kind === 'delta') onDelta(e.text)
    }
    return trackAi(
      { kind: 'summary', doc: docId, title: 'Paper summary' },
      () => withText(docId, () => invoke<{ reply: string; saved: boolean }>('summarize_paper', { docId, fresh, lang, request: request ?? null, onEvent })),
      r => r.reply
    )
  },
  /** `onDelta` gets each piece of the answer as Claude writes it; the promise resolves with the full answer. */
  ask: (
    question: string,
    quote: string | null,
    docId: string | null,
    history: { role: 'user' | 'assistant'; text: string }[],
    lang: Lang,
    onDelta: (text: string) => void,
    /** Figures as data URLs, for models that can see images. */
    images?: string[],
    /** Lets `askStop` end the answer. */
    request?: string
  ) => {
    const onEvent = new Channel<{ kind: 'delta'; text: string }>()
    onEvent.onmessage = e => {
      if (e.kind === 'delta') onDelta(e.text)
    }
    return trackAi(
      { kind: 'ask', doc: docId, title: question },
      () =>
        withText(docId, () =>
          invoke<{ reply: string }>('ask_claude', {
            question,
            quote,
            docId,
            history,
            lang,
            images: images?.length ? images : null,
            request: request ?? null,
            onEvent,
          })
        ),
      r => r.reply
    )
  },
  /** Opt-in library Q&A: answers from passages across all saved papers, with numbered sources. */
  libraryAsk: (question: string, history: { role: 'user' | 'assistant'; text: string }[], lang: Lang, onDelta: (text: string) => void, request?: string) => {
    const onEvent = new Channel<{ kind: 'delta'; text: string }>()
    onEvent.onmessage = e => {
      if (e.kind === 'delta') onDelta(e.text)
    }
    return trackAi(
      { kind: 'library', doc: null, title: question },
      () => invoke<{ reply: string; sources: LibrarySource[] }>('library_ask', { question, history, lang, request: request ?? null, onEvent }),
      r => r.reply
    )
  },
  // Zotero integration
  zoteroConfig: () => invoke<ZoteroConfig>('zotero_config'),
  zoteroSetSettings: (settings: ZoteroSettings) => invoke<ZoteroConfig>('zotero_set_settings', { settings }),
  zoteroSetKey: (key: string) => invoke<ZoteroConfig>('zotero_set_key', { key }),
  zoteroSetWebdavPassword: (password: string) => invoke<ZoteroConfig>('zotero_set_webdav_password', { password }),
  zoteroTestWebdav: () => invoke<string>('zotero_test_webdav'),
  zoteroPickLocalDir: () => invoke<ZoteroConfig | null>('zotero_pick_local_dir'),
  zoteroOpenKeyPage: () => invoke<void>('zotero_open_key_page'),
  zoteroTest: () => invoke<ZoteroKeyInfo>('zotero_test'),
  zoteroCollections: () => invoke<ZoteroCollection[]>('zotero_collections'),
  zoteroCreateCollection: (name: string, parentKey?: string | null, ownKey?: string) =>
    invoke<ZoteroCollection>('zotero_create_collection', { name, parentKey: parentKey ?? null, ownKey: ownKey ?? null }),
  zoteroRenameCollection: (colKey: string, name: string) =>
    invoke<ZoteroCollection>('zotero_rename_collection', { colKey, name }),
  zoteroDeleteCollection: (colKey: string, deleteItems = false) =>
    invoke<{ deletedCollections: string[]; deletedItems: string[] }>('zotero_delete_collection', {
      colKey,
      deleteItems,
    }),
  zoteroItems: (collection: string | null, query: string | null, start: number, limit = 40) =>
    invoke<ZoteroItemsPage>('zotero_items', { collection, query, start, limit }),
  zoteroUpdateItem: (itemKey: string, patch: ZoteroUpdateItemInput) =>
    invoke<ZoteroItem>('zotero_update_item', { itemKey, patch }),
  zoteroDeleteItem: (itemKey: string) => invoke<void>('zotero_delete_item', { itemKey }),
  zoteroRestoreItem: (itemKey: string) => invoke<void>('zotero_restore_item', { itemKey }),
  zoteroDeleteItemPermanently: (itemKey: string) =>
    invoke<void>('zotero_delete_item_permanently', { itemKey }),
  zoteroEmptyTrash: () => invoke<number>('zotero_empty_trash'),
  zoteroAllItems: (force = false) => invoke<ZoteroItem[]>('zotero_all_items', { force }),
  zoteroMergeDuplicates: (primaryKey: string, trashKeys: string[], patch: ZoteroUpdateItemInput) =>
    invoke<ZoteroItem>('zotero_merge_duplicates', { primaryKey, trashKeys, patch }),
  zoteroAddExistingDoc: (docId: string, collections: string[]) =>
    invoke<{ meta: Meta; /** Null when Zotero couldn't be asked for it. */ item: ZoteroItem | null }>('zotero_add_existing_doc', { docId, collections }),
  zoteroBatchModify: (input: ZoteroBatchModifyInput) =>
    invoke<ZoteroItem[]>('zotero_batch_modify', {
      input: {
        itemKeys: input.itemKeys,
        addCollection: input.addCollection ?? null,
        removeCollection: input.removeCollection ?? null,
        addTags: input.addTags ?? [],
        removeTags: input.removeTags ?? [],
        renameTag: input.renameTag ?? null,
      },
    }),
  zoteroBatchDelete: (itemKeys: string[]) => invoke<number>('zotero_batch_delete', { itemKeys }),
  saveTextFile: (defaultName: string, content: string, ext?: string) =>
    invoke<string | null>('save_text_file', { defaultName, content, ext: ext ?? null }),
  zoteroImport: (item: ZoteroItem, onStage?: (stage: string) => void) => {
    const onEvent = new Channel<{ event: 'stage'; data: { stage: string } }>()
    onEvent.onmessage = m => {
      if (m.event === 'stage') onStage?.(m.data.stage)
    }
    return invoke<ZoteroImportResult>('zotero_import', {
      itemKey: item.key,
      attachmentKey: item.attachmentKey,
      title: item.title,
      arxivId: item.arxivId,
      doi: item.doi || null,
      url: item.url || null,
      // Shown as its PDF, a paper opens before its text is read.
      pdfFirst: defaultView() === 'pdf',
      onEvent,
    })
  },
  paperZoteroLink: (docId: string) => invoke<ZoteroLink | null>('paper_zotero_link', { docId }),
  // Zotero-compatible annotations
  annotationsList: (docId: string) => invoke<Annotation[]>('annotations_list', { docId }),
  /** Tags on the annotations of every paper, one list per annotation that has any. */
  annotationTags: () => invoke<string[][]>('annotation_tags'),
  annotationCreate: (docId: string, input: CreateAnnotationInput) =>
    inTurn(() => invoke<Annotation>('annotation_create', { docId, input })),
  annotationUpdate: (docId: string, id: string, patch: UpdateAnnotationInput) =>
    inTurn(() => invoke<Annotation>('annotation_update', { docId, id, patch })),
  annotationDelete: (docId: string, id: string) => inTurn(() => invoke<void>('annotation_delete', { docId, id })),
  annotationsSync: (docId: string) => invoke<SyncSummary>('annotations_sync', { docId }),
  /** Uploads what earlier runs left waiting; resolves with the papers it touched. */
  /** Sends what waits in any paper: notes, and with `marks` annotations. */
  zoteroSyncPending: (marks: boolean) => invoke<PendingSync>('zotero_sync_pending', { marks }),
  /** Changes to papers that wait for another account than the one connected now. */
  zoteroSyncProblems: () => invoke<SyncProblem[]>('zotero_sync_problems'),
  zoteroWaitingElsewhere: () => invoke<number>('zotero_waiting_elsewhere'),
  // Storage & cache management
  storageSummary: () => invoke<StorageSummary>('storage_summary'),
  storageClearCache: (target: StorageClearTarget, paperId?: string, keepUnsyncedNotes = true) =>
    invoke<StorageClearResult>('storage_clear_cache', {
      target,
      paperId: paperId ?? null,
      keepUnsyncedNotes,
    }),
  storageRestoreImages: (id: string) => invoke<Doc | null>('storage_restore_images', { id }),
  reloadComponents: (id: string) => remade(id, invoke<Doc>('paper_reload_components', { id })),
  /** The LaTeX of an equation known only by its picture, read by the AI once and then kept. */
  equationTex: (docId: string, block: number) => invoke<string[]>('equation_tex', { docId, block }),
  /** The saved reading guide, with its sentences where they are now. */
  guideGet: (docId: string, lang: Lang) => invoke<Guide | null>('guide_get', { docId, lang }),
  guideMake: (docId: string, lang: Lang, request: string) =>
    trackAi({ kind: 'guide', doc: docId, title: '' }, () => withText(docId, () => invoke<Guide>('guide_make', { docId, lang, request })), g => g.gist),
  distillGet: (docId: string) => invoke<Distill>('distill_get', { docId }),
  distillSave: (docId: string, distill: Distill) => invoke<Distill>('distill_save', { docId, distill }),
  distilledGet: (docId: string, lang: Lang) => invoke<Distilled | null>('distilled_get', { docId, lang }),
  // What it wrote is not told to the list of AI jobs: it is hidden until the reader has written theirs.
  distilledMake: (docId: string, lang: Lang, request: string) =>
    trackAi({ kind: 'distill', doc: docId, title: '' }, () => withText(docId, () => invoke<Distilled>('distilled_make', { docId, lang, request }))),
  distillCompare: (docId: string, text: string, lang: Lang, request: string) =>
    trackAi({ kind: 'distill', doc: docId, title: '' }, () => withText(docId, () => invoke<Distill['comments']>('distill_compare', { docId, text, lang, request }))),
  mindmapGet: (lang: Lang) => invoke<{ nodes: MapNode[]; links: MapLink[] }>('mindmap_get', { lang }),
  mindmapChange: (change: MapChange) => invoke<MapTaken>('mindmap_change', { change }),
  /** The AI links a paper's new roadmap to the map or, without a paper, the groups that stand apart. How many links came. */
  mindmapConnect: (docId: string | null, lang: Lang, request: string) =>
    trackAi({ kind: 'mindmap', doc: docId, title: '' }, () => invoke<number>('mindmap_connect', { docId, lang, request })),
  codeGet: (docId: string, lang: Lang) => invoke<CodeMap | null>('code_get', { docId, lang }),
  /** Reads a repository on GitHub or Hugging Face and links it to the paper. `onStep` is told `download`, `pair`, `read` and `settings`. */
  codeMake: (docId: string, repo: string, lang: Lang, request: string, onStep: (step: string) => void) => {
    const channel = new Channel<string>()
    channel.onmessage = onStep
    return trackAi({ kind: 'code', doc: docId, title: repo }, () => withText(docId, () => invoke<CodeMap>('code_make', { docId, repo, lang, request, onStep: channel })))
  },
  /** Looks for the paper's repository; `onStep` is told `paper`, `project` and `web`. */
  codeSearchRepo: (docId: string, lang: Lang, webOnly: boolean, request: string, onStep: (step: string) => void) => {
    const channel = new Channel<string>()
    channel.onmessage = onStep
    return withText(docId, () => invoke<RepoSearch>('code_search_repo', { docId, lang, webOnly, request, onStep: channel }))
  },
  /** Finds the code of one passage (`12:0`, or `b:40` for an equation) and adds it to the links. */
  codeFind: (docId: string, key: string, lang: Lang, request: string) =>
    trackAi({ kind: 'code', doc: docId, title: '' }, () => invoke<CodeMap>('code_find', { docId, key, lang, request })),
  /** Explains the function a link is in, a few lines at a time. */
  codeWalk: (docId: string, key: string, lang: Lang, request: string) =>
    trackAi({ kind: 'code', doc: docId, title: '' }, () => invoke<CodeMap>('code_walk', { docId, key, lang, request })),
  codeTree: (docId: string, lang: Lang) => invoke<CodeTree>('code_tree', { docId, lang }),
  codeFile: (docId: string, lang: Lang, path: string) => invoke<string>('code_file', { docId, lang, path }),
  /** `whole` finds only that name, as written. */
  codeSearch: (docId: string, lang: Lang, query: string, whole: boolean) => invoke<CodeFound[]>('code_search', { docId, lang, query, whole }),
  /** What a bibliography entry points at; null when nothing matches for sure. */
  referenceCard: (entry: string) => invoke<RefCard | null>('reference_card', { entry }),
  /** Null when there was nothing to do, such as when the paper is translated already. */
  renewText: (id: string) => remade(id, invoke<Doc | null>('paper_renew_text', { id })),
  refetchSource: (id: string) => remade(id, invoke<Doc>('paper_refetch_source', { id })),
  paperBibtex: (docId: string) => invoke<string>('paper_bibtex', { docId }),
  storageOpenFolder: () => invoke<void>('storage_open_folder'),
  paperPdfBytes: (docId: string) => invoke<ArrayBuffer>('paper_pdf_bytes', { docId }),
  /** Finds passages (in reading order) in the PDF; those that aren't there are left out. */
  paperPdfAlign: (docId: string, items: { key: string; text: string }[]) =>
    invoke<PdfAligned[]>('paper_pdf_align', { docId, items }),
  paperPdfAreas: (docId: string) => invoke<PdfAreas[]>('paper_pdf_areas', { docId }),
  paperPdfOpenExternal: (docId: string) => invoke<void>('paper_pdf_open_external', { docId }),
  // Zotero Rich Child Notes (Markdown <-> HTML)
  /** The notes as they are on this Mac. */
  paperNotesList: (docId: string) => invoke<PaperNote[]>('paper_notes_list', { docId }),
  /** Brings them and Zotero's together. */
  paperNotesSync: (docId: string) => invoke<NotesSync>('paper_notes_sync', { docId }),
  /** Saves on this Mac only. `was`: the text that was edited; a note that says something else by now is kept too. */
  paperNoteSave: (docId: string, noteId: string | null, markdown: string, was: string | null = null) =>
    invoke<PaperNote>('paper_note_save', { docId, noteId, markdown, was }),
  paperNoteDelete: (docId: string, noteId: string) =>
    invoke<void>('paper_note_delete', { docId, noteId }),
  /** Keeps a picture (a data URL) for a note; the name is what the note calls it by. */
  notePictureAdd: (data: string) => invoke<string>('note_picture_add', { data }),
  notePicture: (id: string) => invoke<string>('note_picture', { id }),
  // Browser Capture Connector
  installBrowserConnector: () => invoke<string>('install_browser_connector'),
  // Global Full-Text Search
  librarySearchFulltext: (query: string, lang: Lang, limit = 30) =>
    invoke<FullTextHit[]>('library_search_fulltext', { query, lang, limit }),
  // Multi-Paper Comparison AI Survey
  comparePapers: (
    papers: CompareRequestPaper[],
    question: string,
    history: { role: 'user' | 'assistant'; text: string }[],
    lang: Lang,
    onDelta: (text: string) => void,
    request?: string
  ) => {
    const onEvent = new Channel<{ kind: 'delta'; text: string }>()
    onEvent.onmessage = e => {
      if (e.kind === 'delta') onDelta(e.text)
    }
    return trackAi(
      { kind: 'compare', doc: null, title: question },
      () => invoke<{ reply: string }>('ai_compare_papers', { papers, question, history, lang, request: request ?? null, onEvent }),
      r => r.reply
    )
  },
  // Per-Paper Glossary & Unit Retry
  glossaryGet: (docId: string, lang: Lang) => invoke<GlossaryEntry[]>('glossary_get', { docId, lang }),
  glossarySet: (docId: string, lang: Lang, entries: GlossaryEntry[]) =>
    invoke<GlossaryEntry[]>('glossary_set', { docId, lang, entries }).then(r => {
      window.dispatchEvent(new CustomEvent('readdikulus-glossary', { detail: { docId } }))
      return r
    }),
  glossaryExtract: (docId: string, lang: Lang) =>
    trackAi(
      { kind: 'glossary', doc: docId, title: 'Glossary extraction' },
      () =>
        withText(docId, () => invoke<GlossaryEntry[]>('glossary_extract', { docId, lang })).then(r => {
          window.dispatchEvent(new CustomEvent('readdikulus-glossary', { detail: { docId } }))
          return r
        }),
      r => r.map(e => `${e.term} → ${e.translation}`).join('\n')
    ),
  translationRetryUnit: (id: string, unitId: number, mode: Mode, lang: Lang) =>
    trackAi(
      { kind: 'translate', doc: id, title: `Retranslate paragraph ${unitId}` },
      () => invoke<string[]>('translation_retry_unit', { id, unitId, mode, lang }),
      r => r.join(' ')
    ),
  // AI usage ledger (estimates) & detached paper windows
  usageSummary: (docId: string | null, limit = 80) => invoke<UsageSummary>('usage_summary', { docId, limit }),
  usageClear: () => invoke<void>('usage_clear'),
  openPaperWindow: (docId: string, title: string) => invoke<void>('open_paper_window', { docId, title }),
  // Security (Keychain), Settings Backup/Restore & Diagnostics
  keychainStatus: () => invoke<KeychainStatus>('keychain_status'),
  keychainImportLegacy: () => invoke<KeychainStatus>('keychain_import_legacy'),
  settingsBackupExport: (clientPrefs: Record<string, unknown>) =>
    invoke<string>('settings_backup_export', { clientPrefs }),
  settingsBackupImport: (json: string) =>
    invoke<Record<string, unknown>>('settings_backup_import', { json }),
  diagnosticsReport: () => invoke<string>('diagnostics_report'),
  openNoteWindow: (docId: string, noteId: string | null, title: string) => invoke<void>('open_note_window', { docId, noteId, title }),
  /** `at`: where, within this window. */
  openPieceWindow: (piece: Piece, at: { x: number; y: number; width: number; height: number }) =>
    invoke<void>('open_piece_window', { docId: piece.docId, piece, at }),
  /** Closes the notes of papers that are in no tab of this window any more, and has the pieces of those `shown`. */
  keepPaperWindows: (open: string[], shown: string[]) => invoke<void>('keep_paper_windows', { open, shown }),
  /** The window of a piece has its content, which takes `height`; null to keep the height it has. */
  pieceReady: (height: number | null) => invoke<void>('piece_ready', { height }),
  pieceOnTop: (on: boolean) => invoke<void>('piece_on_top', { on }),
  pieceContent: (docId: string, label: string, block: number, spot: Spot | null, lang: Lang) =>
    invoke<{ index: number | null; block: Block | null; picture: string | null; translated: string[]; math: Record<number, string> }>('piece_content', { docId, label, block, spot, lang }),
  /** The paper's popups: on screen, and folded into the list. */
  piecesList: (docId: string) => invoke<ListedPiece[]>('pieces_list', { docId }),
  piecesChange: (docId: string, ids: number[], to: 'show' | 'fold' | 'forget') => invoke<void>('pieces_change', { docId, ids, to }),
  piecesSort: (docId: string, ids: number[]) => invoke<void>('pieces_sort', { docId, ids }),
  /** Small pictures of parts of pages. */
  /** The first page of a paper, small; null when its PDF is not on this Mac. */
  paperPage: (docId: string, attachment: string | null, width: number, page?: number) => invoke<string | null>('paper_page', { docId, attachment, width, page }),
  /** The first page of an arXiv paper that is not on this Mac; null when there is no picture of it. */
  paperFront: (arxivId: string) => invoke<string | null>('paper_front', { arxivId }),
  /** "Figure 3" or "Table 4" as the PDF prints it; null when it isn't found or the PDF is not on this Mac. */
  paperFloat: (docId: string, label: string, width: number) => invoke<string | null>('paper_float', { docId, label, width }),
  pieceThumbs: (docId: string, spots: Spot[]) => invoke<(string | null)[]>('piece_thumbs', { docId, spots }),
  pieceGoTo: (from: string) => invoke<void>('piece_go_to', { from }),
  focusWindow: () => invoke<void>('focus_window'),
  /** Points per inch of this window's screen; null when it isn't known. */
  screenPpi: () => invoke<number | null>('screen_ppi'),
  setWindowAppearance: (dark: boolean) => invoke<void>('set_window_appearance', { dark }),
  // Agent Prompt Harnesses (per-language Markdown files revised via connected AI agent)
  promptsList: (lang: Lang) => invoke<PromptDoc[]>('prompts_list', { lang }),
  promptRevise: (id: PromptId, feedback: string, lang: Lang) =>
    invoke<PromptRevision>('prompt_revise', { id, feedback, lang }),
  promptUndo: (id: PromptId, lang: Lang) => invoke<PromptDoc>('prompt_undo', { id, lang }),
  promptReset: (id: PromptId, lang: Lang) => invoke<PromptDoc>('prompt_reset', { id, lang }),
  promptsResetAll: (lang: Lang) => invoke<PromptDoc[]>('prompts_reset_all', { lang }),
  // v1.1.3 Hybrid Local Semantic Search
  librarySearchHybrid: (query: string, lang: Lang, limit = 30) =>
    invoke<HybridHit[]>('library_search_hybrid', { query, lang, limit }),
  paperResources: (docId: string) => invoke<PaperResource[]>('paper_resources', { docId }),
  aiChatLoad: () => invoke<string | null>('ai_chat_load'),
  aiChatSave: (payload: string) => invoke<void>('ai_chat_save', { payload }),
  libraryCitationGraph: (opts?: {
    zoteroItems?: ZoteroGraphSeed[]
    collectionKey?: string | null
    fetchRemote?: boolean
    retryIds?: string[]
  }) =>
    invoke<CitationGraph>('library_citation_graph', {
      zoteroItems: opts?.zoteroItems && opts.zoteroItems.length ? opts.zoteroItems : null,
      collectionKey: opts?.collectionKey ?? null,
      fetchRemote: opts?.fetchRemote ?? false,
      retryIds: opts?.retryIds && opts.retryIds.length ? opts.retryIds : null,
    }),
  graphAddManualEdge: (source: string, target: string) =>
    invoke<void>('graph_add_manual_edge', { source, target }),
  graphRemoveManualEdge: (source: string, target: string) =>
    invoke<void>('graph_remove_manual_edge', { source, target }),
  graphOpenAlexKeyStatus: () => invoke<boolean>('graph_openalex_key_status'),
  graphSetOpenAlexKey: (key: string) => invoke<boolean>('graph_set_openalex_key', { key }),
  graphSetSubfield: (paperId: string, subfield: AiSubfield | '') =>
    invoke<void>('graph_set_subfield', { paperId, subfield }),
  graphAiDomainsLoad: () => invoke<AiDomainPlan>('graph_ai_domains_load'),
  graphAiClassify: (papers: ClassifyPaperInput[], lang: Lang) =>
    invoke<AiDomainPlan>('graph_ai_classify', { papers, lang }),
  graphCustomDomainsLoad: () => invoke<CustomDomainConfig>('graph_custom_domains_load'),
  graphCustomDomainsSave: (config: CustomDomainConfig) =>
    invoke<CustomDomainConfig>('graph_custom_domains_save', { config }),
  hotPapersFetch: (interval: '3d' | '7d' | '30d' = '7d') =>
    invoke<HotPapersFeed>('hot_papers_fetch', { interval }),
  rankingFetch: (force: boolean) => invoke<RankingData>('ranking_fetch', { force }),
}

export type HybridHit = {
  docId: string
  title: string
  score: number
  matchKind: 'title' | 'body' | 'translation' | 'annotation' | 'note'
  snippet: string
  unitId: number | null
  sentenceIndex: number | null
}

/** A sentence (`12:0`) or an equation (`b:40`, its block), and its words. */
/** What the reader distilled of a paper, with the comments it got when it was held against the AI's. */
export type Distill = {
  title: string
  text: string
  updatedAt: number
  /** The text that was compared; empty until then, and the AI's stays hidden. */
  compared: string
  comments: { kind: 'wrong' | 'missing' | 'yours'; text: string; quote: string; at: AidSpot | null; place: string; evidence: string; done: boolean }[]
  hints: number
  /** The note it is kept as as well, among the paper's notes; empty before there is one. */
  note?: string
}
/** What the AI distilled, with its hints to the reader. */
export type Distilled = {
  gist: string
  parts: { title: string; lines: { text: string; at: AidSpot | null; place: string; evidence: string; reading: boolean }[] }[]
  hints: { text: string; at: AidSpot | null; place: string }[]
}
export type MapNode = {
  id: string
  title: string
  arxiv: string
  year: number | null
  /** A roadmap was made of it. */
  seed: boolean
  docId: string | null
  distill: string | null
}
export type MapLink = { a: string; b: string; why: string; by: 'roadmap' | 'ai' | 'reader'; /** `b` is read after `a`, as a roadmap says. */ after?: boolean | null }
/** What a removal took off the map, to put it back. */
export type MapTaken = { nodes: unknown[]; links: unknown[] }
export type MapChange =
  | { do: 'link'; a: string; b: string; why: string }
  | { do: 'unlink'; a: string; b: string }
  | { do: 'remove'; id: string }
  | ({ do: 'restore' } & MapTaken)
export type AidSpot = { key: string; text: string }
export type GuideKind = 'problem' | 'idea' | 'method' | 'result' | 'limit'
export type Guide = {
  gist: string
  points: { kind: GuideKind; note: string; at: AidSpot; evidence?: string }[]
  terms: { term: string; meaning: string; at: AidSpot | null }[]
}
export type CodeLink = {
  at: AidSpot
  what: string
  path: string
  name: string
  from: number
  to: number
  note: string
  differs?: string
  /** The difference could change results. */
  major?: boolean
  /** Symbols of the paper and what the code calls them. */
  terms?: { sym: string; code: string }[]
  /** The function explained piece by piece, once it was asked for. */
  walk?: { from: number; to: number; text: string }[]
  /** Looked up because the reader asked for this passage. */
  asked?: boolean
}
export type CodeStop = { what: string; path: string; name: string; from: number; to: number }
export type CodeSetting = { name: string; paper: string; code: string; same: boolean; note?: string; at: AidSpot | null; path: string; line: number }
export type CodeMap = {
  repo: string
  commit: string
  links: CodeLink[]
  files: Record<string, string>
  /** The functions a run passes through, in order. */
  flow: CodeStop[]
  settings: CodeSetting[]
  /** Passages no code was found for. */
  missing: AidSpot[]
}
export type RepoFound = {
  /** `owner/name` on GitHub, or `huggingface.co/…`. */
  repo: string
  url: string
  about: string
  /** Its README names this paper. */
  named: boolean
  /** It has programs, not only weights or data. */
  code: boolean
}
export type RepoSearch = { step: 'paper' | 'project' | 'web'; list: RepoFound[] }
export type CodePart = { path: string; name: string; head: string; from: number; to: number }
export type CodeTree = { files: [path: string, lines: number][]; parts: CodePart[] }
export type CodeFound = { path: string; line: number; text: string }
export type RefCard = {
  title: string
  authors: string[]
  year: number | null
  venue: string
  citedBy: number
  summary: string
  arxivId: string | null
  url: string | null
}

export type PaperResource = {
  kind: 'github' | 'huggingface' | 'openreview' | 'project'
  label: string
  url: string
}

export type AiSubfield =
  | 'llm'
  | 'vision'
  | '3d'
  | 'generative'
  | 'rl_agent'
  | 'efficiency'
  | 'theory'
  | 'audio_sci'
  | 'other'

export type ZoteroGraphSeed = {
  key: string
  title: string
  shortTitle?: string
  year?: string
  doi?: string
  url?: string
  arxivId?: string | null
  collections?: string[]
  tags?: string[]
  attachmentKey?: string | null
}

export type GraphNode = {
  id: string
  title: string
  shortTitle: string
  year: number | null
  arxivId: string | null
  doi: string | null
  zoteroKey: string | null
  collections: string[]
  downloaded: boolean
  subfield: AiSubfield
  topics: string[]
  oaSubfield: string | null
  indexStatus: 'indexed' | 'unindexed' | 'manual'
  indexNote: 'not_checked' | 'no_id' | 'not_in_openalex' | ''
  inDegree: number
  outDegree: number
  role: 'foundation' | 'bridge' | 'frontier' | 'isolated'
  subfieldInferred?: boolean
}

export type GraphEdge = {
  source: string
  target: string
  kind: 'local' | 'openalex' | 'manual' | string
}

export type CitationGraph = {
  nodes: GraphNode[]
  edges: GraphEdge[]
  uncachedCount: number
  indexedCount: number
  unindexedCount: number
  /** Topic-similarity links for papers with no citation link (never citations). */
  related?: GraphEdge[]
  remoteStatus?: '' | 'ok' | 'rate_limited' | 'offline'
  remoteKeySet?: boolean
  localPending?: number
}

export type DomainDef = {
  id: string
  name: string
  color: string
}

export type AiDomainPlan = {
  domains: DomainDef[]
  assignments: Record<string, string>
  updatedAt: number
}

export type CustomDomainDef = {
  id: string
  name: string
  color: string
  keywords: string[]
}

export type CustomDomainConfig = {
  domains: CustomDomainDef[]
  overrides: Record<string, string>
}

export type ClassifyPaperInput = {
  id: string
  title: string
  year?: number | null
  tags?: string[]
}

export type HotPaper = {
  id: string
  title: string
  summary: string
  authors: string[]
  published: string
  arxivId: string | null
  arxivUrl: string | null
  alphaxivUrl: string | null
  huggingfaceUrl: string | null
  sources: ('alphaxiv' | 'huggingface' | string)[]
  alphaxivVotes: number | null
  alphaxivViews: number | null
  hfUpvotes: number | null
  hfComments: number | null
  githubUrl: string | null
  githubStars: number | null
  topics: string[]
  organizations: string[]
  score: number
}

/** CSRankings, AI venues only (see `src-tauri/src/ranking.rs`). */
export interface RankingData {
  /** When the site last rebuilt its counts, as an HTTP date. */
  updated: string
  places: { name: string; region: string; country: string; url: string }[]
  people: { name: string; place: number; url: string; scholar: string }[]
  /** Person, venue, year, papers, and papers divided by their number of authors. */
  rows: [person: number, venue: number, year: number, papers: number, adjusted: number][]
  /** The site could not be reached; this is the copy from before. */
  offline: boolean
}

export type HotPapersFeed = {
  items: HotPaper[]
  warnings: string[]
  fetchedAt: number
}

export type PromptId =
  | 'translation'
  | 'translation_easy'
  | 'roadmap'
  | 'survey_plan'
  | 'survey_pick'
  | 'ask'
  | 'summary'
  | 'gloss'
  | 'compare'

export type PromptDoc = {
  id: PromptId
  lang: Lang
  filename: string
  content: string
  isCustom: boolean
  canUndo: boolean
}

export type PromptRevision = {
  doc: PromptDoc
  summary: string
}

export type KeychainStatus = {
  active: boolean
  storedAccounts: string[]
  plaintextFilesRemaining: number
  legacyKeychainCount: number
}

export type StorageClearTarget = 'images' | 'ai' | 'translations' | 'memory' | 'all-papers'

export type PaperStorage = {
  id: string
  title: string
  source: string
  addedAt: number
  totalBytes: number
  docBytes: number
  imagesBytes: number
  imagesCount: number
  translationsBytes: number
  aiCacheBytes: number
  annotationsBytes: number
  hasZoteroLink: boolean
  unsyncedAnnotations: number
}

export type StorageSummary = {
  dataDir: string
  totalBytes: number
  documentsBytes: number
  documentsCount: number
  imagesBytes: number
  imagesCount: number
  translationsBytes: number
  translationsCount: number
  aiCacheBytes: number
  aiCacheCount: number
  annotationsBytes: number
  annotationsCount: number
  otherBytes: number
  papers: PaperStorage[]
}

export type StorageClearResult = {
  removedFiles: number
  freedBytes: number
  summary: StorageSummary
}

/** An error for display, in the interface language when it is one of the app's own messages. */
export function errorText(e: unknown): string {
  return tError(typeof e === 'string' ? e : e instanceof Error ? e.message : 'Something went wrong')
}

/** Library id of an arXiv paper, mirroring `arxiv::fetch`. */
export const arxivDocId = (id: string) => `arxiv-${id.replace('/', '_')}`

/** arXiv ID of a library paper, or null for PDFs. */
export const arxivIdOf = (docId: string) => (docId.startsWith('arxiv-') ? docId.slice(6).replace('_', '/').replace(/v\d+$/, '') : null)

/**
 * True for a paper link or DOI from a site other than arXiv (mirrors `link::looks_like`): a DOI, or a
 * web address with a dot and a path. The importer prefers the paper's arXiv version and otherwise reads its PDF.
 */
export function looksLikePaperLink(input: string): boolean {
  const s = input.trim()
  if (/^(doi:\s*)?10\.\d{4,9}\/\S+$/i.test(s)) return true
  if (/\s/.test(s)) return false
  // The host must end in a letters-only top-level domain, so a search like `GPT-4.5/o1` stays a search.
  return /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(s) && (/^https?:\/\//i.test(s) || s.includes('/'))
}

/** The bare arXiv ID in an ID, `arXiv:` reference or arxiv.org link; null when it asks for a certain version. */
export function plainArxivId(input: string): string | null {
  if (!looksLikeArxivId(input)) return null
  const m = /(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(v\d+)?(?:\.pdf)?(?:[?#].*)?\/?$/i.exec(input.trim())
  return m && !m[2] ? m[1]! : null
}

/** True for inputs the importer accepts directly: an arXiv ID, `arXiv:` reference or arxiv.org URL. */
export function looksLikeArxivId(input: string): boolean {
  const s = input.trim()
  return (
    /^(arxiv:\s*)?\d{4}\.\d{4,5}(v\d+)?$/i.test(s) ||
    /^(arxiv:\s*)?[a-z-]+(\.[a-z]{2})?\/\d{7}(v\d+)?$/i.test(s) ||
    /^(https?:\/\/)?(www\.|export\.)?arxiv\.org\//i.test(s)
  )
}
