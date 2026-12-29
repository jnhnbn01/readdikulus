import { createPortal } from 'react-dom'
import { BibtexIcon, BilingualIcon, PaperViewIcon, RefreshIcon, SplitPaneIcon } from './AppIcons'
import { DockAssistantBar, DockAssistantChat } from './Assistant'
import { DockScroll } from './DockScroll'
import { CompareIcon, TranslateIcon } from './Icons'
import { Glyph } from './Glyph'
import { StartMenu } from './StartMenu'
import { t } from './i18n'
import { Logo } from './logos'
import { shortcut } from './platform'
import { handoff } from './position'
import type { AnnotationsState } from './useAnnotations'
import type { AssistantChatState } from './useAssistantChat'
import type { DialogsState } from './useDialogs'
import type { DockMenusState } from './useDockMenus'
import type { LanguageState } from './useLanguage'
import type { MarkingState } from './useMarking'
import type { ModelsState } from './useModels'
import type { NoticesState } from './useNotices'
import type { OpenPapersState } from './useOpenPapers'
import type { PaperState } from './usePaper'
import type { PaperLoaderState } from './usePaperLoader'
import type { SidebarsState } from './useSidebars'
import type { SplitViewState } from './useSplitView'
import type { SurveyState } from './useSurvey'
import type { PaperView, TabsState } from './useTabs'
import type { TextSettingsState } from './useTextSettings'
import type { ZoteroLibraryState } from './useZoteroLibrary'
import { DockCiteMenu, DockRefreshMenu } from './DockMenus'

/** The ways to show a paper, as the dock lists them. */
const DOCK_VIEWS = ['pdf', 'reader', 'roadmap'] as const

/** The dock's full width with a margin; over a narrower paper its controls move closer. */
const DOCK_ROOM = 540

