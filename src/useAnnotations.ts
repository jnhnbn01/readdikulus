import { useCallback, useEffect, useRef, useState } from 'react'
import { rankTags, setKnownTags, withTags } from './TagInput'
import { type Annotation, type CreateAnnotationInput, type Doc, type UpdateAnnotationInput, type ZoteroLink, api, errorText } from './api'
import { copyToClipboard } from './citations'
import { buildStudyNoteMarkdown } from './exportNote'
import { t } from './i18n'
import { noteDrafts } from './noteDrafts'
import { problemsChanged, syncSoon } from './offlineQueue'
import { withPictures, withoutPictures } from './notePictures'
import { withTextFit } from './textBox'
import { overviewSoon } from './researchStore'
import type { NoticesState } from './useNotices'
import type { PaperState } from './usePaper'
import type { PaperNotesState } from './usePaperNotes'
import type { SidebarsState } from './useSidebars'
import type { SplitViewState } from './useSplitView'
import type { TabsState } from './useTabs'
import type { ZoteroLibraryState } from './useZoteroLibrary'

/** The highlights and other annotations of the paper: making, changing, undoing and syncing them. */
export function useAnnotations({
  notices,
  tabs,
  paper,
  split,
  sides,
  zotero,
  noteStore,
}: {
  notices: NoticesState
  tabs: TabsState
  paper: PaperState
  split: SplitViewState
  sides: SidebarsState
  zotero: ZoteroLibraryState
  noteStore: PaperNotesState
}) {
  const { flashAnnUndo, setAnnSyncError, setAnnSyncNotice, setAnnSyncing, setError } = notices
  const { activeTab, keepTab, viewRef } = tabs
  const { loadedRef, setPdfReload, setPdfReloadR, shownDocId, tr } = paper
  const { scheduleSyncRef, secondary, secondaryCreate } = split
  const { setAnnOpen } = sides
  const { allZoteroItems, autoSyncOn, papersSyncedRef, zoteroAutoSyncRef, zoteroRefresh } = zotero
  const { paperNotes, setPaperNotes, showNotes, syncNotesRef } = noteStore

  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const annotationsRef = useRef<Annotation[]>(annotations)
  annotationsRef.current = annotations
  // Tags already used, in the library and on annotations, are suggested wherever one is typed.
  const [annTags, setAnnTags] = useState<string[][]>([])
  useEffect(() => {
    void api.annotationTags().then(setAnnTags).catch(() => {})
  }, [])
  useEffect(() => {
    // Those on annotations first: the library's are often keywords that came with the papers.
    setKnownTags(withTags(rankTags([...annTags, ...annotations.map(a => a.tags)]), rankTags(allZoteroItems.map(it => it.tags))))
  }, [annTags, allZoteroItems, annotations])
  type AnnFingerprint = {
    dateAdded: string
    text: string
    annotationType: Annotation['annotationType']
    comment: string
    unitId?: number
    sentenceIndex?: number
    startOffset?: number
    endOffset?: number
  }
  type AnnUndoEntry =
    | { docId: string; op: 'create'; annId: string; fp: AnnFingerprint }
    | { docId: string; op: 'update'; annId: string; fp: AnnFingerprint; prev: UpdateAnnotationInput }
    | { docId: string; op: 'delete'; snapshot: Annotation }
  const annUndoRef = useRef<AnnUndoEntry[]>([])
  const annUndoBusyRef = useRef(false)
  const lastUndoAtRef = useRef(0)
  // One waiting upload per paper, so opening another paper never drops the last one's.
  const syncTimersRef = useRef(new Map<string, number>())
  const makeFp = (a: Annotation): AnnFingerprint => ({
    dateAdded: a.dateAdded,
    text: a.text,
    annotationType: a.annotationType,
    comment: a.comment,
    unitId: a.anchor?.unitId,
    sentenceIndex: a.anchor?.sentenceIndex,
    startOffset: a.anchor?.startOffset,
    endOffset: a.anchor?.endOffset,
  })
  const matchAnnByFp = (list: Annotation[], id: string, fp: AnnFingerprint): Annotation | undefined => {
    const exact = list.find(a => a.id === id)
    if (exact) return exact
    // Zotero sync rewrites `ann.id` from `local-...` to the Zotero item key and keeps the old one.
    const renamed = list.find(a => a.localId === id)
    if (renamed) return renamed
    return (
      list.find(
        a =>
          a.annotationType === fp.annotationType &&
          a.text === fp.text &&
          fp.unitId !== undefined &&
          a.anchor?.unitId === fp.unitId &&
          a.anchor?.sentenceIndex === fp.sentenceIndex &&
          a.anchor?.startOffset === fp.startOffset &&
          a.anchor?.endOffset === fp.endOffset
      ) ||
      list.find(a => a.dateAdded === fp.dateAdded && a.annotationType === fp.annotationType && a.text === fp.text) ||
      list.find(a => a.annotationType === fp.annotationType && a.text === fp.text && a.comment === fp.comment)
    )
  }
  const [zoteroLink, setZoteroLink] = useState<ZoteroLink | null>(null)
  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(null)
  const annSeq = useRef(0)
  const annMutSeqRef = useRef(0)

  const syncingCount = useRef(0)
  const lastSyncAt = useRef(new Map<string, number>())
  const applySecondaryAnnotations = secondary.applyAnnotations

  /** Shows a list read from disk: an uploaded annotation has a new id by then, so the selection follows it. */
  const showAnnotations = useCallback(
    (docId: string, list: Annotation[]) => {
      applySecondaryAnnotations(docId, list)
      if (loadedRef.current?.id !== docId) return
      setAnnotations(list)
      setSelectedAnnId(cur => {
        if (!cur || list.some(a => a.id === cur)) return cur
        return list.find(a => a.localId === cur)?.id ?? null
      })
    },
    [applySecondaryAnnotations]
  )

  const syncAnnotations = useCallback(
    async (docId: string, silent = false): Promise<string> => {
      syncingCount.current += 1
      setAnnSyncing(true)
      if (!silent) {
        setAnnSyncError(null)
        setAnnSyncNotice(null)
      }
      try {
        let mut = annMutSeqRef.current
        const res = await api.annotationsSync(docId)
        lastSyncAt.current.set(docId, Date.now())
        if (res.pdfChanged) {
          if (loadedRef.current?.id === docId) setPdfReload(n => n + 1)
          else setPdfReloadR(n => n + 1)
        }
        let list = res.annotations
        // Something was edited meanwhile: read again rather than show a list without it.
        while (annMutSeqRef.current !== mut) {
          mut = annMutSeqRef.current
          list = await api.annotationsList(docId)
        }
        showAnnotations(docId, list)
        if (res.waiting) syncSoon()
        problemsChanged()
        // The paper's notes go along when asked for by hand; otherwise they are read as the paper opens.
        if (!silent) await syncNotesRef.current(docId)
        const parts: string[] = []
        if (res.pushed > 0) parts.push(t('pushed {n}', { n: res.pushed }))
        if (res.pulled > 0) parts.push(t('pulled {n}', { n: res.pulled }))
        if (res.deleted > 0) parts.push(t('removed {n}', { n: res.deleted }))
        if (res.restored > 0) parts.push(t('{n} brought back: changed in Zotero since', { n: res.restored }))
        if (res.unplaced > 0) parts.push(t('{n} only here: not found in the PDF', { n: res.unplaced }))
        const notice = parts.length ? t('Synced ({summary})', { summary: parts.join(', ') }) : t('Up to date with Zotero')
        const refused = res.failed > 0 ? t('Zotero refused {n} annotations: {reason}', { n: res.failed, reason: res.error ?? '' }) : null
        if (loadedRef.current?.id === docId) {
          setAnnSyncNotice(notice)
          setAnnSyncError(refused)
        }
        return refused ?? notice
      } catch (e) {
        const text = errorText(e)
        if (loadedRef.current?.id === docId) setAnnSyncError(text)
        syncSoon()
        return text
      } finally {
        syncingCount.current -= 1
        if (syncingCount.current === 0) setAnnSyncing(false)
      }
    },
    [showAnnotations]
  )
  useEffect(() => {
    const seq = ++annSeq.current
    setSelectedAnnId(null)
    setAnnSyncNotice(null)
    setAnnSyncError(null)
    setAnnotations([])
    setPaperNotes([])
    setZoteroLink(null)
    if (!shownDocId) return
    void api
      .annotationsList(shownDocId)
      .then(list => {
        if (seq === annSeq.current) setAnnotations(list)
      })
      .catch(() => {})
    void showNotes(shownDocId)
      .catch(() => {})
      .then(() => syncNotesRef.current(shownDocId))
  }, [shownDocId, showNotes])
  useEffect(() => {
    if (!shownDocId) return
    let live = true
    void api
      .paperZoteroLink(shownDocId)
      .then(link => {
        if (!live) return
        setZoteroLink(link)
        if (link && autoSyncOn) void syncAnnotations(shownDocId, true)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [shownDocId, autoSyncOn, zoteroRefresh, syncAnnotations])

  // What waited in this paper has gone to Zotero.
  papersSyncedRef.current = done => {
    const id = loadedRef.current?.id
    if (id && done.annotations.includes(id)) {
      const mut = annMutSeqRef.current
      void api.annotationsList(id).then(list => mut === annMutSeqRef.current && showAnnotations(id, list)).catch(() => {})
    }
    if (id && done.notes.includes(id)) void showNotes(id).catch(() => {})
    done.notes.forEach(noteDrafts.tellOthers)
    if (done.keptBoth) flashAnnUndo(t('A note was also changed in Zotero. Both versions are kept.'))
  }

  // Coming back to the window, often from Zotero itself: fetch what changed there.
  useEffect(() => {
    if (!autoSyncOn || !shownDocId || !zoteroLink) return
    const pull = () => {
      if (Date.now() - (lastSyncAt.current.get(shownDocId) ?? 0) <= 60_000) return
      void syncAnnotations(shownDocId, true)
      void syncNotesRef.current(shownDocId)
    }
    window.addEventListener('focus', pull)
    return () => window.removeEventListener('focus', pull)
  }, [autoSyncOn, shownDocId, zoteroLink, syncAnnotations])

  const exportStudyNote = useCallback(
    async (targetDoc: Doc, action: 'copy' | 'save') => {
      const zKey = targetDoc.id.startsWith('zotero-') ? targetDoc.id.slice('zotero-'.length).toUpperCase() : null
      const zItem =
        (zKey && allZoteroItems.find(it => it.key.toUpperCase() === zKey)) ||
        (zoteroLink && allZoteroItems.find(it => it.key === zoteroLink.itemKey)) ||
        null
      const full = buildStudyNoteMarkdown({
        doc: targetDoc,
        tr,
        annotations,
        notes: paperNotes,
        zoteroItem: zItem,
      })
      const md = action === 'copy' ? withoutPictures(full) : await withPictures(full)
      if (action === 'copy') {
        await copyToClipboard(md)
      } else {
        const safe = targetDoc.title.replace(/[^a-zA-Z0-9\u3131-\uD79D_-]+/g, '_').slice(0, 48) || targetDoc.id
        await api.saveTextFile(`${safe}.md`, md, 'md')
      }
    },
    [allZoteroItems, annotations, paperNotes, tr, zoteroLink]
  )

  const scheduleAutoSync = useCallback(
    (docId: string) => {
      if (!zoteroAutoSyncRef.current) return
      const timers = syncTimersRef.current
      window.clearTimeout(timers.get(docId))
      timers.set(
        docId,
        window.setTimeout(() => {
          timers.delete(docId)
          void api
            .paperZoteroLink(docId)
            .then(link => (link ? syncAnnotations(docId, true) : ''))
            .catch(() => {})
        }, 600)
      )
    },
    [syncAnnotations]
  )
  scheduleSyncRef.current = scheduleAutoSync

  // Marks are also read together, over all papers.
  useEffect(() => overviewSoon(), [annotations])

  const createAnnotation = useCallback(
    async (input: CreateAnnotationInput, openPanel = false, right = false, forDoc?: string) => {
      if (right) return secondaryCreate.current(input)
      const id = forDoc ?? loadedRef.current?.id
      if (!id) return undefined
      try {
        annMutSeqRef.current += 1
        const created = await api.annotationCreate(id, input)
        annMutSeqRef.current += 1
        keepTab(activeTab.current)
        // A sync that ran meanwhile may have shown it already, under its Zotero key.
        setAnnotations(prev =>
          loadedRef.current?.id !== id || prev.some(a => a.id === created.id || a.localId === created.id) ? prev : [...prev, created]
        )
        setSelectedAnnId(created.id)
        annUndoRef.current = [
          ...annUndoRef.current.slice(-29),
          { docId: id, op: 'create', annId: created.id, fp: makeFp(created) },
        ]
        if (openPanel) setAnnOpen(true)
        scheduleAutoSync(id)
        return created
      } catch (e) {
        setError(errorText(e))
        return undefined
      }
    },
    [scheduleAutoSync]
  )

  const updateAnnotation = useCallback(
    /** `forDoc`: the paper it is in, when that may no longer be the one on screen. */
    async (annId: string, patch: UpdateAnnotationInput, forDoc?: string) => {
      const id = forDoc ?? loadedRef.current?.id
      if (!id) return
      const before = annotationsRef.current.find(a => a.id === annId)
      const sent = withTextFit(before, patch)
      try {
        annMutSeqRef.current += 1
        const updated = await api.annotationUpdate(id, annId, sent)
        annMutSeqRef.current += 1
        setAnnotations(prev => prev.map(a => (a.id === annId || a.localId === annId || a.id === updated.id ? updated : a)))
        if (before) {
          annUndoRef.current = [
            ...annUndoRef.current.slice(-29),
            {
              docId: id,
              op: 'update',
              annId: updated.id,
              fp: makeFp(updated),
              prev: {
                annotationType: before.annotationType,
                color: before.color,
                comment: before.comment,
                text: before.text,
                tags: before.tags,
                ...(sent.position && before.position ? { position: before.position } : {}),
              },
            },
          ]
        }
        scheduleAutoSync(id)
      } catch (e) {
        setAnnSyncError(errorText(e))
      }
    },
    [scheduleAutoSync]
  )

  const deleteAnnotation = useCallback(
    async (annId: string) => {
      const id = loadedRef.current?.id
      if (!id) return
      const before = annotationsRef.current.find(a => a.id === annId)
      try {
        annMutSeqRef.current += 1
        await api.annotationDelete(id, annId)
        annMutSeqRef.current += 1
        setAnnotations(prev => prev.filter(a => a.id !== annId && a.localId !== annId))
        if (selectedAnnId === annId) setSelectedAnnId(null)
        if (before) {
          annUndoRef.current = [...annUndoRef.current.slice(-29), { docId: id, op: 'delete', snapshot: before }]
        }
        scheduleAutoSync(id)
      } catch (e) {
        setAnnSyncError(errorText(e))
      }
    },
    [selectedAnnId, scheduleAutoSync]
  )

  const undoAnnotation = useCallback(async () => {
    const now = Date.now()
    if (now - lastUndoAtRef.current < 120) return
    const id = loadedRef.current?.id
    if (!id || viewRef.current !== 'doc' || annUndoBusyRef.current) return
    const stack = annUndoRef.current
    let idx = -1
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i]!.docId === id) {
        idx = i
        break
      }
    }
    if (idx < 0) return
    lastUndoAtRef.current = now
    const entry = stack[idx]!
    annUndoRef.current = [...stack.slice(0, idx), ...stack.slice(idx + 1)]
    annUndoBusyRef.current = true
    window.clearTimeout(syncTimersRef.current.get(id))
    syncTimersRef.current.delete(id)
    try {
      annMutSeqRef.current += 1
      // Refresh latest IDs from backend if Zotero sync just rewrote a local ID to a Zotero key.
      const latestList = await api.annotationsList(id).catch(() => annotationsRef.current)
      if (entry.op === 'create') {
        const target = matchAnnByFp(latestList, entry.annId, entry.fp)
        const targetId = target?.id ?? entry.annId
        await api.annotationDelete(id, targetId)
        setAnnotations(prev => prev.filter(a => a.id !== targetId && a.id !== entry.annId))
        setSelectedAnnId(cur => (cur === targetId || cur === entry.annId ? null : cur))
        flashAnnUndo(t('Annotation undone'))
      } else if (entry.op === 'update') {
        const target = matchAnnByFp(latestList, entry.annId, entry.fp)
        const targetId = target?.id ?? entry.annId
        const reverted = await api.annotationUpdate(id, targetId, entry.prev)
        setAnnotations(prev => prev.map(a => (a.id === targetId || a.id === entry.annId ? reverted : a)))
        flashAnnUndo(t('Annotation undone'))
      } else {
        const snap = entry.snapshot
        const restored = await api.annotationCreate(id, {
          annotationType: snap.annotationType,
          color: snap.color,
          text: snap.text,
          comment: snap.comment,
          tags: snap.tags,
          anchor: snap.anchor ?? null,
          pageHint: snap.position?.pageIndex ?? null,
          position: snap.position ?? null,
          pageLabel: snap.pageLabel || null,
        })
        setAnnotations(prev => [...prev, restored])
        setSelectedAnnId(restored.id)
        const restoredFp = makeFp(restored)
        annUndoRef.current = annUndoRef.current.map(item => {
          if (item.docId !== id) return item
          if ((item.op === 'create' || item.op === 'update') && item.annId === snap.id) {
            return { ...item, annId: restored.id, fp: restoredFp }
          }
          return item
        })
        flashAnnUndo(t('Annotation restored'))
      }
      scheduleAutoSync(id)
    } catch (e) {
      setAnnSyncError(errorText(e))
    } finally {
      annUndoBusyRef.current = false
    }
  }, [scheduleAutoSync, flashAnnUndo])
  const undoAnnotationRef = useRef(undoAnnotation)
  undoAnnotationRef.current = undoAnnotation
  const openAnnotation = useCallback((id: string) => {
    setSelectedAnnId(id)
    setAnnOpen(true)
  }, [])
  useEffect(() => () => {
    for (const timer of syncTimersRef.current.values()) window.clearTimeout(timer)
  }, [])

  return {
    annotations, annotationsRef, createAnnotation, deleteAnnotation, exportStudyNote, openAnnotation,
    selectedAnnId, setAnnotations, setSelectedAnnId, syncAnnotations, undoAnnotationRef, updateAnnotation,
    zoteroLink,
  }
}
export type AnnotationsState = ReturnType<typeof useAnnotations>
