import { api, arxivIdOf, errorText } from './api'
import { ArxivIcon, BibtexIcon, PaperViewIcon } from './AppIcons'
import { copyToClipboard } from './citations'
import { t } from './i18n'
import { CheckIcon, ExternalIcon } from './Icons'
import type { AnnotationsState } from './useAnnotations'
import type { DialogsState } from './useDialogs'
import type { DockMenusState } from './useDockMenus'
import type { NoticesState } from './useNotices'
import type { OpenPapersState } from './useOpenPapers'
import type { PaperState } from './usePaper'
import type { PaperLoaderState } from './usePaperLoader'
import type { SplitViewState } from './useSplitView'
import type { ZoteroLibraryState } from './useZoteroLibrary'

/** Refreshing one paper: its annotations, its text or PDF, its translation, and how it is translated. */
export function DockRefreshMenu({
  side, notices, paper, split, dialogs, marks, loader, dock,
}: {
  side: 'left' | 'right'
  notices: NoticesState
  paper: PaperState
  split: SplitViewState
  dialogs: DialogsState
  marks: AnnotationsState
  loader: PaperLoaderState
  dock: DockMenusState
}) {
  const { annSyncing, flashAnnUndo } = notices
  const { doc, mode, setPdfReload, setPdfReloadR } = paper
  const { inPdf, pdfPane, secondary } = split
  const { setGlossaryTarget, setPromptFeedbackTarget } = dialogs
  const { syncAnnotations, zoteroLink } = marks
  const { open, refetchDocSource, reloadDocComponents, reloadingDoc } = loader
  const { setDockPop } = dock
  if (!doc) return null

  const isRight = side === 'right'
  const busy = isRight ? secondary.reloading : reloadingDoc
  return (
    <div className="dock-refresh-pop dock-floating-pop" role="menu">
      <button
        type="button"
        role="menuitem"
        disabled={annSyncing || (!isRight && !zoteroLink)}
        onClick={() => {
          setDockPop(null)
          const id = isRight ? secondary.docId : doc.id
          if (id) void syncAnnotations(id, false).then(flashAnnUndo)
        }}
      >
        <b>{annSyncing ? t('Syncing annotations…') : t('Sync annotations')}</b>
        <span>
          {!isRight && !zoteroLink
            ? t('Add this paper to Zotero to sync its highlights and notes')
            : t('Sends highlights and notes to Zotero and brings in what changed there')}
        </span>
      </button>
      {inPdf || pdfPane[side] ? (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            setDockPop(null)
            if (isRight) setPdfReloadR(n => n + 1)
            else setPdfReload(n => n + 1)
          }}
        >
          <b>{t('Reload PDF')}</b>
          <span>{t('Opens the PDF file again at this spot')}</span>
        </button>
      ) : (
        // These rebuild the text view; the PDF shows the file itself.
        <>
          <button
            type="button"
            role="menuitem"
            disabled={busy}
            onClick={() => {
              setDockPop(null)
              if (isRight) void secondary.reloadComponents()
              else void reloadDocComponents(doc.id)
            }}
          >
            <b>{t('Reload components')}</b>
            <span>{t('Refreshes figures, math, and formatting while keeping translations')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={busy}
            onClick={() => {
              setDockPop(null)
              if (isRight) void secondary.refetchSource()
              else void refetchDocSource(doc.id)
            }}
          >
            <b>{t('Re-fetch original paper')}</b>
            <span>{t('Syncs annotations first, then downloads the original paper fresh from source')}</span>
          </button>
        </>
      )}
      <button
        type="button"
        role="menuitem"
        disabled={busy}
        onClick={() => {
          setDockPop(null)
          if (isRight) {
            void secondary.retranslate()
          } else {
            void (async () => {
              if (zoteroLink) await syncAnnotations(doc.id, true)
              await open(doc.id, 'redo', mode)
            })()
          }
        }}
      >
        <b>{t('Retranslate with current model')}</b>
        <span>{t('Reloads components first, then retranslates from scratch')}</span>
      </button>
      <div className="dock-refresh-sep" />
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          setDockPop(null)
          setGlossaryTarget(side)
        }}
      >
        <b>{t('Paper glossary…')}</b>
        <span>{t('Lock consistent translations for domain terms')}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          setDockPop(null)
          setPromptFeedbackTarget(side)
        }}
      >
        <b>{t('Prompt feedback…')}</b>
        <span>{t('Tune translation style & rules')}</span>
      </button>
    </div>
  )
}