/** The dock under the paper: how it is shown, its tools, and the chat it turns into. */
export function PaperDock({
  notices,
  tabs,
  language,
  paper,
  textLook,
  split,
  assist,
  sides,
  models,
  dialogs,
  zotero,
  marks,
  marking,
  loader,
  dock,
  opener,
  survey,
}: {
  notices: NoticesState
  tabs: TabsState
  language: LanguageState
  paper: PaperState
  textLook: TextSettingsState
  split: SplitViewState
  assist: AssistantChatState
  sides: SidebarsState
  models: ModelsState
  dialogs: DialogsState
  zotero: ZoteroLibraryState
  marks: AnnotationsState
  marking: MarkingState
  loader: PaperLoaderState
  dock: DockMenusState
  opener: OpenPapersState
  survey: SurveyState
}) {
  const { annSyncing } = notices
  const { askedForPdf, paperView, roadmap, setNoPdf, setPaperView, showPaper, view } = tabs
  const { langCode } = language
  const { doc, mode, otherHas, remaining, setJumpTo, status, translated } = paper
  const { cols, setCols } = textLook
  const { anchored, endAnchor, inPdf, inSplit, pdfPane, secondary, setSplitColsL, setSplitPdf, splitColsL, splitHasPdf, splitPdf, startAnchor, toggleSplit } = split
  const { assistant } = assist
  const { openSideChat, paneTools, paneToolsR, paperW, rightPanelsW, setPdfControls, toggleTranslationSide, trSide } = sides
  const { activeLogo } = models
  const { setComparePapers } = dialogs
  const { keeper, textPens } = marking
  const { open, reloadingDoc } = loader
  const {
    bibtexState, copiedCiteStyle, dockPop, dockPopRef, dockWrapRef,
    readerDockMorph, setDockPop, toggleDockPop,
  } = dock
  const { showRoadmap } = survey
  if (view !== 'doc' || !doc) return null

  const inReader = paperView === 'reader'
  /** The paper itself, as PDF or text: it can be translated and asked about. */
  const inPaper = inReader || paperView === 'pdf'
  const hasRefreshMenu = paperView !== 'roadmap'
  const refreshSpinningL =
    reloadingDoc || annSyncing || (inPaper && !!status?.running) || (paperView === 'roadmap' && !!roadmap?.step)
  const refreshSpinningR =
    secondary.reloading || (inPaper && !!secondary.status?.running) || (paperView === 'roadmap' && !!secondary.roadmap?.step)
  const refreshTitleL =
    paperView === 'roadmap'
      ? t('Rebuild roadmap with current model')
      : inSplit && !pdfPane.left
          ? t('Left paper: refresh components or retranslate')
          : t('Refresh the paper, sync annotations or retranslate')
  const refreshTitleR =
    paperView === 'roadmap'
      ? t('Right paper: rebuild roadmap')
      : pdfPane.right
        ? t('Refresh the paper, sync annotations or retranslate')
        : t('Right paper: refresh components or retranslate')

  const handleRefreshClick = (side: 'left' | 'right', btn: HTMLElement) => {
    if (side === 'right') {
      if (!secondary.doc) return
      if (paperView === 'roadmap') {
        setDockPop(null)
        void secondary.loadRoadmap(true)
      } else {
        toggleDockPop('refresh', 'right', btn)
      }
      return
    }
    if (paperView === 'roadmap') {
      setDockPop(null)
      showRoadmap(doc.id, doc.title, true)
    } else {
      toggleDockPop('refresh', 'left', btn)
    }
  }

  const switchPaperView = (next: PaperView) => {
    setDockPop(null)
    if (next === 'roadmap') {
      if (roadmap?.docId === doc.id && (roadmap.data || roadmap.step || roadmap.looking)) {
        setPaperView('roadmap')
      } else {
        showRoadmap(doc.id, doc.title, 'saved')
      }
      if (inSplit && secondary.docId && secondary.roadmap?.docId !== secondary.docId) {
        void secondary.loadRoadmap('saved')
      }
    } else {
      // The PDF and the text open where the other one was.
      if (inPaper && (next === 'pdf' || next === 'reader')) handoff.docId = doc.id
      setJumpTo(null)
      if (next === 'pdf') {
        askedForPdf.current.add(doc.id)
        setNoPdf(prev => new Set([...prev].filter(id => id !== doc.id)))
      }
      setPaperView(next)
    }
    if (next !== 'reader' && next !== 'pdf' && assistant.open) assistant.setOpen(false)
  }

  const dockMenu = (side: 'left' | 'right') =>
    dockPop?.kind === 'refresh' ? (
      <DockRefreshMenu side={side} notices={notices} paper={paper} split={split} dialogs={dialogs} marks={marks} loader={loader} dock={dock} />
    ) : (
      <DockCiteMenu side={side} notices={notices} paper={paper} split={split} zotero={zotero} marks={marks} dock={dock} opener={opener} />
    )

  // Split view: each paper's own tools, in the header above it.
  const leftState: 'en' | 'plain' | 'easy' = (splitHasPdf.left ? splitPdf.left : splitColsL === 'en') ? 'en' : mode === 'easy' ? 'easy' : 'plain'
  const rightState: 'en' | 'plain' | 'easy' = (splitHasPdf.right ? splitPdf.right : secondary.cols === 'en') ? 'en' : secondary.mode === 'easy' ? 'easy' : 'plain'
  // Each side cycles EN → <target> → Easy → EN on one button. It only switches; what isn't translated offers to start.
  const showPdf = (side: 'left' | 'right', on: boolean) => {
    if (!splitHasPdf[side]) return
    handoff.docId = side === 'left' ? doc.id : secondary.docId
    setSplitPdf(prev => ({ ...prev, [side]: on }))
  }
  const cycleLeft = () => {
    showPdf('left', leftState === 'easy')
    if (leftState === 'en') {
      setSplitColsL('tr')
      if (mode !== 'plain') void open(doc.id, false, 'plain', true)
    } else if (leftState === 'plain') {
      setSplitColsL('tr')
      void open(doc.id, false, 'easy', true)
    } else {
      setSplitColsL('en')
    }
  }
  const cycleRight = () => {
    if (!secondary.doc) return
    showPdf('right', rightState === 'easy')
    if (rightState === 'en') {
      secondary.setCols('tr')
      void secondary.switchMode('plain', false)
    } else if (rightState === 'plain') {
      secondary.setCols('tr')
      void secondary.switchMode('easy', false)
    } else {
      secondary.setCols('en')
    }
  }
  const stateLabel = (s: 'en' | 'plain' | 'easy', side: 'left' | 'right') => (s === 'en' ? (splitHasPdf[side] ? 'PDF' : 'EN') : s === 'plain' ? langCode : t('Easy'))
  /** Below the right end of a pane's bar, as far as the window has room for it. */
  const underBar = (tools: HTMLElement | null): React.CSSProperties => {
    const r = tools?.closest('.split-sec-head')?.getBoundingClientRect()
    return r ? { top: r.bottom + 4, right: Math.max(8, Math.min(window.innerWidth - r.right + 10, window.innerWidth - 300)) } : {}
  }
  const sideTools = (side: 'left' | 'right') => {
    const state = side === 'left' ? leftState : rightState
    const missing = side === 'right' && !secondary.doc
    const spinning = side === 'left' ? refreshSpinningL : refreshSpinningR
    const refreshTitle = side === 'left' ? refreshTitleL : refreshTitleR
    const citeTitle = side === 'left' ? t('Left paper: copy citation') : t('Right paper: copy citation')
    return (
      <>
        {inPaper && (
          <button
            type="button"
            disabled={missing}
            className={`dock-side-state st-${state}`}
            onClick={side === 'left' ? cycleLeft : cycleRight}
            title={side === 'left' ? t('Left panel: Original → Translation → Easy') : t('Right panel: Original → Translation → Easy')}
          >
            {stateLabel(state, side)}
          </button>
        )}
        <button
          type="button"
          disabled={missing}
          className={`ann-icon-btn dock-refresh-btn dock-pop-trigger${spinning ? ' spinning' : ''}${dockPop?.kind === 'refresh' && dockPop.side === side ? ' active' : ''}`}
          onClick={e => handleRefreshClick(side, e.currentTarget)}
          aria-expanded={hasRefreshMenu ? dockPop?.kind === 'refresh' && dockPop.side === side : undefined}
          title={refreshTitle}
          aria-label={refreshTitle}
        >
          <RefreshIcon size={14} />
        </button>
        <button
          type="button"
          disabled={missing}
          className={`ann-icon-btn dock-cite-btn dock-pop-trigger${dockPop?.kind === 'cite' && dockPop.side === side ? ' active' : ''}`}
          onClick={e => toggleDockPop('cite', side, e.currentTarget)}
          aria-expanded={dockPop?.kind === 'cite' && dockPop.side === side}
          title={citeTitle}
          aria-label={citeTitle}
        >
          <BibtexIcon size={15} />
        </button>
        {/* Outside the bar, which scrolls and would cut it off. */}
        {dockPop?.side === side &&
          createPortal(
            <div ref={dockPopRef} className="split-pop" style={underBar(side === 'left' ? paneTools : paneToolsR)}>
              {dockMenu(side)}
            </div>,
            document.body
          )}
      </>
    )
  }

  const chatTitle =
    inSplit && secondary.doc ? `${doc.title} + ${secondary.doc.title}` : doc.title

  // Both docks start alike: how the paper is shown, and one paper or two.
  const viewSwitch = (
    <>
      <div className="view-switch view-switch-icons dock-seg" role="group" aria-label={t('Paper view')} style={{ '--i': DOCK_VIEWS.indexOf(paperView) } as React.CSSProperties}>
        {DOCK_VIEWS.map(pv => {
          const label = pv === 'reader' ? t('Body') : pv === 'roadmap' ? t('Roadmap') : 'PDF'
          return (
            <button
              key={pv}
              type="button"
              className={`icon${paperView === pv ? ' on' : ''}`}
              aria-pressed={paperView === pv}
              aria-label={label}
              title={label}
              onClick={() => {
                if (inSplit && pv === 'pdf') setSplitPdf({ left: true, right: true })
                switchPaperView(pv)
              }}
            >
              <PaperViewIcon view={pv} />
            </button>
          )
        })}
      </div>
      <button
        type="button"
        className={`dock-btn dock-icon-btn dock-split-btn${inSplit ? ' on' : ''}`}
        aria-pressed={inSplit}
        onClick={toggleSplit}
        title={inSplit ? t('Close split view ({shortcut})', { shortcut: shortcut('\\') }) : t('Split view: compare two papers ({shortcut})', { shortcut: shortcut('\\') })}
        aria-label={t('Toggle split view')}
      >
        <SplitPaneIcon />
      </button>
    </>
  )
  return (
  <div className="reader-dock-wrap" ref={dockWrapRef}>
    {inSplit && paneTools && createPortal(sideTools('left'), paneTools)}
    {inSplit && paneToolsR && createPortal(sideTools('right'), paneToolsR)}
    {inPaper && (
      <DockAssistantChat
        ask={assistant}
        docTitle={chatTitle}
        modelLogoId={activeLogo}
        onJumpRef={refLabel => {
          showPaper()
          setJumpTo(prev => ({ id: `ref:${refLabel}`, seq: (prev?.seq ?? 0) + 1 }))
        }}
        onDockSide={openSideChat}
        keeper={keeper}
      />
    )}
    {dockPop && !inSplit && !assistant.open && (
      <div
        ref={dockPopRef}
        className="dock-pop-anchor"
        style={{ left: `${dockPop.anchorX}px` }}
      >
        {dockMenu(dockPop.side)}
      </div>
    )}
    <div
      ref={readerDockMorph.dockRef}
      style={readerDockMorph.style}
      className={`reader-dock${assistant.open && inPaper ? ' is-ask' : ''}${inSplit ? ' is-split' : ''}${paperW - rightPanelsW < DOCK_ROOM ? ' is-tight' : ''}`}
      role="toolbar"
      aria-label={t('Columns')}
    >
      {assistant.open && inPaper ? (
        <DockAssistantBar ask={assistant} docTitle={chatTitle} modelLogoId={activeLogo} />
      ) : inSplit ? (
        <DockScroll className="dock-tools">
          {viewSwitch}
          <span className="dock-sep" aria-hidden="true" />
          <button
            type="button"
            disabled={!secondary.doc}
            className="dock-btn dock-icon-btn"
            onClick={() => {
              if (!secondary.doc) return
              setDockPop(null)
              setComparePapers([
                { id: doc.id, title: doc.title, authors: [], year: '', venue: '', doi: '', url: doc.source },
                { id: secondary.doc.id, title: secondary.doc.title, authors: [], year: '', venue: '', doi: '', url: secondary.doc.source },
              ])
            }}
            title={t('Compare both papers with AI')}
            aria-label={t('Compare')}
          >
            <CompareIcon size={16} />
          </button>
          {inPaper && (
            <button
              type="button"
              className={`dock-ai-trigger${assistant.messages.length > 0 ? ' has-chat' : ''}`}
              onClick={() => {
                setDockPop(null)
                assistant.setOpen(true)
              }}
              title={t('Ask about both papers')}
              aria-label={t('Ask about both papers')}
            >
              <Logo id={activeLogo} size={15} />
              {assistant.loading && <span className="dock-ai-dot" />}
            </button>
          )}
        </DockScroll>
      ) : (
        <DockScroll className="dock-tools">
          {viewSwitch}
          <span className="dock-sep" aria-hidden="true" />
          {inPdf ? (
            <>
              <span className="dock-pdf" ref={setPdfControls} />
              <span className="dock-sep" aria-hidden="true" />
              <button
                type="button"
                className={`dock-btn dock-icon-btn${trSide ? ' active' : ''}`}
                aria-pressed={trSide}
                aria-label={t('Translation')}
                title={trSide ? t('Show only the PDF') : t('Show the translation beside the PDF')}
                onClick={toggleTranslationSide}
              >
                <TranslateIcon size={16} />
              </button>
              <button
                type="button"
                className={`dock-btn dock-icon-btn${anchored ? ' active' : ''}`}
                aria-pressed={anchored}
                aria-label="Anchor View"
                title={anchored ? t('Close Anchor View and go on at the place held on the left') : t('Anchor View: hold this place and look around the paper beside it')}
                onClick={() => (anchored ? endAnchor('held') : startAnchor())}
              >
                <Glyph name="anchorView" size={16} />
              </button>
            </>
          ) : inReader ? (
          <>
          {textPens}
          <span className="dock-sep" aria-hidden="true" />
          <div className="cols-switch" role="group" aria-label={t('Columns')}>
            {(['en', 'both', 'tr'] as const).map(c => (
              <button
                key={c}
                aria-pressed={cols === c}
                onClick={() => setCols(c)}
                title={c === 'en' ? t('Show only the original') : c === 'tr' ? t('Show only the translation') : t('Show the original and the translation side by side')}
                aria-label={c === 'both' ? t('Show the original and the translation side by side') : undefined}
                className={`${cols === c ? 'on' : ''}${c === 'both' ? ' icon' : ''}`}
              >
                {c === 'en' ? 'EN' : c === 'tr' ? langCode : <BilingualIcon />}
              </button>
            ))}
          </div>
          </>
          ) : null}
          <div className="progress dock-progress">
            {/* Beside the PDF, this is in the translation's sidebar. */}
            {inReader && (translated > 0 || status?.running || otherHas) && (
              <button
                type="button"
                className={`dock-easy-toggle${mode === 'easy' ? ' on' : ''}`}
                aria-pressed={mode === 'easy'}
                onClick={() => void open(doc.id, false, mode === 'easy' ? 'plain' : 'easy', true)}
                title={mode === 'easy' ? t('Faithful translation') : t('Easy explanation with hard terms in plain words')}
              >
                {t('Easy')}
              </button>
            )}
            {inReader && !status?.running && (
              translated === 0 && !otherHas ? (
                <StartMenu label={t('Translate')} onPick={m => void open(doc.id, true, m)} />
              ) : remaining > 0 && !status?.outdated ? (
                <button className="primary" onClick={() => void open(doc.id, true, mode)}>
                  {translated > 0 ? t('Continue ({n} left)', { n: remaining }) : mode === 'easy' ? t('Make easy version') : t('Translate')}
                </button>
              ) : status?.outdated ? (
                <StartMenu
                  label={t('Retranslate in the new style')}
                  title={t('Translates again from the start in a more readable style. The current translation stays until it finishes')}
                  onPick={m => void (m === 'plain' ? open(doc.id, 'redo', 'plain') : open(doc.id, true, 'easy'))}
                />
              ) : null
            )}
            {inReader && <span className="dock-sep" aria-hidden="true" />}
            <button
              type="button"
              className={`dock-btn dock-icon-btn dock-refresh-btn dock-pop-trigger${refreshSpinningL ? ' spinning' : ''}${dockPop?.kind === 'refresh' && dockPop.side === 'left' ? ' active' : ''}`}
              onClick={e => handleRefreshClick('left', e.currentTarget)}
              aria-expanded={hasRefreshMenu ? dockPop?.kind === 'refresh' && dockPop.side === 'left' : undefined}
              title={refreshTitleL}
              aria-label={refreshTitleL}
            >
              <RefreshIcon size={14} />
            </button>
            <button
              type="button"
              className={`dock-btn dock-icon-btn dock-cite-btn dock-pop-trigger${dockPop?.kind === 'cite' && dockPop.side === 'left' ? ' active' : ''}${bibtexState === 'copied' || copiedCiteStyle ? ' copied' : ''}`}
              onClick={e => toggleDockPop('cite', 'left', e.currentTarget)}
              aria-expanded={dockPop?.kind === 'cite' && dockPop.side === 'left'}
              title={t('Copy citation')}
              aria-label={t('Copy citation')}
            >
              <BibtexIcon size={16} />
            </button>
          </div>
          {inPaper && (
            <button
              type="button"
              className={`dock-ai-trigger${assistant.messages.length > 0 ? ' has-chat' : ''}`}
              onClick={() => {
                setDockPop(null)
                assistant.setOpen(true)
              }}
              title={t('Ask or summarize this paper')}
              aria-label={t('Ask or summarize this paper')}
            >
              <Logo id={activeLogo} size={15} />
              {assistant.loading && <span className="dock-ai-dot" />}
            </button>
          )}
        </DockScroll>
      )}
    </div>
  </div>
  )
}
