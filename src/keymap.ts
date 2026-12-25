// Customizable keyboard shortcuts. Each workspace command has a default combo that the user can
// rebind in Shortcuts (⌘/); bindings are stored in localStorage and every window reads them.
// Combos are written like `Mod+Shift+P`, where Mod is ⌘. Letters and digits match by physical key,
// so they keep working with Korean, Japanese and other non-Latin input sources.

import { useSyncExternalStore } from 'react'

export type CommandId =
  | 'quickOpen'
  | 'goToSymbol'
  | 'commandPalette'
  | 'toggleZen'
  | 'toggleBottomPanel'
  | 'toggleInspector'
  | 'toggleSidebar'
  | 'toggleSplit'
  | 'focusAi'
  | 'reopenTab'
  | 'toggleTheme'
  | 'findInPaper'
  | 'readingBoard'
  | 'togglePinTab'
  | 'detachTab'
  | 'nextKeySentence'
  | 'prevKeySentence'

/** Label keys go through `t()` where they are shown. */
export const COMMANDS: { id: CommandId; label: string; combo: string }[] = [
  { id: 'quickOpen', label: 'Quick open: tabs and papers', combo: 'Mod+P' },
  { id: 'goToSymbol', label: 'Go to section, figure, table or equation', combo: 'Mod+Shift+O' },
  { id: 'commandPalette', label: 'Full-text search & command palette', combo: 'Mod+K' },
  { id: 'findInPaper', label: 'Find in current paper', combo: 'Mod+F' },
  { id: 'toggleZen', label: 'Toggle focus mode', combo: 'Mod+Shift+Enter' },
  { id: 'toggleBottomPanel', label: 'Toggle bottom panel (problems, tasks, activity)', combo: 'Mod+J' },
  { id: 'toggleInspector', label: 'Show or hide notes and paper info', combo: 'Mod+.' },
  { id: 'toggleSidebar', label: 'Show or hide sidebar', combo: 'Mod+B' },
  { id: 'toggleSplit', label: 'Toggle split view', combo: 'Mod+\\' },
  { id: 'focusAi', label: 'Focus floating AI chat dock', combo: 'Mod+L' },
  { id: 'reopenTab', label: 'Reopen closed tab', combo: 'Mod+Shift+T' },
  { id: 'togglePinTab', label: 'Pin or unpin the current tab', combo: 'Mod+Shift+P' },
  { id: 'detachTab', label: 'Move the current tab to a new window', combo: 'Mod+Shift+N' },
  { id: 'readingBoard', label: 'Open the reading board', combo: 'Mod+Shift+R' },
  { id: 'nextKeySentence', label: 'Next key sentence', combo: 'Mod+Alt+Down' },
  { id: 'prevKeySentence', label: 'Previous key sentence', combo: 'Mod+Alt+Up' },
  { id: 'toggleTheme', label: 'Toggle Light / Dark theme', combo: 'Mod+Shift+L' },
]

const STORE_KEY = 'readdikulus.keymap.v1'
const listeners = new Set<() => void>()

function loadOverrides(): Partial<Record<CommandId, string>> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as unknown
    if (!raw || typeof raw !== 'object') return {}
    const out: Partial<Record<CommandId, string>> = {}
    for (const c of COMMANDS) {
      const v = (raw as Record<string, unknown>)[c.id]
      if (typeof v === 'string' && v) out[c.id] = v
    }
    return out
  } catch {
    return {}
  }
}

let overrides = loadOverrides()
let snapshot = build()

function build(): Record<CommandId, string> {
  const map = {} as Record<CommandId, string>
  for (const c of COMMANDS) map[c.id] = overrides[c.id] ?? c.combo
  return map
}

function emit() {
  snapshot = build()
  for (const f of listeners) f()
}

// Another window rebinding a key updates this one too.
window.addEventListener('storage', e => {
  if (e.key !== STORE_KEY) return
  overrides = loadOverrides()
  emit()
})

export function getKeymap(): Record<CommandId, string> {
  return snapshot
}

export function useKeymap(): Record<CommandId, string> {
  return useSyncExternalStore(
    f => {
      listeners.add(f)
      return () => listeners.delete(f)
    },
    getKeymap
  )
}

/** Sets a command's combo; `null` restores its default. */
export function setBinding(id: CommandId, combo: string | null) {
  const def = COMMANDS.find(c => c.id === id)?.combo
  if (!combo || combo === def) delete overrides[id]
  else overrides[id] = combo
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(overrides))
  } catch {
    /* ignore quota errors */
  }
  emit()
}

export function resetAllBindings() {
  overrides = {}
  try {
    localStorage.removeItem(STORE_KEY)
  } catch {
    /* ignore */
  }
  emit()
}

/** Shortcuts owned by the macOS menu or the reader that can't be rebound here. */
export const RESERVED = new Set(['Mod+T', 'Mod+W', 'Mod+Z', 'Mod+,', 'Mod+/', 'Mod+D', 'Mod+[', 'Mod+=', 'Mod+-', 'Mod+0', 'Mod+C', 'Mod+V', 'Mod+X', 'Mod+A', 'Mod+Q', 'Mod+H', 'Mod+M'])

function keyName(e: KeyboardEvent): string | null {
  const code = e.code
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  const named: Record<string, string> = {
    Enter: 'Enter',
    Space: 'Space',
    Period: '.',
    Comma: ',',
    Slash: '/',
    Backslash: '\\',
    BracketLeft: '[',
    BracketRight: ']',
    Semicolon: ';',
    Quote: "'",
    Backquote: '`',
    Minus: '-',
    Equal: '=',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Escape: 'Escape',
    Tab: 'Tab',
    Backspace: 'Backspace',
  }
  if (named[code]) return named[code]!
  if (/^F([1-9]|1[0-2])$/.test(e.key)) return e.key
  return null
}

/** The combo a key event spells, or null for a lone modifier or an unknown key. */
export function comboFromEvent(e: KeyboardEvent): string | null {
  const key = keyName(e)
  if (!key) return null
  const parts: string[] = []
  if (e.metaKey) parts.push('Mod')
  if (e.ctrlKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  parts.push(key)
  return parts.join('+')
}

/** True when `e` is the key currently bound to `id`. */
export function matches(e: KeyboardEvent, id: CommandId): boolean {
  if (e.isComposing) return false
  const combo = comboFromEvent(e)
  return !!combo && combo === snapshot[id]
}

/** `Mod+Shift+P` → `⇧⌘P`, in the order macOS menus use. */
export function formatCombo(combo: string): string {
  const parts = combo.split('+')
  const key = parts.pop() ?? ''
  const glyph: Record<string, string> = { Enter: '↩', Space: 'Space', Up: '↑', Down: '↓', Left: '←', Right: '→', Escape: 'Esc', Tab: '⇥', Backspace: '⌫' }
  let out = ''
  if (parts.includes('Ctrl')) out += '⌃'
  if (parts.includes('Alt')) out += '⌥'
  if (parts.includes('Shift')) out += '⇧'
  if (parts.includes('Mod')) out += '⌘'
  return out + (glyph[key] ?? key)
}

export function shortcutFor(id: CommandId): string {
  return formatCombo(snapshot[id])
}
