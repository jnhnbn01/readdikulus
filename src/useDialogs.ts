import { useCallback, useEffect, useState } from 'react'
import type { SettingsTab } from './Settings'
import { type CompareRequestPaper, type PromptId, api } from './api'

const ONBOARDED_KEY = 'readdikulus.onboarded.v1'

/** Which dialog is open. */
export function useDialogs() {
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null)
  const [settingsPrompt, setSettingsPrompt] = useState<PromptId>('translation')
  const [promptFeedbackTarget, setPromptFeedbackTarget] = useState<'left' | 'right' | null>(null)
  const openPromptSettings = useCallback((id: PromptId) => {
    setSettingsPrompt(id)
    setSettingsTab('prompts')
  }, [])
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [onboardingOpen, setOnboardingOpen] = useState(false)

  // Auto-open the 3-step setup wizard only on a genuine fresh install (never for existing users).
  useEffect(() => {
    if (localStorage.getItem(ONBOARDED_KEY)) return
    let live = true
    void Promise.all([api.list().catch(() => null), api.zoteroConfig().catch(() => null)]).then(([list, zcfg]) => {
      if (!live) return
      const hasPapers = (list?.length ?? 0) > 0
      const hasZotero = !!zcfg?.keyHint && !!zcfg.settings.userId
      if (hasPapers || hasZotero) {
        localStorage.setItem(ONBOARDED_KEY, '1')
      } else {
        setOnboardingOpen(true)
      }
    })
    return () => {
      live = false
    }
  }, [])
  const [cmdOpen, setCmdOpen] = useState(false)
  const [quickOpen, setQuickOpen] = useState<'files' | 'symbols' | null>(null)
  const [boardOpen, setBoardOpen] = useState(false)
  const [comparePapers, setComparePapers] = useState<CompareRequestPaper[] | null>(null)
  const [glossaryTarget, setGlossaryTarget] = useState<'left' | 'right' | null>(null)

  return {
    boardOpen, cmdOpen, comparePapers, glossaryTarget, onboardingOpen, openPromptSettings, promptFeedbackTarget,
    quickOpen, setBoardOpen, setCmdOpen, setComparePapers, setGlossaryTarget, setOnboardingOpen,
    setPromptFeedbackTarget, setQuickOpen, setSettingsTab, setShortcutsOpen, settingsPrompt, settingsTab,
    shortcutsOpen,
  }
}
export type DialogsState = ReturnType<typeof useDialogs>
