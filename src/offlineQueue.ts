import { useCallback, useEffect, useRef, useState } from 'react'
import { api, errorText, type PendingSync, type ZoteroBatchModifyInput, type ZoteroItem, type ZoteroUpdateItemInput } from './api'

export type OfflineOpInput =
  | { kind: 'updateItem'; itemKey: string; patch: ZoteroUpdateItemInput }
  | { kind: 'batchModify'; input: ZoteroBatchModifyInput }
  | { kind: 'deleteItems'; itemKeys: string[] }
  | { kind: 'mergeDuplicates'; primaryKey: string; trashKeys: string[]; patch: ZoteroUpdateItemInput }
  /** `key`: the one it is given in Zotero, so that sending it twice makes it once. */
  | { kind: 'createCollection'; name: string; parentKey: string | null; key?: string }
  | { kind: 'renameCollection'; colKey: string; name: string }
  | { kind: 'deleteCollection'; colKey: string; deleteItems: boolean }

/** `account`: whose library it changes, by Zotero user ID. It is sent to no other. */
export type OfflineOp = OfflineOpInput & { id: string; createdAt: number; account?: string }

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

/** Throws when there is no room for it: then nothing may be said to be saved. */
function saveOfflineQueue(list: OfflineOp[]) {
  if (list.length === 0) localStorage.removeItem(QUEUE_KEY)
  else localStorage.setItem(QUEUE_KEY, JSON.stringify(list))
  emit()
}

/** The account whose library this window shows. */
let account = ''
const isOf = (op: OfflineOp, who: string) => (op.account ?? who) === who
const waitingFor = (who: string) => loadOfflineQueue().filter(op => isOf(op, who)).length

export function setQueueAccount(who: string) {
  if (account === who) return
  account = who
  const list = loadOfflineQueue()
  // From before changes said whose they are: they belong to the account that was connected last.
  if (who && list.some(op => !op.account)) {
    try {
      saveOfflineQueue(list.map(op => ({ ...op, account: op.account ?? who })))
    } catch {
      /* no room: they stay as they are */
    }
  }
  emit()
}

/** Changes that wait for another account than `who`, until that one is connected again. */
export const queuedElsewhere = (who: string) => loadOfflineQueue().length - waitingFor(who)

/** Zotero could not be reached, or could not answer just now. The change is good and can be sent later. */
export function isNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  const msg = (typeof err === 'string' ? err : err instanceof Error ? err.message : '').toLowerCase()
  return /couldn't reach|network|timed out|timeout|offline|dns|connection|http 5\d\d|rate limit/.test(msg)
}

/** Something that has to be put right first: the change waits rather than being thrown away. */
const mustWait = (err: unknown) => isNetworkError(err) || /CONFLICT::|sync conflict|API key|User ID/i.test(errorText(err))

export function enqueueOfflineOp(op: OfflineOpInput): OfflineOp {
  const full = {
    ...op,
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
    ...(account && { account }),
  } as OfflineOp
  saveOfflineQueue([...loadOfflineQueue(), full])
  return full
}

/** Runs a change to Zotero after those that still wait, so that an older one never lands on top of it. */
export async function inOrder<T>(change: () => Promise<T>): Promise<T> {
  if (waitingFor(account) && (await flushOfflineQueue()).remaining) throw new Error('offline')
  return change()
}

/** A key for a new collection, as Zotero makes them. */
export const newZoteroKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), n => '23456789ABCDEFGHIJKLMNPQRSTUVWXYZ'[n % 33]).join('')

/** An edit to send later: only what was changed, so that what is changed elsewhere until then stays. */
export function laterEdit(item: ZoteroItem, patch: ZoteroUpdateItemInput): ZoteroUpdateItemInput {
  const had: Record<string, unknown> = { ...item }
  const same = (a: unknown, b: unknown) => (Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every(x => b.includes(x)) : (a ?? '') === (b ?? ''))
  const changed = Object.entries(patch).filter(([k, v]) => k !== 'expectedVersion' && k !== 'force' && !same(v, had[k]))
  return { ...Object.fromEntries(changed), force: true }
}

const send = (op: OfflineOp): Promise<unknown> => {
  switch (op.kind) {
    // What it was based on may have changed long since; that must not hold up the rest for good.
    case 'updateItem': return api.zoteroUpdateItem(op.itemKey, { ...op.patch, expectedVersion: undefined, force: true })
    case 'batchModify': return api.zoteroBatchModify(op.input)
    case 'deleteItems': return op.itemKeys.length === 1 ? api.zoteroDeleteItem(op.itemKeys[0]!) : api.zoteroBatchDelete(op.itemKeys)
    case 'mergeDuplicates': return api.zoteroMergeDuplicates(op.primaryKey, op.trashKeys, op.patch)
    case 'createCollection': return api.zoteroCreateCollection(op.name, op.parentKey, op.key)
    case 'renameCollection': return api.zoteroRenameCollection(op.colKey, op.name)
    case 'deleteCollection': return api.zoteroDeleteCollection(op.colKey, op.deleteItems)
  }
}

type Flushed = { flushed: number; remaining: number; error: string | null }
let flushing: Promise<Flushed> | null = null

