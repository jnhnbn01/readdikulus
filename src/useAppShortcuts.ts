import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useEffect } from 'react'
import { nativeMenu } from './appWindow'
import { matches } from './keymap'
import { isLetter, modKey } from './platform'
import { applyTheme, initialTheme } from './theme'
import type { AnnotationsState } from './useAnnotations'
import type { AssistantChatState } from './useAssistantChat'
import type { DialogsState } from './useDialogs'
import type { DockMenusState } from './useDockMenus'
import type { OpenPapersState } from './useOpenPapers'
import type { PaperState } from './usePaper'
import type { SidebarsState } from './useSidebars'
import type { SplitViewState } from './useSplitView'
import type { TabsState } from './useTabs'
import type { WorkspaceState } from './useWorkspace'

/** The keys and menu commands that work everywhere in the window. */
export function useAppShortcuts({
  tabs,
  paper,
  split,
  assist,
  sides,
  dialogs,
  marks,
  dock,
  opener,
  workspace,
}: {
  tabs: TabsState
  paper: PaperState
  split: SplitViewState
  assist: AssistantChatState
  sides: SidebarsState
  dialogs: DialogsState
  marks: AnnotationsState
  dock: DockMenusState
  opener: OpenPapersState
  workspace: WorkspaceState
}) {
  const { activeTab, closeCurrentTab, detachTab, pickTab, reopenClosedTab, setView, tabsRef, togglePin, viewRef } = tabs
  const { stepKeySentence } = paper
  const { toggleSplit } = split
  const { assistant } = assist
  const { setAnnOpen } = sides
  const { setBoardOpen, setCmdOpen, setQuickOpen, setSettingsTab, setShortcutsOpen } = dialogs
  const { undoAnnotationRef } = marks
  const { setDockPop } = dock
  const { newTab } = opener
  const { setBottomOpen, setZen } = workspace

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.altKey) return
      const tabs = tabsRef.current
      if (e.ctrlKey && !e.metaKey && e.key === 'Tab') {
        e.preventDefault()
        const i = tabs.findIndex(x => x.id === activeTab.current)
        return pickTab(tabs[(i + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length]!.id)
      }
      if (matches(e, 'reopenTab')) {
        e.preventDefault()
        return reopenClosedTab()
      }
      if (matches(e, 'toggleTheme')) {
        e.preventDefault()
        return applyTheme(initialTheme() === 'dark' ? 'light' : 'dark', true)
      }
      if (matches(e, 'commandPalette')) {
        e.preventDefault()
        return setCmdOpen(o => !o)
      }
      if (matches(e, 'quickOpen')) {
        e.preventDefault()
        return setQuickOpen(q => (q ? null : 'files'))
      }
      if (matches(e, 'goToSymbol')) {
        e.preventDefault()
        return setQuickOpen(q => (q ? null : 'symbols'))
      }
      if (matches(e, 'toggleZen')) {
        e.preventDefault()
        return setZen(z => !z)
      }
      if (matches(e, 'toggleBottomPanel')) {
        e.preventDefault()
        return setBottomOpen(o => !o)
      }
      if (matches(e, 'readingBoard')) {
        e.preventDefault()
        return setBoardOpen(o => !o)
      }
      if (matches(e, 'nextKeySentence') || matches(e, 'prevKeySentence')) {
        e.preventDefault()
        return stepKeySentence.current(matches(e, 'nextKeySentence') ? 1 : -1)
      }
      if (matches(e, 'togglePinTab')) {
        e.preventDefault()
        return togglePin(activeTab.current)
      }
      if (matches(e, 'detachTab')) {
        e.preventDefault()
        return detachTab(activeTab.current)
      }
      if (matches(e, 'focusAi')) {
        e.preventDefault()
        if (viewRef.current === 'doc') {
          setDockPop(null)
          assistant.setOpen(true)
        } else if (viewRef.current === 'arxiv' || viewRef.current === 'hot' || viewRef.current === 'ranking' || viewRef.current === 'graph' || viewRef.current === 'mindmap' || viewRef.current === 'ai') {
          window.dispatchEvent(new Event('readdikulus-focus-ai'))
        } else {
          setView('ai')
        }
        return
      }
      if (!modKey(e)) return
      if (e.shiftKey) return
      const n = /^Digit([1-9])$/.exec(e.code)?.[1]
      if (n) {
        // ⌘9 is the last tab, as in a browser.
        e.preventDefault()
        const target = n === '9' ? tabs[tabs.length - 1] : tabs[Number(n) - 1]
        if (target) pickTab(target.id)
      } else if (e.key === ',' || e.code === 'Comma') {
        e.preventDefault()
        setSettingsTab(cur => (cur ? null : 'general'))
      } else if (e.key === '/' || e.code === 'Slash') {
        e.preventDefault()
        setShortcutsOpen(o => !o)
      } else if (isLetter(e, 'z')) {
        const target = e.target as HTMLElement | null
        const editable = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
        if (!editable && !document.querySelector('.modal-back') && viewRef.current === 'doc') {
          e.preventDefault()
          void undoAnnotationRef.current()
        }
      } else if (!nativeMenu && isLetter(e, 't')) {
        e.preventDefault()
        newTab()
      } else if (!nativeMenu && isLetter(e, 'w')) {
        e.preventDefault()
        closeCurrentTab()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [newTab, closeCurrentTab, pickTab, reopenClosedTab, assistant.setOpen])
  useEffect(() => {
    if (!nativeMenu) return
    let stop: (() => void) | undefined
    let gone = false
    void listen<string>('menu', e => {
      if (e.payload === 'new-tab') newTab()
      else if (e.payload === 'close-tab') closeCurrentTab()
      else if (e.payload === 'settings') setSettingsTab(cur => (cur ? null : 'general'))
      else if (e.payload === 'shortcuts') setShortcutsOpen(o => !o)
      else if (e.payload === 'undo') {
        const active = document.activeElement as HTMLElement | null
        const editable = !!active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
        if (editable) {
          try {
            document.execCommand('undo')
          } catch {
            /* ignore */
          }
        } else if (!document.querySelector('.modal-back') && viewRef.current === 'doc') {
          void undoAnnotationRef.current()
        }
      }
    }, { target: getCurrentWindow().label })
      .then(un => (gone ? un() : (stop = un)))
      .catch(() => {})
    return () => {
      gone = true
      stop?.()
    }
  }, [newTab, closeCurrentTab])
  // Keyboard shortcuts: Cmd+\ toggles Split Editor, Cmd+. toggles Right Inspector.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (matches(e, 'toggleSplit')) {
        e.preventDefault()
        toggleSplit()
      } else if (matches(e, 'toggleInspector')) {
        // Only where the inspector exists; elsewhere the toggle flipped hidden state and the
        // panel then popped open unexpectedly on the next paper.
        if (viewRef.current !== 'doc') return
        e.preventDefault()
        setAnnOpen(v => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggleSplit])
}
