import { useEffect, useRef, useState } from 'react'
import { api, errorText, type Lang, type PromptDoc, type PromptId } from './api'
import { ENABLE_RESEARCH_WORKSPACES } from './features'
import { t, useT } from './i18n'

const DISABLED_PROMPT_IDS: ReadonlySet<PromptId> = ENABLE_RESEARCH_WORKSPACES
  ? new Set()
  : new Set<PromptId>(['matrix_extract', 'synthesis', 'experiment_plan'])

const ALL_PROMPT_IDS: PromptId[] = (
  [
    'translation',
    'translation_easy',
    'roadmap',
    'survey_plan',
    'survey_pick',
    'ask',
    'summary',
    'gloss',
    'compare',
    'matrix_extract',
    'synthesis',
    'artifact',
    'experiment_plan',
  ] as PromptId[]
).filter(id => !DISABLED_PROMPT_IDS.has(id))

export function PromptNavIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.2 2.2h6.8l2.8 2.8v8.8a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1Z" />
      <path d="M9.8 2.2v3h3M5 7.6h6M5 10.4h4.2" />
    </svg>
  )
}

export function FeedbackIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 3.5a1.5 1.5 0 0 1 1.5-1.5h8a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H6.6L3.4 13.6c-.4.3-.9 0-.9-.5V3.5Z" />
      <path d="M5.5 5.8h5M5.5 8.2h3.2" />
    </svg>
  )
}

export function SendIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 13V3.5M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function UndoIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5.5 4.5 2.5 7.5l3 3" />
      <path d="M3 7.5h6.5a3.5 3.5 0 1 1 0 7H7.5" />
    </svg>
  )
}

function ResetIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 8a5 5 0 1 0 1.4-3.5L3 6" />
      <path d="M3 2.8V6h3.2" />
    </svg>
  )
}

function OpenSettingsIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6.5 3.5H3.8A1.3 1.3 0 0 0 2.5 4.8v7.4a1.3 1.3 0 0 0 1.3 1.3h7.4a1.3 1.3 0 0 0 1.3-1.3V9.5" />
      <path d="M9.5 2.5h4v4M13.3 2.7 7.8 8.2" />
    </svg>
  )
}

export function promptLabel(id: PromptId): string {
  switch (id) {
    case 'translation':
      return t('Translation')
    case 'translation_easy':
      return t('Easy translation')
    case 'roadmap':
      return t('Roadmap')
    case 'survey_plan':
      return t('Survey query')
    case 'survey_pick':
      return t('Survey picks')
    case 'ask':
      return t('Paper Q&A')
    case 'summary':
      return t('Paper summary')
    case 'gloss':
      return t('Quick gloss')
    case 'compare':
      return t('Paper compare')
    case 'matrix_extract':
      return t('Matrix extract')
    case 'synthesis':
      return t('Synthesis note')
    case 'artifact':
      return t('Visual artifact')
    case 'experiment_plan':
      return t('Experiment plan')
  }
}

/** Shared Ask-AI-style composer bar: auto-sizing textarea + circular accent send button. */
function PromptChatComposer({
  value,
  busy,
  placeholder,
  inputRef,
  onChange,
  onSubmit,
}: {
  value: string
  busy: boolean
  placeholder: string
  inputRef?: React.RefObject<HTMLTextAreaElement | null>
  onChange: (next: string) => void
  onSubmit: () => void
}) {
  return (
    <form
      className="asst-input prompt-composer"
      onSubmit={e => {
        e.preventDefault()
        onSubmit()
      }}
    >
      <textarea
        ref={inputRef}
        rows={1}
        value={value}
        disabled={busy}
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            onSubmit()
          }
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        spellCheck={false}
      />
      <button
        type="submit"
        className={busy ? 'spinning' : undefined}
        disabled={busy || !value.trim()}
        aria-label={t('Send')}
        title={t('Send')}
      >
        {busy ? <span className="prompt-spin-dot" aria-hidden="true" /> : <SendIcon />}
      </button>
    </form>
  )
}

