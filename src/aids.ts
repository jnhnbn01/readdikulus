// What the AI prepares beside a paper: the reading guide and the links into its code. Both are saved
// with the paper, made on request, can be stopped, and are shown by the panel and the paper alike.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { api, errorText, type CodeMap, type Distilled, type Doc, type Guide, type GuideKind, type Lang, type RepoSearch } from './api'

export const GUIDE_KINDS: { id: GuideKind; label: string }[] = [
  { id: 'problem', label: 'Problem' },
  { id: 'idea', label: 'Key idea' },
  { id: 'method', label: 'Method' },
  { id: 'result', label: 'Result' },
  { id: 'limit', label: 'Limitation' },
]

export type AidState<T> = {
  data: T | null
  loaded: boolean
  /** The request being answered, for stopping it. */
  making: string | null
  /** What it is doing. */
  step: string
  error: string | null
  /** The point or link last gone to. */
  at: number | null
}

const listeners = new Set<() => void>()
const emit = () => listeners.forEach(f => f())
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}

function aid<T, A extends unknown[]>(name: string, get: (docId: string, lang: Lang) => Promise<T | null>, ask: (docId: string, lang: Lang, request: string, onStep: (s: string) => void, ...args: A) => Promise<T>) {
  const none: AidState<T> = { data: null, loaded: false, making: null, step: '', error: null, at: null }
  const states = new Map<string, AidState<T>>()
  const id = (docId: string, lang: Lang) => `${docId}|${lang}`
  const now = (key: string) => states.get(key) ?? none
  const patch = (key: string, p: Partial<AidState<T>>) => {
    states.set(key, { ...now(key), ...p })
    emit()
  }
  let seq = 0
  /** What is being made, for those who ask for it again meanwhile. */
  const running = new Map<string, Promise<void>>()
  return {
    use: (docId: string, lang: Lang) => useSyncExternalStore(subscribe, () => now(id(docId, lang))),
    now: (docId: string, lang: Lang) => now(id(docId, lang)),
    has: (docId: string) => [...states].some(([key, s]) => key.startsWith(`${docId}|`) && s.data !== null),
    patch: (docId: string, lang: Lang, p: Partial<AidState<T>>) => patch(id(docId, lang), p),
    /** Reads what is saved. Again after the paper's text was made anew: its sentences may have moved. */
    async load(docId: string, lang: Lang) {
      const key = id(docId, lang)
      const data = await get(docId, lang).catch(() => null)
      if (now(key).making) return
      // The same answer keeps its identity, so nothing is drawn again.
      if (now(key).loaded && JSON.stringify(now(key).data) === JSON.stringify(data)) return
      patch(key, { data, loaded: true, at: null })
    },
    async make(docId: string, lang: Lang, ...args: A) {
      const key = id(docId, lang)
      if (now(key).making) return running.get(key)
      const request = `${name}-${Date.now().toString(36)}-${++seq}`
      const mine = () => now(key).making === request
      patch(key, { making: request, step: '', error: null })
      const run = (async () => {
        try {
          const data = await ask(docId, lang, request, step => mine() && patch(key, { step }), ...args)
          if (mine()) patch(key, { data, loaded: true, making: null, at: null })
        } catch (e) {
          // Stopped by the reader: nothing went wrong.
          if (mine()) patch(key, { making: null, error: errorText(e) })
        }
      })()
      running.set(key, run)
      await run
    },
    stop(docId: string, lang: Lang) {
      const request = now(id(docId, lang)).making
      if (!request) return
      patch(id(docId, lang), { making: null })
      void api.askStop(request).catch(() => {})
    },
  }
}

export const guides = aid<Guide, []>('guide', api.guideGet, (docId, lang, request) => api.guideMake(docId, lang, request))
/** The AI's own Distill of a paper, kept back until the reader has written theirs. */
export const distilled = aid<Distilled, []>('distilled', api.distilledGet, (docId, lang, request) => api.distilledMake(docId, lang, request))
export const codeMaps = aid<CodeMap, [repo: string]>('code', api.codeGet, (docId, lang, request, onStep, repo) => api.codeMake(docId, repo, lang, request, onStep))

// ---- Where a repository is ----
export const onHuggingFace = (repo: string) => repo.startsWith('huggingface.co/')
const siteOf = (repo: string) => (onHuggingFace(repo) ? `https://${repo}` : `https://github.com/${repo}`)
export const repoUrl = (map: CodeMap) => `${siteOf(map.repo)}/tree/${map.commit || (onHuggingFace(map.repo) ? 'main' : 'HEAD')}`
export function fileUrl(map: CodeMap, spot: CodeSpot) {
  const lines = spot.from > 0 && !spot.path.endsWith('.ipynb') ? `#L${spot.from}-L${spot.to}` : ''
  return `${siteOf(map.repo)}/blob/${map.commit || (onHuggingFace(map.repo) ? 'main' : 'HEAD')}/${spot.path.split('/').map(encodeURIComponent).join('/')}${lines}`
}

