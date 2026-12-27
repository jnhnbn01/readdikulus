import { useCallback, useEffect, useState } from 'react'
import { setAskLogo } from './BlockCopy'
import { modelLogo } from './Model'
import { type LlmStatus, type Role, type RoleOrMain, api } from './api'
import type { RightTab, SidebarsState } from './useSidebars'
import type { TabsState } from './useTabs'

const RIGHT_TAB_ROLE: Record<RightTab, Role> = { translation: 'translate', ai: 'ask', guide: 'guide', code: 'code', note: 'ask' }

/** The AI models in use and whether they work. */
export function useModels({ tabs, sides }: { tabs: TabsState; sides: SidebarsState }) {
  const { paperView, view } = tabs
  const { aiSide, dockChat, rightShown, rightTabNow } = sides

  // Translation and AI search need a working model backend (Claude Code by default); say so up
  // front instead of on first use.
  const [llms, setLlms] = useState<Partial<Record<RoleOrMain, LlmStatus>>>({})
  const checkLlm = useCallback(() => void api.llmStatuses().then(setLlms).catch(() => {}), [])
  useEffect(() => {
    void checkLlm()
    window.addEventListener('focus', checkLlm)
    return () => window.removeEventListener('focus', checkLlm)
  }, [checkLlm])
  /** What the AI on screen does, so the model in the top bar is the one that answers there. */
  const aiRole: Role =
    dockChat || aiSide
      ? 'ask'
      : view === 'doc'
        ? rightShown
          ? RIGHT_TAB_ROLE[rightTabNow]
          : paperView === 'roadmap'
            ? 'guide'
            : 'ask'
        : view === 'zotero'
          ? 'ask'
          : 'research'
  /** A role without a model of its own uses the main one. */
  const llmKey: RoleOrMain = llms[aiRole] ? aiRole : ''
  const llm = llms[llmKey] ?? null
  const askLlm = llms.ask ?? llms[''] ?? null
  // With backups saved, check now and then which backend answers, so the sidebar shows it.
  const watchBackup = (llm?.backups ?? 0) > 0
  useEffect(() => {
    if (!watchBackup) return
    const timer = window.setInterval(() => {
      void api
        .llmBackup(llmKey)
        .then(b =>
          setLlms(all => {
            const prev = all[llmKey]
            return prev && JSON.stringify(prev.backup) !== JSON.stringify(b) ? { ...all, [llmKey]: { ...prev, backup: b } } : all
          })
        )
        .catch(() => {})
    }, 4000)
    return () => window.clearInterval(timer)
  }, [watchBackup, llmKey])
  const activeLogo = modelLogo(askLlm?.backup ?? askLlm)
  useEffect(() => setAskLogo(activeLogo), [activeLogo])

  return { activeLogo, aiRole, askLlm, checkLlm, llm, llms }
}
export type ModelsState = ReturnType<typeof useModels>
