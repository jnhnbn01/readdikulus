import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Keeper, Kept } from './Assistant'
import { setGuideMarks } from './aids'
import { AutoHighlightButton } from './AutoHighlight'
import { MarkTools } from './MarkTools'
import { api, errorText, type Lang } from './api'
import { t } from './i18n'
import { keepsAnswers } from './keepAnswers'
import { PENS, useTextPen } from './textPen'
import type { AnnotationsState } from './useAnnotations'
import type { AssistantChatState } from './useAssistantChat'
import type { NoticesState } from './useNotices'
import type { PaperState } from './usePaper'
import type { PaperNotesState } from './usePaperNotes'
import type { SidebarsState } from './useSidebars'
import type { SplitViewState } from './useSplitView'
import type { TabsState } from './useTabs'

/** Notes made from AI answers are purple, apart from the reader's own marks. */
const KEPT_COLOR = '#a28ae5'

const ORGANIZE =
  'Organize my saved highlights and notes on this paper into a clean, structured Markdown study note with key takeaways, equations, and the figures or sections they are from. ' +
  'Reply with the note only, starting with a "## " title: no greeting, no comment before or after it.'

/** Marking the text with the pens of the dock, and keeping AI answers as notes. */
export function useMarking({
  notices,
  tabs,
  lang,
  paper,
  split,
  assist,
  sides,
  noteStore,
  marks,
}: {
  notices: NoticesState
  tabs: TabsState
  lang: Lang
  paper: PaperState
  split: SplitViewState
  assist: AssistantChatState
  sides: SidebarsState
  noteStore: PaperNotesState
  marks: AnnotationsState
}) {
  const { flashAnnUndo } = notices
  const { paperView, tab } = tabs
  const { doc, jumpInPaper, loadedRef, setJumpTo } = paper
  const { inSplit, secondaryRef, textPane } = split
  const { assistant, assistantRef } = assist
  const { openNotesRef, setAnnOpen } = sides
  const { savePaperNote } = noteStore
  const { annotationsRef, createAnnotation, setSelectedAnnId } = marks

  const pen = useTextPen(
    (textPane.left || textPane.right) && !(assistant.open && !inSplit) ? `${tab.id}:${doc!.id}:${paperView}:${inSplit}` : null,
    (input, right) => void createAnnotation(input, false, right)
  )
  /** Beside the pens, for the one paper on screen. */
  const autoHighlight = doc && !inSplit && (
    <AutoHighlightButton
      doc={doc}
      lang={lang}
      onJump={jumpInPaper}
      onSide={() => {
        setGuideMarks(true)
        setAnnOpen(true)
      }}
    />
  )
  const textPens = <MarkTools tools={PENS} tool={pen.tool} setTool={pen.setTool} beside={autoHighlight} />

  const [showNote, setShowNote] = useState<string | null>(null)
  const noteShown = useCallback(() => setShowNote(null), [])
  const keeper = useMemo<Keeper>(
    () => ({
      keep: async index => {
        const { messages, setKept } = assistantRef.current
        const answer = messages[index]
        const asked = messages[index - 1]
        const docId = asked?.role === 'user' && asked.at ? asked.at.docId : loadedRef.current?.id
        if (answer?.role !== 'assistant' || asked?.role !== 'user' || !docId) return
        try {
          const before = messages.slice(Math.max(0, index - 3), index - 1).map(m => m.text).join('\n\n')
          const { title, note } = await api.answerNote(docId, { passage: asked.quote ?? '', before, question: asked.text, answer: answer.text }, answer.lang)
          let kept: Kept
          if (asked.at) {
            const { docId: _, ...passage } = asked.at
            const right = secondaryRef.current.docId === docId && loadedRef.current?.id !== docId
            const made = await createAnnotation({ ...passage, annotationType: 'highlight', color: KEPT_COLOR, comment: note }, false, right, docId)
            if (!made) return
            kept = { docId, ann: made.id }
          } else {
            const saved = await savePaperNote(null, `${title ? `## ${title}\n\n` : ''}${note}`, docId)
            kept = { docId, note: saved.id }
          }
          // The chat may have been cleared or changed to another paper's meanwhile.
          if (assistantRef.current.messages[index]?.text === answer.text) setKept(index, kept)
          flashAnnUndo(kept.ann ? t('Kept as a note on the passage') : t('Kept among the notes of this paper'))
        } catch (e) {
          flashAnnUndo(errorText(e))
        }
      },
      show: kept => {
        // Kept on the paper at the right: it is marked there already.
        if (loadedRef.current?.id !== kept.docId) return flashAnnUndo(t('Kept as a note on the passage'))
        if (kept.note) {
          openNotesRef.current()
          return setShowNote(kept.note)
        }
        setAnnOpen(true)
        // Syncing gives a new highlight its Zotero key.
        const id = annotationsRef.current.find(a => a.id === kept.ann || a.localId === kept.ann)?.id
        if (!id) return flashAnnUndo(t('This note was deleted'))
        setSelectedAnnId(id)
        setJumpTo(prev => ({ id, seq: (prev?.seq ?? 0) + 1 }))
      },
    }),
    [createAnnotation, savePaperNote, flashAnnUndo, setAnnOpen]
  )
  // Answers about a passage are kept by themselves when that is on in Settings.
  useEffect(() => {
    if (!assistant.answered || !keepsAnswers()) return
    const { messages } = assistantRef.current
    const asked = messages[messages.length - 2]
    if (asked?.role === 'user' && asked.at) void keeper.keep(messages.length - 1)
  }, [assistant.answered, keeper])

  /** The papers whose highlights are being made into a note. */
  const [organizing, setOrganizing] = useState<ReadonlySet<string>>(new Set())
  const busy = useRef(organizing)
  busy.current = organizing
  const organize = useCallback(
    async (docId: string, lang: Lang) => {
      if (busy.current.has(docId)) return
      setOrganizing(s => new Set(s).add(docId))
      try {
        const { reply } = await api.ask(ORGANIZE, null, docId, [], lang, () => {})
        if (!reply.trim()) throw new Error(t('No note came back. Try again'))
        const saved = await savePaperNote(null, reply.trim(), docId)
        flashAnnUndo(t('Kept among the notes of this paper'))
        if (loadedRef.current?.id === docId) setShowNote(saved.id)
      } catch (e) {
        flashAnnUndo(errorText(e))
      } finally {
        setOrganizing(s => new Set([...s].filter(id => id !== docId)))
      }
    },
    [savePaperNote, flashAnnUndo]
  )

  return { autoHighlight, keeper, noteShown, organize, organizing, showNote, textPens }
}
export type MarkingState = ReturnType<typeof useMarking>
