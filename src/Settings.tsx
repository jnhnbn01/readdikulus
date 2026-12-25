import { checkForUpdate, installUpdate, useUpdate } from './update'
import { Glyph } from './Glyph'
import { defaultView, setDefaultView } from './defaultView'
import { keepsAnswers, setKeepsAnswers } from './keepAnswers'
import { useEffect, useRef, useState } from 'react'
import { getVersion } from '@tauri-apps/api/app'
import { APPEARANCE, hasGlass, setAppearance, useAppearance, inPt, stepPt, ZOOM_MAX, ZOOM_MIN, type TextArea } from './appearance'
import { api, errorText, type KeychainStatus, type Lang, type Language, type PromptId } from './api'
import { copyToClipboard } from './citations'
import { t, useT } from './i18n'
import { CloseIcon } from './Icons'
import { BrandMark, BrandWord } from './logos/BrandMark'
import { ModelDialog } from './Model'
import { shortcut } from './platform'
import { PromptHarnessPane, PromptNavIcon } from './PromptHarness'
import { StorageDialog, StorageIcon } from './Storage'
import { applyReaderLight, applyTheme, initialReaderLight, initialTheme, subscribeTheme, type Theme } from './theme'
import { ZoteroDialog, ZoteroIcon } from './Zotero'
import openpaperLogo from './logos/openpaper.png'

export type SettingsTab = 'general' | 'model' | 'prompts' | 'zotero' | 'storage' | 'about'

function AboutNavIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.2v3.6M8 5h.01" />
    </svg>
  )
}

function ExternalLinkIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6.5 3.5H3.8A1.3 1.3 0 0 0 2.5 4.8v7.4a1.3 1.3 0 0 0 1.3 1.3h7.4a1.3 1.3 0 0 0 1.3-1.3V9.5" />
      <path d="M9.5 2.5h4v4M13.3 2.7 7.8 8.2" />
    </svg>
  )
}

function MailIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="3.5" width="12" height="9" rx="1.6" />
      <path d="m2.6 4.4 5.4 4 5.4-4" />
    </svg>
  )
}

function GlobeIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" />
      <path d="M2.4 8h11.2M8 2.2c1.6 1.6 2.4 3.6 2.4 5.8S9.6 12.2 8 13.8C6.4 12.2 5.6 10.2 5.6 8S6.4 3.8 8 2.2Z" />
    </svg>
  )
}

function UserIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="5.5" r="2.6" />
      <path d="M3 13.4c.7-2.4 2.6-3.7 5-3.7s4.3 1.3 5 3.7" />
    </svg>
  )
}

function GeneralIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
      <circle cx="5.5" cy="4.5" r="1.4" fill="var(--bg)" />
      <circle cx="10.5" cy="8" r="1.4" fill="var(--bg)" />
      <circle cx="6.5" cy="11.5" r="1.4" fill="var(--bg)" />
    </svg>
  )
}

function ModelNavIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="10" height="10" rx="2.2" />
      <path d="M6 1.5V3M10 1.5V3M6 13v1.5M10 13v1.5M1.5 6H3M1.5 10H3M13 6h1.5M13 10h1.5" />
    </svg>
  )
}

function SunIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" aria-hidden="true">
      <circle cx="8" cy="8" r="2.8" />
      <path d="M8 1.6v1.3M8 13.1v1.3M1.6 8h1.3M13.1 8h1.3M3.5 3.5l.9.9M11.6 11.6l.9.9M12.5 3.5l-.9.9M4.4 11.6l-.9.9" />
    </svg>
  )
}

function MoonIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12.8 9.8A5.2 5.2 0 1 1 6.2 3.2a4.2 4.2 0 0 0 6.6 6.6Z" />
    </svg>
  )
}

function ExportIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 10.5V3M5 5.8 8 2.8l3 3M2.8 12.8h10.4" />
    </svg>
  )
}

function ImportIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2.8v7.5M5 7.5 8 10.5l3-3M2.8 12.8h10.4" />
    </svg>
  )
}

function DiagIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 8.5h2.4l1.5-4 2.6 7 1.6-3H14" />
    </svg>
  )
}

function KeyboardIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="1.8" y="3.5" width="12.4" height="9" rx="2" />
      <path d="M4.5 6.5h1M7.5 6.5h1M10.5 6.5h1M5 9.8h6" />
    </svg>
  )
}

function WandIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m2.5 13.5 7.2-7.2M9.5 3.5l.6-1.3.6 1.3 1.3.6-1.3.6-.6 1.3-.6-1.3-1.3-.6 1.3-.6ZM12.3 9l.4-.9.4.9.9.4-.9.4-.4.9-.4-.9-.9-.4.9-.4Z" />
    </svg>
  )
}

/** A text size: smaller, how large it is now (a click puts it back to 100%), larger. */
function SizeStepper({ label, area, value, min, max, onChange }: { label: string; area: TextArea; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <div className="size-stepper" role="group" aria-label={label}>
      <button type="button" disabled={value <= min + 0.001} onClick={() => onChange(stepPt(area, value, -1))} title={t('Smaller')} aria-label={t('Smaller')}>
        <span className="size-a small">A</span>
      </button>
      <button type="button" className="size-now" onClick={() => onChange(1)} title={t('Back to {n} pt', { n: inPt(area, 1) })}>
        {inPt(area, value)} pt
      </button>
      <button type="button" disabled={value >= max - 0.001} onClick={() => onChange(stepPt(area, value, 1))} title={t('Larger')} aria-label={t('Larger')}>
        <span className="size-a">A</span>
      </button>
    </div>
  )
}

function GeneralSettingsPane({
  langs,
  lang,
  tocDepth,
  textSize,
  onChangeTextSize,
  onChangeLang,
  onChangeTocDepth,
  onExportClientPrefs,
  onImportClientPrefs,
  onOpenOnboarding,
  onOpenShortcuts,
  onSecretsImported,
}: {
  langs: Language[]
  lang: Lang
  tocDepth: number
  /** Size of the paper's text in the HTML view, as a factor. */
  textSize: number
  onChangeTextSize: (size: number) => void
  onChangeLang: (next: Lang) => void
  onChangeTocDepth: (depth: number) => void
  onExportClientPrefs: () => Record<string, unknown>
  onImportClientPrefs: (prefs: Record<string, unknown>) => void
  onOpenOnboarding: () => void
  onOpenShortcuts: () => void
  onSecretsImported: () => void
}) {
  useT()
  const look = useAppearance()
  const [theme, setTheme] = useState<Theme>(initialTheme)
  const [readerLight, setReaderLight] = useState<boolean>(initialReaderLight)
  const [openAs, setOpenAs] = useState(defaultView)
  const [keepAnswers, setKeepAnswers] = useState(keepsAnswers)
  const [kc, setKc] = useState<KeychainStatus | null>(null)
  const [kcImporting, setKcImporting] = useState(false)
  const [backupMsg, setBackupMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [diagOpen, setDiagOpen] = useState(false)
  const [diagText, setDiagText] = useState<string>('')
  const [diagBusy, setDiagBusy] = useState(false)
  const [diagCopied, setDiagCopied] = useState(false)
  const importInputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const sync = () => {
      setTheme(initialTheme())
      setReaderLight(initialReaderLight())
    }
    return subscribeTheme(sync)
  }, [])
  useEffect(() => {
    let dead = false
    void api
      .keychainStatus()
      .then(s => {
        if (!dead) setKc(s)
      })
      .catch(() => {})
    return () => {
      dead = true
    }
  }, [])

  const pickTheme = (next: Theme) => {
    applyTheme(next, true)
    setTheme(next)
  }

  const toggleReaderLight = () => {
    const next = !readerLight
    applyReaderLight(next, true)
    setReaderLight(next)
  }

  const exportBackup = async () => {
    setBackupMsg(null)
    try {
      const json = await api.settingsBackupExport(onExportClientPrefs())
      const date = new Date().toISOString().slice(0, 10)
      const saved = await api.saveTextFile(`readdikulus-settings-${date}.json`, json, 'json')
      if (saved) {
        setBackupMsg({ kind: 'ok', text: t('Settings exported (API keys excluded).') })
      }
    } catch (e) {
      setBackupMsg({ kind: 'err', text: errorText(e) })
    }
  }

  const importBackupFile = async (file: File) => {
    setBackupMsg(null)
    try {
      const raw = await file.text()
      const prefs = await api.settingsBackupImport(raw)
      if (prefs && typeof prefs === 'object') {
        onImportClientPrefs(prefs)
      }
      setBackupMsg({ kind: 'ok', text: t('Settings restored from backup.') })
    } catch (e) {
      setBackupMsg({ kind: 'err', text: errorText(e) })
    }
  }

  const toggleDiagnostics = async () => {
    if (diagOpen) {
      setDiagOpen(false)
      return
    }
    setDiagBusy(true)
    try {
      const report = await api.diagnosticsReport()
      setDiagText(report)
      setDiagOpen(true)
    } catch (e) {
      setDiagText(errorText(e))
      setDiagOpen(true)
    } finally {
      setDiagBusy(false)
    }
  }

  return (
    <div className="settings-pane-body">
      <h3 className="settings-pane-title">{t('General')}</h3>

      <div className="settings-group-label">{t('Reading & display')}</div>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-info">
            <b>{t('Appearance')}</b>
          </div>
          <div className="seg-control" role="radiogroup" aria-label={t('Appearance')}>
            <button
              type="button"
              role="radio"
              aria-checked={theme === 'light'}
              className={theme === 'light' ? 'on' : ''}
              onClick={() => pickTheme('light')}
            >
              <SunIcon size={14} />
              <span>{t('Light')}</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={theme === 'dark'}
              className={theme === 'dark' ? 'on' : ''}
              onClick={() => pickTheme('dark')}
            >
              <MoonIcon size={14} />
              <span>{t('Dark')}</span>
            </button>
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <b>{t('Keep paper reader in light mode')}</b>
            <span>{t('Keep the paper canvas bright white even when dark mode is enabled.')}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={readerLight}
            className={`ui-switch${readerLight ? ' on' : ''}`}
            onClick={toggleReaderLight}
            aria-label={t('Keep paper reader in light mode')}
          >
            <span className="ui-switch-thumb" />
          </button>
        </div>

        {hasGlass && (
          <div className="settings-row">
            <div className="settings-row-info">
              <b>{t('Window transparency')}</b>
              <span>{t('How much of the desktop shows through the bars, the left sidebar and the dock below the paper. The paper itself always stays solid.')}</span>
            </div>
            <div className="settings-slider">
              <input
                type="range"
                min={APPEARANCE.glass.min}
                max={APPEARANCE.glass.max}
                step={5}
                value={look.glass}
                onChange={e => setAppearance({ glass: Number(e.target.value) })}
                aria-label={t('Window transparency')}
              />
              <output>{look.glass}%</output>
            </div>
          </div>
        )}

        <div className="settings-row">
          <div className="settings-row-info">
            <b>{t('Open papers as')}</b>
            <span>{t('The PDF with its translation beside it, or the text and its translation in two columns.')}</span>
          </div>
          <div className="seg-control" role="radiogroup" aria-label={t('Open papers as')}>
            {(['pdf', 'reader'] as const).map(v => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={openAs === v}
                className={openAs === v ? 'on' : ''}
                onClick={() => {
                  setDefaultView(v)
                  setOpenAs(v)
                }}
              >
                {v === 'pdf' ? 'PDF' : t('Body')}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <b>{t('Keep answers about a passage as notes')}</b>
            <span>{t('When you ask AI about selected text, its answer is boiled down to a note on that passage by itself.')}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={keepAnswers}
            className={`ui-switch${keepAnswers ? ' on' : ''}`}
            onClick={() => {
              setKeepsAnswers(!keepAnswers)
              setKeepAnswers(!keepAnswers)
            }}
            aria-label={t('Keep answers about a passage as notes')}
          >
            <span className="ui-switch-thumb" />
          </button>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <b>{t('Translation & app language')}</b>
          </div>
          <select
            className="settings-select"
            value={lang}
            onChange={e => onChangeLang(e.target.value)}
            aria-label={t('Translation & app language')}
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
            <b>{t('Edge TOC depth')}</b>
          </div>
          <div className="seg-control" role="radiogroup" aria-label={t('Edge TOC depth')}>
            {([
              [1, t('Section')],
              [2, t('Subsection')],
              [3, t('Subsubsection')],
            ] as const).map(([d, label]) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={tocDepth === d}
                className={tocDepth === d ? 'on' : ''}
                onClick={() => onChangeTocDepth(d)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="settings-group-label">{t('Font size')}</div>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-info">
            <b>{t('HTML view')}</b>
            <span>{t('The paper’s text and its translation in two columns. {plus} and {minus} change it too.', { plus: shortcut('+'), minus: shortcut('−') })}</span>
          </div>
          <SizeStepper label={t('HTML view')} area="html" value={textSize} min={ZOOM_MIN} max={ZOOM_MAX} onChange={onChangeTextSize} />
        </div>
        <div className="settings-row">
          <div className="settings-row-info">
            <b>{t('Sidebars')}</b>
            <span>{t('The left sidebar, and the translation, AI, guide and code on the right.')}</span>
          </div>
          <SizeStepper label={t('Sidebars')} area="side" value={look.sideFont} min={APPEARANCE.sideFont.min} max={APPEARANCE.sideFont.max} onChange={sideFont => setAppearance({ sideFont })} />
        </div>
        <div className="settings-row">
          <div className="settings-row-info">
            <b>{t('App UI')}</b>
            <span>{t('Tabs, menus, dialogs and the other views.')}</span>
          </div>
          <SizeStepper label={t('App UI')} area="ui" value={look.uiFont} min={APPEARANCE.uiFont.min} max={APPEARANCE.uiFont.max} onChange={uiFont => setAppearance({ uiFont })} />
        </div>
      </div>

      <div className="settings-group-label">{t('Security & data')}</div>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-info">
            <b>{t('Credential storage')}</b>
          </div>
          <div className="settings-row-actions">
            {kc && kc.legacyKeychainCount > 0 && (
              <button
                type="button"
                disabled={kcImporting}
                onClick={() => {
                  setKcImporting(true)
                  void api
                    .keychainImportLegacy()
                    .then(next => {
                      setKc(next)
                      onSecretsImported()
                    })
                    .catch(() => {})
                    .finally(() => setKcImporting(false))
                }}
              >
                {t('Import from Keychain ({n})', { n: kc.legacyKeychainCount })}
              </button>
            )}
            <span className={`keychain-badge${kc?.active ? ' on' : ''}`}>
              {kc?.active
                ? t('Encrypted vault ({n})', { n: kc.storedAccounts.length })
                : t('Local file')}
            </span>
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <b>{t('Settings backup & restore')}</b>
            {backupMsg && <span className={`settings-msg ${backupMsg.kind}`}>{backupMsg.text}</span>}
          </div>
          <div className="settings-row-actions">
            <button type="button" onClick={() => void exportBackup()}>
              <ExportIcon />
              <span>{t('Export JSON')}</span>
            </button>
            <button type="button" onClick={() => importInputRef.current?.click()}>
              <ImportIcon />
              <span>{t('Import JSON')}</span>
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={e => {
                const f = e.target.files?.[0]
                if (f) void importBackupFile(f)
                e.currentTarget.value = ''
              }}
            />
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <b>{t('System diagnostics')}</b>
          </div>
          <div className="settings-row-actions">
            <button type="button" disabled={diagBusy} onClick={() => void toggleDiagnostics()}>
              <DiagIcon />
              <span>{diagOpen ? t('Hide report') : t('View report')}</span>
            </button>
          </div>
        </div>

        {diagOpen && (
          <div className="diagnostics-panel">
            <pre className="diagnostics-pre">{diagText}</pre>
            <div className="diagnostics-actions settings-row-actions">
              <button
                type="button"
                onClick={() => {
                  void copyToClipboard(diagText).then(() => {
                    setDiagCopied(true)
                    window.setTimeout(() => setDiagCopied(false), 1800)
                  })
                }} className="ico" title={diagCopied ? t('Copied') : t('Copy report')} aria-label={diagCopied ? t('Copied') : t('Copy report')}><Glyph name={diagCopied ? 'check' : 'copy'} /></button>
              <button
                type="button"
                onClick={() => {
                  const date = new Date().toISOString().slice(0, 10)
                  void api.saveTextFile(`readdikulus-diagnostics-${date}.md`, diagText, 'md').catch(() => {})
                }} className="ico" title={t('Save .md')} aria-label={t('Save .md')}><Glyph name="download" /></button>
            </div>
          </div>
        )}
      </div>

      <div className="settings-group-label">{t('Help')}</div>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-info">
            <b>{t('Keyboard shortcuts')}</b>
          </div>
          <div className="settings-row-actions">
            <button type="button" onClick={onOpenShortcuts}>
              <KeyboardIcon size={14} />
              <span>{t('View shortcuts')}</span>
              <kbd className="settings-kbd">{shortcut('/')}</kbd>
            </button>
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <b>{t('Setup wizard')}</b>
          </div>
          <div className="settings-row-actions">
            <button type="button" onClick={onOpenOnboarding}>
              <WandIcon size={14} />
              <span>{t('Launch wizard')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function AboutSettingsPane() {
  useT()
  const [appVersion, setAppVersion] = useState<string>(__APP_VERSION__)
  const [emailCopied, setEmailCopied] = useState(false)
  const update = useUpdate()

  useEffect(() => {
    let dead = false
    void getVersion()
      .then(v => {
        if (!dead && v) setAppVersion(v.replace('+', '.'))
      })
      .catch(() => {})
    return () => {
      dead = true
    }
  }, [])

  const newer = update.version ? t('Update to {version}', { version: `v${update.version}` }) : t('Update to the latest version')

  return (
    <div className="settings-pane-body">
      <h3 className="settings-pane-title">{t('About')}</h3>

      <div className="about-hero">
        <div className="about-hero-mark" aria-hidden="true">
          <BrandMark size={44} />
        </div>
        <div className="about-hero-body">
          <div className="about-hero-title">
            <BrandWord />
            <span className="about-ver-pill">{`v${appVersion}`}</span>
          </div>
          <p className="about-hero-sub">{t('AI-native research paper reader & knowledge IDE for macOS')}</p>
        </div>
      </div>

      <div className="settings-group-label">{t('Updates')}</div>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-info">
            <b>{t('App updates')}</b>
            <span>
              {update.phase === 'latest'
                ? t('You are on the latest version.')
                : update.phase === 'available'
                  ? newer
                  : update.phase === 'installing'
                    ? t('The app closes and opens again as the new version.')
                    : t('Current version: v{version}', { version: appVersion })}
            </span>
            {update.error && <span className="settings-msg err">{update.error}</span>}
          </div>
          <div className="settings-row-actions">
            {update.phase === 'available' ? (
              <button type="button" className="primary" onClick={() => void installUpdate()}>
                {t('Update and restart')}
              </button>
            ) : update.phase === 'installing' ? (
              <div className="update-progress" role="progressbar" aria-label={t('Updating…')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={update.percent}>
                <span className="tr-dock-bar">
                  <span style={{ width: `${update.percent}%` }} />
                </span>
                <small>{update.percent}%</small>
              </div>
            ) : (
              <button type="button" disabled={update.phase === 'checking'} onClick={() => void checkForUpdate()}>
                {update.phase === 'checking' ? t('Checking…') : t('Check for updates')}
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="settings-group-label">{t('Developer')}</div>
      <div className="settings-card about-dev-card">
        <div className="settings-row">
          <div className="about-dev-key">
            <UserIcon />
            <span>{t('Developer')}</span>
          </div>
          <div className="about-dev-val">
            <b>Hyeonbeen Jeon</b>
          </div>
        </div>
        <div className="settings-row">
          <div className="about-dev-key">
            <MailIcon />
            <span>{t('Email')}</span>
          </div>
          <div className="about-dev-val">
            <button
              type="button"
              className="about-ext-link"
              onClick={() => void api.openExternalUrl('mailto:jnhnbn01@gmail.com')}
            >
              <span>jnhnbn01@gmail.com</span>
            </button>
            <button
              type="button"
              className="ui-btn about-copy-btn ico"
              onClick={() => {
                void copyToClipboard('jnhnbn01@gmail.com').then(() => {
                  setEmailCopied(true)
                  window.setTimeout(() => setEmailCopied(false), 1600)
                })
              }} title={emailCopied ? t('Copied') : t('Copy')} aria-label={emailCopied ? t('Copied') : t('Copy')}><Glyph name={emailCopied ? 'check' : 'copy'} /></button>
          </div>
        </div>
        <div className="settings-row">
          <div className="about-dev-key">
            <GlobeIcon />
            <span>{t('Website')}</span>
          </div>
          <div className="about-dev-val">
            <button
              type="button"
              className="about-ext-link"
              onClick={() => void api.openExternalUrl('https://jnhnbn01.github.io')}
            >
              <span>jnhnbn01.github.io</span>
              <ExternalLinkIcon size={12} />
            </button>
          </div>
        </div>
      </div>

      <div className="settings-group-label">{t('Acknowledgements')}</div>
      <div className="settings-card">
        <div className="settings-row about-ack-row">
          <div className="about-ack-left">
            <img src={openpaperLogo} alt="OpenPaper" width="30" height="30" draggable={false} />
            <div className="settings-row-info">
              <b>{t('Built upon OpenPaper')}</b>
              <span>sionic-ai/openpaper</span>
            </div>
          </div>
          <div className="settings-row-actions">
            <button
              type="button"
              onClick={() => void api.openExternalUrl('https://github.com/sionic-ai/openpaper')}
            >
              <span>GitHub</span>
              <ExternalLinkIcon size={12} />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

export function SettingsDialog({
  initialTab,
  initialPrompt,
  langs,
  lang,
  tocDepth,
  textSize,
  onChangeTextSize,
  onChangeLang,
  onChangeTocDepth,
  onExportClientPrefs,
  onImportClientPrefs,
  onOpenOnboarding,
  onOpenShortcuts,
  onModelChanged,
  onZoteroChanged,
  onStorageChanged,
  onClose,
}: {
  initialTab: SettingsTab
  initialPrompt?: PromptId
  langs: Language[]
  lang: Lang
  tocDepth: number
  /** Size of the paper's text in the HTML view, as a factor. */
  textSize: number
  onChangeTextSize: (size: number) => void
  onChangeLang: (next: Lang) => void
  onChangeTocDepth: (depth: number) => void
  onExportClientPrefs: () => Record<string, unknown>
  onImportClientPrefs: (prefs: Record<string, unknown>) => void
  onOpenOnboarding: () => void
  onOpenShortcuts: () => void
  onModelChanged: () => void
  onZoteroChanged: () => void
  onStorageChanged: (clearedZotero?: boolean) => void
  onClose: () => void
}) {
  useT()
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const update = useUpdate()
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setTab(initialTab)
  }, [initialTab])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && !(e.target as Element | null)?.closest?.('.model-other')) {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    box.current?.focus()
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const navItems: { id: SettingsTab; label: string; icon: React.ReactNode }[] = [
    { id: 'general', label: t('General'), icon: <GeneralIcon size={15} /> },
    { id: 'model', label: t('Model'), icon: <ModelNavIcon size={15} /> },
    { id: 'prompts', label: t('Agent prompts'), icon: <PromptNavIcon size={15} /> },
    { id: 'zotero', label: 'Zotero', icon: <ZoteroIcon size={15} /> },
    { id: 'storage', label: t('Storage & cache'), icon: <StorageIcon size={15} /> },
    { id: 'about', label: t('About'), icon: <AboutNavIcon size={15} /> },
  ]

  return (
    <div className="modal-back" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="modal settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title" ref={box} tabIndex={-1}>
        <aside className="settings-nav" aria-label={t('Settings')}>
          <div className="settings-nav-head">
            <h2 id="settings-title">{t('Settings')}</h2>
          </div>
          <nav className="settings-nav-list">
            {navItems.map(item => (
              <button
                key={item.id}
                type="button"
                className={`settings-nav-item${tab === item.id ? ' on' : ''}`}
                aria-current={tab === item.id ? 'page' : undefined}
                onClick={() => setTab(item.id)}
              >
                {item.icon}
                <span>{item.label}</span>
                {item.id === 'about' && !!update.version && <span className="settings-dot" aria-hidden="true" />}
              </button>
            ))}
          </nav>
        </aside>
        <section className={`settings-pane${tab === 'prompts' ? ' fills' : ''}`}>
          <button className="modal-close settings-close" onClick={onClose} aria-label={t('Close')}>
            <CloseIcon size={14} />
          </button>
          {tab === 'general' && (
            <GeneralSettingsPane
              langs={langs}
              lang={lang}
              tocDepth={tocDepth}
              textSize={textSize}
              onChangeTextSize={onChangeTextSize}
              onChangeLang={onChangeLang}
              onChangeTocDepth={onChangeTocDepth}
              onExportClientPrefs={onExportClientPrefs}
              onImportClientPrefs={prefs => {
                onImportClientPrefs(prefs)
                onModelChanged()
                onZoteroChanged()
              }}
              onOpenOnboarding={() => {
                onClose()
                onOpenOnboarding()
              }}
              onOpenShortcuts={() => {
                onClose()
                onOpenShortcuts()
              }}
              onSecretsImported={() => {
                onModelChanged()
                onZoteroChanged()
              }}
            />
          )}
          {tab === 'model' && <ModelDialog embedded onClose={onClose} onChanged={onModelChanged} />}
          {tab === 'prompts' && <PromptHarnessPane lang={lang} initialPrompt={initialPrompt} />}
          {tab === 'zotero' && <ZoteroDialog embedded onClose={onClose} onChanged={onZoteroChanged} />}
          {tab === 'storage' && <StorageDialog embedded onClose={onClose} onChanged={onStorageChanged} />}
          {tab === 'about' && <AboutSettingsPane />}
        </section>
      </div>
    </div>
  )
}