/** Citing one paper: BibTeX, a formatted reference, or its link. */
export function DockCiteMenu({
  side, notices, paper, split, zotero, marks, dock, opener,
}: {
  side: 'left' | 'right'
  notices: NoticesState
  paper: PaperState
  split: SplitViewState
  zotero: ZoteroLibraryState
  marks: AnnotationsState
  dock: DockMenusState
  opener: OpenPapersState
}) {
  const { flashAnnUndo } = notices
  const { doc } = paper
  const { inPdf, pdfPane, secondary } = split
  const { allZoteroItems } = zotero
  const { zoteroLink } = marks
  const { bibtexState, copiedCiteStyle, copyBibtex, copyFormattedCitation, linkCopied, setDockPop, setLinkCopied } = dock
  const { openWeb } = opener

  const targetDoc = side === 'right' ? secondary.doc : doc
  if (!targetDoc) return null
  const targetArxivId = arxivIdOf(targetDoc.id)
  const zKey = targetDoc.id.startsWith('zotero-') ? targetDoc.id.slice('zotero-'.length).toUpperCase() : null
  const zItem =
    (zKey && allZoteroItems.find(it => it.key.toUpperCase() === zKey)) ||
    (side === 'left' && zoteroLink && allZoteroItems.find(it => it.key === zoteroLink.itemKey)) ||
    null
  const effectiveArxiv = targetArxivId ?? zItem?.arxivId ?? null
  const shareUrl = effectiveArxiv
    ? `https://arxiv.org/abs/${effectiveArxiv}`
    : zItem?.url || (zItem?.doi ? `https://doi.org/${zItem.doi}` : targetDoc.source.startsWith('http') ? targetDoc.source : null)
  return (
    <div className="dock-refresh-pop dock-cite-pop dock-floating-pop" role="menu">
      <button
        type="button"
        role="menuitem"
        className={`dock-refresh-link${bibtexState === 'copied' ? ' copied' : ''}`}
        disabled={bibtexState === 'copying'}
        onClick={() => void copyBibtex(targetDoc.id)}
      >
        <span className="dock-refresh-link-left">
          <BibtexIcon size={14} />
          <span>
            {bibtexState === 'copied'
              ? t('BibTeX copied')
              : bibtexState === 'copying'
                ? t('Copying BibTeX…')
                : t('Copy BibTeX')}
          </span>
        </span>
        <span aria-hidden="true">{bibtexState === 'copied' ? <CheckIcon size={13} /> : null}</span>
      </button>
      <div className="dock-cite-styles" role="group" aria-label={t('Copy citation')}>
        {(['apa', 'ieee', 'chicago', 'mla'] as const).map(st => (
          <button
            key={st}
            type="button"
            className={copiedCiteStyle === st ? 'copied' : ''}
            onClick={() => void copyFormattedCitation(targetDoc, st)}
          >
            {copiedCiteStyle === st ? <CheckIcon size={13} /> : st.toUpperCase()}
          </button>
        ))}
      </div>
      {(inPdf || pdfPane[side]) && (
        <>
          <div className="dock-refresh-sep" />
          <button
            type="button"
            role="menuitem"
            className="dock-refresh-link"
            onClick={() => {
              setDockPop(null)
              void api.paperPdfOpenExternal(targetDoc.id).catch(e => flashAnnUndo(errorText(e)))
            }}
          >
            <span className="dock-refresh-link-left">
              <PaperViewIcon view="pdf" />
              <span>{t('Open in Preview')}</span>
            </span>
            <ExternalIcon />
          </button>
        </>
      )}
      {(effectiveArxiv || shareUrl) && (
        <>
          <div className="dock-refresh-sep" />
          {effectiveArxiv && (
            <button
              type="button"
              role="menuitem"
              className="dock-refresh-link"
              onClick={() => {
                setDockPop(null)
                openWeb(effectiveArxiv)
              }}
            >
              <span className="dock-refresh-link-left">
                <ArxivIcon size={14} />
                <span>{t('Open on arXiv')}</span>
              </span>
              <ExternalIcon />
            </button>
          )}
          {shareUrl && (
            <button
              type="button"
              role="menuitem"
              className={`dock-refresh-link${linkCopied ? ' copied' : ''}`}
              onClick={() => {
                void copyToClipboard(shareUrl).then(() => {
                  setLinkCopied(true)
                  window.setTimeout(() => setLinkCopied(false), 1800)
                })
              }}
            >
              <span className="dock-refresh-link-left">
                <ArxivIcon size={14} />
                <span>
                  {linkCopied
                    ? t('Link copied')
                    : effectiveArxiv
                      ? t('Copy arXiv link')
                      : t('Copy paper link')}
                </span>
              </span>
              <span aria-hidden="true">{linkCopied ? <CheckIcon size={13} /> : null}</span>
            </button>
          )}
        </>
      )}
    </div>
  )
}
