import { useEffect, useMemo, useRef, useState } from 'react'
import { type Lang, api } from './api'

/** A paper fetched and translated in a background tab; `docId` is set once it is in the library. */
type Job = { tab: number; docId: string | null; lang: Lang; done: number; total: number }

/** Papers being fetched or translated in a background tab. */
export function useArxivJobs() {
  // Papers picked from search, AI search or a roadmap that are being fetched or translated in a background
  // tab, by arXiv ID. The list stays where it is, so several can be started one after another.
  const [jobs, setJobs] = useState<Record<string, Job>>({})
  const jobsRef = useRef(jobs)
  jobsRef.current = jobs
  const arxivQueue = useRef<Promise<unknown>>(Promise.resolve())
  const lastArxiv = useRef(0)

  // Follow the background translations; a finished one leaves its tab and turns its button into Open.
  const runningJobs = Object.entries(jobs)
    .filter(([, j]) => j.docId)
    .map(([id]) => id)
    .join(',')
  useEffect(() => {
    if (!runningJobs) return
    const timer = setInterval(() => {
      for (const [hid, j] of Object.entries(jobsRef.current)) {
        if (!j.docId) continue
        api
          .status(j.docId, 'plain', j.lang)
          .then(s =>
            setJobs(prev => {
              const cur = prev[hid]
              if (!cur) return prev
              if (!s.running) {
                const { [hid]: _, ...rest } = prev
                return rest
              }
              return cur.done === s.done && cur.total === s.total ? prev : { ...prev, [hid]: { ...cur, done: s.done, total: s.total } }
            })
          )
          .catch(() => {})
      }
    }, 1500)
    return () => clearInterval(timer)
  }, [runningJobs])
  const working = useMemo(() => {
    const out: Record<string, { done: number; total: number }> = {}
    for (const [id, j] of Object.entries(jobs)) out[id] = { done: j.done, total: j.total }
    return out
  }, [jobs])
  const busyTabs = new Set(Object.values(jobs).map(j => j.tab))

  return { arxivQueue, busyTabs, jobs, jobsRef, lastArxiv, setJobs, working }
}
export type ArxivJobsState = ReturnType<typeof useArxivJobs>
