import { useEffect, useRef, useState } from 'react'
import type { AiMode, Hit, Lang, PromptId, SavedRoadmapSummary } from './api'
import { NewChatIcon } from './Icons'
import { t, tx, useT } from './i18n'
import { PromptFeedbackButton, SendIcon } from './PromptHarness'
import { WorkingLabel, type Working } from './Working'

export type Pick = { hit: Hit; why: string }

export type ChatMsg =
  | { role: 'user'; text: string }
  /** `lang` is the language the reply was asked in; `roadmapRef` lets the user reopen a built roadmap directly. */
  | { role: 'assistant'; text: string; picks: Pick[]; lang: Lang; roadmapRef?: { docId: string; title: string } }
  | { role: 'error'; text: string }

export type ChatState = { messages: ChatMsg[]; loading: boolean }

type Props = {
  state: ChatState
  lang: Lang
  mode: AiMode
  onMode: (mode: AiMode) => void
  saved: Set<string>
  working: Working
  savedRoadmaps?: SavedRoadmapSummary[]
  zoteroConnected?: boolean
  addingZotero?: Set<string>
  addedZotero?: Set<string>
  onAsk: (text: string) => void
  onTranslate: (hit: Hit) => void
  onAddZotero?: (hit: Hit) => void
  onWeb: (hit: Hit) => void
  onOpenRoadmap?: (docId: string, title: string) => void
  onClearChat?: () => void
  onOpenPromptSettings?: (id: PromptId) => void
}

const examples = (mode: AiMode) =>
  mode === 'roadmap'
    ? [t('I want to research how LLMs store knowledge'), t('A reading roadmap for this paper'), t('Where to start with diffusion models')]
    : [t('Surveys on storing knowledge in LLM parameters'), t('The original RAG paper and recent improvements'), t('Faster attention for long contexts')]

function authors(list: string[]): string {
  if (list.length <= 2) return list.join(', ')
  return t('{name} et al.', { name: list[0]! })
}

