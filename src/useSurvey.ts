import { useEffect, useRef, useState } from 'react'
import { growMap } from './MindMap'
import type { ChatState } from './Ai'
import type { RoadmapState } from './Roadmap'
import { api, errorText } from './api'
import type { LanguageState } from './useLanguage'
import type { PaperState } from './usePaper'
import type { TabsState } from './useTabs'

const AI_CHAT_KEY = 'readdikulus.aiChat.v1'

/** The AI paper finder, and the reading roadmap of a paper. */
export function useSurvey({
  tabs,
  language,
  paper,
}: {
  tabs: TabsState
  language: LanguageState
  paper: PaperState
}) {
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
          const parsed = JSON.parse(raw) as { messages?: ChatState['messages'] }
          if (Array.isArray(parsed.messages) && parsed.messages.length > 0) {
            setChat(cur => (cur.messages.length === 0 ? { messages: parsed.messages!.slice(-80), loading: false } : cur))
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
  }, [chat.messages, chat.loading])

  /** Shows the reading roadmap of a paper: the saved one, or a new one built now. With `saved` none is built; the view offers to. */
  const roadmapSeq = useRef(new Map<number, number>())
  const showRoadmap = (docId: string, seedTitle: string, fresh: boolean | 'saved' = false) => {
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
    setRoadmapIn(inTab, () => ({ docId, seedTitle, data: null, step: fresh === true ? 'references' : null, error: null, looking: true }))
    // Only the tab's latest request may update it (another paper, language or a newer build).
    const mine = (r: RoadmapState | null) => seq === roadmapSeq.current.get(inTab) && r?.docId === docId
    const set = (f: (r: RoadmapState) => RoadmapState) => setRoadmapIn(inTab, r => (mine(r) ? f(r!) : r))
    // A saved one comes without a step; a new one joins the mind map.
    let built = false
    const found =
      fresh === 'saved'
        ? api.roadmapSaved(docId, asked)
        : api.roadmap(docId, asked, fresh, step => {
            built = true
            set(r => ({ ...r, step }))
          })
    found
      .then(data => {
        if (built) void growMap(docId, asked)
        set(r => ({ ...r, data, step: null, looking: false }))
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

  const ask = async (text: string) => {
    const history = chat.messages
      .filter(m => m.role !== 'error')
      .map(m => ({
        role: m.role,
        text: m.role === 'assistant' && m.picks.length ? `${m.text}\n${m.picks.map(p => `${p.hit.id} ${p.hit.title}`).join('\n')}` : m.text,
      }))
    setChat(c => ({ messages: [...c.messages, { role: 'user', text }], loading: true }))
    const asked = lang
    try {
      const a = await api.recommend(text, history, asked)
      setChat(c => ({ messages: [...c.messages, { role: 'assistant', text: a.reply, picks: a.picks, lang: asked }], loading: false }))
    } catch (err) {
      setChat(c => ({ messages: [...c.messages, { role: 'error', text: errorText(err) }], loading: false }))
    }
  }
  const chatError = (msg: string) => setChat(c => ({ ...c, messages: [...c.messages, { role: 'error', text: msg }] }))

  return { ask, chat, chatError, setChat, showRoadmap }
}
export type SurveyState = ReturnType<typeof useSurvey>
