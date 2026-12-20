import { useCallback, useEffect, useState } from 'react'
import { api, errorText, type ZoteroBatchModifyInput, type ZoteroUpdateItemInput } from './api'

export type OfflineOpInput =
  | { kind: 'updateItem'; itemKey: string; patch: ZoteroUpdateItemInput }
  | { kind: 'batchModify'; input: ZoteroBatchModifyInput }
  | { kind: 'deleteItems'; itemKeys: string[] }
  | { kind: 'createCollection'; name: string; parentKey: string | null }
  | { kind: 'renameCollection'; colKey: string; name: string }
  | { kind: 'deleteCollection'; colKey: string; deleteItems: boolean }

export type OfflineOp = OfflineOpInput & { id: string; createdAt: number }

const QUEUE_KEY = 'readdikulus.offlineQueue.v1'
const listeners = new Set<() => void>()

function emit() {
  for (const fn of listeners) fn()
}

export function loadOfflineQueue(): OfflineOp[] {
  try {
    const raw = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]') as unknown
    return Array.isArray(raw) ? (raw as OfflineOp[]) : []
  } catch {
    return []
  }
}

function saveOfflineQueue(list: OfflineOp[]) {
  try {
    if (list.length === 0) localStorage.removeItem(QUEUE_KEY)
    else localStorage.setItem(QUEUE_KEY, JSON.stringify(list))
  } catch {
    /* ignore */
  }
  emit()
}

/** Returns true when an error looks like an offline / transient network failure worth queueing. */
export function isNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  const msg = (typeof err === 'string' ? err : err instanceof Error ? err.message : '').toLowerCase()
  return (
    msg.includes("couldn't reach zotero") ||
    msg.includes('network') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('offline') ||
    msg.includes('dns') ||
    msg.includes('connection')
  )
}

export function enqueueOfflineOp(op: OfflineOpInput): OfflineOp {
  const full = {
    ...op,
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
  } as OfflineOp
  const list = loadOfflineQueue()
  list.push(full)
  saveOfflineQueue(list)
  return full
}

let flushingPromise: Promise<{ flushed: number; remaining: number; error: string | null }> | null = null

export async function flushOfflineQueue(): Promise<{ flushed: number; remaining: number; error: string | null }> {
  if (flushingPromise) return flushingPromise
  flushingPromise = (async () => {
    const list = loadOfflineQueue()
    if (!list.length) return { flushed: 0, remaining: 0, error: null }
    let flushed = 0
    let error: string | null = null
    const remaining: OfflineOp[] = []

    for (let i = 0; i < list.length; i++) {
      const op = list[i]!
      try {
        switch (op.kind) {
          case 'updateItem':
            await api.zoteroUpdateItem(op.itemKey, op.patch)
            break
          case 'batchModify':
            await api.zoteroBatchModify(op.input)
            break
          case 'deleteItems':
            if (op.itemKeys.length === 1) await api.zoteroDeleteItem(op.itemKeys[0]!)
            else await api.zoteroBatchDelete(op.itemKeys)
            break
          case 'createCollection':
            await api.zoteroCreateCollection(op.name, op.parentKey)
            break
          case 'renameCollection':
            await api.zoteroRenameCollection(op.colKey, op.name)
            break
          case 'deleteCollection':
            await api.zoteroDeleteCollection(op.colKey, op.deleteItems)
            break
        }
        flushed++
      } catch (e) {
        if (isNetworkError(e)) {
          // Stop flushing and keep this + subsequent ops in order for when connectivity returns.
          remaining.push(...list.slice(i))
          error = errorText(e)
          break
        }
        // Non-network error (e.g., item deleted elsewhere): drop the stale op and report.
        error = errorText(e)
      }
    }

    saveOfflineQueue(remaining)
    return { flushed, remaining: remaining.length, error }
  })().finally(() => {
    flushingPromise = null
  })
  return flushingPromise
}

export function useOfflineQueue(onSynced?: () => void) {
  const [pending, setPending] = useState<number>(() => loadOfflineQueue().length)
  const [online, setOnline] = useState<boolean>(() => (typeof navigator === 'undefined' ? true : navigator.onLine))
  const [syncing, setSyncing] = useState(false)
  const [syncError, setSyncError] = useState<string | null>(null)

  const syncNow = useCallback(async () => {
    if (!loadOfflineQueue().length) return
    setSyncing(true)
    setSyncError(null)
    try {
      const res = await flushOfflineQueue()
      setPending(res.remaining)
      if (res.error) setSyncError(res.error)
      if (res.flushed > 0) onSynced?.()
    } finally {
      setSyncing(false)
    }
  }, [onSynced])

  useEffect(() => {
    const update = () => setPending(loadOfflineQueue().length)
    listeners.add(update)
    const onOnline = () => {
      setOnline(true)
      void syncNow()
    }
    const onOffline = () => setOnline(false)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      listeners.delete(update)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [syncNow])

  return { pending, online, syncing, syncError, syncNow }
}
