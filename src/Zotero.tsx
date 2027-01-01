import { peek, usePeekKey, type Peeked } from './peek'
import { Blank } from './Blank'
import { FirstPage } from './FirstPage'
import { Glyph } from './Glyph'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, CompareIcon, LibraryIcon, MoreIcon, PlusIcon, RefreshMiniIcon } from './Icons'
import {
  api,
  errorText,
  type Meta,
  type ZoteroCollection,
  type ZoteroConfig,
  type ZoteroImportResult,
  type ZoteroItem,
  type ZoteroSettings,
  type ZoteroUpdateItemInput,
} from './api'
import {
  CITEKEY_FORMATS,
  CITE_STYLES,
  copyToClipboard,
  formatBibtexBatch,
  formatCitation,
  loadCitekeyFormat,
  saveCitekeyFormat,
  zoteroToCitation,
  type CitekeyFormat,
  type CiteStyle,
} from './citations'
import { BatchCollections } from './BatchCollections'
import { editOf, enqueueOfflineOp, inOrder, isNetworkError, newZoteroKey, queuedElsewhere } from './offlineQueue'
import {
  TAG_COLORS,
  ZOTERO_DUPLICATES_COL,
  ZOTERO_SAVED_PREFIX,
  ZOTERO_TRASH_COL,
  ZOTERO_UNFILED_COL,
  buildMergedPatch,
  findDuplicateGroups,
  isSpecialView,
  ZOTERO_LOCAL_COL,
  matchesSavedSearch,
  tagColorOf,
  type DuplicateReason,
  type ReadFilter,
  type SavedSearch,
} from './zoteroSmart'
import { useAppearance } from './appearance'
import { t, tx, useT } from './i18n'

export { ZOTERO_DUPLICATES_COL, ZOTERO_LOCAL_COL, ZOTERO_SAVED_PREFIX, ZOTERO_TRASH_COL, ZOTERO_UNFILED_COL }

// Reliable drag payload shared across ZoteroLibrary -> ZoteroCollectionsNav (avoids WKWebView
// dataTransfer.getData restrictions during dragover).
const ZOTERO_DRAG_MIME = 'application/x-readdikulus-zotero-keys'
let activeDragPayload: { keys: string[]; fromCol: string | null } | null = null

export function ZoteroIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="2" width="12" height="12" rx="2.2" />
      <path d="M5.25 5.25h5.5l-5.5 5.5h5.5" />
    </svg>
  )
}

type TestState =
  | { state: 'idle' }
  | { state: 'running' }
  | { state: 'ok'; text: string }
  | { state: 'error'; text: string }

/** Zotero connection settings: API key, User ID, optional local Zotero folder for fast PDF reading, and auto-sync. */
export function ZoteroDialog({ onClose, onChanged, embedded }: { onClose: () => void; onChanged: () => void; embedded?: boolean }) {
  useT()
  const [config, setConfig] = useState<ZoteroConfig | null>(null)
  const [userId, setUserId] = useState('')
  const [localDir, setLocalDir] = useState('')
  const [webdavUrl, setWebdavUrl] = useState('')
  const [webdavUser, setWebdavUser] = useState('')
  const [webdavPass, setWebdavPass] = useState('')
  const [savingPass, setSavingPass] = useState(false)
  const [webdavTest, setWebdavTest] = useState<TestState>({ state: 'idle' })
  const [autoSync, setAutoSync] = useState(true)
  const [apiKey, setApiKey] = useState('')
  const [savingKey, setSavingKey] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [test, setTest] = useState<TestState>({ state: 'idle' })
  const [captureMsg, setCaptureMsg] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const latest = useRef<ZoteroSettings | null>(null)
  /** Changes made in another account's library. */
  const [elsewhere, setElsewhere] = useState(0)

  const apply = useCallback(
    (next: ZoteroConfig) => {
      latest.current = next.settings
      setConfig(next)
      setUserId(next.settings.userId)
      setLocalDir(next.settings.localDir)
      setWebdavUrl(next.settings.webdavUrl)
      setWebdavUser(next.settings.webdavUsername)
      setAutoSync(next.settings.autoSync)
      const queued = next.settings.userId ? queuedElsewhere(next.settings.userId.trim()) : 0
      void api.zoteroWaitingElsewhere().catch(() => 0).then(n => setElsewhere(queued + n))
      onChanged()
    },
    [onChanged]
  )

  useEffect(() => {
    api
      .zoteroConfig()
      .then(apply)
      .catch(e => setError(errorText(e)))
  }, [apply])

  const saveSettings = useCallback(
    (patch: Partial<ZoteroSettings>) => {
      const base = latest.current
      if (!base) return
      const next: ZoteroSettings = { ...base, ...patch }
      latest.current = next
      setError(null)
      void api
        .zoteroSetSettings(next)
        .then(apply)
        .catch(e => setError(errorText(e)))
    },
    [apply]
  )

  const closeRef = useRef<() => void>(() => {})
  closeRef.current = () => {
    const base = latest.current
    if (
      base &&
      (base.userId !== userId.trim() ||
        base.localDir !== localDir.trim() ||
        base.webdavUrl !== webdavUrl.trim() ||
        base.webdavUsername !== webdavUser.trim())
    ) {
      saveSettings({
        userId: userId.trim(),
        localDir: localDir.trim(),
        webdavUrl: webdavUrl.trim(),
        webdavUsername: webdavUser.trim(),
      })
    }
    onClose()
  }

  useEffect(() => {
    if (embedded) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        closeRef.current()
      }
    }
    window.addEventListener('keydown', onKey, true)
    box.current?.focus()
    return () => window.removeEventListener('keydown', onKey, true)
  }, [embedded])

  const submitKey = async (value: string) => {
    setError(null)
    setTest({ state: 'idle' })
    setSavingKey(true)
    try {
      const next = await api.zoteroSetKey(value)
      setApiKey('')
      apply(next)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSavingKey(false)
    }
  }

  const pickFolder = async () => {
    setError(null)
    try {
      const next = await api.zoteroPickLocalDir()
      if (next) apply(next)
    } catch (e) {
      setError(errorText(e))
    }
  }

  const runTest = async () => {
    setTest({ state: 'running' })
    setError(null)
    try {
      const info = await api.zoteroTest()
      const fresh = await api.zoteroConfig()
      apply(fresh)
      const perms = info.canWrite ? t('Read and write access') : t('Read-only key (enable write permission to sync notes)')
      setTest({
        state: 'ok',
        text: t('Connected as {user} · {perms}', { user: info.username || info.userId, perms }),
      })
    } catch (e) {
      setTest({ state: 'error', text: errorText(e) })
    }
  }

  const submitWebdavPass = async (value: string) => {
    setError(null)
    setWebdavTest({ state: 'idle' })
    setSavingPass(true)
    try {
      const next = await api.zoteroSetWebdavPassword(value)
      setWebdavPass('')
      apply(next)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSavingPass(false)
    }
  }

  const runWebdavTest = async () => {
    setWebdavTest({ state: 'running' })
    setError(null)
    try {
      if (latest.current && (latest.current.webdavUrl !== webdavUrl.trim() || latest.current.webdavUsername !== webdavUser.trim())) {
        const saved = await api.zoteroSetSettings({
          ...latest.current,
          webdavUrl: webdavUrl.trim(),
          webdavUsername: webdavUser.trim(),
        })
        apply(saved)
      }
      const dir = await api.zoteroTestWebdav()
      setWebdavTest({ state: 'ok', text: t('WebDAV connected ({url})', { url: dir }) })
    } catch (e) {
      setWebdavTest({ state: 'error', text: errorText(e) })
    }
  }

  const hint = config?.keyHint ?? null

  const body = (
    <>
      {!embedded && (
        <div className="modal-head">
          <h2 id="zotero-title">
            <ZoteroIcon size={18} /> Zotero
          </h2>
          <button className="modal-close" onClick={() => closeRef.current()} aria-label={t('Close')}>
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      )}
      {embedded && <h3 className="settings-pane-title">Zotero</h3>}
        <p className="modal-sub">
          {t('Connect your Zotero library to open papers and keep highlights and notes synced in both directions.')}
        </p>

        {config && (
          <>
            <div className="field">
              <div className="field-head">
                <label htmlFor="zotero-key">{t('Zotero API key')}</label>
                {!hint && (
                  <button className="link" onClick={() => void api.zoteroOpenKeyPage().catch(e => setError(errorText(e)))}>
                    {t('Create a key on zotero.org')}
                  </button>
                )}
              </div>
              {hint !== null ? (
                <div className="key-saved">
                  <span>{hint ? tx('Saved key ending in {hint}', { hint: <code>{hint}</code> }) : t('API key saved')}</span>
                  <button className="link ico" onClick={() => void submitKey('')} disabled={savingKey} title={t('Remove')} aria-label={t('Remove')}><Glyph name="trash" /></button>
                </div>
              ) : (
                <form
                  className="key-row"
                  onSubmit={e => {
                    e.preventDefault()
                    if (apiKey.trim()) void submitKey(apiKey)
                  }}
                >
                  <input
                    id="zotero-key"
                    type="password"
                    value={apiKey}
                    placeholder={t('Paste your Zotero API key')}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={e => setApiKey(e.target.value)}
                  />
                  <button type="submit" disabled={!apiKey.trim() || savingKey} className="ico" title={savingKey ? t('Saving…') : t('Save')} aria-label={savingKey ? t('Saving…') : t('Save')}><Glyph name="check" busy={savingKey} /></button>
                </form>
              )}
              <p className="field-hint">
                {t('Enable library access and write access when creating the key so notes created here sync back to Zotero.')}
              </p>
            </div>

            <div className="field">
              <div className="field-head">
                <label htmlFor="zotero-uid">{t('User ID')}</label>
                {config.settings.username && <span className="field-aside">{config.settings.username}</span>}
              </div>
              <input
                id="zotero-uid"
                value={userId}
                placeholder={t('Filled automatically after saving a key')}
                spellCheck={false}
                onChange={e => setUserId(e.target.value)}
                onBlur={() => userId.trim() !== config.settings.userId && saveSettings({ userId: userId.trim() })}
              />
              {elsewhere > 0 && (
                <p className="field-hint">
                  {t('{n} changes made with another Zotero account are waiting. They are sent when that account is connected again.', { n: elsewhere })}
                </p>
              )}
            </div>

            <div className="field">
              <div className="field-head">
                <label htmlFor="zotero-local">{t('Local Zotero folder (optional)')}</label>
                <span className={`zotero-badge${config.localStorageFound ? ' ok' : ''}`}>
                  {config.localStorageFound ? t('Local storage found') : t('Cloud only')}
                </span>
              </div>
              <div className="key-row">
                <input
                  id="zotero-local"
                  value={localDir}
                  placeholder={config.defaultLocalDir || '~/Zotero'}
                  spellCheck={false}
                  onChange={e => setLocalDir(e.target.value)}
                  onBlur={() => localDir.trim() !== config.settings.localDir && saveSettings({ localDir: localDir.trim() })}
                />
                <button type="button" onClick={() => void pickFolder()} className="ico" title={t('Choose…')} aria-label={t('Choose…')}><Glyph name="folder" /></button>
              </div>
              <p className="field-hint">
                {t('Reads PDF files straight from your local Zotero storage folder when present, falling back to WebDAV or Zotero Cloud.')}
              </p>
            </div>

            <div className="zotero-webdav-box">
              <div className="field-head">
                <span className="field-label">{t('WebDAV file storage (optional)')}</span>
                <span className={`zotero-badge${config.webdavConfigured ? ' ok' : ''}`}>
                  {config.webdavConfigured ? t('WebDAV enabled') : t('Not set')}
                </span>
              </div>
              <p className="field-hint top">
                {t('If your Zotero stores PDFs on WebDAV, enter the same server URL and credentials here to download and upload PDFs directly.')}
              </p>
              <div className="field">
                <label htmlFor="zotero-webdav-url">{t('WebDAV URL')}</label>
                <input
                  id="zotero-webdav-url"
                  value={webdavUrl}
                  placeholder="https://dav.example.com/dav"
                  spellCheck={false}
                  onChange={e => setWebdavUrl(e.target.value)}
                  onBlur={() => webdavUrl.trim() !== config.settings.webdavUrl && saveSettings({ webdavUrl: webdavUrl.trim() })}
                />
              </div>
              <div className="field">
                <label htmlFor="zotero-webdav-user">{t('WebDAV username')}</label>
                <input
                  id="zotero-webdav-user"
                  value={webdavUser}
                  placeholder={t('Username')}
                  spellCheck={false}
                  onChange={e => setWebdavUser(e.target.value)}
                  onBlur={() => webdavUser.trim() !== config.settings.webdavUsername && saveSettings({ webdavUsername: webdavUser.trim() })}
                />
              </div>
              <div className="field">
                <label htmlFor="zotero-webdav-pass">{t('WebDAV password')}</label>
                {config.webdavPasswordSet ? (
                  <div className="key-saved">
                    <span>{t('Password saved')}</span>
                    <button className="link ico" onClick={() => void submitWebdavPass('')} disabled={savingPass} title={t('Remove')} aria-label={t('Remove')}><Glyph name="trash" /></button>
                  </div>
                ) : (
                  <form
                    className="key-row"
                    onSubmit={e => {
                      e.preventDefault()
                      if (webdavPass) void submitWebdavPass(webdavPass)
                    }}
                  >
                    <input
                      id="zotero-webdav-pass"
                      type="password"
                      value={webdavPass}
                      placeholder={t('Paste your WebDAV password')}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={e => setWebdavPass(e.target.value)}
                    />
                    <button type="submit" disabled={!webdavPass || savingPass} className="ico" title={savingPass ? t('Saving…') : t('Save')} aria-label={savingPass ? t('Saving…') : t('Save')}><Glyph name="check" busy={savingPass} /></button>
                  </form>
                )}
              </div>
              <div className="test-row">
                <button type="button" onClick={() => void runWebdavTest()} disabled={webdavTest.state === 'running' || !webdavUrl.trim()}>
                  {webdavTest.state === 'running' ? t('Testing…') : t('Test WebDAV')}
                </button>
                <span className={`test-result ${webdavTest.state}`} aria-live="polite">
                  {webdavTest.state === 'ok' || webdavTest.state === 'error' ? webdavTest.text : ''}
                </span>
              </div>
            </div>

            <div className="field">
              <label className="zotero-check">
                <input
                  type="checkbox"
                  checked={autoSync}
                  onChange={e => {
                    setAutoSync(e.target.checked)
                    saveSettings({ autoSync: e.target.checked })
                  }}
                />
                <span>{t('Sync annotations automatically when opening a Zotero paper')}</span>
              </label>
            </div>

            <div className="test-row">
              <button className="primary" onClick={() => void runTest()} disabled={test.state === 'running' || hint === null}>
                {test.state === 'running' ? t('Testing…') : t('Test connection')}
              </button>
              <span className={`test-result ${test.state}`} aria-live="polite">
                {test.state === 'ok' || test.state === 'error'
                  ? test.text
                  : hint === null
                    ? t('Add a Zotero API key')
                    : t('Ready')}
              </span>
            </div>

            <div className="zotero-connector-box">
              <div className="zotero-connector-head">{t('Browser one-click capture')}</div>
              <p className="field-hint">
                {t('Send any arXiv, DOI, or PDF tab straight into Readdikulus & Zotero via the readdikulus:// protocol.')}
              </p>
              <div className="zotero-connector-actions">
                <button
                  type="button"
                  onClick={() => {
                    const code = "javascript:location.href='readdikulus://add?url='+encodeURIComponent(location.href)"
                    void copyToClipboard(code).then(() =>
                      setCaptureMsg(t('Bookmarklet copied. Paste it as a bookmark URL in Safari, Chrome, or Arc.')),
                    )
                  }}
                >
                  {t('Copy Bookmarklet')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCaptureMsg(null)
                    void api
                      .installBrowserConnector()
                      .then(dir =>
                        setCaptureMsg(
                          t('Extension created at {dir}. Open chrome://extensions → Developer mode → Load unpacked.', { dir }),
                        ),
                      )
                      .catch(e => setError(errorText(e)))
                  }}
                >
                  {t('Chrome / Arc Extension…')}
                </button>
              </div>
              {captureMsg && <p className="zotero-connector-msg">{captureMsg}</p>}
            </div>
          </>
        )}
        {error && <div className="modal-error" role="alert">{error}</div>}
    </>
  )
  if (embedded) return <div className="settings-pane-body">{body}</div>
  return (
    <div className="modal-back" onMouseDown={e => e.target === e.currentTarget && closeRef.current()}>
      <div className="modal zotero-dialog" role="dialog" aria-modal="true" aria-labelledby="zotero-title" ref={box} tabIndex={-1}>
        {body}
      </div>
    </div>
  )
}

