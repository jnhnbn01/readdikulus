import { CloseIcon } from './Icons'
import { t } from './i18n'
import type { DialogsState } from './useDialogs'
import type { NoticesState } from './useNotices'
import type { PaperState } from './usePaper'
import type { PaperLoaderState } from './usePaperLoader'
import type { TabsState } from './useTabs'

/** What went wrong, with the ways out of it. */
export function ErrorNotice({
  notices,
  tabs,
  paper,
  dialogs,
  loader,
}: {
  notices: NoticesState
  tabs: TabsState
  paper: PaperState
  dialogs: DialogsState
  loader: PaperLoaderState
}) {
  const { dismissedStatusErr, error, setDismissedStatusErr, setError } = notices
  const { view } = tabs
  const { doc, mode, status } = paper
  const { setSettingsTab } = dialogs
  const { open, refetchDocSource, reloadingDoc, startFailed } = loader

  const activeStatusErr = status?.error && status.error !== dismissedStatusErr ? status.error : null
  const activeErr = error ?? activeStatusErr
  if (!activeErr) return null
  const low = activeErr.toLowerCase()
  const looksLlm = /(model|key|cli|claude|codex|gemini|openai|antigravity|rate|limit|quota|401|429|api|auth|timeout)/.test(low)
  const looksZotero = /(zotero|webdav|collection|storage|attachment)/.test(low)
  return (
    <div className="error error-recovery" role="alert">
      <div className="error-recovery-text">{activeErr}</div>
      <div className="error-recovery-actions">
        {view === 'doc' && doc && (
          <>
            <button
              type="button"
              onClick={() => {
                setError(null)
                setDismissedStatusErr(null)
                // Only a translation that failed is started again.
                void open(doc.id, startFailed.current || !error, mode)
              }}
            >
              {t('Retry')}
            </button>
            <button
              type="button"
              disabled={reloadingDoc}
              onClick={() => {
                setError(null)
                setDismissedStatusErr(null)
                void refetchDocSource(doc.id)
              }}
            >
              {t('Re-fetch original paper')}
            </button>
          </>
        )}
        {looksLlm && (
          <button type="button" onClick={() => setSettingsTab('model')}>
            {t('Model settings')}
          </button>
        )}
        {looksZotero && (
          <button type="button" onClick={() => setSettingsTab('zotero')}>
            {t('Zotero settings')}
          </button>
        )}
        <button type="button" onClick={() => setSettingsTab('general')}>
          {t('Diagnostics')}
        </button>
        <button
          type="button"
          className="error-dismiss"
          onClick={() => {
            if (error) setError(null)
            if (status?.error) setDismissedStatusErr(status.error)
          }}
          aria-label={t('Dismiss')}
        >
          <CloseIcon size={12} />
        </button>
      </div>
    </div>
  )
}