export function AiChat({
  state,
  lang,
  mode,
  onMode,
  saved,
  working,
  savedRoadmaps = [],
  zoteroConnected,
  addingZotero,
  addedZotero,
  onAsk,
  onTranslate,
  onAddZotero,
  onWeb,
  onOpenRoadmap,
  onClearChat,
  onOpenPromptSettings,
}: Props) {
  useT()
  const [text, setText] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const { messages, loading } = state

  // Braces: newer engines return a Promise from scrollIntoView, which React would take for a cleanup.
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [messages.length, loading])
  useEffect(() => box.current?.focus(), [])
  useEffect(() => {
    const focusAi = () => box.current?.focus()
    window.addEventListener('readdikulus-focus-ai', focusAi)
    return () => window.removeEventListener('readdikulus-focus-ai', focusAi)
  }, [])

  const send = (q: string) => {
    const t = q.trim()
    if (!t || loading) return
    onAsk(t)
    setText('')
  }

  return (
    <section className="workspace-view ai-view">
      {mode === 'roadmap' && savedRoadmaps.length > 0 && onOpenRoadmap && (
        <div className="ai-saved-roadmaps">
          <div className="ai-saved-roadmaps-head">{t('Saved roadmaps')}</div>
          <div className="ai-saved-roadmaps-row">
            {savedRoadmaps.slice(0, 12).map(rm => (
              <button
                key={rm.docId}
                type="button"
                className="ai-saved-rm-chip"
                onClick={() => onOpenRoadmap(rm.docId, rm.seedTitle)}
                title={rm.title}
              >
                <span className="ai-saved-rm-title">{rm.title || rm.seedTitle}</span>
                <small>{rm.itemCount}</small>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="ai-scroll">
        <div className="ai-log">
          {messages.length === 0 && (
            <div className="ai-empty">
              {mode === 'roadmap' ? (
                <>
                  <h2>{t('What do you want to research?')}</h2>
                  <p>{t('Name a topic or a paper and get papers to read in order. "This paper" means the one you have open.')}</p>
                </>
              ) : (
                <>
                  <h2>{t('What are you looking for?')}</h2>
                  <p>{tx('Describe a topic or question and AI picks papers from arXiv. Click {translate} on a pick to read it side by side.', { translate: <b>{t('Translate')}</b> })}</p>
                </>
              )}
              <div className="ai-examples">
                {examples(mode).map(e => (
                  <button key={e} type="button" onClick={() => send(e)}>{e}</button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m, i) =>
            m.role === 'user' ? (
              <div key={i} className="msg user"><div className="bubble">{m.text}</div></div>
            ) : m.role === 'error' ? (
              <div key={i} className="msg bot"><div className="bubble error-bubble">{m.text}</div></div>
            ) : (
              <div key={i} className="msg bot">
                <div className="bubble">
                  <p className="reply" lang={m.lang}>{m.text}</p>
                  {m.roadmapRef && onOpenRoadmap && (
                    <div className="ai-rm-card">
                      <span className="ai-rm-card-title">{m.roadmapRef.title}</span>
                      <button
                        type="button"
                        className="ui-btn primary"
                        onClick={() => onOpenRoadmap(m.roadmapRef!.docId, m.roadmapRef!.title)}
                      >
                        {t('Open roadmap')} →
                      </button>
                    </div>
                  )}
                  {m.picks.map(({ hit, why }) => {
                    const isSaved = saved.has(hit.id)
                    const isInZotero = isSaved || !!addedZotero?.has(hit.id)
                    const isAddingZotero = !!addingZotero?.has(hit.id)
                    return (
                      <div key={hit.id} className="pick">
                        <div className="pick-title">{hit.title}</div>
                        <div className="pick-meta">
                          <span className="pick-id">arXiv:{hit.id}</span>
                          <span>{authors(hit.authors)}</span>
                          <span>{hit.published.slice(0, 4)}</span>
                        </div>
                        {why && <p className="pick-why" lang={m.lang}>{why}</p>}
                        <div className="pick-actions">
                          <button
                            type="button"
                            className="ui-btn primary"
                            onClick={() => onTranslate(hit)}
                            title={working[hit.id] ? t('Translating in a new tab. Click to go to it') : undefined}
                          >
                            {working[hit.id] ? <WorkingLabel job={working[hit.id]!} /> : isSaved ? t('Open from library') : t('Translate')}
                          </button>
                          {zoteroConnected && onAddZotero && (
                            <button
                              type="button"
                              className={`ui-btn${isInZotero ? ' is-saved' : ''}`}
                              onClick={() => !isInZotero && !isAddingZotero && onAddZotero(hit)}
                              disabled={isAddingZotero || isInZotero}
                            >
                              {isAddingZotero ? t('Adding…') : isInZotero ? t('In Zotero ✓') : t('+ Add to Zotero')}
                            </button>
                          )}
                          <button type="button" className="ui-btn" onClick={() => onWeb(hit)} title={`https://arxiv.org/abs/${hit.id}`}>
                            arxiv.org ↗
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          )}
          {loading && (
            <div className="msg bot"><div className="bubble typing">{t('Searching arXiv')}<span className="dots" /></div></div>
          )}
          <div ref={end} />
        </div>
      </div>

      {/* Unified Floating Liquid Glass Dock: Mode + Prompt Feedback + Inline Chat Composer */}
      <div className="ws-dock-wrap ai-dock-wrap">
        <form
          className="reader-dock ai-dock"
          onSubmit={e => {
            e.preventDefault()
            send(text)
          }}
        >
          <div className="view-switch ai-dock-modes" role="tablist" aria-label={t('AI search')}>
            {(['search', 'roadmap'] as const).map(m => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                className={mode === m ? 'on' : ''}
                onClick={() => {
                  if (mode !== m) onMode(m)
                  box.current?.focus()
                }}
              >
                {m === 'search' ? t('Find papers') : t('Roadmap')}
              </button>
            ))}
          </div>
          <PromptFeedbackButton
            promptId={mode === 'roadmap' ? 'roadmap' : 'survey_pick'}
            promptOptions={mode === 'roadmap' ? undefined : ['survey_pick', 'survey_plan']}
            lang={lang}
            placement="up"
            compact
            onOpenSettings={onOpenPromptSettings}
          />
          {messages.length > 0 && onClearChat && (
            <button
              type="button"
              className="dock-btn dock-icon-btn"
              onClick={onClearChat}
              disabled={loading}
              title={t('New chat')}
              aria-label={t('New chat')}
            >
              <NewChatIcon size={14} />
            </button>
          )}
          <span className="dock-sep" aria-hidden="true" />
          <div className="ai-dock-composer">
            <textarea
              ref={box}
              value={text}
              rows={1}
              onChange={e => setText(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  send(text)
                }
              }}
              placeholder={mode === 'roadmap' ? t('e.g. I want to research how LLMs store knowledge') : t('e.g. papers on compressing the transformer KV cache')}
              aria-label={mode === 'roadmap' ? t('What to research') : t('Papers to find')}
              spellCheck={false}
            />
            <button
              type="submit"
              className="dock-ask-send"
              disabled={loading || !text.trim()}
              aria-label={t('Send')}
              title={t('Send')}
            >
              {loading ? <span className="prompt-spin-dot" aria-hidden="true" /> : <SendIcon />}
            </button>
          </div>
        </form>
      </div>
    </section>
  )
}
