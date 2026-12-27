import { useEffect, useRef } from 'react'
import { useAsk } from './Assistant'
import { ASK_BLOCK_EVENT, type AskBlockDetail, prepareImages } from './BlockCopy'
import type { LanguageState } from './useLanguage'
import type { PaperState } from './usePaper'
import type { SplitViewState } from './useSplitView'

/** The AI chat about the paper on screen, or about both papers in split view. */
export function useAssistantChat({ language, paper, split }: { language: LanguageState; paper: PaperState; split: SplitViewState }) {
  const { lang } = language
  const { shownDoc } = paper
  const { splitCompareContext } = split

  const assistant = useAsk(shownDoc?.id ?? null, lang, splitCompareContext)
  // "Ask" on a figure, table or equation in the reader: explain it in the AI chat.
  const assistantRef = useRef(assistant)
  assistantRef.current = assistant
  useEffect(() => {
    const onAsk = (e: Event) => {
      const d = (e as CustomEvent<AskBlockDetail>).detail
      if (!d?.question) return
      if (!d.images?.length) return assistantRef.current.send(d.question, d.quote || null)
      void prepareImages(d.images).then(imgs => assistantRef.current.send(d.question, d.quote || null, imgs))
    }
    window.addEventListener(ASK_BLOCK_EVENT, onAsk)
    return () => window.removeEventListener(ASK_BLOCK_EVENT, onAsk)
  }, [])

  return { assistant, assistantRef }
}
export type AssistantChatState = ReturnType<typeof useAssistantChat>