// ---- Looking for the paper's repository ----
export type RepoHunt = { request: string | null; step: RepoSearch['step']; found: RepoSearch | null; error: string | null }
const hunts = new Map<string, RepoHunt>()
export const useRepoHunt = (docId: string) => useSyncExternalStore(subscribe, () => hunts.get(docId) ?? null)
export function endHunt(docId: string) {
  const request = hunts.get(docId)?.request
  hunts.delete(docId)
  emit()
  if (request) void api.askStop(request).catch(() => {})
}
/**
 * Looks in the paper, then on its project page, then on the web with the AI. What the paper itself leads
 * to and that names the paper is linked at once; anything else waits for the reader to say it is right.
 */
export async function huntRepo(docId: string, lang: Lang, webOnly = false) {
  if (hunts.get(docId)?.request) return
  const request = `hunt-${Date.now().toString(36)}`
  const mine = () => hunts.get(docId)?.request === request
  const put = (h: Partial<RepoHunt>) => {
    hunts.set(docId, { ...hunts.get(docId)!, ...h })
    emit()
  }
  hunts.set(docId, { request, step: webOnly ? 'web' : 'paper', found: null, error: null })
  emit()
  try {
    const found = await api.codeSearchRepo(docId, lang, webOnly, request, step => mine() && put({ step: step as RepoHunt['step'] }))
    if (!mine()) return
    const sure = found.step === 'web' ? [] : found.list.filter(c => c.named && c.code)
    if (sure.length === 1) {
      hunts.delete(docId)
      emit()
      void codeMaps.make(docId, lang, sure[0]!.repo)
    } else put({ request: null, found })
  } catch (e) {
    if (mine()) put({ request: null, error: errorText(e) })
  }
}

/** Loads what is saved for the paper on screen, and again when its text changes. */
export function useAids(doc: Doc, lang: Lang) {
  useEffect(() => {
    void guides.load(doc.id, lang)
    void codeMaps.load(doc.id, lang)
  }, [doc, lang])
}

// ---- What is marked in the paper ----
const MARKS_KEY = 'readdikulus.guideMarks'
let marks = localStorage.getItem(MARKS_KEY) !== '0'
/** Kinds that are hidden, in the list and in the paper alike. */
let hidden: ReadonlySet<GuideKind> = new Set()
export const useGuideMarks = () => useSyncExternalStore(subscribe, () => marks)
export const useHiddenKinds = () => useSyncExternalStore(subscribe, () => hidden)

export function setGuideMarks(on: boolean) {
  marks = on
  localStorage.setItem(MARKS_KEY, on ? '1' : '0')
  emit()
}

export function toggleKind(kind: GuideKind) {
  const next = new Set(hidden)
  if (!next.delete(kind)) next.add(kind)
  // Nothing left to show means show everything again.
  hidden = next.size === GUIDE_KINDS.length ? new Set() : next
  emit()
}

export const shownPoints = (guide: Guide | null, hide: ReadonlySet<GuideKind>) => guide?.points.filter(p => !hide.has(p.kind)) ?? []

/** The next or previous key sentence, as a place to jump to. */
export function stepGuide(docId: string, lang: Lang, by: 1 | -1): string | null {
  const s = guides.now(docId, lang)
  const points = shownPoints(s.data, hidden)
  if (!points.length) return null
  const at = s.at === null ? (by > 0 ? 0 : points.length - 1) : Math.max(0, Math.min(points.length - 1, s.at + by))
  guides.patch(docId, lang, { at })
  return `sentence:${points[at]!.at.key}`
}

export const CODE_ICON =
  '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"/></svg>'

/** Where a link's passage is: `sentence:12:0` or, for an equation, `block:40`. */
export const placeOf = (key: string) => (key.startsWith('b:') ? `block:${key.slice(2)}` : `sentence:${key}`)

/** Asks the window to show the code panel beside the paper. */
export const OPEN_CODE_EVENT = 'readdikulus-open-code'
const showPanel = () => window.dispatchEvent(new CustomEvent(OPEN_CODE_EVENT))

export function openCode(docId: string, lang: Lang, key: string) {
  const at = codeMaps.now(docId, lang).data?.links.findIndex(l => l.at.key === key) ?? -1
  if (at < 0) return
  codeMaps.patch(docId, lang, { at })
  showCodeTab(docId, 'links')
  showPanel()
}

/** Whether the paper is linked to its code, in any language. */
export const useHasCode = (docId: string) => useSyncExternalStore(subscribe, () => codeMaps.has(docId))