type CollectionNode = ZoteroCollection & { depth: number; hasChildren: boolean; parentKey: string | null }

const ZOTERO_EXPANDED_COLS_KEY = 'openpaper.zotero.expandedCols.v1'

function loadExpandedCols(): Set<string> {
  try {
    const arr = JSON.parse(localStorage.getItem(ZOTERO_EXPANDED_COLS_KEY) ?? '[]') as unknown
    return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === 'string')) : new Set()
  } catch {
    return new Set()
  }
}

function buildCollectionTree(list: ZoteroCollection[]): {
  nodes: CollectionNode[]
  parentOf: Map<string, string | null>
} {
  const byParent = new Map<string | null, ZoteroCollection[]>()
  const keys = new Set(list.map(c => c.key))
  const parentOf = new Map<string, string | null>()
  for (const c of list) {
    const parent = c.parentCollection && keys.has(c.parentCollection) ? c.parentCollection : null
    parentOf.set(c.key, parent)
    const arr = byParent.get(parent) ?? []
    arr.push(c)
    byParent.set(parent, arr)
  }
  const nodes: CollectionNode[] = []
  const visit = (parent: string | null, depth: number) => {
    const kids = byParent.get(parent) ?? []
    for (const k of kids) {
      const sub = byParent.get(k.key) ?? []
      nodes.push({ ...k, depth, hasChildren: sub.length > 0, parentKey: parent })
      if (depth < 6) visit(k.key, depth + 1)
    }
  }
  visit(null, 0)
  return { nodes, parentOf }
}

/** Foldable tree checkbox picker for Zotero collections (auto-expands ancestors of selected collections). */
export function CollapsibleCollectionPicker({
  collections,
  selected,
  mixed,
  onToggle,
  emptyLabel,
}: {
  collections: ZoteroCollection[]
  selected: Set<string>
  /** Shown with a dash: neither checked nor not. */
  mixed?: Set<string>
  onToggle: (key: string) => void
  emptyLabel?: string
}) {
  useT()
  const { nodes, parentOf } = useMemo(() => buildCollectionTree(collections), [collections])
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const init = new Set<string>()
    for (const k of [...selected, ...(mixed ?? [])]) {
      let cur = parentOf.get(k) ?? null
      while (cur) {
        init.add(cur)
        cur = parentOf.get(cur) ?? null
      }
    }
    return init
  })

  const toggleExpand = (key: string) => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const visibleNodes = useMemo(() => {
    return nodes.filter(n => {
      let cur = n.parentKey
      while (cur) {
        if (!expanded.has(cur)) return false
        cur = parentOf.get(cur) ?? null
      }
      return true
    })
  }, [nodes, expanded, parentOf])

  if (!nodes.length) {
    return emptyLabel ? <div className="ze-cols-empty">{emptyLabel}</div> : null
  }

  return (
    <div className="ze-cols-list">
      {visibleNodes.map(c => (
        <div key={c.key} className="ze-col-row" style={{ paddingLeft: `${6 + c.depth * 15}px` }}>
          {c.hasChildren ? (
            <button
              type="button"
              className={`ze-col-fold${expanded.has(c.key) ? ' open' : ''}`}
              onClick={e => {
                e.preventDefault()
                e.stopPropagation()
                toggleExpand(c.key)
              }}
              aria-label={expanded.has(c.key) ? t('Collapse') : t('Expand')}
            >
              <ChevronRightIcon size={13} />
            </button>
          ) : (
            <span className="ze-col-fold-spacer" aria-hidden="true" />
          )}
          <label className="ze-col-check">
            <input
              type="checkbox"
              checked={selected.has(c.key)}
              ref={el => {
                if (el) el.indeterminate = !!mixed?.has(c.key)
              }}
              onChange={() => onToggle(c.key)}
            />
            <span>{c.name}</span>
          </label>
        </div>
      ))}
    </div>
  )
}

/** Compact modal letting the user choose Zotero collection(s) before adding an arXiv paper or PDF. */
export function AddToZoteroDialog({
  title,
  subtitle,
  collections,
  initialSelected,
  busy,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  title: string
  subtitle?: string
  collections: ZoteroCollection[]
  initialSelected?: string[]
  busy?: boolean
  confirmLabel?: string
  onConfirm: (selectedCollections: string[]) => void
  onClose: () => void
}) {
  useT()
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialSelected ?? []))
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    box.current?.focus()
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const toggle = (key: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <div className="modal-back" onMouseDown={e => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal zotero-add-dialog" role="dialog" aria-modal="true" aria-labelledby="za-title" ref={box} tabIndex={-1}>
        <div className="modal-head">
          <h2 id="za-title">{title}</h2>
          <button className="modal-close" onClick={onClose} disabled={busy} aria-label={t('Close')}>
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {subtitle && <p className="modal-sub">{subtitle}</p>}

        <div className="field">
          <div className="za-col-head">
            <span className="field-label">{t('Collections')}</span>
            {selected.size > 0 && (
              <button type="button" className="link ico" onClick={() => setSelected(new Set())} title={t('Clear')} aria-label={t('Clear')}><Glyph name="close" /></button>
            )}
          </div>
          <CollapsibleCollectionPicker
            collections={collections}
            selected={selected}
            onToggle={toggle}
            emptyLabel={t('No collections — will be added to All papers')}
          />
          <p className="field-hint">{t('Leave unchecked to save to All papers without a collection.')}</p>
        </div>

        <div className="ze-foot">
          <div className="ze-foot-left" />
          <div className="ze-foot-right">
            <button type="button" onClick={onClose} disabled={busy}>{t('Cancel')}</button>
            <button type="button" className="primary" disabled={busy} onClick={() => onConfirm([...selected])}>
              {busy ? t('Adding…') : confirmLabel ?? t('Add to Zotero')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function TrashIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 4.2h11M6 4.2V2.8a.8.8 0 0 1 .8-.8h2.4a.8.8 0 0 1 .8.8v1.4" />
      <path d="M4.2 4.2l.7 9a1 1 0 0 0 1 .9h4.2a1 1 0 0 0 1-.9l.7-9" />
    </svg>
  )
}

function UnfiledIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.8" />
      <path d="M2.2 8.5h3.2l1.2 1.6h2.8l1.2-1.6h3.2" />
    </svg>
  )
}

/** A page with a dashed outline: a paper kept only on this Mac. */
function LocalOnlyIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 1.8h5.2L12.5 5v9.2H4z" strokeDasharray="2 1.6" />
      <path d="M9 1.8V5.2h3.4" />
    </svg>
  )
}

function DuplicateIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="5" y="5" width="8.5" height="8.5" rx="1.6" />
      <path d="M10.5 5V3.6A1.6 1.6 0 0 0 8.9 2H3.6A1.6 1.6 0 0 0 2 3.6v5.3a1.6 1.6 0 0 0 1.6 1.6H5" />
    </svg>
  )
}

function SmartSearchIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.4 10.4 13.8 13.8" />
    </svg>
  )
}

function CiteIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6.4 5.2H3.5a1 1 0 0 0-1 1v2.6a1 1 0 0 0 1 1h1.7c0 1.3-.6 2.1-1.8 2.6" />
      <path d="M13 5.2h-2.9a1 1 0 0 0-1 1v2.6a1 1 0 0 0 1 1h1.7c0 1.3-.6 2.1-1.8 2.6" />
    </svg>
  )
}

