import type { Lang } from './api'
import { Glyph } from './Glyph'
import { CloseIcon } from './Icons'
import { PiecesPanel } from './PiecesPanel'
import { useCardHeight } from './cardHeight'
import { t } from './i18n'

/** The paper's popups in a card over the dock, as tall as it was dragged. */
export function PiecesDock({ docId, lang, onGoTo, onSide, onClose }: { docId: string; lang: Lang; onGoTo: (docId: string, from: string) => void; onSide: () => void; onClose: () => void }) {
  const { style, grip } = useCardHeight('readdikulus.popupsHeight', 320)
  return (
    <div className="dock-chat dock-pieces" role="dialog" aria-label="Float View List" style={style}>
      {grip}
      <header className="asst-head">
        <span className="asst-title"><Glyph name="float" size={15} /> Float View List</span>
        <span className="asst-gap" />
        <button type="button" className="asst-new ico" onClick={onSide} title={t('Open in the sidebar')} aria-label={t('Open in the sidebar')}><Glyph name="sidebarLeft" /></button>
        <button type="button" className="asst-close" onClick={onClose} aria-label={t('Close')}><CloseIcon size={12} /></button>
      </header>
      <PiecesPanel key={docId} docId={docId} lang={lang} onGoTo={onGoTo} />
    </div>
  )
}
