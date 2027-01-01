import { Glyph } from './Glyph'
import { CODE_ICON } from './aids'
import { readPdfSelection, type PdfPick } from './pdfLink'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, errorText, type AnnotationType, type CompareRequestPaper, type CreateAnnotationInput, type Lang, type TextAnchor } from './api'
import { QUICK_COLORS } from './Annotations'
import { Logo, type LogoId } from './logos'
import { RichMarkdown } from './RichMarkdown'
import { CheckIcon, CloseIcon, TranslateIcon } from './Icons'
import { useCardHeight } from './cardHeight'
import { t, useT } from './i18n'
import { copyText } from './clipboard'
import { OPEN_SOURCE_EVENT, useLibraryMode } from './libraryMode'
import type { Annotation, LibrarySource } from './api'
import { RolePicker } from './RolePicker'
import { asksWhy, ROLE_COLOR, type Role } from './roles'

/** Where in a paper a passage is, as a highlight on it would be saved. */
export type Passage = Pick<CreateAnnotationInput, 'text' | 'anchor' | 'position' | 'pageHint' | 'pageLabel'>
/** The note an answer was kept as: on a passage (`ann`) or among the paper's notes (`note`). */
export type Kept = { docId: string; ann?: string; note?: string }
/** Keeps answers as notes of the paper on screen, and shows them again. */
export type Keeper = { keep: (index: number) => Promise<void>; show: (kept: Kept) => void }

export type AskMsg =
  /** `at`: the passage the question is about. */
  | { role: 'user'; text: string; quote: string | null; at?: Passage & { docId: string } }
  /** `lang` is the language the answer was asked in; `summaryOf` is `<docId>:<lang>` for a paper summary. */
  | { role: 'assistant'; text: string; lang: Lang; streaming?: boolean; summaryOf?: string; sources?: LibrarySource[]; kept?: Kept }
  | { role: 'error'; text: string }

export type Ask = {
  messages: AskMsg[]
  loading: boolean
  open: boolean
  setOpen: (open: boolean) => void
  /** The panel opens wider while it holds a paper summary. */
  wide: boolean
  /** True when Split Mode has two open papers and chat queries both together. */
  compareMode: boolean
  /** Library Q&A is on: questions are answered from the whole library. */
  libraryMode: boolean
  /** `images`: figures (data URLs) the question is about, sent to models that can see images. */
  send: (question: string, quote: string | null, images?: string[], at?: Passage & { docId: string }) => void
  /** Shows the paper's summary post in `lang` (default: the current one): the one already in the chat, else the saved one, else a new one. */
  summarize: (fresh?: boolean, lang?: Lang) => void
  /** Ends the answer being written, keeping what is already there. */
  stop: () => void
  reset: () => void
  /** Counts the answers written to their end. */
  answered: number
  /** Notes that the message at `index` was kept. */
  setKept: (index: number, kept: Kept) => void
}

