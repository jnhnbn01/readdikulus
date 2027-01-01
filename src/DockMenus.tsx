import type { ReactNode } from 'react'
import { Glyph, type GlyphName } from './Glyph'
import { api, arxivIdOf, errorText } from './api'
import { ArxivIcon, BibtexIcon, PaperViewIcon } from './AppIcons'
import { copyToClipboard } from './citations'
import { t } from './i18n'
import { CheckIcon } from './Icons'
import type { AnnotationsState } from './useAnnotations'
import type { DialogsState } from './useDialogs'
import type { DockMenusState } from './useDockMenus'
import type { NoticesState } from './useNotices'
import type { OpenPapersState } from './useOpenPapers'
import type { PaperState } from './usePaper'
import type { PaperLoaderState } from './usePaperLoader'
import type { SplitViewState } from './useSplitView'
import type { ZoteroLibraryState } from './useZoteroLibrary'

/** One thing to do, by its name; what it does in full is told when the pointer rests on it. */
function Row({ icon, name, about, disabled, onClick }: { icon: GlyphName; name: string; about: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" role="menuitem" className="dock-refresh-link" title={about} disabled={disabled} onClick={onClick}>
      <Glyph name={icon} size={15} />
      <span>{name}</span>
    </button>
  )
}

/** What is used often, side by side: its drawing over a word. */
function Tile({ name, about, done = false, disabled, onClick, children }: { name: string; about: string; done?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" role="menuitem" className={`dock-tile${done ? ' copied' : ''}`} title={about} aria-label={about} disabled={disabled} onClick={onClick}>
      {done ? <CheckIcon size={18} /> : children}
      <span>{name}</span>
    </button>
  )
}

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
      <Row
        icon="refresh"
        name={annSyncing ? t('Syncing annotations…') : t('Sync annotations')}
        about={!isRight && !zoteroLink ? t('Add this paper to Zotero to sync its highlights and notes') : t('Sends highlights and notes to Zotero and brings in what changed there')}
        disabled={annSyncing || (!isRight && !zoteroLink)}
        onClick={() => {
          setDockPop(null)
          const id = isRight ? secondary.docId : doc.id
          if (id) void syncAnnotations(id, false).then(flashAnnUndo)
        }}
      />
      {inPdf || pdfPane[side] ? (
        <Row
          icon="file"
          name={t('Reload PDF')}
          about={t('Opens the PDF file again at this spot')}
          onClick={() => {
            setDockPop(null)
            if (isRight) setPdfReloadR(n => n + 1)
            else setPdfReload(n => n + 1)
          }}
        />
      ) : (
        // These rebuild the text view; the PDF shows the file itself.
        <>
          <Row
            icon="cards"
            name={t('Reload components')}
            about={t('Refreshes figures, math, and formatting while keeping translations')}
            disabled={busy}
            onClick={() => {
              setDockPop(null)
              if (isRight) void secondary.reloadComponents()
              else void reloadDocComponents(doc.id)
            }}
          />
          <Row
            icon="download"
            name={t('Re-fetch original paper')}
            about={t('Syncs annotations first, then downloads the original paper fresh from source')}
            disabled={busy}
            onClick={() => {
              setDockPop(null)
              if (isRight) void secondary.refetchSource()
              else void refetchDocSource(doc.id)
            }}
          />
        </>
      )}
      <div className="dock-refresh-sep" />
      <Row
        icon="translate"
        name={t('Retranslate with current model')}
        about={t('Reloads components first, then retranslates from scratch')}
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
      />
      <Row
        icon="guide"
        name={t('Paper glossary…')}
        about={t('Lock consistent translations for domain terms')}
        onClick={() => {
          setDockPop(null)
          setGlossaryTarget(side)
        }}
      />
      <Row
        icon="pencil"
        name={t('Prompt feedback…')}
        about={t('Tune translation style & rules')}
        onClick={() => {
          setDockPop(null)
          setPromptFeedbackTarget(side)
        }}
      />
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
      <div className="dock-tiles">
        <Tile name="BibTeX" about={bibtexState === 'copied' ? t('BibTeX copied') : t('Copy BibTeX')} done={bibtexState === 'copied'} disabled={bibtexState === 'copying'} onClick={() => void copyBibtex(targetDoc.id)}>
          <BibtexIcon size={18} />
        </Tile>
        {shareUrl && (
          <Tile
            name="URL"
            about={linkCopied ? t('Link copied') : effectiveArxiv ? t('Copy arXiv link') : t('Copy paper link')}
            done={linkCopied}
            onClick={() => {
              void copyToClipboard(shareUrl).then(() => {
                setLinkCopied(true)
                window.setTimeout(() => setLinkCopied(false), 1800)
              })
            }}
          >
            <Glyph name="link" size={18} />
          </Tile>
        )}
        {effectiveArxiv && (
          <Tile
            name="arXiv"
            about={t('Open on arXiv')}
            onClick={() => {
              setDockPop(null)
              openWeb(effectiveArxiv)
            }}
          >
            <ArxivIcon size={18} />
          </Tile>
        )}
        {(inPdf || pdfPane[side]) && (
          <Tile
            name={t('Preview')}
            about={t('Open in Preview')}
            onClick={() => {
              setDockPop(null)
              void api.paperPdfOpenExternal(targetDoc.id).catch(e => flashAnnUndo(errorText(e)))
            }}
          >
            <PaperViewIcon view="pdf" />
          </Tile>
        )}
      </div>
      <div className="dock-cite-styles" role="group" aria-label={t('Copy citation')}>
        {(['apa', 'ieee', 'chicago', 'mla'] as const).map(st => (
          <button
            key={st}
            type="button"
            className={copiedCiteStyle === st ? 'copied' : ''}
            title={t('Copy {style}', { style: st.toUpperCase() })}
            onClick={() => void copyFormattedCitation(targetDoc, st)}
          >
            {copiedCiteStyle === st ? <CheckIcon size={13} /> : st === 'chicago' ? 'Chicago' : st.toUpperCase()}
          </button>
        ))}
      </div>
    </div>
  )
}