/** Left main-sidebar Zotero collections tree, smart views, saved searches, tag manager, and drop targets. */
export function ZoteroCollectionsNav({
  config,
  collections,
  allItems,
  loading,
  selectedCol,
  isZoteroView,
  savedSearches,
  activeTags,
  tagColors,
  offlinePending,
  offlineOnline,
  offlineSyncing,
  onSelectCol,
  onRefresh,
  onCollectionsMutated,
  onDeleteSavedSearch,
  onToggleTag,
  onSetTagColor,
  onRenameTag,
  onDeleteTag,
  onDropPapers,
  onSyncOffline,
  onOpenSettings,
  localOnlyCount = 0,
}: {
  config: ZoteroConfig | null
  collections: ZoteroCollection[]
  allItems: ZoteroItem[]
  loading: boolean
  /** Papers opened to read but not saved to Zotero. */
  localOnlyCount?: number
  selectedCol: string | null
  isZoteroView: boolean
  savedSearches: SavedSearch[]
  activeTags: string[]
  tagColors: Record<string, string>
  offlinePending: number
  offlineOnline: boolean
  offlineSyncing: boolean
  onSelectCol: (col: string | null) => void
  onRefresh: () => void
  onCollectionsMutated: (
    next: ZoteroCollection[],
    deletedColKeys?: string[],
    deletedDocIds?: string[]
  ) => void
  onDeleteSavedSearch: (id: string) => void
  onToggleTag: (tag: string) => void
  onSetTagColor: (tag: string, color: string | null) => void
  onRenameTag: (oldTag: string, newTag: string) => Promise<void>
  onDeleteTag: (tag: string) => Promise<void>
  onDropPapers: (keys: string[], targetCol: string, fromCol: string | null, move: boolean) => Promise<void>
  onSyncOffline: () => void
  onOpenSettings: () => void
}) {
  useT()
  const connected = !!config?.keyHint && !!config.settings.userId
  const { nodes, parentOf } = useMemo(() => buildCollectionTree(collections), [collections])
  const [expanded, setExpanded] = useState<Set<string>>(loadExpandedCols)
  const [creatingUnder, setCreatingUnder] = useState<string | null | undefined>(undefined) // undefined = closed, null = root, string = parentKey
  const [createName, setCreateName] = useState('')
  const [renamingKey, setRenamingKey] = useState<string | null>(null)
  const [renameText, setRenameText] = useState('')
  const [deletingKey, setDeletingKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [colError, setColError] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [savedOpen, setSavedOpen] = useState(true)
  const [tagsOpen, setTagsOpen] = useState(false)
  const [tagFilter, setTagFilter] = useState('')
  const [editingTag, setEditingTag] = useState<string | null>(null)
  const [renameTagText, setRenameTagText] = useState('')
  const [tagBusy, setTagBusy] = useState(false)

  const unfiledCount = useMemo(
    () => allItems.filter(it => it.collections.length === 0).length,
    [allItems]
  )
  const duplicateCount = useMemo(() => findDuplicateGroups(allItems).length, [allItems])
  const tagCounts = useMemo(() => {
    const map = new Map<string, { name: string; count: number }>()
    for (const it of allItems) {
      for (const raw of it.tags) {
        const clean = raw.trim()
        if (!clean) continue
        const lc = clean.toLowerCase()
        const prev = map.get(lc)
        if (prev) prev.count++
        else map.set(lc, { name: clean, count: 1 })
      }
    }
    return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  }, [allItems])

  const filteredTags = useMemo(() => {
    const q = tagFilter.trim().toLowerCase()
    if (!q) return tagCounts
    return tagCounts.filter(x => x.name.toLowerCase().includes(q))
  }, [tagCounts, tagFilter])

  const activeTagSet = useMemo(() => new Set(activeTags.map(x => x.toLowerCase())), [activeTags])

  // Ensure ancestors of a selected nested collection are expanded so it remains visible.
  useEffect(() => {
    if (!selectedCol || isSpecialView(selectedCol)) return
    const ancestors: string[] = []
    let cur = parentOf.get(selectedCol) ?? null
    while (cur) {
      ancestors.push(cur)
      cur = parentOf.get(cur) ?? null
    }
    if (ancestors.length === 0) return
    setExpanded(prev => {
      if (ancestors.every(a => prev.has(a))) return prev
      const next = new Set(prev)
      for (const a of ancestors) next.add(a)
      try {
        localStorage.setItem(ZOTERO_EXPANDED_COLS_KEY, JSON.stringify([...next]))
      } catch {
        /* ignore */
      }
      return next
    })
  }, [selectedCol, parentOf])

  const expandKey = (key: string) => {
    setExpanded(prev => {
      if (prev.has(key)) return prev
      const next = new Set(prev)
      next.add(key)
      try {
        localStorage.setItem(ZOTERO_EXPANDED_COLS_KEY, JSON.stringify([...next]))
      } catch {
        /* ignore */
      }
      return next
    })
  }

  const toggleExpand = (key: string) => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      try {
        localStorage.setItem(ZOTERO_EXPANDED_COLS_KEY, JSON.stringify([...next]))
      } catch {
        /* ignore */
      }
      return next
    })
  }

  const readDropPayload = (e: React.DragEvent): { keys: string[]; fromCol: string | null } | null => {
    if (activeDragPayload?.keys.length) return activeDragPayload
    const raw = e.dataTransfer.getData(ZOTERO_DRAG_MIME) || e.dataTransfer.getData('text/plain')
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw) as { keys?: unknown; fromCol?: unknown }
      if (Array.isArray(parsed.keys)) {
        const keys = parsed.keys.filter((x): x is string => typeof x === 'string' && x.length > 0)
        if (keys.length) {
          return { keys, fromCol: typeof parsed.fromCol === 'string' ? parsed.fromCol : null }
        }
      }
    } catch {
      /* ignore non-JSON drops */
    }
    return null
  }

  const handleDragOverCol = (e: React.DragEvent, targetKey: string) => {
    if (!activeDragPayload && !e.dataTransfer.types.includes(ZOTERO_DRAG_MIME) && !e.dataTransfer.types.includes('text/plain')) {
      return
    }
    e.preventDefault()
    e.dataTransfer.dropEffect = e.altKey || targetKey === ZOTERO_TRASH_COL ? 'move' : 'copy'
    if (dropTarget !== targetKey) setDropTarget(targetKey)
  }

  const handleDropOnCol = async (e: React.DragEvent, targetKey: string) => {
    e.preventDefault()
    setDropTarget(null)
    const payload = readDropPayload(e)
    activeDragPayload = null
    if (!payload?.keys.length) return
    setColError(null)
    try {
      await onDropPapers(payload.keys, targetKey, payload.fromCol, e.altKey)
    } catch (err) {
      setColError(errorText(err))
    }
  }

  const submitCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    const clean = createName.trim()
    if (!clean || busy) return
    const parent = creatingUnder ?? null
    const key = newZoteroKey()
    setBusy(true)
    setColError(null)
    try {
      const created = await inOrder(() => api.zoteroCreateCollection(clean, parent, key))
      if (parent) expandKey(parent)
      setCreatingUnder(undefined)
      setCreateName('')
      onCollectionsMutated([...collections, created])
      onSelectCol(created.key)
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueOfflineOp({ kind: 'createCollection', name: clean, parentKey: parent, key })
        setCreatingUnder(undefined)
        setCreateName('')
        setColError(t('Saved offline — will sync when reconnected'))
      } else {
        setColError(errorText(err))
      }
    } finally {
      setBusy(false)
    }
  }

  const submitRename = async (e: React.FormEvent, colKey: string) => {
    e.preventDefault()
    const clean = renameText.trim()
    if (!clean || busy) return
    setBusy(true)
    setColError(null)
    try {
      const updated = await inOrder(() => api.zoteroRenameCollection(colKey, clean))
      setRenamingKey(null)
      onCollectionsMutated(collections.map(c => (c.key === colKey ? updated : c)))
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueOfflineOp({ kind: 'renameCollection', colKey, name: clean })
        setRenamingKey(null)
        onCollectionsMutated(collections.map(c => (c.key === colKey ? { ...c, name: clean } : c)))
        setColError(t('Saved offline — will sync when reconnected'))
      } else {
        setColError(errorText(err))
      }
    } finally {
      setBusy(false)
    }
  }

  const confirmDelete = async (colKey: string, deleteItems: boolean) => {
    if (busy) return
    setBusy(true)
    setColError(null)
    try {
      const res = await inOrder(() => api.zoteroDeleteCollection(colKey, deleteItems))
      const deletedSet = new Set(res.deletedCollections.length ? res.deletedCollections : [colKey])
      zoteroMemCache.clear()
      setDeletingKey(null)
      onCollectionsMutated(
        collections.filter(c => !deletedSet.has(c.key)),
        [...deletedSet],
        res.deletedItems
      )
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueOfflineOp({ kind: 'deleteCollection', colKey, deleteItems })
        setDeletingKey(null)
        onCollectionsMutated(collections.filter(c => c.key !== colKey), [colKey])
        setColError(t('Saved offline — will sync when reconnected'))
      } else {
        setColError(errorText(err))
      }
    } finally {
      setBusy(false)
    }
  }

  const visibleNodes = useMemo(() => {
    return nodes.filter(node => {
      let cur = node.parentKey
      while (cur) {
        if (!expanded.has(cur)) return false
        cur = parentOf.get(cur) ?? null
      }
      return true
    })
  }, [nodes, expanded, parentOf])

  if (!connected) {
    return (
      <div className="zotero-side-empty">
        <p>{t('Connect Zotero to use your Zotero library directly here.')}</p>
        <button className="primary" onClick={onOpenSettings}>
          {t('Connect Zotero')}
        </button>
      </div>
    )
  }

  const renderCreateForm = (depth: number) => (
    <form
      className="zotero-col-inline-form"
      style={{ paddingLeft: `${8 + depth * 14}px` }}
      onSubmit={e => void submitCreate(e)}
    >
      <input
        autoFocus
        value={createName}
        disabled={busy}
        placeholder={depth > 0 ? t('Sub-collection name') : t('New collection name')}
        onChange={e => setCreateName(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            setCreatingUnder(undefined)
            setCreateName('')
          }
        }}
      />
      <button type="submit" disabled={!createName.trim() || busy} className="ico" title={t('Add')} aria-label={t('Add')}><Glyph name="check" /></button>
      <button
        type="button"
        onClick={() => {
          setCreatingUnder(undefined)
          setCreateName('')
        }}
        aria-label={t('Cancel')}
      >
        <CloseIcon size={11} />
      </button>
    </form>
  )

  return (
    <div className="zotero-nav">
      <div className="zotero-nav-head">
        <span>{t('Collections')}</span>
        <div className="zotero-nav-tools">
          <button
            className="new-folder"
            onClick={() => {
              setDeletingKey(null)
              setRenamingKey(null)
              setCreateName('')
              setCreatingUnder(prev => (prev === null ? undefined : null))
            }}
            disabled={busy}
            title={t('New collection')}
            aria-label={t('New collection')}
          >
            <PlusIcon size={14} />
          </button>
          <button
            className="new-folder"
            onClick={onRefresh}
            disabled={loading}
            title={t('Refresh Zotero library')}
            aria-label={t('Refresh Zotero library')}
          >
            <RefreshMiniIcon size={14} />
          </button>
        </div>
      </div>
      {colError && <div className="zotero-col-err" role="alert">{colError}</div>}
      <div className="zotero-nav-list" role="listbox" aria-label={t('Zotero collections')}>
        <button
          className={`zotero-col${isZoteroView && selectedCol === null ? ' active' : ''}`}
          onClick={() => onSelectCol(null)}
        >
          <span className="zotero-col-icon" aria-hidden="true"><LibraryIcon size={14} /></span>
          <span className="name">{t('All papers')}</span>
          {allItems.length > 0 && <span className="count">{allItems.length}</span>}
        </button>
        <button
          className={`zotero-col zotero-smart-nav${isZoteroView && selectedCol === ZOTERO_UNFILED_COL ? ' active' : ''}`}
          onClick={() => onSelectCol(ZOTERO_UNFILED_COL)}
        >
          <span className="zotero-col-icon" aria-hidden="true"><UnfiledIcon size={14} /></span>
          <span className="name">{t('Unfiled items')}</span>
          {unfiledCount > 0 && <span className="count">{unfiledCount}</span>}
        </button>
        <button
          className={`zotero-col zotero-smart-nav${isZoteroView && selectedCol === ZOTERO_DUPLICATES_COL ? ' active' : ''}`}
          onClick={() => onSelectCol(ZOTERO_DUPLICATES_COL)}
        >
          <span className="zotero-col-icon" aria-hidden="true"><DuplicateIcon size={14} /></span>
          <span className="name">{t('Duplicate items')}</span>
          {duplicateCount > 0 && <span className="count warn">{duplicateCount}</span>}
        </button>
        <button
          className={`zotero-col zotero-smart-nav${isZoteroView && selectedCol === ZOTERO_LOCAL_COL ? ' active' : ''}`}
          onClick={() => onSelectCol(ZOTERO_LOCAL_COL)}
          title={t('Opened to read, not saved to Zotero')}
        >
          <span className="zotero-col-icon" aria-hidden="true"><LocalOnlyIcon size={14} /></span>
          <span className="name">{t('Not in Zotero')}</span>
          {localOnlyCount > 0 && <span className="count">{localOnlyCount}</span>}
        </button>
        {creatingUnder === null && renderCreateForm(0)}
        {loading && !nodes.length && <div className="zotero-col-hint">{t('Loading…')}</div>}
        {visibleNodes.map(c => {
          const isOpen = expanded.has(c.key)
          const isRenaming = renamingKey === c.key
          const isDeleting = deletingKey === c.key
          const isDrop = dropTarget === c.key
          return (
            <div key={c.key}>
              {isRenaming ? (
                <form
                  className="zotero-col-inline-form"
                  style={{ paddingLeft: `${8 + c.depth * 14}px` }}
                  onSubmit={e => void submitRename(e, c.key)}
                >
                  <input
                    autoFocus
                    value={renameText}
                    disabled={busy}
                    onChange={e => setRenameText(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Escape') {
                        e.stopPropagation()
                        setRenamingKey(null)
                      }
                    }}
                  />
                  <button type="submit" disabled={!renameText.trim() || busy} className="ico" title={t('Save')} aria-label={t('Save')}><Glyph name="check" /></button>
                  <button type="button" onClick={() => setRenamingKey(null)} aria-label={t('Cancel')}><CloseIcon size={11} /></button>
                </form>
              ) : isDeleting ? (
                <div
                  className="zotero-col-confirm"
                  style={{ marginLeft: `${Math.min(c.depth * 10, 24)}px` }}
                >
                  <div className="zotero-col-confirm-head">
                    <span className="name" title={c.name}>{t('Delete “{name}”?', { name: c.name })}</span>
                    {c.hasChildren && (
                      <span className="zotero-col-confirm-sub">{t('Includes sub-collections')}</span>
                    )}
                  </div>
                  <div className="zotero-col-confirm-btns">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void confirmDelete(c.key, false)}
                      title={t('Keep all papers in All papers')}
                    >
                      {busy ? t('Deleting…') : t('Delete collection only')}
                    </button>
                    <button
                      type="button"
                      className="danger"
                      disabled={busy}
                      onClick={() => void confirmDelete(c.key, true)}
                      title={t('Move papers inside (including sub-collections) to Trash')}
                    >
                      {busy ? t('Deleting…') : t('Delete collection & papers')}
                    </button>
                    <button type="button" className="cancel" disabled={busy} onClick={() => setDeletingKey(null)}>
                      {t('Cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <div
                  className={`zotero-col-row${isZoteroView && selectedCol === c.key ? ' active' : ''}${isDrop ? ' drop-over' : ''}`}
                  style={{ paddingLeft: `${6 + c.depth * 14}px` }}
                  onDragOver={e => handleDragOverCol(e, c.key)}
                  onDragLeave={() => dropTarget === c.key && setDropTarget(null)}
                  onDrop={e => void handleDropOnCol(e, c.key)}
                >
                  {c.hasChildren ? (
                    <button
                      type="button"
                      className={`zotero-col-caret${isOpen ? ' open' : ''}`}
                      onClick={() => toggleExpand(c.key)}
                      aria-expanded={isOpen}
                      aria-label={isOpen ? t('Collapse') : t('Expand')}
                    >
                      <ChevronRightIcon size={13} />
                    </button>
                  ) : (
                    <span className="zotero-col-spacer" aria-hidden="true" />
                  )}
                  <button
                    type="button"
                    className="zotero-col-pick"
                    onClick={() => onSelectCol(c.key)}
                    title={c.name}
                  >
                    <span className="name">{c.name}</span>
                    {c.numItems > 0 && <span className="count">{c.numItems}</span>}
                  </button>
                  <div className="zotero-col-actions">
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation()
                        setDeletingKey(null)
                        setRenamingKey(null)
                        setCreateName('')
                        expandKey(c.key)
                        setCreatingUnder(c.key)
                      }}
                      title={t('Add sub-collection')}
                      aria-label={t('Add sub-collection')}
                    >
                      <PlusIcon size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation()
                        setDeletingKey(null)
                        setCreatingUnder(undefined)
                        setRenameText(c.name)
                        setRenamingKey(c.key)
                      }}
                      title={t('Rename collection')}
                      aria-label={t('Rename collection')}
                    >
                      <EditIcon size={13} />
                    </button>
                    <button
                      type="button"
                      className="del"
                      onClick={e => {
                        e.stopPropagation()
                        setRenamingKey(null)
                        setCreatingUnder(undefined)
                        setDeletingKey(c.key)
                      }}
                      title={t('Delete collection (papers remain in All papers)')}
                      aria-label={t('Delete collection')}
                    >
                      <CloseIcon size={12} />
                    </button>
                  </div>
                </div>
              )}
              {creatingUnder === c.key && renderCreateForm(c.depth + 1)}
            </div>
          )
        })}

        {savedSearches.length > 0 && (
          <div className="zotero-side-section">
            <button
              type="button"
              className="zotero-side-sec-head"
              aria-expanded={savedOpen}
              onClick={() => setSavedOpen(o => !o)}
            >
              <ChevronRightIcon size={13} className={`zotero-sec-chev${savedOpen ? ' open' : ''}`} />
              <span>{t('Saved searches')}</span>
              <span className="count">{savedSearches.length}</span>
            </button>
            {savedOpen &&
              savedSearches.map(s => {
                const key = `${ZOTERO_SAVED_PREFIX}${s.id}`
                return (
                  <div key={s.id} className={`zotero-col-row${isZoteroView && selectedCol === key ? ' active' : ''}`}>
                    <span className="zotero-col-icon" aria-hidden="true"><SmartSearchIcon size={13} /></span>
                    <button type="button" className="zotero-col-pick" onClick={() => onSelectCol(key)} title={s.name}>
                      <span className="name">{s.name}</span>
                    </button>
                    <div className="zotero-col-actions">
                      <button
                        type="button"
                        className="del"
                        onClick={e => {
                          e.stopPropagation()
                          onDeleteSavedSearch(s.id)
                        }}
                        title={t('Delete saved search')}
                        aria-label={t('Delete saved search')}
                      >
                        <CloseIcon size={12} />
                      </button>
                    </div>
                  </div>
                )
              })}
          </div>
        )}

        {tagCounts.length > 0 && (
          <div className="zotero-side-section">
            <button
              type="button"
              className="zotero-side-sec-head"
              aria-expanded={tagsOpen}
              onClick={() => setTagsOpen(o => !o)}
            >
              <ChevronRightIcon size={13} className={`zotero-sec-chev${tagsOpen ? ' open' : ''}`} />
              <span>{t('Tags')}</span>
              <span className="count">{tagCounts.length}</span>
            </button>
            {tagsOpen && (
              <div className="zotero-tag-mgr">
                {tagCounts.length > 8 && (
                  <input
                    className="zotero-tag-filter"
                    value={tagFilter}
                    onChange={e => setTagFilter(e.target.value)}
                    placeholder={t('Filter tags…')}
                    spellCheck={false}
                  />
                )}
                <div className="zotero-tag-list">
                  {filteredTags.map(({ name, count }) => {
                    const active = activeTagSet.has(name.toLowerCase())
                    const color = tagColorOf(name, tagColors)
                    const isEd = editingTag === name
                    return (
                      <div key={name} className="zotero-tag-item-wrap">
                        <div className={`zotero-tag-row${active ? ' active' : ''}`}>
                          <button
                            type="button"
                            className="zotero-tag-pick"
                            onClick={() => onToggleTag(name)}
                            title={name}
                          >
                            <span
                              className="zotero-tag-dot"
                              style={color ? { background: color, borderColor: color } : undefined}
                              aria-hidden="true"
                            />
                            <span className="name">{name}</span>
                            <span className="count">{count}</span>
                          </button>
                          <button
                            type="button"
                            className="zotero-tag-more"
                            onClick={() => {
                              if (isEd) {
                                setEditingTag(null)
                              } else {
                                setEditingTag(name)
                                setRenameTagText(name)
                              }
                            }}
                            title={t('Tag options')}
                            aria-label={t('Tag options')}
                          >
                            <MoreIcon size={14} />
                          </button>
                        </div>
                        {isEd && (
                          <div className="zotero-tag-editor">
                            <div className="zotero-tag-swatches">
                              <button
                                type="button"
                                className={`zotero-swatch none${!color ? ' on' : ''}`}
                                onClick={() => onSetTagColor(name, null)}
                                title={t('No color')}
                                aria-label={t('No color')}
                              >
                                <CloseIcon size={12} />
                              </button>
                              {TAG_COLORS.map(hex => (
                                <button
                                  key={hex}
                                  type="button"
                                  className={`zotero-swatch${color === hex ? ' on' : ''}`}
                                  style={{ background: hex }}
                                  onClick={() => onSetTagColor(name, hex)}
                                  aria-label={hex}
                                />
                              ))}
                            </div>
                            <form
                              className="zotero-tag-rename-form"
                              onSubmit={e => {
                                e.preventDefault()
                                const clean = renameTagText.trim()
                                if (!clean || clean === name || tagBusy) return
                                setTagBusy(true)
                                void onRenameTag(name, clean)
                                  .then(() => setEditingTag(null))
                                  .catch(err => setColError(errorText(err)))
                                  .finally(() => setTagBusy(false))
                              }}
                            >
                              <input
                                value={renameTagText}
                                disabled={tagBusy}
                                onChange={e => setRenameTagText(e.target.value)}
                                spellCheck={false}
                              />
                              <button type="submit" disabled={tagBusy || !renameTagText.trim() || renameTagText.trim() === name} className="ico" title={t('Rename')} aria-label={t('Rename')}><Glyph name="check" /></button>
                            </form>
                            <button
                              type="button"
                              className="zotero-tag-del-btn"
                              disabled={tagBusy}
                              onClick={() => {
                                if (tagBusy) return
                                setTagBusy(true)
                                void onDeleteTag(name)
                                  .then(() => setEditingTag(null))
                                  .catch(err => setColError(errorText(err)))
                                  .finally(() => setTagBusy(false))
                              }}
                            >
                              {t('Delete tag from all papers')}
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="zotero-nav-sep" />
        <button
          className={`zotero-col zotero-trash-nav${isZoteroView && selectedCol === ZOTERO_TRASH_COL ? ' active' : ''}${dropTarget === ZOTERO_TRASH_COL ? ' drop-over danger' : ''}`}
          onClick={() => onSelectCol(ZOTERO_TRASH_COL)}
          onDragOver={e => handleDragOverCol(e, ZOTERO_TRASH_COL)}
          onDragLeave={() => dropTarget === ZOTERO_TRASH_COL && setDropTarget(null)}
          onDrop={e => void handleDropOnCol(e, ZOTERO_TRASH_COL)}
        >
          <span className="zotero-col-icon" aria-hidden="true"><TrashIcon size={13} /></span>
          <span className="name">{t('Trash')}</span>
        </button>
      </div>
      {(offlinePending > 0 || !offlineOnline) && (
        <div className={`zotero-offline-bar${!offlineOnline ? ' offline' : ''}`}>
          <span>
            {!offlineOnline
              ? t('Offline')
              : t('Pending sync ({n})', { n: offlinePending })}
          </span>
          {offlinePending > 0 && offlineOnline && (
            <button type="button" onClick={onSyncOffline} disabled={offlineSyncing} className="ico" title={offlineSyncing ? t('Syncing…') : t('Sync now')} aria-label={offlineSyncing ? t('Syncing…') : t('Sync now')}><Glyph name="refresh" busy={offlineSyncing} /></button>
          )}
        </div>
      )}
    </div>
  )
}

/** What stands where a paper's figure would be: its venue in a few letters. */
function shortVenue(venue: string | undefined, arxivId: string | null): string {
  const named = /\b(CVPR|ICCV|ECCV|WACV|ICLR|ICML|NeurIPS|NIPS|AAAI|IJCAI|ACL|EMNLP|NAACL|CoRL|RSS|ICRA|IROS|SIGGRAPH|TPAMI|IJCV|TMLR|JMLR|Nature|Science)\b/i.exec(venue ?? '')?.[1]
  return named ?? (arxivId || /arxiv/i.test(venue ?? '') ? 'arXiv' : 'PDF')
}

/** Height of a list row at a text size; `.zotero-items.virtual` in styles/library.css sets the same. */
const rowHeight = (compact: boolean, fz: number) => (compact ? 19 + 21 * fz : 44 + 40 * fz)

type CachedPage = { items: ZoteroItem[]; total: number; fetchedAt: number }

const ZOTERO_ITEMS_CACHE_KEY = 'openpaper.zotero.itemsCache.v2'
const ZOTERO_COMPACT_KEY = 'openpaper.zotero.compact.v1'
const ZOTERO_STALE_MS = 120_000
const zoteroMemCache = new Map<string, CachedPage>()
let zoteroDiskLoaded = false

function loadZoteroDiskCache() {
  if (zoteroDiskLoaded) return
  zoteroDiskLoaded = true
  try {
    const raw = JSON.parse(localStorage.getItem(ZOTERO_ITEMS_CACHE_KEY) ?? '{}') as Record<string, CachedPage>
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) {
        if (v && Array.isArray(v.items) && typeof v.total === 'number') {
          zoteroMemCache.set(k, v)
        }
      }
    }
  } catch {
    /* ignore corrupt cache */
  }
}

export function clearZoteroClientCache() {
  zoteroMemCache.clear()
  zoteroDiskLoaded = false
}

function saveZoteroDiskCache() {
  try {
    // Keep the 18 most recently used collection pages in localStorage and cap in-memory cache at 40.
    const sorted = [...zoteroMemCache.entries()].sort((a, b) => b[1].fetchedAt - a[1].fetchedAt)
    if (sorted.length > 40) {
      zoteroMemCache.clear()
      for (const [k, v] of sorted.slice(0, 40)) zoteroMemCache.set(k, v)
    }
    const entries = sorted
      .slice(0, 18)
      .map(([k, v]) => [k, { items: v.items.slice(0, 50), total: v.total, fetchedAt: v.fetchedAt }] as const)
    localStorage.setItem(ZOTERO_ITEMS_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    /* ignore storage quota */
  }
}

function zoteroCacheKey(userId: string, col: string | null, q: string): string {
  return `${userId}|${col ?? '*'}|${q.trim().toLowerCase()}`
}

function EditIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11.3 2.3a1.6 1.6 0 0 1 2.3 2.3L5.4 12.8 2.2 13.8l1-3.2 8.1-8.3Z" />
    </svg>
  )
}

function SearchSvg({ size = 13.5 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3.3 3.3" />
    </svg>
  )
}

function FilterSvg({ size = 13.5 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.2 3.2h11.6L9.4 8.4v4.1l-2.8 1.3V8.4L2.2 3.2Z" />
    </svg>
  )
}

function RefreshSvg({ size = 13.5 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13.2 8a5.2 5.2 0 1 1-1.35-3.5" />
      <path d="M13.5 2.5v2.7h-2.7" />
    </svg>
  )
}

function DetailedViewSvg({ size = 13.5 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="4.5" rx="1.2" />
      <rect x="2" y="9" width="12" height="4.5" rx="1.2" />
    </svg>
  )
}

function CompactViewSvg({ size = 13.5 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
    </svg>
  )
}

function DownloadSvg({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2.5v7.5M5 7.4 8 10.4l3-3M2.8 12.8h10.4" />
    </svg>
  )
}

/** Modal to edit Zotero item metadata, tags, collections, or move the item to Zotero Trash. */
function ZoteroItemEditDialog({
  item,
  collections,
  activeColKey,
  onSaved,
  onDeleted,
  onClose,
}: {
  item: ZoteroItem
  collections: ZoteroCollection[]
  activeColKey?: string | null
  onSaved: (updated: ZoteroItem) => void
  onDeleted: (itemKey: string) => void
  onClose: () => void
}) {
  useT()
  // As it was when it was opened: what differs from it was changed here.
  const [opened] = useState(item)
  const [title, setTitle] = useState(item.title)
  const [shortTitle, setShortTitle] = useState(item.shortTitle ?? '')
  const [year, setYear] = useState(item.year)
  const [doi, setDoi] = useState(item.doi)
  const [url, setUrl] = useState(item.url)
  const [tags, setTags] = useState<string[]>(item.tags)
  const [tagInput, setTagInput] = useState('')
  const [selectedCols, setSelectedCols] = useState<Set<string>>(() => new Set(item.collections))
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflictRemote, setConflictRemote] = useState<ZoteroItem | null>(null)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    box.current?.focus()
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const addTagsFromText = (raw: string) => {
    const parts = raw
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
    if (!parts.length) return
    setTags(prev => {
      const seen = new Set(prev.map(x => x.toLowerCase()))
      const next = [...prev]
      for (const p of parts) {
        if (!seen.has(p.toLowerCase())) {
          seen.add(p.toLowerCase())
          next.push(p)
        }
      }
      return next
    })
    setTagInput('')
  }

  const toggleCol = (key: string) => {
    setSelectedCols(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const submitSave = async (force = false) => {
    if (!title.trim() || saving || deleting) return
    const pendingTags = tagInput
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
    const finalTags = [...tags]
    const seen = new Set(finalTags.map(x => x.toLowerCase()))
    for (const p of pendingTags) {
      if (!seen.has(p.toLowerCase())) {
        seen.add(p.toLowerCase())
        finalTags.push(p)
      }
    }
    setSaving(true)
    setError(null)
    setConflictRemote(null)
    const patch = editOf(opened, {
      title: title.trim(),
      shortTitle: shortTitle.trim(),
      year: year.trim(),
      doi: doi.trim(),
      url: url.trim(),
      tags: finalTags,
      collections: [...selectedCols],
      force,
    })
    try {
      const updated = await inOrder(() => api.zoteroUpdateItem(item.key, patch))
      onSaved(updated)
    } catch (err) {
      const msg = errorText(err)
      if (msg.startsWith('CONFLICT::')) {
        try {
          const remote = JSON.parse(msg.slice('CONFLICT::'.length)) as ZoteroItem
          setConflictRemote(remote)
        } catch {
          setError(t('This item was modified in Zotero on another device.'))
        }
      } else if (isNetworkError(err)) {
        enqueueOfflineOp({ kind: 'updateItem', itemKey: item.key, patch })
        onSaved({
          ...item,
          title: patch.title ?? item.title,
          shortTitle: patch.shortTitle ?? item.shortTitle,
          year: patch.year ?? item.year,
          doi: patch.doi ?? item.doi,
          url: patch.url ?? item.url,
          tags: patch.tags ?? item.tags,
          collections: patch.collections ?? item.collections,
        })
      } else {
        setError(msg)
      }
    } finally {
      setSaving(false)
    }
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    await submitSave(false)
  }

  const inActiveCol =
    !!activeColKey && !isSpecialView(activeColKey) && item.collections.includes(activeColKey)

  const removeFromCollection = async () => {
    if (!inActiveCol || !activeColKey || saving || deleting) return
    setDeleting(true)
    setError(null)
    const patch = editOf(item, { collections: item.collections.filter(k => k !== activeColKey) })
    try {
      const updated = await inOrder(() => api.zoteroUpdateItem(item.key, patch))
      onSaved(updated)
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueOfflineOp({ kind: 'batchModify', input: { itemKeys: [item.key], removeCollection: activeColKey } })
        onSaved({ ...item, collections: patch.collections ?? item.collections })
      } else {
        setError(errorText(err))
        setDeleting(false)
        setConfirmDelete(false)
      }
    }
  }

  const remove = async () => {
    if (saving || deleting) return
    setDeleting(true)
    setError(null)
    try {
      await inOrder(() => api.zoteroDeleteItem(item.key))
      onDeleted(item.key)
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueOfflineOp({ kind: 'deleteItems', itemKeys: [item.key] })
        onDeleted(item.key)
      } else {
        setError(errorText(err))
        setDeleting(false)
        setConfirmDelete(false)
      }
    }
  }

  return (
    <div className="modal-back" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="modal zotero-edit-dialog" role="dialog" aria-modal="true" aria-labelledby="zotero-edit-title" ref={box} tabIndex={-1}>
        <div className="modal-head">
          <h2 id="zotero-edit-title">{t('Edit paper info')}</h2>
          <button className="modal-close" onClick={onClose} aria-label={t('Close')}>
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <p className="modal-sub">{t('Changes sync directly to your Zotero library.')}</p>

        <FirstPage docId={`zotero-${item.key.toLowerCase()}`} attachment={item.attachmentKey} large />
        <form className="zotero-edit-form" onSubmit={e => void save(e)}>
          <div className="field">
            <label htmlFor="ze-title">{t('Title')}</label>
            <input id="ze-title" value={title} onChange={e => setTitle(e.target.value)} required />
          </div>

          <div className="zotero-edit-grid">
            <div className="field">
              <label htmlFor="ze-short">{t('Short title')}</label>
              <input
                id="ze-short"
                value={shortTitle}
                onChange={e => setShortTitle(e.target.value)}
                placeholder={t('e.g. LoRA, FlashAttention')}
              />
            </div>
            <div className="field">
              <label htmlFor="ze-year">{t('Year / Date')}</label>
              <input id="ze-year" value={year} onChange={e => setYear(e.target.value)} placeholder="2025" />
            </div>
          </div>

          <div className="zotero-edit-grid">
            <div className="field">
              <label htmlFor="ze-doi">DOI</label>
              <input id="ze-doi" value={doi} onChange={e => setDoi(e.target.value)} placeholder="10.xxxx/..." spellCheck={false} />
            </div>
            <div className="field">
              <label htmlFor="ze-url">URL</label>
              <input id="ze-url" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://..." spellCheck={false} />
            </div>
          </div>

          <div className="field">
            <label htmlFor="ze-tag-input">{t('Tags')}</label>
            <div className="ze-tags-box">
              {tags.map(tag => (
                <span key={tag} className="ze-tag-chip">
                  {tag}
                  <button
                    type="button"
                    onClick={() => setTags(prev => prev.filter(x => x !== tag))}
                    aria-label={t('Remove')}
                  >
                    <CloseIcon size={12} />
                  </button>
                </span>
              ))}
              <input
                id="ze-tag-input"
                value={tagInput}
                onChange={e => setTagInput(e.target.value)}
                onKeyDown={e => {
                  if ((e.key === 'Enter' || e.key === ',') && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    addTagsFromText(tagInput)
                  } else if (e.key === 'Backspace' && !tagInput && tags.length > 0) {
                    setTags(prev => prev.slice(0, -1))
                  }
                }}
                onBlur={() => tagInput.trim() && addTagsFromText(tagInput)}
                placeholder={t('Add tag and press Enter…')}
                spellCheck={false}
              />
            </div>
          </div>

          {collections.length > 0 && (
            <div className="field">
              <span className="field-label">{t('Collections')}</span>
              <CollapsibleCollectionPicker
                collections={collections}
                selected={selectedCols}
                onToggle={toggleCol}
              />
            </div>
          )}

          {conflictRemote && (
            <div className="zotero-conflict-box" role="alert">
              <div className="zotero-conflict-title">{t('Sync conflict detected')}</div>
              <p className="zotero-conflict-desc">
                {t('This paper was updated in Zotero (v{v}) while you were editing.', { v: conflictRemote.version ?? '?' })}
              </p>
              <div className="zotero-conflict-diff">
                <div><strong>{t('Zotero version')}:</strong> {conflictRemote.title}</div>
                {conflictRemote.tags.length > 0 && (
                  <div className="zotero-conflict-tags">{conflictRemote.tags.join(', ')}</div>
                )}
              </div>
              <div className="zotero-conflict-actions">
                <button type="button" onClick={() => onSaved(conflictRemote)} disabled={saving}>
                  {t('Keep Zotero version')}
                </button>
                <button type="button" className="primary" onClick={() => void submitSave(true)} disabled={saving}>
                  {t('Overwrite with mine')}
                </button>
              </div>
            </div>
          )}

          {error && <div className="modal-error" role="alert">{error}</div>}

          <div className="ze-foot">
            <div className="ze-foot-left">
              {confirmDelete ? (
                <div className="storage-confirm ze-delete-choices">
                  {inActiveCol && (
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => void removeFromCollection()}
                      title={t('Remove only from this collection and keep in All papers')}
                    >
                      {deleting ? t('Removing…') : t('Remove from collection')}
                    </button>
                  )}
                  <button type="button" className="danger" disabled={deleting} onClick={() => void remove()}>
                    {deleting ? t('Deleting…') : t('Move to Trash')}
                  </button>
                  <button type="button" disabled={deleting} onClick={() => setConfirmDelete(false)}>
                    {t('Cancel')}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="danger-outline ico"
                  disabled={saving || deleting}
                  onClick={() => setConfirmDelete(true)} title={t('Delete paper')} aria-label={t('Delete paper')}><Glyph name="trash" /></button>
              )}
            </div>
            <div className="ze-foot-right">
              <button type="submit" className="primary ico" disabled={!title.trim() || saving || deleting} title={saving ? t('Saving…') : t('Save')} aria-label={saving ? t('Saving…') : t('Save')}><Glyph name="check" busy={saving} /></button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}

/** Main-area Zotero library paper list with multi-select, batch ops, drag-drop, smart views, dedup merge, and citations. */
export function ZoteroLibrary({
  config,
  collections,
  allItems,
  papers,
  recentIds,
  selectedCol,
  collectionName,
  savedSearches,
  activeTags,
  tagColors,
  refreshToken,
  busyPdf,
  onOpenSettings,
  onAddPdf,
  onImported,
  onOpenExisting,
  onRead,
  onItemUpdated,
  onItemDeleted,
  onBatchMutated,
  onBatchDeleted,
  onToggleTag,
  onClearTags,
  onSaveSearch,
  onDeleteSavedSearch,
  onComparePapers,
  search: activeQuery,
  onSearch: setActiveQuery,
  onForceRefreshAll,
  onMergedDuplicates,
  renderLocalOnly,
}: {
  config: ZoteroConfig | null
  collections: ZoteroCollection[]
  allItems: ZoteroItem[]
  papers: Meta[]
  recentIds: string[]
  selectedCol: string | null
  collectionName: string | null
  savedSearches: SavedSearch[]
  activeTags: string[]
  tagColors: Record<string, string>
  refreshToken: number
  busyPdf: boolean
  onOpenSettings: () => void
  onAddPdf: () => void
  onImported: (result: ZoteroImportResult) => void
  onOpenExisting: (docId: string, inNewTab?: boolean) => void
  onRead: (id: string, read: boolean) => void
  onItemUpdated?: (docId: string, title: string, updated?: ZoteroItem) => void
  onItemDeleted?: (docId: string) => void
  onBatchMutated?: (updatedItems?: ZoteroItem[]) => void
  onBatchDeleted?: (docIds: string[]) => void
  onToggleTag: (tag: string) => void
  onClearTags: () => void
  onSaveSearch: (search: SavedSearch) => void
  onDeleteSavedSearch: (id: string) => void
  onComparePapers?: (items: ZoteroItem[]) => void
  /** Shared with the search field of the sidebar. */
  search: string
  onSearch: (query: string) => void
  onForceRefreshAll?: () => Promise<void> | void
  onMergedDuplicates?: (primary: ZoteroItem, trashKeys: string[]) => void
  /** Renders the "Not in Zotero" view (papers kept only on this Mac). */
  renderLocalOnly?: () => React.ReactNode
}) {
  useT()
  loadZoteroDiskCache()
  const connected = !!config?.keyHint && !!config.settings.userId
  const userId = config?.settings.userId ?? ''
  const [query, setQuery] = useState(activeQuery)
  useEffect(() => setQuery(activeQuery), [activeQuery])
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [yearMin, setYearMin] = useState('')
  const [yearMax, setYearMax] = useState('')
  const [readFilter, setReadFilter] = useState<ReadFilter>('all')
  const [savingSearchOpen, setSavingSearchOpen] = useState(false)
  const [saveSearchName, setSaveSearchName] = useState('')
  const { uiFont } = useAppearance()
  const [compact, setCompact] = useState<boolean>(() => {
    try {
      return localStorage.getItem(ZOTERO_COMPACT_KEY) === '1'
    } catch {
      return false
    }
  })
  const virtRowH = rowHeight(compact, uiFont)
  const toggleCompact = (next: boolean) => {
    setCompact(next)
    try {
      localStorage.setItem(ZOTERO_COMPACT_KEY, next ? '1' : '0')
    } catch {
      /* ignore */
    }
  }
  const [editing, setEditing] = useState<ZoteroItem | null>(null)
  const [trashBusy, setTrashBusy] = useState<string | null>(null)
  const [confirmPermKey, setConfirmPermKey] = useState<string | null>(null)
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set())
  const lastSelectAnchor = useRef<string | null>(null)
  const [batchMenu, setBatchMenu] = useState<null | 'col' | 'tag' | 'cite' | 'delete'>(null)
  const [batchTagInput, setBatchTagInput] = useState('')
  const [batchBusy, setBatchBusy] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<number | null>(null)
  const [citeItemKey, setCiteItemKey] = useState<string | null>(null)
  const [citekeyFmt, setCitekeyFmt] = useState<CitekeyFormat>(loadCitekeyFormat)
  const [primaryByGroup, setPrimaryByGroup] = useState<Record<string, string>>({})
  const [mergingGroup, setMergingGroup] = useState<string | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const [visRange, setVisRange] = useState<[number, number]>([0, 120])

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => {
      setToast(null)
      toastTimer.current = null
    }, 2400)
  }, [])
  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current)
    }
  }, [])

  const isTrash = selectedCol === ZOTERO_TRASH_COL
  const isUnfiled = selectedCol === ZOTERO_UNFILED_COL
  const isDuplicates = selectedCol === ZOTERO_DUPLICATES_COL
  const savedSearchId = selectedCol?.startsWith(ZOTERO_SAVED_PREFIX)
    ? selectedCol.slice(ZOTERO_SAVED_PREFIX.length)
    : null
  const activeSavedSearch = useMemo(
    () => (savedSearchId ? savedSearches.find(s => s.id === savedSearchId) ?? null : null),
    [savedSearchId, savedSearches]
  )
  const isLocalOnly = selectedCol === ZOTERO_LOCAL_COL
  const isSmart = isUnfiled || isDuplicates || isLocalOnly || !!activeSavedSearch
  const hasLocalFilters = activeTags.length > 0 || !!yearMin.trim() || !!yearMax.trim() || readFilter !== 'all'

  const initialCache =
    connected && !isSmart ? zoteroMemCache.get(zoteroCacheKey(userId, selectedCol, activeQuery)) : undefined
  const [items, setItems] = useState<ZoteroItem[]>(() => initialCache?.items ?? [])
  const [total, setTotal] = useState(() => initialCache?.total ?? 0)
  const [loading, setLoading] = useState(false)
  const [importing, setImporting] = useState<string | null>(null)
  const [importStage, setImportStage] = useState<string | null>(null)
  const [itemError, setItemError] = useState<{ key: string; text: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const reqSeq = useRef(0)
  const lastRefresh = useRef(refreshToken)
  const allItemsRef = useRef(allItems)
  allItemsRef.current = allItems

  const byId = useMemo(() => new Map(papers.map(p => [p.id, p])), [papers])
  const colNameByKey = useMemo(() => new Map(collections.map(c => [c.key, c.name])), [collections])
  const duplicateGroups = useMemo(
    () => (isDuplicates ? findDuplicateGroups(allItems) : []),
    [isDuplicates, allItems]
  )

  // Clear selection and popovers when switching views.
  useEffect(() => {
    setSelectedKeys(new Set())
    lastSelectAnchor.current = null
    setBatchMenu(null)
    setCiteItemKey(null)
  }, [selectedCol])

  // Close open citation or batch popovers on outside click / Escape.
  useEffect(() => {
    if (!citeItemKey && !batchMenu) return
    const onDown = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null
      if (citeItemKey && !el?.closest('.zotero-cite-wrap')) setCiteItemKey(null)
      if (batchMenu && !el?.closest('.zotero-batch-bar')) setBatchMenu(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCiteItemKey(null)
        setBatchMenu(null)
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [citeItemKey, batchMenu])

  const filterLocally = useCallback(
    (list: ZoteroItem[]) => {
      const q = activeQuery.trim().toLowerCase()
      const compactQ = q.replace(/[\s\-_:./]+/g, '')
      const tokens = q.split(/\s+/).filter(Boolean)
      const minY = yearMin.trim() ? Number(yearMin.trim()) : NaN
      const maxY = yearMax.trim() ? Number(yearMax.trim()) : NaN
      const reqTags = activeTags.map(x => x.toLowerCase())
      const matched = list.filter(it => {
        if (reqTags.length) {
          const itemTagSet = new Set(it.tags.map(x => x.toLowerCase()))
          for (const rt of reqTags) {
            if (!itemTagSet.has(rt)) return false
          }
        }
        if (Number.isFinite(minY) || Number.isFinite(maxY)) {
          const yr = Number((it.year || '').match(/\d{4}/)?.[0] ?? NaN)
          if (!Number.isFinite(yr)) return false
          if (Number.isFinite(minY) && yr < minY) return false
          if (Number.isFinite(maxY) && yr > maxY) return false
        }
        if (readFilter !== 'all') {
          const meta = byId.get(`zotero-${it.key.toLowerCase()}`)
          const isRead = !!meta?.read
          if (readFilter === 'read' && !isRead) return false
          if (readFilter === 'unread' && isRead) return false
        }
        if (q) {
          const rawHay = [
            it.shortTitle ?? '',
            it.title,
            it.publicationTitle ?? '',
            it.authors.join(' '),
            it.year,
            it.doi,
            it.arxivId ?? '',
            it.tags.join(' '),
          ]
            .join(' ')
            .toLowerCase()
          const compactHay = rawHay.replace(/[\s\-_:./]+/g, '')
          const allTokensMatch = tokens.every(tok => {
            if (rawHay.includes(tok)) return true
            const ct = tok.replace(/[\s\-_:./]+/g, '')
            return ct.length > 0 && compactHay.includes(ct)
          })
          if (!allTokensMatch) return false
        }
        return true
      })
      if (!q) return matched
      // Rank short-title and title hits above incidental matches in venue/authors/tags.
      const rankItem = (it: ZoteroItem): number => {
        const st = (it.shortTitle ?? '').trim().toLowerCase()
        const stCompact = st.replace(/[\s\-_:./]+/g, '')
        const title = it.title.trim().toLowerCase()
        const titleCompact = title.replace(/[\s\-_:./]+/g, '')
        if (st && (st === q || (compactQ && stCompact === compactQ))) return 0
        if (st && (st.startsWith(q) || (compactQ && stCompact.startsWith(compactQ)))) return 1
        if (st && (st.includes(q) || (compactQ && stCompact.includes(compactQ)))) return 2
        if (title === q || (compactQ && titleCompact === compactQ)) return 3
        if (title.startsWith(q) || (compactQ && titleCompact.startsWith(compactQ))) return 4
        if (title.includes(q) || (compactQ && titleCompact.includes(compactQ))) return 5
        return 6
      }
      return [...matched].sort((a, b) => rankItem(a) - rankItem(b))
    },
    [activeQuery, yearMin, yearMax, activeTags, readFilter, byId]
  )

  // Compute the visible item list for normal collections, smart views, and local filters.
  const listedItems = useMemo(() => {
    if (isDuplicates) return []
    if (isUnfiled) {
      return filterLocally(allItems.filter(it => it.collections.length === 0))
    }
    if (activeSavedSearch) {
      return filterLocally(allItems.filter(it => matchesSavedSearch(it, activeSavedSearch, byId)))
    }
    if ((hasLocalFilters || activeQuery.trim()) && !isTrash && allItems.length > 0) {
      const scoped =
        selectedCol && !isSpecialView(selectedCol)
          ? allItems.filter(it => it.collections.includes(selectedCol))
          : allItems
      const localMatches = filterLocally(scoped)
      if (!activeQuery.trim() || hasLocalFilters) return localMatches
      // Merge extra Zotero server hits (e.g., abstract/fulltext/note matches) after local title/shortTitle hits.
      const seen = new Set(localMatches.map(it => it.key))
      const extras = items.filter(it => !seen.has(it.key))
      return extras.length ? [...localMatches, ...extras] : localMatches
    }
    if (selectedCol !== null || activeQuery.trim()) return items
    const rank = new Map<string, number>()
    recentIds.forEach((id, i) => rank.set(id, i))
    if (rank.size === 0) return items

    const presentIds = new Set(items.map(it => `zotero-${it.key.toLowerCase()}`))
    const extras: ZoteroItem[] = []
    for (const id of recentIds) {
      if (presentIds.has(id)) continue
      const meta = byId.get(id)
      if (!meta || !id.startsWith('zotero-')) continue
      const key = id.slice('zotero-'.length).toUpperCase()
      extras.push({
        key,
        title: meta.title,
        authors: [],
        year: '',
        itemType: 'journalArticle',
        doi: '',
        url: '',
        arxivId: null,
        tags: [],
        collections: [],
        attachmentKey: null,
        attachmentFilename: null,
        hasLocalPdf: false,
        hasCloudPdf: false,
        dateModified: '',
      })
      presentIds.add(id)
    }

    const combined = extras.length ? [...extras, ...items] : [...items]
    const origIdx = new Map(combined.map((it, i) => [it.key, i]))
    combined.sort((a, b) => {
      const ra = rank.get(`zotero-${a.key.toLowerCase()}`)
      const rb = rank.get(`zotero-${b.key.toLowerCase()}`)
      if (ra !== undefined && rb !== undefined) return ra - rb
      if (ra !== undefined) return -1
      if (rb !== undefined) return 1
      return (origIdx.get(a.key) ?? 0) - (origIdx.get(b.key) ?? 0)
    })
    return combined
  }, [
    isDuplicates,
    isUnfiled,
    activeSavedSearch,
    hasLocalFilters,
    isTrash,
    allItems,
    items,
    selectedCol,
    activeQuery,
    recentIds,
    byId,
    filterLocally,
  ])

  // A page of the list comes without the PDFs that are not in Zotero's own storage; the library knows them.
  const displayItems = useMemo(() => {
    const byKey = new Map(allItems.map(it => [it.key, it]))
    return listedItems.map(it => {
      const known = byKey.get(it.key)
      if (!known?.attachmentKey || known.attachmentKey === it.attachmentKey) return it
      const { attachmentKey, attachmentFilename, hasLocalPdf, hasCloudPdf } = known
      return { ...it, attachmentKey, attachmentFilename, hasLocalPdf, hasCloudPdf }
    })
  }, [listedItems, allItems])

  // Virtualize large libraries (80+ visible papers) so 5,000+ paper collections scroll at 60fps.
  useEffect(() => {
    if (isDuplicates || displayItems.length <= 80) {
      setVisRange([0, Math.max(120, displayItems.length)])
      return
    }
    const listEl = listRef.current
    const scroller = listEl?.closest('.main') as HTMLElement | null
    if (!listEl || !scroller) return
    const rowH = virtRowH
    const overscan = 16
    let raf = 0
    const compute = () => {
      raf = 0
      const listRect = listEl.getBoundingClientRect()
      const scrollerRect = scroller.getBoundingClientRect()
      const listTop = listRect.top - scrollerRect.top + scroller.scrollTop
      const viewTop = Math.max(0, scroller.scrollTop - listTop)
      const viewBot = Math.max(0, scroller.scrollTop + scroller.clientHeight - listTop)
      const start = Math.max(0, Math.floor(viewTop / rowH) - overscan)
      const end = Math.min(displayItems.length, Math.ceil(viewBot / rowH) + overscan)
      setVisRange(prev => (prev[0] === start && prev[1] === end ? prev : [start, end]))
    }
    const schedule = () => {
      if (!raf) raf = window.requestAnimationFrame(compute)
    }
    compute()
    scroller.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      if (raf) window.cancelAnimationFrame(raf)
    }
  }, [displayItems.length, virtRowH, isDuplicates])

  const loadItems = useCallback(
    async (col: string | null, q: string, start: number, silent = false) => {
      if (!connected || isSmart) return
      const seq = ++reqSeq.current
      if (!silent) setLoading(true)
      setError(null)
      try {
        const page = await api.zoteroItems(col, q || null, start, 40)
        if (seq !== reqSeq.current) return
        setTotal(page.total)
        setItems(prev => {
          const next = start === 0 ? page.items : [...prev, ...page.items]
          zoteroMemCache.set(zoteroCacheKey(userId, col, q), {
            items: next,
            total: page.total,
            fetchedAt: Date.now(),
          })
          if (start === 0 && !q.trim()) saveZoteroDiskCache()
          return next
        })
      } catch (e) {
        if (seq === reqSeq.current) setError(errorText(e))
      } finally {
        if (seq === reqSeq.current) setLoading(false)
      }
    },
    [connected, userId, isSmart]
  )

  useEffect(() => {
    if (!connected) {
      setItems([])
      setTotal(0)
      return
    }
    if (isSmart) return
    const forced = refreshToken !== lastRefresh.current
    lastRefresh.current = refreshToken
    const key = zoteroCacheKey(userId, selectedCol, activeQuery)
    const cached = zoteroMemCache.get(key)
    if (cached && !forced) {
      setItems(cached.items)
      setTotal(cached.total)
      setError(null)
      if (Date.now() - cached.fetchedAt > ZOTERO_STALE_MS) {
        void loadItems(selectedCol, activeQuery, 0, true)
      }
      return
    }
    // A collection not shown before starts from the library that is here already.
    const here = !cached && !isTrash && !activeQuery.trim() ? allItemsRef.current.filter(it => !selectedCol || it.collections.includes(selectedCol)) : []
    if (!cached) {
      setItems(here.slice(0, 40))
      setTotal(here.length)
    }
    void loadItems(selectedCol, activeQuery, 0, !!cached || here.length > 0)
  }, [connected, userId, selectedCol, activeQuery, refreshToken, loadItems, isSmart, isTrash])

  const peekKey = usePeekKey()
  const peekOf = (item: ZoteroItem): Peeked => ({
    key: item.key,
    title: item.title,
    authors: item.authors,
    where: [item.publicationTitle ?? '', item.year],
    docId: `zotero-${item.key.toLowerCase()}`,
    attachment: item.attachmentKey,
    arxivId: item.arxivId,
    open: () => void openOrImport(item, false),
  })
  const openOrImport = async (item: ZoteroItem, forceResync = false, inNewTab = false) => {
    const docId = `zotero-${item.key.toLowerCase()}`
    if (!forceResync && byId.has(docId)) {
      onOpenExisting(docId, inNewTab)
      return
    }
    if (importing) return
    setImporting(item.key)
    setImportStage('downloading')
    setItemError(null)
    setError(null)
    try {
      const res = await api.zoteroImport(item, stage => setImportStage(stage))
      onImported(res)
    } catch (e) {
      const msg = errorText(e)
      setItemError({ key: item.key, text: msg })
      setError(msg)
    } finally {
      setImporting(null)
      setImportStage(null)
    }
  }

  const stageLabel = (stage: string | null) => {
    if (stage === 'downloading') return t('Downloading PDF…')
    if (stage === 'parsing') return t('Reading PDF…')
    if (stage === 'annotations') return t('Syncing notes…')
    return t('Opening…')
  }

  const toggleSelectItem = (key: string, shiftKey: boolean) => {
    setSelectedKeys(prev => {
      const next = new Set(prev)
      if (shiftKey && lastSelectAnchor.current) {
        const keys = displayItems.map(it => it.key)
        const a = keys.indexOf(lastSelectAnchor.current)
        const b = keys.indexOf(key)
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a < b ? [a, b] : [b, a]
          for (let i = lo; i <= hi; i++) next.add(keys[i]!)
          return next
        }
      }
      if (next.has(key)) next.delete(key)
      else next.add(key)
      lastSelectAnchor.current = key
      return next
    })
  }

  const selectedItems = useMemo(
    () => displayItems.filter(it => selectedKeys.has(it.key)),
    [displayItems, selectedKeys]
  )
  // Kept with the other hooks, above the "not connected" return: React needs the same hooks every render.
  const commonSelectedTags = useMemo(() => {
    const counts = new Map<string, number>()
    for (const it of selectedItems) {
      for (const tag of it.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name)
  }, [selectedItems])

  const handleCopyCite = async (list: ZoteroItem[], style: CiteStyle) => {
    if (!list.length) return
    const text =
      style === 'bibtex'
        ? formatBibtexBatch(list.map(zoteroToCitation), citekeyFmt)
        : list.map(it => formatCitation(zoteroToCitation(it), style, citekeyFmt)).join('\n\n')
    await copyToClipboard(text)
    setCiteItemKey(null)
    setBatchMenu(null)
    showToast(t('Copied {style} citation', { style: style.toUpperCase() }))
  }

  const handleExportBib = async (list: ZoteroItem[], baseName: string) => {
    if (!list.length) return
    const content = formatBibtexBatch(list.map(zoteroToCitation), citekeyFmt)
    const slug =
      baseName
        .toLowerCase()
        .replace(/[^a-z0-9\uac00-\ud7a3]+/gi, '-')
        .replace(/^-|-$/g, '') || 'readdikulus-library'
    try {
      const saved = await api.saveTextFile(`${slug}.bib`, content, 'bib')
      setBatchMenu(null)
      if (saved) showToast(t('Exported {n} papers to .bib', { n: list.length }))
    } catch (e) {
      setError(errorText(e))
    }
  }

  const runBatchModify = async (
    input: {
      addCollection?: string | null
      removeCollection?: string | null
      addTags?: string[]
      removeTags?: string[]
    },
    successMsg: string
  ) => {
    const keys = [...selectedKeys]
    if (!keys.length || batchBusy) return
    setBatchBusy(true)
    setError(null)
    const payload = { itemKeys: keys, ...input }
    try {
      const updated = await inOrder(() => api.zoteroBatchModify(payload))
      zoteroMemCache.clear()
      setBatchMenu(null)
      setSelectedKeys(new Set())
      onBatchMutated?.(updated)
      showToast(successMsg)
    } catch (e) {
      if (isNetworkError(e)) {
        enqueueOfflineOp({ kind: 'batchModify', input: payload })
        setBatchMenu(null)
        setSelectedKeys(new Set())
        showToast(t('Saved offline — will sync when reconnected'))
      } else {
        setError(errorText(e))
      }
    } finally {
      setBatchBusy(false)
    }
  }

  /** One change to Zotero takes one collection to add and one to remove. */
  const runBatchCollections = async (add: string[], remove: string[]) => {
    const keys = [...selectedKeys]
    if (!keys.length || batchBusy) return
    setBatchBusy(true)
    setError(null)
    let offline = false
    try {
      for (let i = 0; i < Math.max(add.length, remove.length); i++) {
        const input = { itemKeys: keys, addCollection: add[i] ?? null, removeCollection: remove[i] ?? null }
        try {
          onBatchMutated?.(await inOrder(() => api.zoteroBatchModify(input)))
        } catch (e) {
          if (!isNetworkError(e)) throw e
          enqueueOfflineOp({ kind: 'batchModify', input })
          offline = true
        }
      }
      setBatchMenu(null)
      setSelectedKeys(new Set())
      showToast(offline ? t('Saved offline — will sync when reconnected') : t('Changed the collections of {n} papers', { n: keys.length }))
    } catch (e) {
      setError(errorText(e))
    } finally {
      zoteroMemCache.clear()
      setBatchBusy(false)
    }
  }

  const runBatchDelete = async () => {
    const keys = [...selectedKeys]
    if (!keys.length || batchBusy) return
    setBatchBusy(true)
    setError(null)
    const docIds = keys.map(k => `zotero-${k.toLowerCase()}`)
    try {
      await inOrder(() => api.zoteroBatchDelete(keys))
      zoteroMemCache.clear()
      setItems(prev => prev.filter(it => !selectedKeys.has(it.key)))
      setTotal(n => Math.max(0, n - keys.length))
      setBatchMenu(null)
      setSelectedKeys(new Set())
      onBatchDeleted?.(docIds)
      showToast(t('Moved {n} papers to Trash', { n: keys.length }))
    } catch (e) {
      if (isNetworkError(e)) {
        enqueueOfflineOp({ kind: 'deleteItems', itemKeys: keys })
        setItems(prev => prev.filter(it => !selectedKeys.has(it.key)))
        setBatchMenu(null)
        setSelectedKeys(new Set())
        onBatchDeleted?.(docIds)
        showToast(t('Saved offline — will sync when reconnected'))
      } else {
        setError(errorText(e))
      }
    } finally {
      setBatchBusy(false)
    }
  }

  const [refreshingDups, setRefreshingDups] = useState(false)
  const mergeDuplicateGroup = async (groupId: string, groupItems: ZoteroItem[]) => {
    if (mergingGroup || groupItems.length < 2) return
    const primaryKey = primaryByGroup[groupId] ?? groupItems[0]!.key
    const primary = groupItems.find(it => it.key === primaryKey) ?? groupItems[0]!
    const others = groupItems.filter(it => it.key !== primary.key)
    const patch = editOf(primary, buildMergedPatch(primary, others))
    const trashKeys = others.map(o => o.key)
    setMergingGroup(groupId)
    setError(null)
    try {
      const updated = await inOrder(() => api.zoteroMergeDuplicates(primary.key, trashKeys, patch))
      zoteroMemCache.clear()
      if (onMergedDuplicates) {
        onMergedDuplicates(updated, trashKeys)
      } else {
        onItemUpdated?.(`zotero-${updated.key.toLowerCase()}`, updated.title, updated)
        onBatchDeleted?.(trashKeys.map(k => `zotero-${k.toLowerCase()}`))
      }
      showToast(t('Merged {n} duplicates', { n: groupItems.length }))
    } catch (e) {
      if (isNetworkError(e)) {
        // As one: deleting the others by themselves would take their translations and marks along.
        enqueueOfflineOp({ kind: 'mergeDuplicates', primaryKey: primary.key, trashKeys, patch })
        onBatchDeleted?.(trashKeys.map(k => `zotero-${k.toLowerCase()}`))
        showToast(t('Saved offline — will sync when reconnected'))
      } else {
        setError(errorText(e))
      }
    } finally {
      setMergingGroup(null)
    }
  }

  const submitSaveSearch = (e: React.FormEvent) => {
    e.preventDefault()
    const clean = saveSearchName.trim()
    if (!clean) return
    const next: SavedSearch = {
      id: Date.now().toString(36),
      name: clean,
      query: query.trim() || activeQuery.trim(),
      tags: [...activeTags],
      yearMin: yearMin.trim(),
      yearMax: yearMax.trim(),
      readFilter,
      collectionKey: selectedCol && !isSpecialView(selectedCol) ? selectedCol : null,
    }
    onSaveSearch(next)
    setSavingSearchOpen(false)
    setSaveSearchName('')
    showToast(t('Saved search “{name}”', { name: clean }))
  }

  if (!connected) {
    return (
      <div className="zotero-empty">
        <div className="zotero-empty-icon">
          <ZoteroIcon size={32} />
        </div>
        <h2>{t('Connect your Zotero library')}</h2>
        <p>
          {t('Browse your Zotero collections, open PDFs directly from local storage or Zotero Cloud, and keep highlights and notes synced in both directions.')}
        </p>
        <button className="primary" onClick={onOpenSettings}>
          {t('Open Zotero settings')}
        </button>
      </div>
    )
  }

  const restoreTrashed = async (itemKey: string) => {
    if (trashBusy) return
    setTrashBusy(`restore:${itemKey}`)
    setError(null)
    try {
      await api.zoteroRestoreItem(itemKey)
      setItems(prev => {
        const next = prev.filter(it => it.key !== itemKey)
        zoteroMemCache.clear()
        return next
      })
      setTotal(n => Math.max(0, n - 1))
      onItemUpdated?.(`zotero-${itemKey.toLowerCase()}`, '')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setTrashBusy(null)
    }
  }

  const deletePermanently = async (itemKey: string) => {
    if (trashBusy) return
    setTrashBusy(`del:${itemKey}`)
    setConfirmPermKey(null)
    setError(null)
    try {
      await api.zoteroDeleteItemPermanently(itemKey)
      setItems(prev => {
        const next = prev.filter(it => it.key !== itemKey)
        zoteroMemCache.clear()
        return next
      })
      setTotal(n => Math.max(0, n - 1))
      onItemDeleted?.(`zotero-${itemKey.toLowerCase()}`)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setTrashBusy(null)
    }
  }

  const emptyAllTrash = async () => {
    if (trashBusy) return
    setTrashBusy('empty')
    setConfirmEmptyTrash(false)
    setError(null)
    try {
      await api.zoteroEmptyTrash()
      setItems([])
      setTotal(0)
      zoteroMemCache.clear()
      onItemUpdated?.('', '')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setTrashBusy(null)
    }
  }

  const viewTitle = isTrash
    ? t('Trash')
    : isUnfiled
      ? t('Unfiled items')
      : isDuplicates
        ? t('Duplicate items')
        : activeSavedSearch
          ? activeSavedSearch.name
          : (collectionName ?? t('All papers'))

  const shownCount = isDuplicates
    ? duplicateGroups.length
    : isSmart || hasLocalFilters || (!!activeQuery.trim() && !isTrash && allItems.length > 0)
      ? displayItems.length
      : total

  const exportTargetItems =
    selectedCol && !isSpecialView(selectedCol) && !activeQuery.trim() && !hasLocalFilters && allItems.length > 0
      ? allItems.filter(it => it.collections.includes(selectedCol))
      : displayItems

  const reasonLabel = (r: DuplicateReason) =>
    r === 'doi' ? t('Same DOI') : r === 'arxiv' ? t('Same arXiv ID') : t('Same title')

  if (isLocalOnly && renderLocalOnly) return <>{renderLocalOnly()}</>

  return (
    <div className="zotero-library-view">
      <div className="zotero-lib-head">
        <div className="zotero-lib-title">
          <h1>{viewTitle}</h1>
          <span
            className="zotero-count"
            title={!isTrash && !isDuplicates && config?.localStorageFound ? t('Local Zotero storage connected') : undefined}
          >
            {isDuplicates
              ? t('{n} duplicate groups', { n: duplicateGroups.length })
              : loading && !displayItems.length && !isSmart
                ? t('Loading…')
                : shownCount.toLocaleString()}
          </span>
        </div>
        {!isDuplicates && (
          <div className="zotero-toolbar">
            <form
              className="zotero-search"
              onSubmit={e => {
                e.preventDefault()
                setActiveQuery(query.trim())
              }}
            >
              <SearchSvg />
              <input
                value={query}
                onChange={e => {
                  setQuery(e.target.value)
                  if (!e.target.value.trim() && activeQuery) setActiveQuery('')
                }}
                placeholder={t('Filter by title, author or year')}
                spellCheck={false}
                aria-label={t('Search Zotero library')}
              />
              {activeQuery && (
                <button
                  type="button"
                  className="zotero-search-clear"
                  onClick={() => {
                    setQuery('')
                    setActiveQuery('')
                  }}
                  title={t('Clear')}
                  aria-label={t('Clear')}
                >
                  <CloseIcon size={11} />
                </button>
              )}
            </form>
            {!isTrash && (
              <button
                type="button"
                className={`zotero-filter-toggle zotero-icon-btn${filtersOpen || hasLocalFilters ? ' on' : ''}`}
                aria-pressed={filtersOpen}
                onClick={() => setFiltersOpen(o => !o)}
                title={t('Filter by year, read status, or save search')}
                aria-label={t('Filters')}
              >
                <FilterSvg />
                {hasLocalFilters && <span className="zotero-filter-dot" aria-hidden="true" />}
              </button>
            )}
            <div className="seg-control zotero-view-toggle" role="group" aria-label={t('View density')}>
              <button
                type="button"
                className={`icon-seg${!compact ? ' on' : ''}`}
                aria-pressed={!compact}
                onClick={() => toggleCompact(false)}
                title={t('Detailed')}
                aria-label={t('Detailed')}
              >
                <DetailedViewSvg />
              </button>
              <button
                type="button"
                className={`icon-seg${compact ? ' on' : ''}`}
                aria-pressed={compact}
                onClick={() => toggleCompact(true)}
                title={t('Compact')}
                aria-label={t('Compact')}
              >
                <CompactViewSvg />
              </button>
            </div>
            <button
              type="button"
              className={`zotero-refresh zotero-icon-btn${loading ? ' spinning' : ''}`}
              onClick={() => {
                // The whole library, so that filters and the sidebar follow too; the list on screen comes with it.
                if (!isSmart) setLoading(true)
                if (onBatchMutated) onBatchMutated()
                else void loadItems(selectedCol, activeQuery, 0)
              }}
              disabled={loading}
              title={t('Refresh')}
              aria-label={t('Refresh')}
            >
              <RefreshSvg />
            </button>
          </div>
        )}
        <div className="zotero-head-actions">
          {isDuplicates && onForceRefreshAll && (
            <button
              type="button"
              className={`zotero-refresh-btn${refreshingDups ? ' spinning' : ''} ico`}
              disabled={refreshingDups || !!mergingGroup}
              onClick={() => {
                setRefreshingDups(true)
                setError(null)
                void Promise.resolve(onForceRefreshAll()).finally(() => setRefreshingDups(false))
              }}
              title={t('Refresh duplicate scan from Zotero')} aria-label={refreshingDups ? t('Refreshing…') : t('Refresh')}><Glyph name="refresh" busy={refreshingDups} /></button>
          )}
          {!isTrash && !isDuplicates && exportTargetItems.length > 0 && (
            <button
              type="button"
              className="zotero-export-bib-btn zotero-icon-btn"
              onClick={() => void handleExportBib(exportTargetItems, viewTitle)}
              title={t('Export visible papers as BibTeX (.bib)')}
              aria-label={t('Export visible papers as BibTeX (.bib)')}
            >
              <DownloadSvg size={14} />
            </button>
          )}
          {activeSavedSearch && (
            <button
              type="button"
              className="danger-outline ico"
              onClick={() => onDeleteSavedSearch(activeSavedSearch.id)} title={t('Delete saved search')} aria-label={t('Delete saved search')}><Glyph name="trash" /></button>
          )}
          {isTrash ? (
            confirmEmptyTrash ? (
              <div className="storage-confirm">
                <button type="button" className="danger zotero-empty-trash-btn" disabled={!!trashBusy} onClick={() => void emptyAllTrash()}>
                  {trashBusy === 'empty' ? t('Deleting…') : t('Confirm empty trash')}
                </button>
                <button type="button" disabled={!!trashBusy} onClick={() => setConfirmEmptyTrash(false)}>
                  {t('Cancel')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="danger-outline zotero-empty-trash-btn"
                disabled={!!trashBusy || total === 0}
                onClick={() => setConfirmEmptyTrash(true)}
              >
                {trashBusy === 'empty' ? t('Deleting…') : t('Empty trash')}
              </button>
            )
          ) : (
            <button className="primary zotero-add-pdf-btn" onClick={onAddPdf} disabled={busyPdf} title={t('Add PDF to Zotero')}>
              <PlusIcon size={13} />
              {t('Add PDF')}
            </button>
          )}
        </div>
      </div>

      {!isTrash && !isDuplicates && (filtersOpen || activeTags.length > 0) && (
        <div className="zotero-filter-bar">
          {filtersOpen && (
            <div className="zotero-filter-controls">
              <div className="zotero-year-range">
                <span>{t('Year')}</span>
                <input
                  value={yearMin}
                  onChange={e => setYearMin(e.target.value.replace(/[^\d]/g, '').slice(0, 4))}
                  placeholder={t('From')}
                  aria-label={t('Year from')}
                />
                <span>–</span>
                <input
                  value={yearMax}
                  onChange={e => setYearMax(e.target.value.replace(/[^\d]/g, '').slice(0, 4))}
                  placeholder={t('To')}
                  aria-label={t('Year to')}
                />
              </div>
              <div className="seg-control zotero-read-seg" role="group" aria-label={t('Read status')}>
                {(['all', 'unread', 'read'] as const).map(rf => (
                  <button
                    key={rf}
                    type="button"
                    className={readFilter === rf ? 'on' : ''}
                    onClick={() => setReadFilter(rf)}
                  >
                    {rf === 'all' ? t('All') : rf === 'read' ? t('Read') : t('Unread')}
                  </button>
                ))}
              </div>
              {hasLocalFilters && (
                <button
                  type="button"
                  className="link ico"
                  onClick={() => {
                    setYearMin('')
                    setYearMax('')
                    setReadFilter('all')
                    onClearTags()
                  }} title={t('Reset filters')} aria-label={t('Reset filters')}><Glyph name="undo" /></button>
              )}
              {!activeSavedSearch && (hasLocalFilters || activeQuery.trim() || query.trim()) && (
                savingSearchOpen ? (
                  <form className="zotero-save-search-form" onSubmit={submitSaveSearch}>
                    <input
                      autoFocus
                      value={saveSearchName}
                      onChange={e => setSaveSearchName(e.target.value)}
                      placeholder={t('Saved search name…')}
                      onKeyDown={e => e.key === 'Escape' && setSavingSearchOpen(false)}
                    />
                    <button type="submit" className="primary ico" disabled={!saveSearchName.trim()} title={t('Save')} aria-label={t('Save')}><Glyph name="check" /></button>
                    <button type="button" onClick={() => setSavingSearchOpen(false)} aria-label={t('Cancel')}><CloseIcon size={11} /></button>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="zotero-save-search-btn"
                    onClick={() => {
                      setSaveSearchName(query.trim() || activeQuery.trim() || activeTags.join(' + ') || '')
                      setSavingSearchOpen(true)
                    }}
                  >
                    {t('Save search')}
                  </button>
                )
              )}
            </div>
          )}
          {activeTags.length > 0 && (
            <div className="zotero-active-tags">
              {activeTags.map(tag => {
                const c = tagColorOf(tag, tagColors)
                return (
                  <span
                    key={tag}
                    className="zotero-active-tag-chip"
                    style={c ? { borderColor: c, background: `${c}18`, color: c } : undefined}
                  >
                    {c && <span className="zotero-tag-dot" style={{ background: c, borderColor: c }} />}
                    {tag}
                    <button type="button" onClick={() => onToggleTag(tag)} aria-label={t('Remove')}><CloseIcon size={10} /></button>
                  </span>
                )
              })}
            </div>
          )}
        </div>
      )}

      {toast && <div className="zotero-toast" role="status">{toast}</div>}
      {error && <div className="error" role="alert">{error}</div>}

      {isDuplicates ? (
        <div className="zotero-dup-list">
          {duplicateGroups.length === 0 ? (
            <Blank icon="check" title={t('No duplicate papers found')} />
          ) : (
            duplicateGroups.map(group => {
              const primaryKey = primaryByGroup[group.id] ?? group.items[0]!.key
              const busyMerge = mergingGroup === group.id
              return (
                <div key={group.id} className="zotero-dup-card">
                  <div className="zotero-dup-head">
                    <span className="zotero-dup-reason">{reasonLabel(group.reason)}</span>
                    <span className="zotero-dup-count">{t('{n} copies', { n: group.items.length })}</span>
                    <button
                      type="button"
                      className="primary"
                      disabled={!!mergingGroup}
                      onClick={() => void mergeDuplicateGroup(group.id, group.items)}
                    >
                      {busyMerge ? t('Merging…') : t('Merge into selected')}
                    </button>
                  </div>
                  <div className="zotero-dup-items">
                    {group.items.map(it => {
                      const isPrimary = it.key === primaryKey
                      const colNames = it.collections
                        .map(k => colNameByKey.get(k))
                        .filter((x): x is string => !!x)
                      return (
                        <label key={it.key} className={`zotero-dup-row${isPrimary ? ' primary-pick' : ''}`}>
                          <input
                            type="radio"
                            name={`dup-${group.id}`}
                            checked={isPrimary}
                            onChange={() => setPrimaryByGroup(prev => ({ ...prev, [group.id]: it.key }))}
                          />
                          <div className="zotero-dup-body">
                            <div className="zotero-dup-title">
                              <span>{it.title}</span>
                              {isPrimary && <span className="zotero-dup-keep">{t('Keep')}</span>}
                            </div>
                            <div className="zotero-item-meta">
                              {it.authors.length > 0 && <span>{it.authors.slice(0, 3).join(', ')}</span>}
                              {it.year && <span> · {it.year}</span>}
                              {it.doi && <span> · DOI: {it.doi}</span>}
                              {it.hasLocalPdf && <span className="zotero-src local">{t('Local PDF')}</span>}
                              {!it.hasLocalPdf && it.hasCloudPdf && <span className="zotero-src">{t('Zotero Cloud PDF')}</span>}
                            </div>
                            {(colNames.length > 0 || it.tags.length > 0) && (
                              <div className="zotero-tags">
                                {colNames.map(cn => (
                                  <span key={cn} className="zotero-tag">{cn}</span>
                                ))}
                                {it.tags.map(tag => (
                                  <span key={tag} className="zotero-tag">{tag}</span>
                                ))}
                              </div>
                            )}
                          </div>
                        </label>
                      )
                    })}
                  </div>
                </div>
              )
            })
          )}
        </div>
      ) : (
        <>
          {(() => {
            const virtualized = displayItems.length > 80
            const startIdx = virtualized ? Math.min(visRange[0], displayItems.length) : 0
            const endIdx = virtualized ? Math.min(visRange[1], displayItems.length) : displayItems.length
            const visibleItems = virtualized ? displayItems.slice(startIdx, endIdx) : displayItems
            return (
          <ul ref={listRef} className={`zotero-items${compact ? ' compact' : ''}${selectedKeys.size > 0 ? ' selecting' : ''}${virtualized ? ' virtual' : ''}`}>
            {virtualized && startIdx > 0 && (
              <li className="zotero-virt-spacer" style={{ height: startIdx * virtRowH }} aria-hidden="true" />
            )}
            {visibleItems.map(item => {
              const docId = `zotero-${item.key.toLowerCase()}`
              const localMeta = byId.get(docId)
              const busy = importing === item.key
              const isSelected = selectedKeys.has(item.key)
              const canOpen = !isTrash
              const hasShort = !!item.shortTitle && item.shortTitle.trim().toLowerCase() !== item.title.trim().toLowerCase()
              return (
                <li
                  key={item.key}
                  className={`zotero-item${localMeta?.read ? ' read' : ''}${isSelected ? ' selected' : ''}${peekKey === item.key ? ' peeked' : ''}`}
                  draggable={!isTrash}
                  onDragStart={e => {
                    if (isTrash) return
                    const keys = selectedKeys.has(item.key) ? [...selectedKeys] : [item.key]
                    const payload = { keys, fromCol: selectedCol && !isSpecialView(selectedCol) ? selectedCol : null }
                    activeDragPayload = payload
                    const serialized = JSON.stringify(payload)
                    e.dataTransfer.setData(ZOTERO_DRAG_MIME, serialized)
                    e.dataTransfer.setData('text/plain', serialized)
                    e.dataTransfer.effectAllowed = 'copyMove'
                  }}
                  onDragEnd={() => {
                    activeDragPayload = null
                  }}
                  onClick={e => {
                    if (isTrash) return
                    const target = e.target as HTMLElement
                    if (target.closest('button, input, a, .zotero-cite-pop')) return
                    if (e.metaKey || e.ctrlKey || e.shiftKey || selectedKeys.size > 0) {
                      e.preventDefault()
                      toggleSelectItem(item.key, e.shiftKey)
                    } else if (!window.getSelection()?.toString()) {
                      peek(peekOf(item))
                    }
                  }}
                  onDoubleClick={e => {
                    if (!isTrash && !importing && !(e.target as HTMLElement).closest('button, input, a, .zotero-cite-pop')) void openOrImport(item, false)
                  }}
                  data-peek={isTrash ? undefined : item.key}
                >
                  {!isTrash && (
                    <label className="zotero-sel-wrap" onClick={e => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        className="zotero-sel-cb"
                        checked={isSelected}
                        onChange={e => toggleSelectItem(item.key, (e.nativeEvent as MouseEvent).shiftKey)}
                        aria-label={t('Select paper')}
                      />
                    </label>
                  )}
                  {!compact && <FirstPage docId={docId} attachment={item.attachmentKey} mark={shortVenue(item.publicationTitle, item.arxivId)} />}
                  <div className="zotero-item-body">
                    <button
                      className="zotero-item-title-btn"
                      disabled={isTrash || !canOpen || (!!importing && !busy)}
                      onClick={e => {
                        if (isTrash) return
                        if (e.shiftKey) {
                          e.preventDefault()
                          toggleSelectItem(item.key, true)
                          return
                        }
                        void openOrImport(item, false, e.metaKey || e.ctrlKey)
                      }}
                    >
                      <span className="zotero-title-text">{item.title}</span>
                      {hasShort && (
                        <span className="zotero-short-title" title={item.shortTitle}>{item.shortTitle}</span>
                      )}
                    </button>
                    {!compact && (
                      <>
                        <div className="zotero-item-meta">
                          {item.authors.length > 0 && (
                            <span className="zotero-authors">{item.authors.slice(0, 3).join(', ')}{item.authors.length > 3 ? ' et al.' : ''}</span>
                          )}
                          {item.publicationTitle && <span className="zotero-venue">{item.publicationTitle}</span>}
                          {item.tags.slice(0, 3).map(tag => {
                            const c = tagColorOf(tag, tagColors)
                            return (
                              <button
                                key={tag}
                                type="button"
                                className="zotero-tag"
                                onClick={e => {
                                  e.stopPropagation()
                                  onToggleTag(tag)
                                }}
                                title={t('Filter by tag')}
                              >
                                {c && <span className="zotero-tag-dot" style={{ background: c, borderColor: c }} />}
                                {tag}
                              </button>
                            )
                          })}
                          {item.tags.length > 3 && (
                            <span className="zotero-tag-rest" title={item.tags.slice(3).join(', ')}>+{item.tags.length - 3}</span>
                          )}
                        </div>
                      </>
                    )}
                    {itemError?.key === item.key && (
                      <div className="zotero-item-error" role="alert">{itemError.text}</div>
                    )}
                  </div>
                  {!isTrash && (
                    <div className="zotero-item-side">
                      {busy ? (
                        <span className="zotero-item-busy"><span className="working-spin" aria-hidden="true" />{stageLabel(importStage)}</span>
                      ) : (
                        <>
                          {localMeta?.read ? (
                            <span className="zotero-state read" title={t('Read')}><CheckIcon size={13} /></span>
                          ) : localMeta ? (
                            <span className="zotero-state" title={t('Downloaded locally')} />
                          ) : null}
                          <span className="zotero-item-year">{item.year}</span>
                        </>
                      )}
                    </div>
                  )}
                  <div className={`zotero-item-actions${isTrash ? ' always' : ''}${citeItemKey === item.key ? ' held' : ''}`}>
                    {isTrash ? (
                      <>
                        <button
                          type="button"
                          className="ico"
                          disabled={!!trashBusy}
                          onClick={() => void restoreTrashed(item.key)} title={trashBusy === `restore:${item.key}` ? t('Restoring…') : t('Restore')} aria-label={trashBusy === `restore:${item.key}` ? t('Restoring…') : t('Restore')}><Glyph name="undo" busy={trashBusy === `restore:${item.key}`} /></button>
                        {confirmPermKey === item.key ? (
                          <div className="storage-confirm">
                            <button
                              type="button"
                              className="danger"
                              disabled={!!trashBusy}
                              onClick={() => void deletePermanently(item.key)}
                            >
                              {t('Confirm delete')}
                            </button>
                            <button type="button" disabled={!!trashBusy} onClick={() => setConfirmPermKey(null)}>
                              {t('Cancel')}
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="danger-outline ico"
                            disabled={!!trashBusy}
                            onClick={() => setConfirmPermKey(item.key)} title={t('Delete permanently')} aria-label={t('Delete permanently')}><Glyph name="trash" /></button>
                        )}
                      </>
                    ) : (
                      <>
                        {localMeta && (
                          <button
                            className={`zotero-edit-btn zotero-read-btn${localMeta.read ? ' on' : ''}`}
                            onClick={() => onRead(docId, !localMeta.read)}
                            aria-pressed={!!localMeta.read}
                            title={localMeta.read ? t('Mark as unread') : t('Mark as read')}
                            aria-label={localMeta.read ? t('Mark as unread') : t('Mark as read')}
                          >
                            <CheckIcon size={14} />
                          </button>
                        )}
                        <div className="zotero-cite-wrap">
                          <button
                            type="button"
                            className={`zotero-edit-btn${citeItemKey === item.key ? ' on' : ''}`}
                            onClick={() => setCiteItemKey(cur => (cur === item.key ? null : item.key))}
                            title={t('Copy citation')}
                            aria-label={t('Copy citation')}
                          >
                            <CiteIcon size={13} />
                          </button>
                          {citeItemKey === item.key && (
                            <div
                              ref={el => {
                                if (el && el.getBoundingClientRect().bottom > window.innerHeight - 16) el.classList.add('up')
                              }}
                              className="zotero-cite-pop"
                              role="menu"
                            >
                              <button type="button" role="menuitem" onClick={() => void handleCopyCite([item], 'bibtex')}>
                                <Glyph name="quote" size={15} />
                                {t('Copy BibTeX')}
                              </button>
                              <div className="dock-cite-styles" role="group" aria-label={t('Copy citation')}>
                                {CITE_STYLES.filter(st => st.id !== 'bibtex').map(st => (
                                  <button key={st.id} type="button" onClick={() => void handleCopyCite([item], st.id)}>{st.label}</button>
                                ))}
                              </div>
                              <div className="zotero-cite-sep" />
                              <div className="zotero-cite-keyfmt">
                                <span>{t('Citekey')}</span>
                                <select
                                  value={citekeyFmt}
                                  onChange={e => {
                                    const next = e.target.value as CitekeyFormat
                                    setCitekeyFmt(next)
                                    saveCitekeyFormat(next)
                                  }}
                                >
                                  {CITEKEY_FORMATS.map(f => (
                                    <option key={f.id} value={f.id}>{f.example}</option>
                                  ))}
                                </select>
                              </div>
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          className="zotero-edit-btn"
                          onClick={() => setEditing(item)}
                          title={t('Edit paper info, tags, or delete')}
                          aria-label={t('Edit paper info')}
                        >
                          <EditIcon size={13} />
                        </button>
                        {localMeta && (
                          <button
                            type="button"
                            className="zotero-edit-btn"
                            onClick={() => void openOrImport(item, true)}
                            disabled={!!importing}
                            title={t('Reload PDF and pull Zotero annotations')}
                            aria-label={t('Re-sync')}
                          >
                            <RefreshSvg size={13} />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </li>
              )
            })}
            {virtualized && endIdx < displayItems.length && (
              <li className="zotero-virt-spacer" style={{ height: (displayItems.length - endIdx) * virtRowH }} aria-hidden="true" />
            )}
            {!loading && displayItems.length === 0 && (
              <li className="zotero-none">{t('No papers found in this view')}</li>
            )}
          </ul>
            )
          })()}

          {!isSmart && !hasLocalFilters && items.length < total && (
            <div className="zotero-more">
              <button onClick={() => void loadItems(selectedCol, activeQuery, items.length)} disabled={loading}>
                {loading ? t('Loading…') : t('Load more')}
              </button>
            </div>
          )}
        </>
      )}

      {selectedKeys.size > 0 && !isTrash && !isDuplicates && (
        <div className="zotero-batch-bar" role="toolbar" aria-label={t('Batch actions')}>
          <span className="zotero-batch-count">{t('{n} selected', { n: selectedKeys.size })}</span>
          <button
            type="button"
            className="zotero-batch-link ico"
            onClick={() => setSelectedKeys(new Set(displayItems.map(it => it.key)))} title={t('Select all')} aria-label={t('Select all')}><Glyph name="selectAll" /></button>
          <span className="dock-sep" aria-hidden="true" />

          {onComparePapers && selectedItems.length >= 2 && selectedItems.length <= 6 && (
            <button
              type="button"
              className="zotero-batch-btn zotero-batch-compare ico"
              disabled={batchBusy}
              onClick={() => {
                setBatchMenu(null)
                onComparePapers(selectedItems)
              }}
              title={t('Generate an AI comparative survey across selected papers')} aria-label={t('Compare with AI')}><CompareIcon size={15} /></button>
          )}

          <div className="zotero-batch-pop-wrap">
            <button
              type="button"
              className={`zotero-batch-btn${batchMenu === 'col' ? ' on' : ''} ico-menu`}
              disabled={batchBusy}
              onClick={() => setBatchMenu(cur => (cur === 'col' ? null : 'col'))} title={t('Collection')} aria-label={t('Collection')}><Glyph name="folder" />
<ChevronDownIcon size={11} /></button>
            {batchMenu === 'col' && (
              <div className="zotero-batch-pop with-cols">
                <div className="zotero-cite-pop-head">{t('Collections')}</div>
                <BatchCollections collections={collections} items={selectedItems} busy={batchBusy} onApply={(add, remove) => void runBatchCollections(add, remove)} />
              </div>
            )}
          </div>

          <div className="zotero-batch-pop-wrap">
            <button
              type="button"
              className={`zotero-batch-btn${batchMenu === 'tag' ? ' on' : ''} ico-menu`}
              disabled={batchBusy}
              onClick={() => setBatchMenu(cur => (cur === 'tag' ? null : 'tag'))} title={t('Tags')} aria-label={t('Tags')}><Glyph name="tag" />
<ChevronDownIcon size={11} /></button>
            {batchMenu === 'tag' && (
              <div className="zotero-batch-pop">
                <form
                  className="zotero-batch-tag-form"
                  onSubmit={e => {
                    e.preventDefault()
                    const parts = batchTagInput.split(',').map(s => s.trim()).filter(Boolean)
                    if (!parts.length) return
                    setBatchTagInput('')
                    void runBatchModify(
                      { addTags: parts },
                      t('Added tag to {n} papers', { n: selectedKeys.size })
                    )
                  }}
                >
                  <input
                    autoFocus
                    value={batchTagInput}
                    onChange={e => setBatchTagInput(e.target.value)}
                    placeholder={t('Add tag…')}
                    spellCheck={false}
                  />
                  <button type="submit" className="primary ico" disabled={!batchTagInput.trim() || batchBusy} title={t('Add')} aria-label={t('Add')}><Glyph name="check" /></button>
                </form>
                {commonSelectedTags.length > 0 && (
                  <>
                    <div className="zotero-cite-pop-head">{t('Remove tag')}</div>
                    <div className="zotero-batch-tag-rem">
                      {commonSelectedTags.slice(0, 12).map(tag => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() =>
                            void runBatchModify(
                              { removeTags: [tag] },
                              t('Removed tag “{tag}”', { tag })
                            )
                          }
                        >
                          <CloseIcon size={9} /> {tag}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="zotero-batch-pop-wrap">
            <button
              type="button"
              className={`zotero-batch-btn${batchMenu === 'cite' ? ' on' : ''} ico-menu`}
              disabled={batchBusy}
              onClick={() => setBatchMenu(cur => (cur === 'cite' ? null : 'cite'))} title={t('Cite / .bib')} aria-label={t('Cite / .bib')}><Glyph name="quote" />
<ChevronDownIcon size={11} /></button>
            {batchMenu === 'cite' && (
              <div className="zotero-batch-pop">
                <button
                  type="button"
                  className="zotero-batch-pop-item primary-item"
                  onClick={() => void handleExportBib(selectedItems, `${viewTitle}-selected`)}
                >
                  <Glyph name="download" size={15} />
                  {t('Export .bib file…')}
                </button>
                <button type="button" className="zotero-batch-pop-item" onClick={() => void handleCopyCite(selectedItems, 'bibtex')}>
                  <Glyph name="quote" size={15} />
                  {t('Copy BibTeX')}
                </button>
                <div className="dock-cite-styles" role="group" aria-label={t('Copy citation')}>
                  {CITE_STYLES.filter(st => st.id !== 'bibtex').map(st => (
                    <button key={st.id} type="button" onClick={() => void handleCopyCite(selectedItems, st.id)}>{st.label}</button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="zotero-batch-pop-wrap">
            <button
              type="button"
              className={`zotero-batch-btn danger${batchMenu === 'delete' ? ' on' : ''} ico-menu`}
              disabled={batchBusy}
              onClick={() => setBatchMenu(cur => (cur === 'delete' ? null : 'delete'))} title={t('Delete')} aria-label={t('Delete')}><Glyph name="trash" />
<ChevronDownIcon size={11} /></button>
            {batchMenu === 'delete' && (
              <div className="zotero-batch-pop">
                {selectedCol && !isSpecialView(selectedCol) && (
                  <button
                    type="button"
                    className="zotero-batch-pop-item"
                    onClick={() =>
                      void runBatchModify(
                        { removeCollection: selectedCol },
                        t('Removed {n} papers from collection', { n: selectedKeys.size })
                      )
                    }
                  >
                    <Glyph name="folder" size={15} />
                    {t('Remove from collection')}
                  </button>
                )}
                <button
                  type="button"
                  className="zotero-batch-pop-item danger"
                  onClick={() => void runBatchDelete()}
                >
                  <Glyph name="trash" size={15} />
                  {t('Move to Trash')}
                  <b>{selectedKeys.size}</b>
                </button>
              </div>
            )}
          </div>
          <span className="dock-sep" aria-hidden="true" />
          <button
            type="button"
            className="zotero-batch-link ico"
            onClick={() => {
              setSelectedKeys(new Set())
              setBatchMenu(null)
            }} title={t('Clear')} aria-label={t('Clear')}><Glyph name="close" /></button>
        </div>
      )}

      {editing && (
        <ZoteroItemEditDialog
          item={editing}
          collections={collections}
          activeColKey={selectedCol}
          onClose={() => setEditing(null)}
          onSaved={updated => {
            setEditing(null)
            const staysInCol =
              !selectedCol || isSpecialView(selectedCol) || updated.collections.includes(selectedCol)
            setItems(prev => {
              const next = staysInCol
                ? prev.map(it => (it.key === updated.key ? updated : it))
                : prev.filter(it => it.key !== updated.key)
              zoteroMemCache.clear()
              zoteroMemCache.set(zoteroCacheKey(userId, selectedCol, activeQuery), {
                items: next,
                total: staysInCol ? total : Math.max(0, total - 1),
                fetchedAt: Date.now(),
              })
              saveZoteroDiskCache()
              return next
            })
            if (!staysInCol) setTotal(n => Math.max(0, n - 1))
            onItemUpdated?.(`zotero-${updated.key.toLowerCase()}`, updated.title, updated)
          }}
          onDeleted={itemKey => {
            setEditing(null)
            setItems(prev => {
              const next = prev.filter(it => it.key !== itemKey)
              zoteroMemCache.clear()
              zoteroMemCache.set(zoteroCacheKey(userId, selectedCol, activeQuery), {
                items: next,
                total: Math.max(0, total - 1),
                fetchedAt: Date.now(),
              })
              saveZoteroDiskCache()
              return next
            })
            setTotal(n => Math.max(0, n - 1))
            onItemDeleted?.(`zotero-${itemKey.toLowerCase()}`)
          }}
        />
      )}
    </div>
  )
}
