import { useCallback, useEffect, useRef, useState } from 'react'
import {
  api,
  errorText,
  isUnread,
  type Annotation,
  type CreateAnnotationInput,
  type Doc,
  type Lang,
  type Meta,
  type Mode,
  type PaperResource,
  type Status,
  type UpdateAnnotationInput,
} from './api'
import { withTextFit } from './textBox'
import type { RoadmapState } from './Roadmap'

type Tr = Record<string, string[]>

export type SplitCol = 'en' | 'tr'

export type SecondaryPaper = {
  docId: string | null
  doc: Doc | null
  tr: Tr
  status: Status | null
  mode: Mode
  cols: SplitCol
  loading: boolean
  reloading: boolean
  error: string | null
  annotations: Annotation[]
  resources: PaperResource[]
  roadmap: RoadmapState | null
  setDocId: (id: string | null) => void
  toggleCols: () => void
  setCols: (c: SplitCol) => void
  toggleMode: () => void
  switchMode: (m: Mode, start?: boolean) => Promise<void>
  reloadComponents: () => Promise<void>
  refetchSource: () => Promise<void>
  retranslate: () => Promise<void>
  retryUnit: (unitId: number) => Promise<void>
  /** `saved` only shows one made before. */
  loadRoadmap: (fresh?: boolean | 'saved') => Promise<void>
  createAnnotation: (input: CreateAnnotationInput) => Promise<Annotation | undefined>
  updateAnnotation: (id: string, patch: UpdateAnnotationInput) => Promise<void>
  deleteAnnotation: (id: string) => Promise<void>
  /** Shows a freshly synced list, if it is this paper's. */
  applyAnnotations: (docId: string, list: Annotation[]) => void
}