/** One window at a time. */
const alone = <T,>(name: string, work: () => Promise<T>): Promise<T> =>
  navigator.locks ? (navigator.locks.request(name, work) as Promise<T>) : work()

export function flushOfflineQueue(): Promise<Flushed> {
  flushing ??= alone('readdikulus.offlineQueue', async () => {
    let flushed = 0
    let error: string | null = null
    let who = account
    // Read again each time: more may be put in line while one is on its way, and another account may be connected.
    while (loadOfflineQueue().length) {
      who = (await api.zoteroConfig()).settings.userId.trim()
      const op = loadOfflineQueue().find(o => isOf(o, who))
      if (!op) break
      const { id } = op
      try {
        await send(op)
        flushed++
      } catch (e) {
        error = errorText(e)
        // It and those after it stay, in their order.
        if (mustWait(e)) break
        // It can never go through, as when the paper was deleted elsewhere.
      }
      saveOfflineQueue(loadOfflineQueue().filter(o => o.id !== id))
    }
    return { flushed, remaining: waitingFor(who), error: error?.startsWith('CONFLICT::') ? null : error }
  }).finally(() => {
    flushing = null
  })
  return flushing
}

const FIRST_RETRY = 15_000
const LAST_RETRY = 300_000
/** Windows tell each other that something waits. */
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('readdikulus.sync') : null
const prodded = new Set<() => void>()
/** Something was left waiting for Zotero: it is tried again soon, and then less and less often until it is there. */
export function syncSoon() {
  for (const f of prodded) f()
  channel?.postMessage('waiting')
}

/**
 * Sends what waits for Zotero in any paper: changes to the library, notes and annotations. At the start, when the
 * network or the window comes back, and again and again while anything is left.
 */
export function useZoteroSync({ connected, account: who, marks, onLibrary, onPapers }: {
  connected: boolean
  account: string
  /** Annotations too: they are synced by themselves. */
  marks: boolean
  onLibrary: () => void
  onPapers: (done: PendingSync) => void
}) {
  const [queued, setQueued] = useState(() => waitingFor(who))
  const [waiting, setWaiting] = useState(0)
  const [online, setOnline] = useState(() => navigator.onLine)
  const [syncing, setSyncing] = useState(false)
  const [syncError, setSyncError] = useState<string | null>(null)
  const now = useRef({ connected, marks, onLibrary, onPapers })
  now.current = { connected, marks, onLibrary, onPapers }
  const left = useRef(0)
  left.current = queued + waiting
  const timer = useRef(0)
  const wait = useRef(FIRST_RETRY)
  const running = useRef<Promise<void> | null>(null)

  const syncNow = useCallback((): Promise<void> => {
    running.current ??= (async () => {
      window.clearTimeout(timer.current)
      if (!now.current.connected) return
      if (left.current) setSyncing(true)
      let remaining = left.current
      try {
        const lib = await flushOfflineQueue()
        const papers = await api.zoteroSyncPending(now.current.marks)
        const before = left.current
        remaining = lib.remaining + papers.waiting
        setQueued(lib.remaining)
        setWaiting(papers.waiting)
        setOnline(navigator.onLine && !papers.offline)
        const error = lib.error ?? papers.error ?? null
        setSyncError(error && !isNetworkError(error) ? error : null)
        if (lib.flushed) now.current.onLibrary()
        if (papers.notes.length || papers.annotations.length) now.current.onPapers(papers)
        if (remaining < before) wait.current = FIRST_RETRY
      } catch (e) {
        if (!isNetworkError(e)) setSyncError(errorText(e))
      } finally {
        running.current = null
        setSyncing(false)
        if (remaining > 0) {
          timer.current = window.setTimeout(() => void syncNow(), wait.current)
          wait.current = Math.min(LAST_RETRY, wait.current * 2)
        } else wait.current = FIRST_RETRY
      }
    })()
    return running.current
  }, [])

  useEffect(() => {
    setQueueAccount(who)
    setQueued(waitingFor(who))
  }, [who])

  useEffect(() => {
    if (!connected) return
    let last = 0
    const again = (delay: number) => {
      wait.current = FIRST_RETRY
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => void syncNow(), delay)
    }
    const start = window.setTimeout(() => void syncNow(), 3000)
    // The network says it is back a little before it is.
    const onOnline = () => {
      setOnline(true)
      again(1500)
    }
    const onOffline = () => setOnline(false)
    const onFocus = () => {
      if (!left.current || Date.now() - last < 10_000) return
      last = Date.now()
      again(300)
    }
    const prod = () => again(FIRST_RETRY)
    const queuedMore = () => {
      const n = waitingFor(account)
      setQueued(n)
      if (n && !running.current) prod()
    }
    const onStorage = (e: StorageEvent) => e.key === QUEUE_KEY && queuedMore()
    listeners.add(queuedMore)
    prodded.add(prod)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    window.addEventListener('focus', onFocus)
    window.addEventListener('storage', onStorage)
    channel?.addEventListener('message', prod)
    return () => {
      window.clearTimeout(start)
      window.clearTimeout(timer.current)
      listeners.delete(queuedMore)
      prodded.delete(prod)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('storage', onStorage)
      channel?.removeEventListener('message', prod)
    }
  }, [connected, who, syncNow])

  return { pending: queued + waiting, online, syncing, syncError, syncNow }
}
