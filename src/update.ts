import { useSyncExternalStore } from 'react'
import { api, errorText } from './api'

/**
 * Whether a newer version is out, and installing it. Looked up when the app starts, every hour, and
 * when the window comes back to the front after a while. A look-up nobody asked for fails in silence.
 */
export type UpdateState = {
  phase: 'idle' | 'checking' | 'latest' | 'available' | 'installing'
  /** The version that is out, once one is known: `1.4.0`. */
  version: string | null
  /** Of the download. */
  percent: number
  error: string | null
}

const HOUR = 60 * 60 * 1000
const FOCUS_GAP = 10 * 60 * 1000
let state: UpdateState = { phase: 'idle', version: null, percent: 0, error: null }
let last = 0
const listeners = new Set<() => void>()
const set = (p: Partial<UpdateState>) => {
  state = { ...state, ...p }
  listeners.forEach(f => f())
}

export async function checkForUpdate(asked = true) {
  if (state.phase === 'checking' || state.phase === 'installing') return
  const before = state
  last = Date.now()
  if (asked) set({ phase: 'checking', error: null })
  try {
    const u = await api.updateCheck()
    if ((state.phase as string) === 'installing') return
    set(u.available ? { phase: 'available', version: u.latest?.replace(/^v/, '') ?? null, error: null } : { phase: 'latest', version: null, error: null })
  } catch (e) {
    if (asked) set({ ...before, phase: before.version ? 'available' : 'idle', error: errorText(e) })
  }
}

/** The app quits and opens again as the new version, so this only comes back when it failed. */
export async function installUpdate() {
  if (state.phase === 'installing') return
  set({ phase: 'installing', percent: 0, error: null })
  try {
    await api.updateInstall(percent => set({ percent }))
  } catch (e) {
    set({ phase: 'available', error: errorText(e) })
  }
}

export function watchForUpdates() {
  const quiet = () => void checkForUpdate(false)
  const first = window.setTimeout(quiet, 4000)
  const hourly = window.setInterval(quiet, HOUR)
  const onFocus = () => {
    if (last && Date.now() - last > FOCUS_GAP) quiet()
  }
  window.addEventListener('focus', onFocus)
  return () => {
    window.clearTimeout(first)
    window.clearInterval(hourly)
    window.removeEventListener('focus', onFocus)
  }
}

export const useUpdate = () =>
  useSyncExternalStore(
    f => {
      listeners.add(f)
      return () => void listeners.delete(f)
    },
    () => state
  )
