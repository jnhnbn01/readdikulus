import { useCallback, useEffect, useRef, useState } from 'react'

/** What the window tells: work in progress, errors, and short messages about annotations. */
export function useNotices() {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dismissedStatusErr, setDismissedStatusErr] = useState<string | null>(null)
  const [annUndoToast, setAnnUndoToast] = useState<string | null>(null)
  const annUndoTimerRef = useRef<number | null>(null)
  const flashAnnUndo = useCallback((msg: string) => {
    setAnnUndoToast(msg)
    if (annUndoTimerRef.current !== null) window.clearTimeout(annUndoTimerRef.current)
    annUndoTimerRef.current = window.setTimeout(() => {
      setAnnUndoToast(null)
      annUndoTimerRef.current = null
    }, msg.length > 40 ? 4500 : 1800)
  }, [])

  // Clean up lingering timers on unmount.
  useEffect(() => () => {
    if (annUndoTimerRef.current !== null) window.clearTimeout(annUndoTimerRef.current)
  }, [])
  const [annSyncing, setAnnSyncing] = useState(false)
  const [annSyncNotice, setAnnSyncNotice] = useState<string | null>(null)
  const [annSyncError, setAnnSyncError] = useState<string | null>(null)

  return {
    annSyncError, annSyncNotice, annSyncing, annUndoToast, busy, dismissedStatusErr, error, flashAnnUndo,
    setAnnSyncError, setAnnSyncNotice, setAnnSyncing, setBusy, setDismissedStatusErr, setError,
  }
}
export type NoticesState = ReturnType<typeof useNotices>
