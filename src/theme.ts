import { getCurrentWindow } from '@tauri-apps/api/window'
import { api } from './api'

export type Theme = 'light' | 'dark'
const KEY = 'openpaper.theme'
const READER_LIGHT_KEY = 'readdikulus.readerLight'

/** The saved choice, or the system appearance until the reader picks one. */
export function initialTheme(): Theme {
  const saved = localStorage.getItem(KEY)
  if (saved === 'light' || saved === 'dark') return saved
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** Whether the paper reader canvas stays in crisp light mode even when app dark mode is active. */
export function initialReaderLight(): boolean {
  return localStorage.getItem(READER_LIGHT_KEY) === '1'
}

function notifyThemeChanged() {
  window.dispatchEvent(new Event('readdikulus-theme'))
}

/** Paints the page, native title bar, and native macOS Liquid Glass appearance. */
export function applyTheme(theme: Theme, save = false) {
  const root = document.documentElement
  root.classList.add('theme-switching')
  root.dataset.theme = theme
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')))
  if (save) localStorage.setItem(KEY, theme)
  notifyThemeChanged()
  if ('__TAURI_INTERNALS__' in window) {
    void getCurrentWindow().setTheme(theme).catch(() => {})
    void api.setWindowAppearance(theme === 'dark').catch(() => {})
  }
}

export function applyReaderLight(enabled: boolean, save = false) {
  const root = document.documentElement
  root.dataset.readerLight = enabled ? '1' : '0'
  if (save) localStorage.setItem(READER_LIGHT_KEY, enabled ? '1' : '0')
  notifyThemeChanged()
}

export function subscribeTheme(fn: () => void): () => void {
  window.addEventListener('readdikulus-theme', fn)
  return () => window.removeEventListener('readdikulus-theme', fn)
}
