import { useMemo, useRef, useState } from 'react'
import type { Working } from './Working'

/** Papers picked from search, AI search or a roadmap that are being fetched in a background tab. */
export function useArxivJobs() {
  // By arXiv ID, with their tabs. The list stays where it is, so several can be started one after another.
  const [jobs, setJobs] = useState<Record<string, { tab: number }>>({})
  const jobsRef = useRef(jobs)
  jobsRef.current = jobs
  const arxivQueue = useRef<Promise<unknown>>(Promise.resolve())
  const lastArxiv = useRef(0)
  const textQueue = useRef<Promise<unknown>>(Promise.resolve())
  const working = useMemo<Working>(() => new Set(Object.keys(jobs)), [jobs])
  const busyTabs = new Set(Object.values(jobs).map(j => j.tab))

  return { arxivQueue, busyTabs, jobsRef, lastArxiv, setJobs, textQueue, working }
}
export type ArxivJobsState = ReturnType<typeof useArxivJobs>