// ---- What the code panel shows ----
/** Papers whose code panel is on screen: only then are their passages marked. */
let onScreen: ReadonlySet<string> = new Set()
export function useCodePanelShown(docId: string) {
  return useSyncExternalStore(subscribe, () => onScreen.has(docId))
}
export function codePanelShown(docId: string) {
  onScreen = new Set([...onScreen, docId])
  emit()
  return () => {
    onScreen = new Set([...onScreen].filter(d => d !== docId))
    emit()
  }
}

export type CodeTab = 'links' | 'settings' | 'files'
/** Lines of a file; `0` is its top. */
export type CodeSpot = { path: string; from: number; to: number }
type CodeView = { tab: CodeTab; been: CodeSpot[]; at: number }
const noView: CodeView = { tab: 'links', been: [], at: -1 }
const views = new Map<string, CodeView>()
const viewOf = (docId: string) => views.get(docId) ?? noView
const setView = (docId: string, p: Partial<CodeView>) => {
  views.set(docId, { ...viewOf(docId), ...p })
  emit()
}
export const useCodeView = (docId: string) => useSyncExternalStore(subscribe, () => viewOf(docId))
export const showCodeTab = (docId: string, tab: CodeTab) => setView(docId, { tab })

/** Opens a file at some lines; `goBack` returns to where the reader was. */
export function openFile(docId: string, spot: CodeSpot) {
  const { been, at } = viewOf(docId)
  setView(docId, { tab: 'files', been: [...been.slice(0, at + 1), spot].slice(-60), at: Math.min(at + 1, 59) })
}
/** One place back or on; before the first one is the list of files. */
export function goInCode(docId: string, by: 1 | -1) {
  const { been, at } = viewOf(docId)
  setView(docId, { at: Math.max(-1, Math.min(been.length - 1, at + by)) })
}
export const closeFile = (docId: string) => setView(docId, { been: [], at: -1 })

// ---- Asking the AI about one passage's code ----
export type CodeJob = { kind: 'find' | 'walk'; key: string; request: string | null; error: string | null }
let jobs: ReadonlyMap<string, CodeJob> = new Map()
const setJob = (id: string, job: CodeJob | null) => {
  const next = new Map(jobs)
  if (job) next.set(id, job)
  else next.delete(id)
  jobs = next
  emit()
}
const jobId = (docId: string, lang: Lang, kind: CodeJob['kind'], key: string) => `${docId}|${lang}|${kind}|${key}`
export function useCodeJobs(docId: string, lang: Lang, kind: CodeJob['kind']): CodeJob[] {
  const all = useSyncExternalStore(subscribe, () => jobs)
  return useMemo(() => [...all].filter(([id]) => id.startsWith(jobId(docId, lang, kind, ''))).map(([, j]) => j), [all, docId, lang, kind])
}
let jobSeq = 0
async function runJob(docId: string, lang: Lang, kind: CodeJob['kind'], key: string, ask: (request: string) => Promise<CodeMap>) {
  const id = jobId(docId, lang, kind, key)
  if (jobs.get(id)?.request) return
  const request = `code-${kind}-${Date.now().toString(36)}-${++jobSeq}`
  const mine = () => jobs.get(id)?.request === request
  setJob(id, { kind, key, request, error: null })
  try {
    const data = await ask(request)
    if (!mine()) return
    setJob(id, null)
    codeMaps.patch(docId, lang, { data })
    if (kind === 'find') codeMaps.patch(docId, lang, { at: data.links.findIndex(l => l.at.key === key) })
  } catch (e) {
    if (mine()) setJob(id, { kind, key, request: null, error: errorText(e) })
  }
}
export function dropCodeJob(docId: string, lang: Lang, job: CodeJob) {
  setJob(jobId(docId, lang, job.kind, job.key), null)
  if (job.request) void api.askStop(job.request).catch(() => {})
}
export const walkCode = (docId: string, lang: Lang, key: string) => void runJob(docId, lang, 'walk', key, r => api.codeWalk(docId, key, lang, r))

/** Shows the code of a passage: the saved link, or one the AI looks for now. */
export function findCode(docId: string, lang: Lang, key: string) {
  const map = codeMaps.now(docId, lang).data
  if (map?.links.some(l => l.at.key === key)) return openCode(docId, lang, key)
  showCodeTab(docId, 'links')
  showPanel()
  // Not linked yet: the panel asks for the repository first.
  if (map) void runJob(docId, lang, 'find', key, r => api.codeFind(docId, key, lang, r))
}

/** Sent by the buttons on a passage; the window knows the reader's language. */
export const FIND_CODE_EVENT = 'readdikulus-find-code'
export const askForCode = (docId: string, key: string) => window.dispatchEvent(new CustomEvent(FIND_CODE_EVENT, { detail: { docId, key } }))
