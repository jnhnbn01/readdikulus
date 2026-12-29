import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useEffect, useRef } from 'react'
import { api } from './api'
import { inTauri, nativeMenu } from './appWindow'
import { initialTheme } from './theme'

/** What the small windows of a paper share: they look like the app, and Esc, ⌘W and the paper's closing close them. */
export function useOwnWindow(close: () => void) {
  const now = useRef(close)
  now.current = close
  useEffect(() => {
    if (inTauri) void api.setWindowAppearance(initialTheme() === 'dark').catch(() => {})
    const onKey = (e: KeyboardEvent) => {
      // Not while a letter is being put together (Hangul, kana), nor when Esc was meant for a menu.
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && e.keyCode !== 229) now.current()
    }
    window.addEventListener('keydown', onKey)
    const on = (event: string, f: (payload: string) => void) =>
      inTauri ? listen<string>(event, e => f(e.payload), { target: getCurrentWindow().label }) : null
    const offs = [
      on('close-note', () => now.current()),
      // On macOS ⌘W and ⌘Z are the menu's.
      nativeMenu ? on('menu', id => (id === 'close-tab' ? now.current() : id === 'undo' && document.execCommand('undo'))) : null,
    ]
    return () => {
      window.removeEventListener('keydown', onKey)
      offs.forEach(off => void off?.then(un => un()).catch(() => {}))
    }
  }, [])
}
