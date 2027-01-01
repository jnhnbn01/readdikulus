import { peeks, usePeekKey } from './peek'
import { FoundPage } from './FirstPage'
import { useEffect, useRef, useState } from 'react'
import type { Hit, Lang, PromptId } from './api'
import { ExternalIcon, NewChatIcon } from './Icons'
import { t, tx, useT } from './i18n'
import { PromptFeedbackButton, SendIcon } from './PromptHarness'
import { WorkingLabel, type Working } from './Working'

export type Pick = { hit: Hit; why: string }

export type ChatMsg =
  | { role: 'user'; text: string }
  /** `lang` is the language the reply was asked in. */
  | { role: 'assistant'; text: string; picks: Pick[]; lang: Lang }
  | { role: 'error'; text: string }

export type ChatState = { messages: ChatMsg[]; loading: boolean }

type Props = {
  state: ChatState
  lang: Lang
  inZotero: Set<string>
  working: Working
  zoteroConnected?: boolean
  addingZotero?: Set<string>
  onAsk: (text: string) => void
  onTranslate: (hit: Hit) => void
  onAddZotero?: (hit: Hit) => void
  onWeb: (hit: Hit) => void
  onClearChat?: () => void
  onOpenPromptSettings?: (id: PromptId) => void
}

const examples = () => [t('Surveys on storing knowledge in LLM parameters'), t('The original RAG paper and recent improvements'), t('Faster attention for long contexts')]

function authors(list: string[]): string {
  if (list.length <= 2) return list.join(', ')
  return t('{name} et al.', { name: list[0]! })
}

export function AiChat({
  state,
  lang,
  inZotero,
  working,
  zoteroConnected,
  addingZotero,
  onAsk,
  onTranslate,
  onAddZotero,
  onWeb,
  onClearChat,
  onOpenPromptSettings,
}: Props) {
  useT()
  const [text, setText] = useState('')
  const peekKey = usePeekKey()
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
      <div className="ai-scroll">
        <div className="ai-log">
          {messages.length === 0 && (
            <div className="ai-empty">
              <h2><span>{t('What are you looking for?')}</span></h2>
              <p>{t('Write a topic or a question. The AI picks papers from arXiv.')}</p>
              <div className="ai-examples">
                {examples().map(e => (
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
                  {m.picks.map(({ hit, why }) => {
                    const isInZotero = inZotero.has(hit.id)
                    const isAddingZotero = !!addingZotero?.has(hit.id)
                    return (
                      <div key={hit.id} className={`pick${peekKey === hit.id ? ' peeked' : ''}`} {...peeks({ key: hit.id, title: hit.title, authors: hit.authors, where: [hit.published.slice(0, 4)], summary: hit.summary, arxivId: hit.id, open: () => onTranslate(hit), add: zoteroConnected && onAddZotero && !isInZotero && !isAddingZotero ? () => onAddZotero(hit) : undefined, web: () => onWeb(hit) })}>
                        <button type="button" className="page-open" tabIndex={-1} aria-hidden="true"><FoundPage arxivId={hit.id} /></button>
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
                            title={working.has(hit.id) ? t('Opening in a new tab. Click to go to it') : undefined}
                          >
                            {working.has(hit.id) ? <WorkingLabel /> : isInZotero ? t('Open from library') : t('Open')}
                          </button>
                          {zoteroConnected && onAddZotero && (
                            <button
                              type="button"
                              className={`ui-btn${isInZotero ? ' is-saved' : ''}`}
                              onClick={() => !isInZotero && !isAddingZotero && onAddZotero(hit)}
                              disabled={isAddingZotero || isInZotero}
                            >
                              {isAddingZotero ? t('Adding…') : isInZotero ? t('In Zotero') : t('Add to Zotero')}
                            </button>
                          )}
                          <button type="button" className="ui-btn" onClick={() => onWeb(hit)} title={`https://arxiv.org/abs/${hit.id}`}>
                            arXiv <ExternalIcon />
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

      {/* Floating dock: Prompt Feedback + Inline Chat Composer */}
      <div className="ws-dock-wrap ai-dock-wrap">
        <form
          className={`reader-dock ai-dock ai-edge${loading ? ' busy' : ''}`}
          onSubmit={e => {
            e.preventDefault()
            send(text)
          }}
        >
          <PromptFeedbackButton
            promptId="survey_pick"
            promptOptions={['survey_pick', 'survey_plan']}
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
              placeholder={t('e.g. papers on compressing the transformer KV cache')}
              aria-label={t('Papers to find')}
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
