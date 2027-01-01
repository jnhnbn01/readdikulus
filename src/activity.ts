// AI work started from this window: what is running now, and a log of finished questions,
// summaries and explanations with their answers, so earlier answers can be reopened.
// Token estimates come from the backend's usage ledger (`api.usageSummary`); this log keeps the text.

import { useSyncExternalStore } from 'react'

export type AiKind = 'ask' | 'summary' | 'gloss' | 'compare' | 'glossary' | 'translate' | 'roadmap' | 'search' | 'library' | 'guide' | 'distill' | 'mindmap' | 'code' | 'note' | 'other'

export type AiTask = { id: number; kind: AiKind; doc: string | null; title: string; startedAt: number }

export type AiLogEntry = {
  id: number
  kind: AiKind
  doc: string | null
  title: string
  answer: string
  at: number
  ms: number
  ok: boolean
}

const LOG_KEY = 'readdikulus.aiLog.v1'
const KEEP = 200
const ANSWER_MAX = 8000

let seq = Date.now()
let pending: AiTask[] = []
let log: AiLogEntry[] = loadLog()
let state = { pending, log }
const listeners = new Set<() => void>()

function loadLog(): AiLogEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LOG_KEY) ?? '[]') as unknown
    return Array.isArray(raw)
      ? raw.filter((x): x is AiLogEntry => !!x && typeof x === 'object' && typeof (x as AiLogEntry).at === 'number')
      : []
  } catch {
    return []
  }
}

function emit() {
  state = { pending, log }
  for (const f of listeners) f()
}

function save() {
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify(log))
  } catch {
    /* ignore quota errors */
  }
}

window.addEventListener('storage', e => {
  if (e.key !== LOG_KEY) return
  log = loadLog()
  emit()
})

/** Runs an AI call, showing it as a running task and logging its answer when it ends. */
export async function trackAi<T>(
  meta: { kind: AiKind; doc: string | null; title: string },
  run: () => Promise<T>,
  answerOf?: (result: T) => string
): Promise<T> {
  const task: AiTask = { ...meta, id: ++seq, startedAt: Date.now() }
  pending = [...pending, task]
  emit()
  const finish = (ok: boolean, answer: string) => {
    pending = pending.filter(x => x.id !== task.id)
    log = [
      ...log,
      {
        id: task.id,
        kind: meta.kind,
        doc: meta.doc,
        title: meta.title.slice(0, 300),
        answer: answer.slice(0, ANSWER_MAX),
        at: Date.now(),
        ms: Date.now() - task.startedAt,
        ok,
      },
    ].slice(-KEEP)
    save()
    emit()
  }
  try {
    const result = await run()
    finish(true, answerOf ? answerOf(result) : '')
    return result
  } catch (e) {
    finish(false, String(e))
    throw e
  }
}

export function useAiActivity(): { pending: AiTask[]; log: AiLogEntry[] } {
  return useSyncExternalStore(
    f => {
      listeners.add(f)
      return () => listeners.delete(f)
    },
    () => state
  )
}

export function clearAiLog() {
  log = []
  save()
  emit()
}
