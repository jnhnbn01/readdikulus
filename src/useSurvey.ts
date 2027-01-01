import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatState } from './Ai'
import type { RoadmapState } from './Roadmap'
import { type AiMode, type Lang, type SavedRoadmapSummary, api, arxivDocId, errorText } from './api'
import { t } from './i18n'
import type { LanguageState } from './useLanguage'
import type { PaperState } from './usePaper'
import type { PapersState } from './usePapers'
import type { TabsState } from './useTabs'
import type { ZoteroLibraryState } from './useZoteroLibrary'
import { findArxivPaper } from './zoteroSmart'

const AI_CHAT_KEY = 'readdikulus.aiChat.v1'

/** The AI paper finder and reading roadmaps. */
export function useSurvey({
  library,
  tabs,
  language,
  paper,
  zotero,
}: {
  library: PapersState
  tabs: TabsState
  language: LanguageState
  paper: PaperState
  zotero: ZoteroLibraryState
}) {
  const { papers, refreshList } = library
  const { activeTab, paperView, patchTab, roadmap, setRoadmapIn, tab, tabsRef, view } = tabs
  const { lang } = language
  const { doc } = paper

  const [chat, setChat] = useState<ChatState>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(AI_CHAT_KEY) ?? 'null') as {
        messages?: ChatState['messages']
      } | null
      if (raw?.messages && Array.isArray(raw.messages)) {
        return { messages: raw.messages.slice(-80), loading: false }
      }
    } catch {
      /* ignore corrupted chat storage */
    }
    return { messages: [], loading: false }
  })
  const [aiMode, setAiMode] = useState<AiMode>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(AI_CHAT_KEY) ?? 'null') as { mode?: AiMode } | null
      return raw?.mode === 'roadmap' ? 'roadmap' : 'search'
    } catch {
      return 'search'
    }
  })
  const [savedRoadmaps, setSavedRoadmaps] = useState<SavedRoadmapSummary[]>([])
  const aiChatHydratedRef = useRef(false)
  useEffect(() => {
    let alive = true
    api
      .aiChatLoad()
      .then(raw => {
        if (!alive) return
        aiChatHydratedRef.current = true
        if (!raw) return
        try {
          const parsed = JSON.parse(raw) as { messages?: ChatState['messages']; mode?: AiMode }
          if (Array.isArray(parsed.messages) && parsed.messages.length > 0) {
            setChat(cur => (cur.messages.length === 0 ? { messages: parsed.messages!.slice(-80), loading: false } : cur))
          }
          if (parsed.mode === 'roadmap' || parsed.mode === 'search') {
            setAiMode(cur => (cur === 'search' && parsed.mode === 'roadmap' ? 'roadmap' : cur))
          }
        } catch {
          /* ignore */
        }
      })
      .catch(() => {
        aiChatHydratedRef.current = true
      })
    return () => {
      alive = false
    }
  }, [])
  useEffect(() => {
    if (chat.loading) return
    const payload = JSON.stringify({
      mode: aiMode,
      messages: chat.messages.filter(m => m.role !== 'error').slice(-80),
    })
    try {
      localStorage.setItem(AI_CHAT_KEY, payload)
    } catch {
      /* ignore */
    }
    if (aiChatHydratedRef.current) {
      void api.aiChatSave(payload).catch(() => {})
    }
  }, [chat.messages, chat.loading, aiMode])

  const refreshSavedRoadmaps = useCallback(
    (targetLang: Lang = lang) => {
      void api
        .roadmapList(targetLang)
        .then(setSavedRoadmaps)
        .catch(() => {})
    },
    [lang]
  )
  useEffect(() => {
    refreshSavedRoadmaps(lang)
  }, [lang, refreshSavedRoadmaps])

  /** Shows the reading roadmap of a paper: the saved one, or a new one built now. With `saved` none is built; the view offers to. */
  const roadmapSeq = useRef(new Map<number, number>())
  const showRoadmap = (docId: string, seedTitle: string, fresh: boolean | 'saved' = false, onMade?: () => void) => {
    const asked = lang
    const inTab = activeTab.current
    const curTab = tabsRef.current.find(x => x.id === inTab)
    const inPaperTab = curTab?.view === 'doc' && curTab.docId === docId
    const seq = (roadmapSeq.current.get(inTab) ?? 0) + 1
    roadmapSeq.current.set(inTab, seq)
    if (inPaperTab) {
      patchTab(inTab, () => ({ paperView: 'roadmap', roadmapSeed: { docId, seedTitle } }))
    } else {
      patchTab(inTab, () => ({ view: 'roadmap', roadmapSeed: { docId, seedTitle } }))
    }
    setRoadmapIn(inTab, () => ({ docId, seedTitle, data: null, step: null, error: null, looking: true }))
    // Only the tab's latest request may update it (another paper, language or a newer build).
    const mine = (r: RoadmapState | null) => seq === roadmapSeq.current.get(inTab) && r?.docId === docId
    const set = (f: (r: RoadmapState) => RoadmapState) => setRoadmapIn(inTab, r => (mine(r) ? f(r!) : r))
    const found = fresh === 'saved' ? api.roadmapSaved(docId, asked) : api.roadmap(docId, asked, fresh, step => set(r => ({ ...r, step })))
    found
      .then(data => {
        set(r => ({ ...r, data, step: null, looking: false }))
        if (fresh === 'saved') return
        refreshSavedRoadmaps(asked)
        onMade?.()
      })
      .catch(err => set(r => ({ ...r, step: null, looking: false, error: errorText(err) })))
  }

  // Auto-restore saved roadmaps from disk after app restart or tab switch so they never disappear!
  useEffect(() => {
    if (view === 'roadmap' && tab.roadmapSeed) {
      if (!roadmap || (roadmap.docId !== tab.roadmapSeed.docId && !roadmap.step)) {
        showRoadmap(tab.roadmapSeed.docId, tab.roadmapSeed.seedTitle, 'saved')
      }
    } else if (view === 'doc' && doc && paperView === 'roadmap') {
      if (!roadmap || (roadmap.docId !== doc.id && !roadmap.step)) {
        showRoadmap(doc.id, doc.title, 'saved')
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, paperView, doc?.id, tab.id, tab.roadmapSeed?.docId])

  /** The AI finder asked for a roadmap: from the paper it named (fetched if needed) or the open one. */
  const roadmapFromChat = async (seed: string) => {
    const say = (text: string, roadmapRef?: { docId: string; title: string }) =>
      setChat(c => ({ messages: [...c.messages, { role: 'assistant', text, picks: [], lang, roadmapRef }], loading: false }))
    const saved = seed && seed !== 'this' ? findArxivPaper(papers, zotero.allZoteroItems, seed).copy : undefined
    let docId = seed === 'this' ? doc?.id ?? null : saved?.id ?? (seed ? arxivDocId(seed) : null)
    if (!docId) return say(t('Which paper should the roadmap start from? Open one or give its arXiv ID'))
    let title = saved?.title ?? (doc?.id === docId ? doc.title : '')
    if (seed !== 'this' && !saved) {
      const meta = await api.openArxiv(seed)
      await refreshList()
      docId = meta.id
      title = meta.title
    }
    setChat(c => ({ ...c, loading: false }))
    const finalDocId = docId
    const finalTitle = title || docId
    showRoadmap(finalDocId, finalTitle, false, () =>
      say(t('Made a reading roadmap from {title}', { title: finalTitle }), { docId: finalDocId, title: finalTitle })
    )
  }

  const ask = async (text: string, as: AiMode = aiMode) => {
    if (as !== aiMode) setAiMode(as)
    const history = chat.messages
      .filter(m => m.role !== 'error')
      .map(m => ({
        role: m.role,
        text: m.role === 'assistant' && m.picks.length ? `${m.text}\n${m.picks.map(p => `${p.hit.id} ${p.hit.title}`).join('\n')}` : m.text,
      }))
    setChat(c => ({ messages: [...c.messages, { role: 'user', text }], loading: true }))
    const asked = lang
    try {
      const a = await api.recommend(text, history, asked, as)
      if (a.roadmap) return await roadmapFromChat(a.roadmap)
      if (a.roadmap === '' && a.picks.length) {
        // A topic: show the papers found, then build the roadmap from the first one.
        setChat(c => ({ messages: [...c.messages, { role: 'assistant', text: a.reply, picks: a.picks, lang: asked }], loading: true }))
        return await roadmapFromChat(a.picks[0]!.hit.id)
      }
      setChat(c => ({ messages: [...c.messages, { role: 'assistant', text: a.reply, picks: a.picks, lang: asked }], loading: false }))
    } catch (err) {
      setChat(c => ({ messages: [...c.messages, { role: 'error', text: errorText(err) }], loading: false }))
    }
  }
  const chatError = (msg: string) => setChat(c => ({ ...c, messages: [...c.messages, { role: 'error', text: msg }] }))

  return { aiMode, ask, chat, chatError, savedRoadmaps, setAiMode, setChat, showRoadmap }
}
export type SurveyState = ReturnType<typeof useSurvey>