/** An id for a question, so its answer can be stopped. */
export const newRequest = () => `ask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

/** The messages with a half-written answer closed. */
const endStreaming = (ms: AskMsg[]) => ms.map(m => (m.role === 'assistant' && m.streaming ? { ...m, streaming: false, summaryOf: undefined } : m))

const HISTORY_TURNS = 8
const QUOTE_IN_HISTORY = 600
const ASK_STORAGE_PREFIX = 'readdikulus.ask.v1.'

function loadAskMessages(key: string | null): AskMsg[] {
  if (!key) return []
  try {
    const raw = localStorage.getItem(ASK_STORAGE_PREFIX + key)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as AskMsg[]) : []
  } catch {
    return []
  }
}

function saveAskMessages(key: string | null, msgs: AskMsg[]) {
  if (!key) return
  try {
    const clean = msgs
      .filter(m => m.role !== 'error' && !(m.role === 'assistant' && m.streaming))
      .slice(-40)
    if (clean.length === 0) localStorage.removeItem(ASK_STORAGE_PREFIX + key)
    else localStorage.setItem(ASK_STORAGE_PREFIX + key, JSON.stringify(clean))
  } catch {
    /* ignore storage quota */
  }
}

/** Numbered sources under a library answer; each opens its paper at the passage. */
function SourceChips({ sources }: { sources: LibrarySource[] }) {
  useT()
  return (
    <div className="lib-sources" aria-label={t('Sources')}>
      {sources.map(s => (
        <button
          key={s.n}
          type="button"
          className="lib-source"
          title={`${s.title}\n\n${s.text.slice(0, 280)}`}
          onClick={() => window.dispatchEvent(new CustomEvent(OPEN_SOURCE_EVENT, { detail: s }))}
        >
          <span className="lib-source-n">{s.n}</span>
          <span className="lib-source-t">{s.title}</span>
        </button>
      ))}
    </div>
  )
}

/** One conversation shared by the floating panel and the selection bubble, persisted per paper. */
export function useAsk(docId: string | null, lang: Lang, comparePapers?: CompareRequestPaper[] | null): Ask {
  const compareMode = !!(comparePapers && comparePapers.length >= 2)
  const libraryOn = useLibraryMode()
  const libraryMode = libraryOn && !compareMode
  // Library Q&A keeps its own conversation, apart from any one paper's.
  const storageKey = libraryMode
    ? 'library'
    : compareMode && comparePapers
      ? `cmp:${comparePapers.map(p => p.id).sort().join('|')}`
      : docId
  const [messages, setMessages] = useState<AskMsg[]>(() => loadAskMessages(storageKey))
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)
  const [wide, setWide] = useState(false)
  const [answered, setAnswered] = useState(0)
  const seq = useRef(0)
  /** The id of the question being answered. */
  const request = useRef<string | null>(null)
  /** Ends the running answer in the backend too, so it stops thinking and spending tokens. */
  const halt = useCallback(() => {
    seq.current++
    if (request.current) void api.askStop(request.current).catch(() => {})
    request.current = null
    setLoading(false)
  }, [])
  const prevKeyRef = useRef<string | null>(storageKey)

  useEffect(() => {
    if (prevKeyRef.current === storageKey) return
    prevKeyRef.current = storageKey
    halt()
    const restored = loadAskMessages(storageKey)
    setMessages(restored)
    setWide(restored.some(m => m.role === 'assistant' && !!m.summaryOf))
  }, [storageKey, halt])

  useEffect(() => {
    if (!loading) saveAskMessages(storageKey, messages)
  }, [storageKey, messages, loading])

  /** Adds `asked` to the chat and streams `run`'s answer, written in `lang`, in after it. */
  const stream = useCallback(
    (asked: AskMsg, lang: Lang, summaryOf: string | undefined, run: (onDelta: (d: string) => void, request: string) => Promise<{ reply: string; sources?: LibrarySource[] }>) => {
      const id = ++seq.current
      const req = newRequest()
      request.current = req
      setMessages(ms => [...ms, asked])
      setLoading(true)
      // The streaming answer is always the last message while this request is current.
      const write = (f: (m: AskMsg | undefined) => AskMsg | null) =>
        setMessages(ms => {
          const last = ms[ms.length - 1]
          const live = last?.role === 'assistant' && last.streaming ? last : undefined
          const next = f(live)
          const base = live ? ms.slice(0, -1) : ms
          return next ? [...base, next] : base
        })
      run(d => {
        if (id === seq.current) write(m => ({ role: 'assistant', text: (m?.text ?? '') + d, lang, streaming: true, summaryOf }))
      }, req)
        .then(r => {
          if (id !== seq.current) return
          write(() => ({ role: 'assistant', text: r.reply, lang, summaryOf, sources: r.sources?.length ? r.sources : undefined }))
          setAnswered(n => n + 1)
        })
        .catch(err => {
          // Keep whatever was already written, then say what went wrong.
          if (id === seq.current) write(m => (m ? { ...m, streaming: false } : null))
          if (id === seq.current) setMessages(ms => [...ms, { role: 'error', text: errorText(err) }])
        })
        .finally(() => {
          if (id === seq.current) setLoading(false)
        })
    },
    []
  )

  const send = useCallback(
    (question: string, quote: string | null, images?: string[], at?: Passage & { docId: string }) => {
      const q = question.trim()
      setOpen(true)
      if (!q || loading) return
      const history = messages
        .filter((m): m is Exclude<AskMsg, { role: 'error' }> => m.role !== 'error')
        .slice(-HISTORY_TURNS)
        .map(m => ({
          role: m.role,
          text: m.role === 'user' && m.quote ? `> ${m.quote.slice(0, QUOTE_IN_HISTORY)}\n\n${m.text}` : m.text,
        }))
      if (libraryMode) {
        const promptQ = quote ? `> ${quote.slice(0, QUOTE_IN_HISTORY)}\n\n${q}` : q
        stream({ role: 'user', text: q, quote, at }, lang, undefined, (d, req) => api.libraryAsk(promptQ, history, lang, d, req))
      } else if (compareMode && comparePapers) {
        const promptQ = quote ? `> ${quote.slice(0, QUOTE_IN_HISTORY)}\n\n${q}` : q
        stream({ role: 'user', text: q, quote, at }, lang, undefined, (d, req) =>
          api.comparePapers(comparePapers, promptQ, history, lang, d, req)
        )
      } else {
        stream({ role: 'user', text: q, quote, at }, lang, undefined, (d, req) => api.ask(q, quote, docId, history, lang, d, images, req))
      }
    },
    [compareMode, comparePapers, docId, lang, loading, messages, stream, libraryMode]
  )

  const summarize = useCallback(
    (fresh = false, inLang: Lang = lang) => {
      setOpen(true)
      setWide(true)
      if (!docId || loading) return
      if (compareMode && comparePapers) {
        const q = t('Compare and summarize both papers side by side: problem, method, key results, and trade-offs.')
        stream({ role: 'user', text: q, quote: null }, inLang, undefined, (d, req) =>
          api.comparePapers(comparePapers, q, [], inLang, d, req)
        )
        return
      }
      const key = `${docId}:${inLang}`
      // Already in this chat in this language: just show it again.
      if (!fresh && messages.some(m => m.role === 'assistant' && m.summaryOf === key)) return
      stream({ role: 'user', text: fresh ? t('Rewrite the summary') : t('Summarize this paper'), quote: null }, inLang, key, (d, req) =>
        api.summarize(docId, fresh, inLang, d, req)
      )
    },
    [compareMode, comparePapers, docId, lang, loading, messages, stream]
  )

  const stop = useCallback(() => {
    halt()
    setMessages(endStreaming)
  }, [halt])

  const reset = useCallback(() => {
    halt()
    setMessages([])
    saveAskMessages(storageKey, [])
    setWide(false)
  }, [storageKey, halt])

  const setKept = useCallback(
    (index: number, kept: Kept) => setMessages(ms => ms.map((m, i) => (i === index && m.role === 'assistant' ? { ...m, kept } : m))),
    []
  )

  return { messages, loading, open, setOpen, wide, compareMode, libraryMode, send, summarize, stop, reset, answered, setKept }
}

/** Workspace-scoped AI conversation (Hot Papers, Citation Graph, etc.) that injects live view context into `api.ask`. */
export function useWorkspaceAsk(
  storageKey: string,
  lang: Lang,
  getContext: () => string | null,
  quickPrompt?: { label: string; prompt: string }
): Ask {
  const [messages, setMessages] = useState<AskMsg[]>(() => loadAskMessages(storageKey))
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)
  const seq = useRef(0)
  const request = useRef<string | null>(null)
  const halt = useCallback(() => {
    seq.current++
    if (request.current) void api.askStop(request.current).catch(() => {})
    request.current = null
    setLoading(false)
  }, [])
  const ctxRef = useRef(getContext)
  ctxRef.current = getContext

  useEffect(() => {
    if (!loading) saveAskMessages(storageKey, messages)
  }, [storageKey, messages, loading])

  const send = useCallback(
    (question: string, quote: string | null) => {
      const q = question.trim()
      setOpen(true)
      if (!q || loading) return
      const id = ++seq.current
      const req = newRequest()
      request.current = req
      const history = messages
        .filter((m): m is Exclude<AskMsg, { role: 'error' }> => m.role !== 'error')
        .slice(-HISTORY_TURNS)
        .map(m => ({ role: m.role, text: m.text }))
      const ctx = quote ?? ctxRef.current()
      setMessages(ms => [...ms, { role: 'user', text: q, quote: null }])
      setLoading(true)
      const write = (f: (m: AskMsg | undefined) => AskMsg | null) =>
        setMessages(ms => {
          const last = ms[ms.length - 1]
          const live = last?.role === 'assistant' && last.streaming ? last : undefined
          const next = f(live)
          const base = live ? ms.slice(0, -1) : ms
          return next ? [...base, next] : base
        })
      api
        .ask(q, ctx, null, history, lang, d => {
          if (id === seq.current) write(m => ({ role: 'assistant', text: (m?.text ?? '') + d, lang, streaming: true }))
        }, undefined, req)
        .then(r => {
          if (id === seq.current) write(() => ({ role: 'assistant', text: r.reply, lang }))
        })
        .catch(err => {
          if (id === seq.current) write(m => (m ? { ...m, streaming: false } : null))
          if (id === seq.current) setMessages(ms => [...ms, { role: 'error', text: errorText(err) }])
        })
        .finally(() => {
          if (id === seq.current) setLoading(false)
        })
    },
    [lang, loading, messages]
  )

  const summarize = useCallback(() => {
    if (!quickPrompt || loading) return
    send(quickPrompt.prompt, null)
  }, [quickPrompt, loading, send])

  const stop = useCallback(() => {
    halt()
    setMessages(endStreaming)
  }, [halt])

  const reset = useCallback(() => {
    halt()
    setMessages([])
    saveAskMessages(storageKey, [])
  }, [storageKey, halt])

  return { messages, loading, open, setOpen, wide: false, compareMode: false, libraryMode: false, send, summarize, stop, reset, answered: 0, setKept: () => {} }
}

/** Measures the dock's natural toolbar width and locks it while morphed into the AI chat bar so the pill never jumps or resizes. */
export function useMorphDockWidth(isAsk: boolean) {
  const dockRef = useRef<HTMLDivElement>(null)
  const [lockedWidth, setLockedWidth] = useState<number | null>(null)
  // A copy of what the dock showed at the last commit, so a switch between the tools and the
  // chat bar can fade the old contents out inside the same capsule instead of swapping them.
  const snapshot = useRef<{ node: HTMLElement; width: number } | null>(null)
  const width = useRef(0)
  const prevAsk = useRef(isAsk)

  // The dock often mounts after this hook first runs (the paper loads later), so watch for the
  // element itself rather than only for isAsk changes; otherwise nothing is measured until the
  // chat bar has been closed once and the first one comes out at its own natural width.
  const [dockEl, setDockEl] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    if (dockRef.current !== dockEl) setDockEl(dockRef.current)
  })
  useLayoutEffect(() => {
    const el = dockEl
    if (!el || isAsk) return
    // offsetWidth ignores transforms (the entrance animation scales the dock to 97 %).
    const measure = () => {
      const w = el.offsetWidth
      if (w > 0) setLockedWidth(w)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [isAsk, dockEl])

  useLayoutEffect(() => {
    const el = dockRef.current
    const was = prevAsk.current
    prevAsk.current = isAsk
    if (!el || was === isAsk) return
    const snap = snapshot.current
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (!snap || reduce) return
    // Grow or shrink the capsule from its old width, then let it settle on the new one.
    const to = el.offsetWidth
    if (Math.abs(to - snap.width) > 2) {
      const keep = el.style.width
      el.style.width = `${snap.width}px`
      void el.offsetWidth
      el.style.width = keep || `${to}px`
      const clear = () => { if (!keep) el.style.width = ''; el.removeEventListener('transitionend', clear) }
      el.addEventListener('transitionend', clear)
    }
    const ghost = snap.node
    ghost.className = `dock-ghost${isAsk ? ' to-ask' : ' to-tools'}`
    ghost.setAttribute('aria-hidden', 'true')
    ghost.setAttribute('inert', '')
    el.appendChild(ghost)
    const done = () => ghost.remove()
    ghost.addEventListener('animationend', done, { once: true })
    window.setTimeout(done, 500)
  }, [isAsk])

  // Every commit: remember the current contents (cheap; the dock is a few dozen nodes).
  useLayoutEffect(() => {
    const el = dockRef.current
    if (!el) return
    const wrap = document.createElement('div')
    for (const child of Array.from(el.children)) {
      if (child.classList.contains('dock-ghost')) continue
      wrap.appendChild(child.cloneNode(true))
    }
    snapshot.current = { node: wrap, width: width.current || el.offsetWidth }
  })
  // Kept by an observer: asking for it on every commit would have the whole window laid out each time.
  useLayoutEffect(() => {
    if (!dockEl) return
    const ro = new ResizeObserver(() => (width.current = dockEl.offsetWidth))
    ro.observe(dockEl)
    return () => {
      ro.disconnect()
      width.current = 0
    }
  }, [dockEl])

  const style: React.CSSProperties | undefined =
    isAsk && lockedWidth ? { width: `min(${Math.max(lockedWidth, 340)}px, calc(100vw - 90px))` } : undefined

  return { dockRef, style }
}

// Like Claude Code's status line: a turning glyph, a playful verb, and the elapsed time.
const SPIN = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢']
const verbs = () => [t('Thinking'), t('Mulling it over'), t('Leafing through the paper'), t('Pondering'), t('Reflecting'), t('Looking closely'), t('Putting it together'), t('Connecting the dots')]
const tips = () => [
  t('Select text in the paper to ask about just that passage'),
  t('Follow-up questions remember the conversation so far'),
  t('Esc closes the panel; the conversation stays'),
  t('New chat starts over from scratch'),
]

function Thinking() {
  useT()
  const VERBS = verbs()
  const TIPS = tips()
  const [tick, setTick] = useState(0)
  const [pick] = useState(() => ({ verb: Math.floor(Math.random() * VERBS.length), tip: Math.floor(Math.random() * TIPS.length) }))
  useEffect(() => {
    const t = window.setInterval(() => setTick(n => n + 1), 120)
    return () => window.clearInterval(t)
  }, [])
  // Change the verb every ~4 s so long answers feel alive.
  const verb = VERBS[(pick.verb + Math.floor(tick / 33)) % VERBS.length]
  const secs = Math.floor((tick * 120) / 1000)
  return (
    <div className="thinking" role="status" aria-live="polite">
      <div className="thinking-line">
        <span className="thinking-glyph" aria-hidden="true">{SPIN[tick % SPIN.length]}</span>
        <span className="thinking-verb">{verb}…</span>
        {secs > 0 && <span className="thinking-time">({secs}s)</span>}
      </div>
      <div className="thinking-tip"><span aria-hidden="true">└ </span>{t('Tip: {tip}', { tip: TIPS[pick.tip]! })}</div>
    </div>
  )
}

/** Sends the question or, while an answer is being written, stops it. */
function SendButton({ ask, empty, className }: { ask: Ask; empty: boolean; className?: string }) {
  useT()
  if (ask.loading)
    return (
      <button key="stop" type="button" className={className} onClick={ask.stop} title={t('Stop')} aria-label={t('Stop')}>
        <StopIcon />
      </button>
    )
  return (
    <button key="send" type="submit" className={className} disabled={empty} aria-label={t('Send')}>
      <SendIcon />
    </button>
  )
}

export function StopIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="4" y="4" width="8" height="8" rx="1.6" fill="currentColor" />
    </svg>
  )
}

function SendIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 13V3.5M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

const MIN_W = 320
const MIN_H = 260
const SIZE_KEY = 'openpaper.askSize'
const POS_KEY = 'openpaper.askPos'
const EDGE = 8
type Size = { w: number; h: number }
/** Distance of the panel from the window's right and bottom edges. */
type Pos = { r: number; b: number }

function storedPos(): Pos | null {
  try {
    const v = JSON.parse(localStorage.getItem(POS_KEY) ?? 'null') as Partial<Pos> | null
    return v && typeof v.r === 'number' && typeof v.b === 'number' ? { r: v.r, b: v.b } : null
  } catch {
    return null
  }
}

/** The area a fixed panel lives in: the window without its scrollbars. */
function view() {
  return { w: document.documentElement.clientWidth, h: document.documentElement.clientHeight }
}

/** Keeps a panel of the given size fully inside the window. */
function clampPos(p: Pos, w: number, h: number): Pos {
  const v = view()
  const r = Math.round(Math.min(Math.max(p.r, EDGE), Math.max(EDGE, v.w - w - EDGE)))
  const b = Math.round(Math.min(Math.max(p.b, EDGE), Math.max(EDGE, v.h - h - EDGE)))
  return { r, b }
}

function storedSize(): Size | null {
  try {
    const v = JSON.parse(localStorage.getItem(SIZE_KEY) ?? 'null') as Partial<Size> | null
    return v && typeof v.w === 'number' && typeof v.h === 'number' && v.w >= MIN_W && v.h >= MIN_H ? { w: v.w, h: v.h } : null
  } catch {
    return null
  }
}

function agentDisplayName(id: LogoId): string {
  switch (id) {
    case 'claude':
    case 'anthropic':
      return 'Claude'
    case 'codex':
      return 'Codex'
    case 'openai':
      return 'OpenAI'
    case 'gemini':
      return 'Gemini'
    case 'deepseek':
      return 'DeepSeek'
    case 'ollama':
      return 'Ollama'
    case 'openrouter':
      return 'OpenRouter'
    case 'opengateway':
      return 'OpenGateway'
    default:
      return 'AI'
  }
}

/** Round model-icon button at the bottom right; opens a composer that grows into a chat panel once a question is sent. */
export function FloatingAssistant({
  ask,
  docTitle,
  modelLogoId = 'claude',
  onJumpRef,
}: {
  ask: Ask
  docTitle: string | null
  modelLogoId?: LogoId
  onJumpRef?: (refLabel: string) => void
}) {
  useT()
  const { messages, loading, open, setOpen, wide, send, summarize, reset } = ask
  // Set by dragging the panel's top or left edge; null keeps the CSS size. The chat size is
  // remembered across launches; the wider summary size lasts until the conversation is cleared.
  const [chatSize, setChatSize] = useState<Size | null>(storedSize)
  const [wideSize, setWideSize] = useState<Size | null>(null)
  useEffect(() => {
    if (!wide) setWideSize(null)
  }, [wide])
  const size = wide ? wideSize : chatSize
  const keepSize = (s: Size | null) => {
    if (wide) return setWideSize(s)
    setChatSize(s)
    if (s) localStorage.setItem(SIZE_KEY, JSON.stringify(s))
    else localStorage.removeItem(SIZE_KEY)
  }
  // Set by dragging the header; null keeps the panel at the bottom right. Remembered across launches.
  const [pos, setPos] = useState<Pos | null>(storedPos)
  const keepPos = (p: Pos | null) => {
    setPos(p)
    try {
      if (p) localStorage.setItem(POS_KEY, JSON.stringify(p))
      else localStorage.removeItem(POS_KEY)
    } catch {
      // The position is a convenience; losing it is fine.
    }
  }
  const [text, setText] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const expanded = messages.length > 0 || loading

  // Pull a moved panel back inside the window when the window shrinks or the panel grows.
  const refit = useCallback(() => {
    const el = root.current
    if (!el || !pos) return
    // Layout size, not the on-screen box, which an open animation scales.
    const p = clampPos(pos, el.offsetWidth, el.offsetHeight)
    if (p.r !== pos.r || p.b !== pos.b) setPos(p)
  }, [pos])
  useLayoutEffect(refit, [refit, open, expanded, wide, size])
  useEffect(() => {
    window.addEventListener('resize', refit)
    return () => window.removeEventListener('resize', refit)
  }, [refit])

  useEffect(() => {
    if (open) box.current?.focus()
  }, [open, expanded])

  // Follow the answer as it streams in, unless the reader scrolled up to look at something.
  const stick = useRef(true)
  const last = messages[messages.length - 1]
  useEffect(() => {
    const el = log.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [messages.length, last?.text, loading, open])
  useEffect(() => {
    stick.current = true
  }, [messages.length])
  const waiting = loading && !(last?.role === 'assistant' && last.streaming)

  useEffect(() => {
    if (!open) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) setOpen(false)
    }
    // The bare composer closes on an outside click; the chat panel stays so the paper can be read next to it.
    const down = (e: MouseEvent) => {
      if (!expanded && root.current && !root.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('keydown', key)
    document.addEventListener('mousedown', down)
    return () => {
      document.removeEventListener('keydown', key)
      document.removeEventListener('mousedown', down)
    }
  }, [open, expanded, setOpen])

  const submit = () => {
    const t = text.trim()
    if (!t || loading) return
    send(t, null)
    setText('')
  }

  // The panel is pinned to the bottom right, so its top and left edges are the ones that move.
  const resize = (edge: 'l' | 't' | 'lt') => (e: React.PointerEvent) => {
    const el = root.current
    if (e.button !== 0 || !el) return
    e.preventDefault()
    const handle = e.currentTarget as HTMLElement
    handle.setPointerCapture(e.pointerId)
    const r = el.getBoundingClientRect()
    const cursor = edge === 'l' ? 'col-resizing' : edge === 't' ? 'row-resizing' : 'corner-resizing'
    el.classList.add('resizing')
    document.documentElement.classList.add(cursor)
    let w = r.width
    let h = r.height
    const move = (ev: PointerEvent) => {
      if (edge !== 't') w = Math.round(Math.min(Math.max(r.right - ev.clientX, MIN_W), r.right - 16))
      if (edge !== 'l') h = Math.round(Math.min(Math.max(r.bottom - ev.clientY, MIN_H), r.bottom - 16))
      el.style.width = `${w}px`
      el.style.height = `${h}px`
    }
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      el.classList.remove('resizing')
      document.documentElement.classList.remove(cursor)
      keepSize({ w, h })
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }

  // Drag the header to move the panel anywhere in the window; double-click puts it back.
  const move = (e: React.PointerEvent<HTMLElement>) => {
    const el = root.current
    if (e.button !== 0 || !el || (e.target as HTMLElement).closest('button')) return
    e.preventDefault()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const r = el.getBoundingClientRect()
    const v = view()
    const start = { r: v.w - r.right, b: v.h - r.bottom }
    const x0 = e.clientX
    const y0 = e.clientY
    let p = start
    el.classList.add('moving')
    document.documentElement.classList.add('panel-moving')
    const drag = (ev: PointerEvent) => {
      p = clampPos({ r: start.r - (ev.clientX - x0), b: start.b - (ev.clientY - y0) }, el.offsetWidth, el.offsetHeight)
      el.style.right = `${p.r}px`
      el.style.bottom = `${p.b}px`
    }
    const up = () => {
      handle.removeEventListener('pointermove', drag)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      el.classList.remove('moving')
      document.documentElement.classList.remove('panel-moving')
      if (p !== start) keepPos(p)
    }
    handle.addEventListener('pointermove', drag)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }
  const lastSummary = messages.reduce((n, m, i) => (m.role === 'assistant' && m.summaryOf ? i : n), -1)

  if (!open) {
    return (
      <button className="asst-fab" onClick={() => setOpen(true)} title={t('Ask about this paper')} aria-label={t('Ask about this paper')}>
        <Logo id={modelLogoId} size={20} />
        {loading && <span className="asst-fab-dot" />}
      </button>
    )
  }

  return (
    <div
      ref={root}
      className={`asst${expanded ? ' expanded' : ''}${expanded && wide ? ' asst-wide' : ''}`}
      style={{
        ...(expanded && size ? { width: `min(${size.w}px, calc(100vw - 40px))`, height: `min(${size.h}px, calc(100vh - 40px))` } : {}),
        ...(pos ? { right: `${pos.r}px`, bottom: `${pos.b}px` } : {}),
      }}
      onTransitionEnd={e => e.target === e.currentTarget && refit()}
      role="dialog"
      aria-label={t('Ask {agent}', { agent: agentDisplayName(modelLogoId) })}
    >
      {expanded && (
        <>
          {(['l', 't', 'lt'] as const).map(edge => (
            <div
              key={edge}
              className={`asst-edge ${edge}`}
              onPointerDown={resize(edge)}
              onDoubleClick={() => keepSize(null)}
              title={t('Drag to resize · double-click for the default size')}
              aria-hidden="true"
            />
          ))}
          <header className="asst-head" onPointerDown={move} onDoubleClick={e => !(e.target as HTMLElement).closest('button') && keepPos(null)}>
            <span className="asst-title"><Logo id={modelLogoId} size={15} /> {t('Ask AI')}</span>
            {docTitle ? <span className="asst-chip" title={docTitle} lang="en">{docTitle}</span> : <span className="asst-gap" />}
            <button className="asst-new ico" onClick={reset} title={t('New chat')} aria-label={t('New chat')}><Glyph name="newChat" /></button>
            <button className="asst-close" onClick={() => setOpen(false)} aria-label={t('Close')}><CloseIcon size={12} /></button>
          </header>
          <div
            className="asst-log"
            ref={log}
            onScroll={e => {
              const el = e.currentTarget
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
            }}
          >
            {messages.map((m, i) =>
              m.role === 'user' ? (
                <div key={i} className="msg user">
                  <div className="bubble">
                    {m.quote && <blockquote className="asst-quote">{m.quote}</blockquote>}
                    {m.text}
                  </div>
                </div>
              ) : (
                <div key={i} className="msg bot">
                  <div
                    lang={m.role === 'assistant' ? m.lang : undefined}
                    className={`bubble${m.role === 'error' ? ' error-bubble' : ''}${m.role === 'assistant' && m.streaming ? ' streaming' : ''}${m.role === 'assistant' && m.summaryOf ? ' summary' : ''}`}
                  >
                    {m.role === 'error' ? m.text : <RichMarkdown text={m.text} onJumpRef={onJumpRef} />}
                  </div>
                  {m.role === 'assistant' && m.sources && <SourceChips sources={m.sources} />}
                  {m.role === 'assistant' && !m.streaming && (
                    <div className="asst-actions">
                      <CopyButton text={m.text} />
                      {i === lastSummary && !loading && (
                        <button className="asst-redo ico" onClick={() => summarize(true, m.lang)} title={t('Rewrite summary')} aria-label={t('Rewrite summary')}><Glyph name="refresh" /></button>
                      )}
                    </div>
                  )}
                </div>
              )
            )}
            {waiting && <Thinking />}
          </div>
        </>
      )}
      <form
        className="asst-input"
        onSubmit={e => {
          e.preventDefault()
          submit()
        }}
      >
        <textarea
          ref={box}
          value={text}
          rows={1}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            }
          }}
          placeholder={ask.libraryMode ? t('Ask across your whole library') : ask.compareMode ? t('Ask about both papers') : docTitle ? t('Ask about this paper') : t('Ask {agent} anything', { agent: agentDisplayName(modelLogoId) })}
          aria-label={t('Question for {agent}', { agent: agentDisplayName(modelLogoId) })}
          spellCheck={false}
        />
        <SendButton ask={ask} empty={!text.trim()} />
      </form>
    </div>
  )
}

/** Chat popover that rises above the morphed bottom-center dock when messages exist. */
export function DockAssistantChat({
  ask,
  docTitle,
  modelLogoId = 'claude',
  onJumpRef,
  keeper,
  onDockSide,
}: {
  ask: Ask
  docTitle: string | null
  modelLogoId?: LogoId
  onJumpRef?: (refLabel: string) => void
  keeper?: Keeper
  onDockSide?: () => void
}) {
  useT()
  const { messages, loading, open, setOpen, wide, summarize, reset } = ask
  const log = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const last = messages[messages.length - 1]
  const waiting = loading && !(last?.role === 'assistant' && last.streaming)
  const lastSummary = messages.reduce((n, m, i) => (m.role === 'assistant' && m.summaryOf ? i : n), -1)
  const { style, grip } = useCardHeight('readdikulus.dockChatHeight', null)

  useEffect(() => {
    const el = log.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [messages.length, last?.text, loading, open])
  useEffect(() => {
    stick.current = true
  }, [messages.length])

  if (!open || (messages.length === 0 && !loading)) return null

  return (
    <div className={`dock-chat${wide ? ' wide' : ''}`} role="dialog" aria-label={t('Ask AI')} style={style}>
      {grip}
      <header className="asst-head">
        <span className="asst-title"><Logo id={modelLogoId} size={15} /> {t('Ask AI')}</span>
        {docTitle ? <span className="asst-chip" title={docTitle} lang="en">{docTitle}</span> : <span className="asst-gap" />}
        {onDockSide && (
          <button className="asst-new ico" onClick={onDockSide} title={t('Dock AI panel on the right')} aria-label={t('Dock')}><Glyph name="sidebar" /></button>
        )}
        <button className="asst-new ico" onClick={reset} title={t('New chat')} aria-label={t('New chat')}><Glyph name="newChat" /></button>
        <button className="asst-close" onClick={() => setOpen(false)} aria-label={t('Close')}><CloseIcon size={12} /></button>
      </header>
      <div
        className="asst-log"
        ref={log}
        onScroll={e => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
      >
        {messages.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className="msg user">
              <div className="bubble">
                {m.quote && <blockquote className="asst-quote">{m.quote}</blockquote>}
                {m.text}
              </div>
            </div>
          ) : (
            <div key={i} className="msg bot">
              <div
                lang={m.role === 'assistant' ? m.lang : undefined}
                className={`bubble${m.role === 'error' ? ' error-bubble' : ''}${m.role === 'assistant' && m.streaming ? ' streaming' : ''}${m.role === 'assistant' && m.summaryOf ? ' summary' : ''}`}
              >
                {m.role === 'error' ? m.text : <RichMarkdown text={m.text} onJumpRef={onJumpRef} />}
              </div>
              {m.role === 'assistant' && m.sources && <SourceChips sources={m.sources} />}
              {m.role === 'assistant' && !m.streaming && (
                <div className="asst-actions">
                  <CopyButton text={m.text} />
                  {keeper && (m.kept || keepable(messages, i)) && <KeepButton keeper={keeper} index={i} kept={m.kept} />}
                  {i === lastSummary && !loading && (
                    <button className="asst-redo ico" onClick={() => summarize(true, m.lang)} title={t('Rewrite summary')} aria-label={t('Rewrite summary')}><Glyph name="refresh" /></button>
                  )}
                </div>
              )}
            </div>
          )
        )}
        {waiting && <Thinking />}
      </div>
    </div>
  )
}

/** IDE-style docked AI assistant panel embedded inside the right sidebar alongside the paper. */
export function DockedAssistantPane({
  ask,
  docTitle,
  modelLogoId = 'claude',
  onJumpRef,
  keeper,
}: {
  ask: Ask
  docTitle: string | null
  modelLogoId?: LogoId
  onJumpRef?: (refLabel: string) => void
  keeper?: Keeper
}) {
  useT()
  const { messages, loading, send, summarize, reset } = ask
  const [text, setText] = useState('')
  const log = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const last = messages[messages.length - 1]
  const waiting = loading && !(last?.role === 'assistant' && last.streaming)
  const lastSummary = messages.reduce((n, m, i) => (m.role === 'assistant' && m.summaryOf ? i : n), -1)

  useEffect(() => {
    const el = log.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [messages.length, last?.text, loading])
  useEffect(() => {
    stick.current = true
  }, [messages.length])

  const submit = () => {
    const q = text.trim()
    if (!q || loading) return
    send(q, null)
    setText('')
  }

  return (
    <div className="docked-ai-pane">
      <div className="docked-ai-bar">
        <div className="docked-ai-quick">
          {docTitle && (
            <button type="button" className="ann-add-btn" disabled={loading} onClick={() => summarize()}>
              <Logo id={modelLogoId} size={12} /> {ask.compareMode ? t('Compare both') : t('Summarize')}
            </button>
          )}
        </div>
        {messages.length > 0 && (
          <button type="button" className="asst-new ico" onClick={reset} title={t('New chat')} aria-label={t('New chat')}><Glyph name="newChat" /></button>
        )}
      </div>
      <div
        className="asst-log docked-ai-log"
        ref={log}
        onScroll={e => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
      >
        {messages.length === 0 && !loading ? (
          <div className="docked-ai-empty">
            <div className="docked-ai-presets">
              {[
                t('Explain the core method and equations'),
                t('Summarize key experiments and ablations'),
                t('What are the main limitations and open questions?'),
              ].map(q => (
                <button key={q} type="button" className="docked-ai-preset" onClick={() => send(q, null)}>
                  <Glyph name="spark" size={13} />
                  <span>{q}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m, i) =>
            m.role === 'user' ? (
              <div key={i} className="msg user">
                <div className="bubble">
                  {m.quote && <blockquote className="asst-quote">{m.quote}</blockquote>}
                  {m.text}
                </div>
              </div>
            ) : (
              <div key={i} className="msg bot">
                <div
                  lang={m.role === 'assistant' ? m.lang : undefined}
                  className={`bubble${m.role === 'error' ? ' error-bubble' : ''}${m.role === 'assistant' && m.streaming ? ' streaming' : ''}${m.role === 'assistant' && m.summaryOf ? ' summary' : ''}`}
                >
                  {m.role === 'error' ? m.text : <RichMarkdown text={m.text} onJumpRef={onJumpRef} />}
                </div>
                {m.role === 'assistant' && !m.streaming && (
                  <div className="asst-actions">
                    <CopyButton text={m.text} />
                    {keeper && (m.kept || keepable(messages, i)) && <KeepButton keeper={keeper} index={i} kept={m.kept} />}
                    {i === lastSummary && !loading && (
                      <button className="asst-redo ico" onClick={() => summarize(true, m.lang)} title={t('Rewrite summary')} aria-label={t('Rewrite summary')}><Glyph name="refresh" /></button>
                    )}
                  </div>
                )}
              </div>
            )
          )
        )}
        {waiting && <Thinking />}
      </div>
      <form
        className="asst-input docked-ai-input"
        onSubmit={e => {
          e.preventDefault()
          submit()
        }}
      >
        <textarea
          rows={1}
          value={text}
          disabled={loading}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            }
          }}
          placeholder={ask.libraryMode ? t('Ask across your whole library') : ask.compareMode ? t('Ask about both papers') : docTitle ? t('Ask about this paper') : t('Ask {agent} anything', { agent: agentDisplayName(modelLogoId) })}
          aria-label={t('Question for {agent}', { agent: agentDisplayName(modelLogoId) })}
          spellCheck={false}
        />
        <SendButton ask={ask} empty={!text.trim()} />
      </form>
    </div>
  )
}

/** Morphed AI ask/search input bar that replaces the bottom-center toolbar; × returns to the toolbar. */
export function DockAssistantBar({
  ask,
  docTitle,
  modelLogoId = 'claude',
  placeholder,
  quickActionLabel,
}: {
  ask: Ask
  docTitle: string | null
  modelLogoId?: LogoId
  placeholder?: string
  quickActionLabel?: string
}) {
  useT()
  const { loading, setOpen, send, summarize } = ask
  const [text, setText] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) {
        e.preventDefault()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setOpen])

  const submit = () => {
    const q = text.trim()
    if (!q || loading) return
    send(q, null)
    setText('')
  }

  return (
    <form
      className="dock-ask-bar"
      onSubmit={e => {
        e.preventDefault()
        submit()
      }}
    >
      <span className="dock-ask-logo" aria-hidden="true"><Logo id={modelLogoId} size={16} /></span>
      <input
        ref={inputRef}
        type="text"
        value={text}
        onChange={e => setText(e.target.value)}
        placeholder={
          placeholder ??
          (ask.libraryMode
            ? t('Ask across your whole library')
            : ask.compareMode
            ? t('Ask about both papers')
            : docTitle
              ? t('Ask about this paper')
              : t('Ask {agent} anything', { agent: agentDisplayName(modelLogoId) }))
        }
        aria-label={t('Question for {agent}', { agent: agentDisplayName(modelLogoId) })}
        spellCheck={false}
      />
      {(docTitle || quickActionLabel) && (
        <button
          type="button"
          className="dock-ask-chip"
          disabled={loading}
          onClick={() => summarize()}
          title={quickActionLabel ?? (ask.compareMode ? t('Compare and summarize both papers') : t('Summarize this paper'))}
        >
          {quickActionLabel ?? (ask.compareMode ? t('Compare both') : t('Summarize'))}
        </button>
      )}
      <SendButton ask={ask} empty={!text.trim()} className="dock-ask-send" />
      <button
        type="button"
        className="dock-ask-close"
        onClick={() => setOpen(false)}
        title={t('Close')}
        aria-label={t('Close')}
      >
        <CloseIcon size={12} />
      </button>
    </form>
  )
}

const BUBBLE_W = 344
const MARK_COLOR_KEY = 'readdikulus.markColor'

/** `pdf` is set when the passage was selected on a PDF page instead of in the text view. */
type Spot = { quote: string; range: Range; pdf?: PdfPick }

// Keeps the dragged passage painted after focus moves to the input (which clears the
// native selection) and while the reader scrolls. WebKit 17.2+ has the Highlight API.
const HL = 'openpaper-quote'
type HighlightRegistry = { set: (name: string, h: unknown) => void; delete: (name: string) => void }
function paintQuote(range: Range | null) {
  const reg = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights
  const Ctor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight
  if (!reg || !Ctor) return
  if (range) reg.set(HL, new Ctor(range))
  else reg.delete(HL)
}

function EnterIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M13 3.5v4.5a2 2 0 0 1-2 2H3.5M6.5 7 3.5 10l3 3" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** Speech bubble under a drag selection in the reader; asking opens the floating panel with the selection as a quote. */
/** Copies a whole answer; the icon turns into a check for a moment. */
function CopyButton({ text }: { text: string }) {
  useT()
  const [copied, setCopied] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = async () => {
    if (!(await copyText(text))) return
    setCopied(true)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(false), 1500)
  }
  const label = copied ? t('Copied') : t('Copy')
  return (
    <button className={`asst-copy${copied ? ' done' : ''}`} onClick={() => void copy()} title={label} aria-label={label}>
      {copied ? (
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
      ) : (
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.8" /><path d="M10.5 3.5V3a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5" /></svg>
      )}
    </button>
  )
}

/** Whether the answer is about a passage that was selected: only there is a place for its note. */
const keepable = (messages: AskMsg[], answer: number) => {
  const asked = messages[answer - 1]
  return asked?.role === 'user' && !!asked.at
}

/** Has AI boil an answer down to a note in the paper; once that is done, shows the note. */
function KeepButton({ keeper, index, kept }: { keeper: Keeper; index: number; kept?: Kept }) {
  useT()
  const [busy, setBusy] = useState(false)
  const label = kept ? t('Show the note') : busy ? t('Making a note…') : t('Keep as a note')
  return (
    <button
      type="button"
      className={`asst-copy asst-keep${kept ? ' done' : ''}${busy ? ' busy' : ''}`}
      disabled={busy}
      onClick={() => {
        if (kept) return keeper.show(kept)
        setBusy(true)
        void keeper.keep(index).finally(() => setBusy(false))
      }}
      title={label}
      aria-label={label}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M13.5 8.8V4A1.5 1.5 0 0 0 12 2.500H4A1.5 1.5 0 0 0 2.5 4v8A1.5 1.5 0 0 0 4 13.500h4.8" />
        <path d="M5.3 5.800h5.400M5.3 8.500h3" />
        {kept ? <path d="m10 12 1.5 1.5 3-3.3" /> : <path d="M12.3 10.500v4M10.3 12.500h4" />}
      </svg>
    </button>
  )
}

/** Longest selection the quick translation takes (as in Rust `ask::GLOSS_MAX`). */
const GLOSS_MAX = 300
/** Quick translations already fetched in this run, by language, text and sentence. */
const glossCache = new Map<string, { translation: string; note: string }>()
type GlossState = { state: 'idle' } | { state: 'loading' } | { state: 'done'; translation: string; note: string } | { state: 'error'; text: string }

/** The sentences a selection has any letters of. It may start or end between two of them. */
function sentencesIn(range: Range): HTMLElement[] {
  const around = range.commonAncestorContainer
  const scope = around instanceof Element ? around : around.parentElement
  const one = scope?.closest<HTMLElement>('[data-s]')
  if (one) return [one]
  return [...(scope?.querySelectorAll<HTMLElement>('[data-s]') ?? [])].filter(el => {
    if (!range.intersectsNode(el)) return false
    const part = document.createRange()
    part.selectNodeContents(el)
    if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset)
    if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset)
    return !!part.toString().trim()
  })
}

function buildAnchor(range: Range, quote: string): TextAnchor | null {
  const sentences = sentencesIn(range)
  const startEl = sentences[0]
  const key = startEl?.dataset.s
  if (!key) return null
  const [uStr, sStr] = key.split(':')
  const unitId = Number(uStr)
  const sentenceIndex = Number(sStr)
  if (!Number.isFinite(unitId) || !Number.isFinite(sentenceIndex)) return null

  if (startEl.closest('.en')) {
    const context = startEl.textContent?.trim() || quote
    // Started before the sentence: its first letter is the first one marked.
    if (!startEl.contains(range.startContainer)) return { unitId, sentenceIndex, startOffset: 0, endOffset: quote.length, context }
    const pre = document.createRange()
    pre.selectNodeContents(startEl)
    pre.setEnd(range.startContainer, range.startOffset)
    const startOffset = pre.toString().length
    return { unitId, sentenceIndex, startOffset, endOffset: startOffset + quote.length, context }
  }
  // Selected on the translation side: it stands for the original's sentences, which are in the PDF.
  const original = originalOf(sentences)
  return { unitId, sentenceIndex, startOffset: 0, endOffset: original.length, context: original || quote }
}

/** The original of translated sentences, up to the end of the first one's paragraph. */
function originalOf(sentences: HTMLElement[]): string {
  const unit = sentences[0]?.dataset.s?.split(':')[0]
  const reader = sentences[0]?.closest('.reader') ?? document
  return sentences
    .filter(el => el.dataset.s?.split(':')[0] === unit)
    .map(el => reader.querySelector(`.en [data-s="${CSS.escape(el.dataset.s!)}"]`)?.textContent?.trim() ?? '')
    .filter(Boolean)
    .join(' ')
}

/** Where a selection in the text view is, for asking about it or marking it. */
export function passageOf(range: Range, quote: string): Passage {
  const from = range.startContainer
  const el = from instanceof Element ? from : from.parentElement
  const anchor = buildAnchor(range, quote)
  return { text: el?.closest('.en') ? quote : anchor?.context || quote, anchor }
}

/** Asks why a passage was marked, right after. What was typed is kept however the card closes. */
function WhyForm({ role, onSave, onDone }: { role: Role; onSave: (text: string) => void; onDone: () => void }) {
  const [text, setText] = useState('')
  const now = useRef({ text, onSave })
  now.current = { text, onSave }
  useEffect(
    () => () => {
      const typed = now.current.text.trim()
      if (typed) now.current.onSave(typed)
    },
    []
  )
  return (
    <form
      className="sel-why"
      style={{ '--role': ROLE_COLOR[role] } as React.CSSProperties}
      onSubmit={e => {
        e.preventDefault()
        onDone()
      }}
    >
      <span className="role-badge"><span className="role-dot" aria-hidden="true" />{role}</span>
      <input autoFocus value={text} onChange={e => setText(e.target.value)} placeholder={role === 'Doubt' ? t('What makes you doubt it?') : t('What does it make you think of?')} aria-label={t('Why you marked this')} />
      <button type="submit" className="sel-ask-send" title={text.trim() ? t('Save') : t('Skip')} aria-label={text.trim() ? t('Save') : t('Skip')}>
        {text.trim() ? <CheckIcon size={14} /> : <CloseIcon size={12} />}
      </button>
    </form>
  )
}

export function SelectionAsk({
  busy,
  resetKey,
  lang,
  onAsk,
  onAnnotate,
  onRemark,
  onFindCode,
}: {
  busy: boolean
  resetKey: string | null
  lang: Lang
  /** `right`: the passage is in the right-hand paper of split view. */
  onAsk: (question: string, quote: string, at: Passage, right: boolean) => void
  onAnnotate?: (input: CreateAnnotationInput, openPanel?: boolean, right?: boolean) => Promise<Annotation | undefined>
  /** Adds the reason to a mark that was just made. */
  onRemark?: (id: string, comment: string, right: boolean) => void
  /** Looks a sentence up in the paper's code. */
  onFindCode?: (key: string) => void
}) {
  useT()
  const [spot, setSpot] = useState<Spot | null>(null)
  const [text, setText] = useState('')
  const [gloss, setGloss] = useState<GlossState>({ state: 'idle' })
  const [annKind, setAnnKind] = useState<'highlight' | 'underline'>('highlight')
  /** The colour last marked with: a note saved by itself gets it too. */
  const [color, setColor] = useState(() => {
    const last = localStorage.getItem(MARK_COLOR_KEY)
    return QUICK_COLORS.some(c => c.hex === last) ? last! : QUICK_COLORS[0]!.hex
  })
  const [noteText, setNoteText] = useState('')
  /** A mark just made whose reason is being asked for. */
  const [why, setWhy] = useState<{ role: Role; right: boolean; made: Promise<Annotation | undefined> } | null>(null)
  const el = useRef<HTMLDivElement>(null)
  const engaged = useRef(false)

  const hide = useCallback(() => {
    engaged.current = false
    paintQuote(null)
    setSpot(null)
    setText('')
    setGloss({ state: 'idle' })
    setNoteText('')
    setWhy(null)
  }, [])

  useEffect(hide, [resetKey, hide])

  useEffect(() => {
    let timer = 0
    const up = (e: MouseEvent) => {
      if (e.button !== 0 || el.current?.contains(e.target as Node)) return
      window.clearTimeout(timer)
      // Let WebKit settle double/triple-click selections before reading them.
      timer = window.setTimeout(() => {
        const sel = window.getSelection()
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) return
        const range = sel.getRangeAt(0)
        const inside = range.commonAncestorContainer
        const pdf = readPdfSelection(range) ?? undefined
        if (!pdf && !Array.from(document.querySelectorAll('.reader')).some(r => r.contains(inside))) return
        const quote = pdf ? pdf.text : sel.toString().trim()
        if (quote.length < 2 || quote.length > 2000) return
        engaged.current = false
        setText('')
        setNoteText('')
        setWhy(null)
        setGloss({ state: 'idle' })
        const kept = range.cloneRange()
        paintQuote(kept)
        setSpot({ quote, range: kept, pdf })
      }, 0)
    }
    const down = (e: MouseEvent) => {
      if (el.current?.contains(e.target as Node)) engaged.current = true
      // Grabbing the reader's own scrollbar is scrolling, not a new click.
      else if (e.target instanceof Element && (e.target.classList.contains('main') || e.target.classList.contains('pdf-scroll'))) return
      else if (el.current) hide()
    }
    const change = () => {
      // Typing in the bubble or scrolling must not drop the passage; only a new click elsewhere does.
      if (!el.current || engaged.current || el.current.contains(document.activeElement)) return
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) hide()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && el.current && !e.isComposing) {
        e.preventDefault()
        hide()
      }
    }
    const scroll = () => place.current()
    document.addEventListener('mouseup', up)
    document.addEventListener('mousedown', down, true)
    document.addEventListener('selectionchange', change)
    window.addEventListener('keydown', key, true)
    window.addEventListener('scroll', scroll, true)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('mouseup', up)
      document.removeEventListener('mousedown', down, true)
      document.removeEventListener('selectionchange', change)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('scroll', scroll, true)
    }
  }, [hide])

  // Place under the end of the selection, or above its start when there is no room; clamp into the window.
  // Re-run on scroll so the bubble follows the passage instead of closing.
  const place = useRef(() => {})
  place.current = () => {
    const b = el.current
    // Once it is marked, the text is drawn anew and the range is of no use.
    if (!spot || !b || why) return
    const rects = Array.from(spot.range.getClientRects()).filter(r => r.width > 0 || r.height > 0)
    const all = spot.range.getBoundingClientRect()
    const lastRect = rects[rects.length - 1] ?? all
    const firstRect = rects[0] ?? all
    const main = document.querySelector('.main')?.getBoundingClientRect()
    const offscreen = !!main && (all.bottom < main.top + 48 || all.top > main.bottom)
    b.style.visibility = offscreen ? 'hidden' : ''
    const s2 = { x: lastRect.right, below: lastRect.bottom, above: firstRect.top }
    const h = b.offsetHeight
    const left = Math.min(Math.max(s2.x - BUBBLE_W / 2, 8), window.innerWidth - BUBBLE_W - 8)
    const fitsBelow = s2.below + 10 + h <= window.innerHeight - 8
    const top = fitsBelow ? s2.below + 10 : Math.max(s2.above - 10 - h, 8)
    b.style.left = `${left}px`
    b.style.top = `${top}px`
    b.style.setProperty('--tail', `${Math.min(Math.max(s2.x - left, 16), BUBBLE_W - 16)}px`)
    b.classList.toggle('above', !fitsBelow)
  }
  useLayoutEffect(() => place.current(), [spot, gloss, noteText])

  if (!spot) return null

  const from = spot.range.startContainer
  const fromEl = from instanceof Element ? from : from.parentElement
  const right = !!fromEl?.closest('.split-right-col')
  const passage = (): Passage => {
    if (spot.pdf) {
      const { text, anchor, position, pageLabel } = spot.pdf
      return { text, anchor, position, pageHint: position.pageIndex, pageLabel }
    }
    return passageOf(spot.range, spot.quote)
  }
  const mark = (kind: AnnotationType, hex: string, tags: string[] = []) => {
    const comment = noteText.trim()
    return onAnnotate?.({ ...passage(), annotationType: kind, color: hex, comment, tags }, !!comment && !tags.length, right)
  }
  const done = () => {
    window.getSelection()?.removeAllRanges()
    hide()
  }
  const createAnn = (hex: string) => {
    localStorage.setItem(MARK_COLOR_KEY, hex)
    setColor(hex)
    void mark(annKind, hex)
    done()
  }
  const createRole = (role: Role) => {
    const made = mark(annKind, ROLE_COLOR[role], [role])
    if (!made || !onRemark || !asksWhy(role) || noteText.trim()) return done()
    window.getSelection()?.removeAllRanges()
    paintQuote(null)
    setWhy({ role, right, made })
  }
  const go = (q: string) => {
    const question = q.trim()
    if (!question || busy) return
    onAsk(question, spot.quote, passage(), right)
    // A note already written is not lost to the question.
    if (noteText.trim()) void mark(annKind, color)
    done()
  }
  /** The key of the sentence the selection starts in. */
  const sentence = () => {
    if (spot.pdf) return spot.pdf.sentenceKey
    const node = spot.range.startContainer
    return (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[data-s]')?.dataset.s
  }
  // The sentence the selection starts in, so a word is translated in the sense it has there.
  const context = () => {
    if (spot.pdf) return spot.pdf.context
    const node = spot.range.startContainer
    const el = node instanceof Element ? node : node.parentElement
    return el?.closest('[data-s]')?.textContent?.trim() ?? spot.quote
  }
  const translate = () => {
    if (gloss.state === 'loading') return
    const ctx = context()
    const key = `${lang}|${spot.quote}|${ctx}`
    const hit = glossCache.get(key)
    if (hit) return setGloss({ state: 'done', ...hit })
    setGloss({ state: 'loading' })
    const quote = spot.quote
    api
      .gloss(quote, ctx, lang)
      .then(g => {
        glossCache.set(key, g)
        setGloss(cur => (cur.state === 'loading' ? { state: 'done', ...g } : cur))
      })
      .catch(err => setGloss(cur => (cur.state === 'loading' ? { state: 'error', text: errorText(err) } : cur)))
  }
  const short = spot.quote.length <= GLOSS_MAX

  if (why) {
    return (
      <div ref={el} className="sel-ask sel-ask-why" style={{ width: BUBBLE_W, left: el.current?.style.left, top: el.current?.style.top }}>
        <WhyForm role={why.role} onDone={hide} onSave={text => void why.made.then(a => a && onRemark?.(a.id, text, why.right))} />
      </div>
    )
  }
  return (
    <div
      ref={el}
      className="sel-ask"
      style={{ width: BUBBLE_W }}
      // Clicking the send button must not move focus; only the input takes it.
      onMouseDown={e => {
        if (!(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement)) e.preventDefault()
      }}
    >
      {onAnnotate && (
        <div className="sel-ann-bar">
          <div className="sel-kind-switch" role="group" aria-label={t('Highlight')}>
            <button
              type="button"
              className={`sel-kind-btn${annKind === 'highlight' ? ' on' : ''}`}
              aria-pressed={annKind === 'highlight'}
              onClick={() => setAnnKind('highlight')}
              title={t('Highlight')}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9.8 2.8 13.2 6.2 6.5 12.9H3.1V9.5L9.8 2.8Z" />
                <path d="M2.5 14.2h11" />
              </svg>
            </button>
            <button
              type="button"
              className={`sel-kind-btn${annKind === 'underline' ? ' on' : ''}`}
              aria-pressed={annKind === 'underline'}
              onClick={() => setAnnKind('underline')}
              title={t('Underline')}
            >
              <u>U</u>
            </button>
          </div>
          <div className={`sel-ann-colors${annKind === 'underline' ? ' is-underline' : ''}`} role="group" aria-label={t('Highlight color')}>
            {QUICK_COLORS.map(c => {
              const label = annKind === 'underline' ? t('Underline ({color})', { color: t(c.name) }) : t('Highlight ({color})', { color: t(c.name) })
              return (
                <button
                  key={c.hex}
                  type="button"
                  className={`ann-swatch${annKind === 'underline' ? ' swatch-u' : ''}${color === c.hex ? ' on' : ''}`}
                  style={annKind === 'underline' ? ({ '--sw': c.hex } as React.CSSProperties) : { background: c.hex }}
                  title={label}
                  aria-label={label}
                  onClick={() => createAnn(c.hex)}
                >
                  {annKind === 'underline' && <span aria-hidden="true">U</span>}
                </button>
              )
            })}
          </div>
          <div className="sel-ann-actions">
          {onFindCode && sentence() && (
            <button
              type="button"
              className="sel-bm-btn"
              title={t('Find this in the code')}
              aria-label={t('Find this in the code')}
              onClick={() => {
                onFindCode(sentence()!)
                done()
              }}
              dangerouslySetInnerHTML={{ __html: CODE_ICON }}
            />
          )}
          <button
            type="button"
            className="sel-bm-btn"
            title={t('Bookmark this sentence')}
            aria-label={t('Bookmark this sentence')}
            onClick={() => {
              const node = spot.range.startContainer
              const key = sentence()
              if (key) node.dispatchEvent(new CustomEvent('readdikulus:toggle-bookmark', { detail: key, bubbles: true }))
              done()
            }}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 2.25h8a.75.75 0 0 1 .75.75v10.75L8 10.6l-4.75 3.15V3a.75.75 0 0 1 .75-.75Z" />
            </svg>
          </button>
          </div>
        </div>
      )}
      {onAnnotate && <RolePicker role={null} onPick={role => role && createRole(role)} />}
      {onAnnotate && (
        <form
          className="sel-note-form"
          onSubmit={e => {
            e.preventDefault()
            if (noteText.trim()) createAnn(color)
          }}
        >
          <textarea
            value={noteText}
            onChange={e => setNoteText(e.target.value)}
            placeholder={t('Write a note…')}
            aria-label={t('Note')}
            rows={1}
            onKeyDown={e => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                e.preventDefault()
                if (noteText.trim()) createAnn(color)
              }
            }}
          />
          {noteText.trim() && (
            <button type="submit" className="sel-ask-send" title={t('Save the note ({shortcut})', { shortcut: '⌘↵' })} aria-label={t('Save')}>
              <CheckIcon size={14} />
            </button>
          )}
        </form>
      )}
      {gloss.state === 'done' && (
        <div className="sel-gloss" aria-live="polite">
          <b>{gloss.translation}</b>
          {gloss.note && <span>{gloss.note}</span>}
        </div>
      )}
      {gloss.state === 'error' && <div className="sel-gloss error" role="alert">{gloss.text}</div>}
      <form
        className="sel-ask-form"
        onSubmit={e => {
          e.preventDefault()
          go(text)
        }}
      >
        <input
          value={text}
          onChange={e => setText(e.target.value)}
          placeholder={busy ? t('Waiting for the previous answer') : t('Ask about this passage')}
          aria-label={t('Question about the selection')}
          spellCheck={false}
          disabled={busy}
        />
        {short && (
          <button type="button" className={`sel-tool${gloss.state === 'loading' ? ' busy' : ''}`} onClick={translate} disabled={gloss.state === 'loading'} title={t('Translate the selection')} aria-label={t('Translate the selection')}>
            <TranslateIcon size={15} />
          </button>
        )}
        <button
          type="button"
          className="sel-tool"
          disabled={busy}
          onClick={() => go(t('Explain the intuition, math, and role of this passage in the paper.'))}
          title={t('Explain this passage with AI')}
          aria-label={t('Explain this passage with AI')}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5.9 11.200c0-1.1-.5-1.7-1.1-2.400a4.3 4.3 0 1 1 6.4 0c-.6.7-1.1 1.3-1.1 2.400Z" />
            <path d="M6.3 13.800h3.4" />
          </svg>
        </button>
        <button type="submit" className="sel-ask-send" disabled={busy || !text.trim()} aria-label={t('Send')} title={t('Send (Enter)')}><EnterIcon /></button>
      </form>
    </div>
  )
}