/** Settings pane: displays raw per-language prompt Markdown and lets the connected AI agent revise it via chat. */
export function PromptHarnessPane({
  lang,
  initialPrompt = 'translation',
}: {
  lang: Lang
  initialPrompt?: PromptId
}) {
  useT()
  const [docs, setDocs] = useState<PromptDoc[]>([])
  const [activeId, setActiveId] = useState<PromptId>(initialPrompt)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [summary, setSummary] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    setActiveId(DISABLED_PROMPT_IDS.has(initialPrompt) ? 'translation' : initialPrompt)
  }, [initialPrompt])

  useEffect(() => {
    let alive = true
    setSummary(null)
    setErr(null)
    api
      .promptsList(lang)
      .then(list => {
        if (alive) setDocs(list)
      })
      .catch(e => {
        if (alive) setErr(errorText(e))
      })
    return () => {
      alive = false
    }
  }, [lang])

  const active = docs.find(d => d.id === activeId) ?? null
  const anyCustom = docs.some(d => !DISABLED_PROMPT_IDS.has(d.id) && d.isCustom)

  const replaceDoc = (next: PromptDoc) => {
    setDocs(prev => prev.map(d => (d.id === next.id ? next : d)))
  }

  const handleRevise = async () => {
    const fb = input.trim()
    if (!fb || busy) return
    setBusy(true)
    setErr(null)
    setSummary(null)
    try {
      const res = await api.promptRevise(activeId, fb, lang)
      replaceDoc(res.doc)
      setSummary(res.summary)
      setInput('')
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const handleUndo = async () => {
    if (busy || !active?.canUndo) return
    setBusy(true)
    setErr(null)
    setSummary(null)
    try {
      const next = await api.promptUndo(activeId, lang)
      replaceDoc(next)
      setSummary(t('Reverted.'))
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const handleReset = async () => {
    if (busy || !active?.isCustom) return
    setBusy(true)
    setErr(null)
    setSummary(null)
    try {
      const next = await api.promptReset(activeId, lang)
      replaceDoc(next)
      setSummary(t('Reset to default.'))
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const handleResetAll = async () => {
    if (busy || !anyCustom) return
    setBusy(true)
    setErr(null)
    setSummary(null)
    try {
      const next = await api.promptsResetAll(lang)
      setDocs(next)
      setSummary(t('All prompts reset.'))
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-pane-body prompt-harness">
      <div className="prompt-pane-head">
        <h3 className="settings-pane-title">{t('Agent prompts')}</h3>
        <div className="settings-row-actions">
          <button
            type="button"
            disabled={busy || !anyCustom}
            onClick={() => void handleResetAll()}
          >
            <ResetIcon size={12} />
            <span>{t('Reset all')}</span>
          </button>
        </div>
      </div>

      <div className="seg-control prompt-seg" role="tablist" aria-label={t('Agent prompts')}>
        {ALL_PROMPT_IDS.map(id => {
          const item = docs.find(d => d.id === id)
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={activeId === id}
              className={activeId === id ? 'on' : ''}
              onClick={() => {
                setActiveId(id)
                setSummary(null)
                setErr(null)
              }}
            >
              <span>{promptLabel(id)}</span>
              {item?.isCustom && <span className="prompt-custom-dot" aria-hidden="true" />}
            </button>
          )
        })}
      </div>

      <div className="settings-card prompt-viewer-card">
        <div className="prompt-viewer-bar">
          <div className="prompt-viewer-meta">
            <code className="prompt-filename">{active?.filename ?? `${lang}/${activeId}.md`}</code>
            {active?.isCustom && <span className="prompt-custom-dot" title={t('Customized')} />}
          </div>
          <div className="prompt-viewer-actions">
            <button
              type="button"
              className="ann-card-icon-btn"
              disabled={busy || !active?.canUndo}
              onClick={() => void handleUndo()}
              title={t('Undo')}
              aria-label={t('Undo')}
            >
              <UndoIcon size={13} />
            </button>
            <button
              type="button"
              className="ann-card-icon-btn"
              disabled={busy || !active?.isCustom}
              onClick={() => void handleReset()}
              title={t('Reset to default')}
              aria-label={t('Reset to default')}
            >
              <ResetIcon size={13} />
            </button>
          </div>
        </div>

        <pre className="prompt-raw-view" aria-label={active?.filename ?? activeId}>
          {active ? active.content : t('Loading…')}
        </pre>

        <div className="prompt-viewer-foot">
          {summary && <div className="prompt-status ok">{summary}</div>}
          {err && <div className="prompt-status err">{err}</div>}
          <PromptChatComposer
            value={input}
            busy={busy}
            inputRef={inputRef}
            placeholder={t('Ask AI to update this prompt…')}
            onChange={setInput}
            onSubmit={() => void handleRevise()}
          />
        </div>
      </div>
    </div>
  )
}

/** Compact inline feedback trigger + Ask-AI-style popover used inside Roadmap and AI Survey headers. */
export function PromptFeedbackButton({
  promptId,
  promptOptions,
  lang,
  actionLabel,
  placement = 'down',
  compact = false,
  onAfterApply,
  onOpenSettings,
}: {
  promptId: PromptId
  promptOptions?: PromptId[]
  lang: Lang
  actionLabel?: string
  placement?: 'down' | 'up'
  compact?: boolean
  onAfterApply?: () => void
  onOpenSettings?: (id: PromptId) => void
}) {
  useT()
  const [open, setOpen] = useState(false)
  const [target, setTarget] = useState<PromptId>(promptId)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [summary, setSummary] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    setTarget(promptId)
  }, [promptId])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    requestAnimationFrame(() => inputRef.current?.focus())
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const submit = async () => {
    const fb = text.trim()
    if (!fb || busy) return
    setBusy(true)
    setErr(null)
    setSummary(null)
    try {
      const res = await api.promptRevise(target, fb, lang)
      setSummary(res.summary)
      setText('')
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const options = promptOptions && promptOptions.length > 1 ? promptOptions : null

  return (
    <div className="prompt-fb-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`prompt-fb-trigger${open ? ' active' : ''}${compact ? ' in-dock' : ''}`}
        onClick={() => {
          setOpen(o => !o)
          setErr(null)
        }}
        title={t('Prompt feedback')}
        aria-label={t('Prompt feedback')}
      >
        <FeedbackIcon size={14} />
        {!compact && <span>{t('Prompt')}</span>}
      </button>
      {open && (
        <div className={`prompt-fb-pop${placement === 'up' ? ' up' : ''}`} role="dialog" aria-label={t('Prompt feedback')}>
          <header className="asst-head prompt-fb-head">
            <span className="asst-title">{promptLabel(target)}</span>
            <code className="asst-chip">{`${lang}/${target}.md`}</code>
            {onOpenSettings && (
              <button
                type="button"
                className="ann-card-icon-btn"
                title={t('View markdown')}
                aria-label={t('View markdown')}
                onClick={() => {
                  setOpen(false)
                  onOpenSettings(target)
                }}
              >
                <OpenSettingsIcon size={12} />
              </button>
            )}
            <button type="button" className="asst-close" onClick={() => setOpen(false)} aria-label={t('Close')}>×</button>
          </header>
          {options && (
            <div className="prompt-fb-seg-wrap">
              <div className="seg-control" role="tablist">
                {options.map(id => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={target === id}
                    className={target === id ? 'on' : ''}
                    onClick={() => {
                      setTarget(id)
                      setSummary(null)
                      setErr(null)
                    }}
                  >
                    {promptLabel(id)}
                  </button>
                ))}
              </div>
            </div>
          )}
          {summary && (
            <div className="prompt-status ok prompt-fb-status">
              <span>{summary}</span>
              {actionLabel && onAfterApply && (
                <button
                  type="button"
                  className="prompt-fb-rerun"
                  onClick={() => {
                    setOpen(false)
                    onAfterApply()
                  }}
                >
                  {actionLabel}
                </button>
              )}
            </div>
          )}
          {err && <div className="prompt-status err prompt-fb-status">{err}</div>}
          <PromptChatComposer
            value={text}
            busy={busy}
            inputRef={inputRef}
            placeholder={t('Ask AI to update this prompt…')}
            onChange={setText}
            onSubmit={() => void submit()}
          />
        </div>
      )}
    </div>
  )
}

/** Lightweight Ask-AI-style modal for sending translation feedback directly from the Reader dock. */
export function PromptFeedbackModal({
  initialId,
  lang,
  onRetranslate,
  onOpenSettings,
  onClose,
}: {
  initialId: 'translation' | 'translation_easy' | 'gloss'
  lang: Lang
  onRetranslate: (id: 'translation' | 'translation_easy') => void
  onOpenSettings: (id: PromptId) => void
  onClose: () => void
}) {
  useT()
  const [target, setTarget] = useState<'translation' | 'translation_easy' | 'gloss'>(initialId)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [summary, setSummary] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    requestAnimationFrame(() => inputRef.current?.focus())
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [busy, onClose])

  const submit = async () => {
    const fb = text.trim()
    if (!fb || busy) return
    setBusy(true)
    setErr(null)
    setSummary(null)
    try {
      const res = await api.promptRevise(target, fb, lang)
      setSummary(res.summary)
      setText('')
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-back" onMouseDown={e => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal prompt-fb-modal" role="dialog" aria-modal="true" aria-label={t('Prompt feedback')}>
        <header className="asst-head prompt-fb-head">
          <span className="asst-title">{t('Prompt feedback')}</span>
          <code className="asst-chip">{`${lang}/${target}.md`}</code>
          <button
            type="button"
            className="ann-card-icon-btn"
            title={t('View markdown')}
            aria-label={t('View markdown')}
            onClick={() => {
              onClose()
              onOpenSettings(target)
            }}
          >
            <OpenSettingsIcon size={12} />
          </button>
          <button type="button" className="asst-close" onClick={onClose} disabled={busy} aria-label={t('Close')}>×</button>
        </header>
        <div className="prompt-fb-seg-wrap">
          <div className="seg-control" role="tablist">
            {(['translation', 'translation_easy', 'gloss'] as const).map(id => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={target === id}
                className={target === id ? 'on' : ''}
                onClick={() => {
                  setTarget(id)
                  setSummary(null)
                  setErr(null)
                }}
              >
                {promptLabel(id)}
              </button>
            ))}
          </div>
        </div>
        {summary && (
          <div className="prompt-status ok prompt-fb-status">
            <span>{summary}</span>
            {target !== 'gloss' && (
              <button
                type="button"
                className="prompt-fb-rerun"
                onClick={() => {
                  onClose()
                  onRetranslate(target)
                }}
              >
                {t('Retranslate now')}
              </button>
            )}
          </div>
        )}
        {err && <div className="prompt-status err prompt-fb-status">{err}</div>}
        <PromptChatComposer
          value={text}
          busy={busy}
          inputRef={inputRef}
          placeholder={t('Ask AI to update this prompt…')}
          onChange={setText}
          onSubmit={() => void submit()}
        />
      </div>
    </div>
  )
}
