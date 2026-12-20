import { useEffect, useRef, useState } from 'react'
import { api, errorText, type Lang, type Language, type LlmConfig, type LlmStatus, type Provider } from './api'
import { t, useT } from './i18n'
import { BrandMark } from './logos/BrandMark'
import { applyTheme, initialTheme, type Theme } from './theme'

export const ONBOARDED_KEY = 'readdikulus.onboarded.v1'

/** 3-step first-run onboarding wizard: AI CLI auto-detection -> Zotero connection -> Preferences. */
export function OnboardingDialog({
  langs,
  lang,
  tocDepth,
  onChangeLang,
  onChangeTocDepth,
  onOpenModelSettings,
  onModelChanged,
  onZoteroChanged,
  onDone,
}: {
  langs: Language[]
  lang: Lang
  tocDepth: number
  onChangeLang: (next: Lang) => void
  onChangeTocDepth: (depth: number) => void
  onOpenModelSettings: () => void
  onModelChanged: () => void
  onZoteroChanged: () => void
  onDone: () => void
}) {
  useT()
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [llmCfg, setLlmCfg] = useState<LlmConfig | null>(null)
  const [llmStatus, setLlmStatus] = useState<LlmStatus | null>(null)
  const [savingAi, setSavingAi] = useState(false)
  const [zUserId, setZUserId] = useState('')
  const [zKey, setZKey] = useState('')
  const [zTesting, setZTesting] = useState(false)
  const [zMsg, setZMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [theme, setTheme] = useState<Theme>(initialTheme)
  const [err, setErr] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const doneRef = useRef(onDone)
  doneRef.current = onDone

  const cliOptions: { id: Provider; name: string; desc: string }[] = [
    { id: 'antigravity', name: 'Antigravity CLI', desc: t('Gemini & Claude models via agy CLI') },
    { id: 'claude-code', name: 'Claude CLI', desc: t('Claude Code logged in on this Mac') },
    { id: 'codex', name: 'Codex CLI', desc: t('OpenAI Codex CLI logged in on this Mac') },
  ]

  const finish = () => {
    localStorage.setItem(ONBOARDED_KEY, '1')
    doneRef.current()
  }

  useEffect(() => {
    void Promise.all([api.llmSettings().catch(() => null), api.llmStatus().catch(() => null)]).then(([c, s]) => {
      if (c) setLlmCfg(c)
      if (s) setLlmStatus(s)
    })
    void api
      .zoteroConfig()
      .then(zc => {
        if (zc.settings.userId) setZUserId(zc.settings.userId)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        localStorage.setItem(ONBOARDED_KEY, '1')
        doneRef.current()
      }
    }
    window.addEventListener('keydown', onKey, true)
    box.current?.focus()
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const pickCli = async (provider: Provider) => {
    if (!llmCfg || savingAi) return
    setSavingAi(true)
    setErr(null)
    try {
      const next = await api.llmSetSettings({ ...llmCfg.settings, provider })
      setLlmCfg(next)
      const st = await api.llmStatus().catch(() => null)
      if (st) setLlmStatus(st)
      onModelChanged()
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setSavingAi(false)
    }
  }

  const connectZotero = async () => {
    if (!zUserId.trim() || !zKey.trim() || zTesting) return
    setZTesting(true)
    setZMsg(null)
    setErr(null)
    try {
      const cur = await api.zoteroConfig()
      await api.zoteroSetSettings({ ...cur.settings, userId: zUserId.trim() })
      await api.zoteroSetKey(zKey.trim())
      const info = await api.zoteroTest()
      setZMsg({ ok: true, text: t('Connected as {user}', { user: info.username || info.userId }) })
      onZoteroChanged()
    } catch (e) {
      setZMsg({ ok: false, text: errorText(e) })
    } finally {
      setZTesting(false)
    }
  }

  return (
    <div className="modal-back" onMouseDown={e => e.target === e.currentTarget && finish()}>
      <div className="modal onboarding-dialog" role="dialog" aria-modal="true" aria-labelledby="ob-title" ref={box} tabIndex={-1}>
        <div className="ob-head">
          <div className="ob-brand">
            <BrandMark size={24} />
            <h2 id="ob-title">{t('Welcome to Readdikulus')}</h2>
          </div>
          <div className="ob-steps" aria-label={t('Setup steps')}>
            {[1, 2, 3].map(n => (
              <span key={n} className={`ob-dot${step === n ? ' on' : step > n ? ' done' : ''}`} />
            ))}
          </div>
        </div>

        {step === 1 && (
          <div className="ob-body">
            <h3>{t('1. Choose your AI agent')}</h3>
            <p className="modal-sub">
              {t('Readdikulus uses local AI CLIs or API providers to translate papers, extract glossaries, and run comparisons.')}
            </p>
            <div className="ob-cli-list">
              {cliOptions.map(opt => {
                const selected = llmCfg?.settings.provider === opt.id
                const isReady = selected && !llmStatus?.problem
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`ob-cli-card${selected ? ' on' : ''}`}
                    disabled={savingAi}
                    onClick={() => void pickCli(opt.id)}
                  >
                    <div className="ob-cli-top">
                      <b>{opt.name}</b>
                      {selected && (
                        <span className={`ob-badge${isReady ? ' ok' : ' warn'}`}>
                          {isReady ? t('Ready') : t('Selected')}
                        </span>
                      )}
                    </div>
                    <span>{opt.desc}</span>
                  </button>
                )
              })}
            </div>
            <div className="ob-alt-row">
              <button
                type="button"
                className="link"
                onClick={() => {
                  finish()
                  onOpenModelSettings()
                }}
              >
                {t('Use an API key (Gemini, Anthropic, OpenAI, OpenRouter…) instead →')}
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="ob-body">
            <h3>{t('2. Connect Zotero (optional)')}</h3>
            <p className="modal-sub">
              {t('Sync your Zotero collections, PDFs, highlights, and Markdown child notes. API keys are stored securely in macOS Keychain.')}
            </p>
            <div className="field">
              <label htmlFor="ob-z-uid">{t('Zotero User ID')}</label>
              <input
                id="ob-z-uid"
                value={zUserId}
                onChange={e => setZUserId(e.target.value)}
                placeholder="1234567"
                spellCheck={false}
              />
            </div>
            <div className="field">
              <div className="za-col-head">
                <label htmlFor="ob-z-key">{t('Zotero API Key')}</label>
                <button type="button" className="link" onClick={() => void api.zoteroOpenKeyPage()}>
                  {t('Get API key ↗')}
                </button>
              </div>
              <input
                id="ob-z-key"
                type="password"
                value={zKey}
                onChange={e => setZKey(e.target.value)}
                placeholder={t('Paste your Zotero API key')}
                spellCheck={false}
              />
            </div>
            <div className="ob-z-actions">
              <button
                type="button"
                className="primary"
                disabled={zTesting || !zUserId.trim() || !zKey.trim()}
                onClick={() => void connectZotero()}
              >
                {zTesting ? t('Testing…') : t('Connect & test')}
              </button>
              {zMsg && <span className={`test-result ${zMsg.ok ? 'ok' : 'error'}`}>{zMsg.text}</span>}
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="ob-body">
            <h3>{t('3. Reading preferences')}</h3>
            <p className="modal-sub">{t('You can adjust these anytime in Settings (⌘,).')}</p>
            <div className="settings-card">
              <div className="settings-row">
                <div className="settings-row-info">
                  <b>{t('Translation & app language')}</b>
                </div>
                <select
                  className="settings-select"
                  value={lang}
                  onChange={e => onChangeLang(e.target.value)}
                >
                  {langs.map(l => (
                    <option key={l.code} value={l.code}>
                      {l.native} ({l.name})
                    </option>
                  ))}
                </select>
              </div>
              <div className="settings-row">
                <div className="settings-row-info">
                  <b>{t('Appearance')}</b>
                </div>
                <div className="seg-control">
                  <button
                    type="button"
                    className={theme === 'light' ? 'on' : ''}
                    onClick={() => {
                      applyTheme('light', true)
                      setTheme('light')
                    }}
                  >
                    {t('Light')}
                  </button>
                  <button
                    type="button"
                    className={theme === 'dark' ? 'on' : ''}
                    onClick={() => {
                      applyTheme('dark', true)
                      setTheme('dark')
                    }}
                  >
                    {t('Dark')}
                  </button>
                </div>
              </div>
              <div className="settings-row">
                <div className="settings-row-info">
                  <b>{t('Edge TOC depth')}</b>
                </div>
                <div className="seg-control">
                  {([
                    [1, t('Section')],
                    [2, t('Subsection')],
                    [3, t('Subsubsection')],
                  ] as const).map(([d, label]) => (
                    <button
                      key={d}
                      type="button"
                      className={tocDepth === d ? 'on' : ''}
                      onClick={() => onChangeTocDepth(d)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {err && <div className="modal-error" role="alert">{err}</div>}

        <div className="ob-foot">
          <button type="button" className="link" onClick={finish}>
            {t('Skip setup')}
          </button>
          <div className="ob-foot-right">
            {step > 1 && (
              <button type="button" onClick={() => setStep(s => (s === 3 ? 2 : 1))}>
                {t('Back')}
              </button>
            )}
            {step < 3 ? (
              <button type="button" className="primary" onClick={() => setStep(s => (s === 1 ? 2 : 3))}>
                {step === 2 && !zMsg?.ok ? t('Continue without Zotero') : t('Next')}
              </button>
            ) : (
              <button type="button" className="primary" onClick={finish}>
                {t('Start reading')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