export function useSecondaryPaper(
  enabled: boolean,
  primaryDocId: string | null,
  docId: string | null,
  setDocId: (id: string | null) => void,
  allPapers: Meta[],
  lang: Lang,
  /** Called after an annotation of this paper changed, so it reaches Zotero. */
  onAnnotationEdit: (docId: string) => void
): SecondaryPaper {
  const [doc, setDoc] = useState<Doc | null>(null)
  const [tr, setTr] = useState<Tr>({})
  const [status, setStatus] = useState<Status | null>(null)
  const [mode, setMode] = useState<Mode>('plain')
  const [cols, setCols] = useState<SplitCol>('tr')
  const [loading, setLoading] = useState(false)
  const [reloading, setReloading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [resources, setResources] = useState<PaperResource[]>([])
  const [roadmap, setRoadmap] = useState<RoadmapState | null>(null)
  const loadSeq = useRef(0)
  const roadmapSeq = useRef(0)
  const docIdRef = useRef(docId)
  docIdRef.current = docId

  // Auto-select a sensible secondary paper when Split Mode opens with none chosen.
  useEffect(() => {
    if (!enabled) return
    if (docId && allPapers.some(p => p.id === docId)) return
    const candidate = allPapers.find(p => p.id !== primaryDocId)?.id ?? primaryDocId ?? null
    if (candidate) setDocId(candidate)
  }, [enabled, docId, primaryDocId, allPapers, setDocId])

  const loadPaper = useCallback(
    async (id: string, m: Mode, startTranslate = false) => {
      const seq = ++loadSeq.current
      setLoading(true)
      setError(null)
      try {
        const [loadedDoc, st] = await Promise.all([api.get(id), api.status(id, m, lang).catch(() => null)])
        if (seq !== loadSeq.current) return
        setDoc(loadedDoc)
        setTr(st?.units ?? {})
        setStatus(st)
        // Left before its text was read.
        if (isUnread(loadedDoc)) {
          const read = await api.readText(id)
          if (seq !== loadSeq.current) return
          setDoc(read)
          return void loadPaper(id, m, startTranslate)
        }
        if (startTranslate && !st?.running) {
          const totalUnits = loadedDoc.blocks.filter(
            b => (b.kind === 'heading' && b.level > 1) || b.kind === 'para' || ((b.kind === 'figure' || b.kind === 'table') && b.caption)
          ).length
          if (Object.keys(st?.units ?? {}).length < totalUnits) {
            await api.translate(id, m, lang).catch(err => setError(errorText(err)))
            const nextSt = await api.status(id, m, lang).catch(() => null)
            if (seq === loadSeq.current) {
              setStatus(nextSt)
              if (nextSt) setTr(nextSt.units)
            }
          }
        }
        api.annotationsList(id).then(list => {
          if (seq === loadSeq.current) setAnnotations(list)
        }).catch(() => {})
        api.paperResources(id).then(list => {
          if (seq === loadSeq.current) setResources(list)
        }).catch(() => {})
      } catch (err) {
        if (seq === loadSeq.current) setError(errorText(err))
      } finally {
        if (seq === loadSeq.current) setLoading(false)
      }
    },
    [lang]
  )

  useEffect(() => {
    if (!enabled || !docId) {
      if (!enabled) return
      setDoc(null)
      setTr({})
      setStatus(null)
      setAnnotations([])
      setResources([])
      return
    }
    void loadPaper(docId, mode, false)
  }, [enabled, docId, mode, lang, loadPaper])

  // Poll secondary translation progress while running.
  useEffect(() => {
    if (!enabled || !docId || !status?.running) return
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const st = await api.status(docId, mode, lang)
          setTr(st.units)
          setStatus(st)
        } catch {
          // ignore transient poll errors
        }
      })()
    }, 900)
    return () => window.clearInterval(timer)
  }, [enabled, docId, mode, lang, status?.running])

  const toggleCols = useCallback(() => {
    setCols(c => (c === 'en' ? 'tr' : 'en'))
  }, [])

  const switchMode = useCallback(
    async (nextMode: Mode, start = true) => {
      setMode(nextMode)
      if (docId) await loadPaper(docId, nextMode, start)
    },
    [docId, loadPaper]
  )

  const toggleMode = useCallback(() => {
    const next: Mode = mode === 'plain' ? 'easy' : 'plain'
    void switchMode(next, false)
  }, [mode, switchMode])

  const reloadComponents = useCallback(async () => {
    if (!docId || reloading) return
    setReloading(true)
    setError(null)
    try {
      const freshDoc = await api.reloadComponents(docId)
      setDoc(freshDoc)
      const st = await api.status(docId, mode, lang).catch(() => null)
      if (st) {
        setTr(st.units)
        setStatus(st)
      }
    } catch (err) {
      setError(errorText(err))
    } finally {
      setReloading(false)
    }
  }, [docId, mode, lang, reloading])

  const refetchSource = useCallback(async () => {
    if (!docId || reloading) return
    setReloading(true)
    setError(null)
    try {
      await api.refetchSource(docId)
      await loadPaper(docId, mode, false)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setReloading(false)
    }
  }, [docId, mode, reloading, loadPaper])

  const retranslate = useCallback(async () => {
    if (!docId || reloading) return
    setReloading(true)
    setError(null)
    try {
      const freshDoc = await api.retranslate(docId, lang, mode)
      setDoc(freshDoc)
      setTr({})
      const st = await api.status(docId, mode, lang).catch(() => null)
      setStatus(st)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setReloading(false)
    }
  }, [docId, lang, mode, reloading])

  const retryUnit = useCallback(
    async (unitId: number) => {
      if (!docId) return
      const sents = await api.translationRetryUnit(docId, unitId, mode, lang)
      setTr(prev => ({ ...prev, [String(unitId)]: sents }))
    },
    [docId, mode, lang]
  )

  const loadRoadmap = useCallback(
    async (fresh: boolean | 'saved' = false) => {
      if (!docId) return
      const title = doc?.title ?? allPapers.find(p => p.id === docId)?.title ?? docId
      const seq = ++roadmapSeq.current
      setRoadmap({ docId, seedTitle: title, data: null, step: fresh === 'saved' ? null : 'references', error: null, looking: true })
      try {
        const data = fresh === 'saved' ? await api.roadmapSaved(docId, lang) : await api.roadmap(docId, lang, fresh, step => {
          if (seq === roadmapSeq.current) {
            setRoadmap(prev => (prev && prev.docId === docId ? { ...prev, step } : prev))
          }
        })
        if (seq === roadmapSeq.current) {
          setRoadmap({ docId, seedTitle: title, data, step: null, error: null })
        }
      } catch (err) {
        if (seq === roadmapSeq.current) {
          setRoadmap({ docId, seedTitle: title, data: null, step: null, error: errorText(err) })
        }
      }
    },
    [docId, doc?.title, allPapers, lang]
  )

  // Clear stale roadmap when secondary paper changes
  useEffect(() => {
    if (roadmap && docId && roadmap.docId !== docId) {
      setRoadmap(null)
    }
  }, [docId, roadmap])

  const createAnnotation = useCallback(
    async (input: CreateAnnotationInput) => {
      if (!docId) return
      try {
        const created = await api.annotationCreate(docId, input)
        if (docIdRef.current === docId) setAnnotations(prev => (prev.some(a => a.id === created.id || a.localId === created.id) ? prev : [...prev, created]))
        onAnnotationEdit(docId)
        return created
      } catch (err) {
        setError(errorText(err))
      }
    },
    [docId, onAnnotationEdit]
  )

  const annotationsRef = useRef(annotations)
  annotationsRef.current = annotations
  const updateAnnotation = useCallback(
    async (id: string, patch: UpdateAnnotationInput) => {
      if (!docId) return
      const updated = await api.annotationUpdate(docId, id, withTextFit(annotationsRef.current.find(a => a.id === id || a.localId === id), patch))
      setAnnotations(prev => prev.map(a => (a.id === id || a.localId === id ? updated : a)))
      onAnnotationEdit(docId)
    },
    [docId, onAnnotationEdit]
  )

  const deleteAnnotation = useCallback(
    async (id: string) => {
      if (!docId) return
      await api.annotationDelete(docId, id)
      setAnnotations(prev => prev.filter(a => a.id !== id && a.localId !== id))
      onAnnotationEdit(docId)
    },
    [docId, onAnnotationEdit]
  )

  const applyAnnotations = useCallback((id: string, list: Annotation[]) => {
    if (docIdRef.current === id) setAnnotations(list)
  }, [])

  return {
    docId,
    doc,
    tr,
    status,
    mode,
    cols,
    loading,
    reloading,
    error,
    annotations,
    resources,
    roadmap,
    setDocId,
    toggleCols,
    setCols,
    toggleMode,
    switchMode,
    reloadComponents,
    refetchSource,
    retranslate,
    retryUnit,
    loadRoadmap,
    createAnnotation,
    updateAnnotation,
    deleteAnnotation,
    applyAnnotations,
  }
}
