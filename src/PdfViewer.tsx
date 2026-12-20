import { useCallback, useEffect, useRef, useState } from 'react'
import { api, errorText, type Annotation, type CreateAnnotationInput } from './api'
import { QUICK_COLORS } from './Annotations'
import { t, useT } from './i18n'

function isDarkTheme(): boolean {
  return document.documentElement.dataset.theme === 'dark'
}

/** True whenever an HTML modal, dropdown, or popover needs to sit cleanly above the native PDFView. */
function isOccludedByOverlay(): boolean {
  return !!document.querySelector('.modal-back, .quick-model-menu, .zotero-menu, .start-menu-pop, .dock-refresh-pop, .dock-cite-pop')
}

/**
 * True embedded macOS PDFKit (`PDFView`) original PDF viewer — the same native rendering,
 * text selection, search, and trackpad pinch-zoom engine used by Apple Preview.app.
 */
export function PdfViewer({
  docId,
  title,
  reloadKey,
  annotations = [],
  onCreateAnnotation,
  syncTo = null,
}: {
  docId: string
  title: string
  reloadKey: number
  annotations?: Annotation[]
  onCreateAnnotation?: (input: CreateAnnotationInput) => Promise<void>
  /** Phrases from the passage the reader was on: the PDF scrolls to the first one it finds. */
  syncTo?: { needles: string[]; seq: number } | null
}) {
  useT()
  const stageRef = useRef<HTMLDivElement>(null)
  const openedRef = useRef(false)
  const rafRef = useRef(0)
  const lastSentRef = useRef('')
  const hintTimerRef = useRef<number | null>(null)
  const [pageCount, setPageCount] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [marking, setMarking] = useState(false)
  const [hint, setHint] = useState<string | null>(null)
  const [opened, setOpened] = useState(false)
  const syncedSeqRef = useRef(-1)

  const flashHint = useCallback((msg: string) => {
    setHint(msg)
    if (hintTimerRef.current) window.clearTimeout(hintTimerRef.current)
    hintTimerRef.current = window.setTimeout(() => setHint(null), 2400)
  }, [])

  // Scroll to the passage the reader was on, once the native view is up.
  useEffect(() => {
    if (!opened || !syncTo || !syncTo.needles.length || syncedSeqRef.current === syncTo.seq) return
    syncedSeqRef.current = syncTo.seq
    const timer = window.setTimeout(() => {
      void api
        .paperPdfNativeFind(syncTo.needles)
        .then(page => {
          if (page > 0) flashHint(t('Synced to page {n}', { n: page }))
        })
        .catch(() => {})
    }, 160)
    return () => window.clearTimeout(timer)
  }, [opened, syncTo, flashHint])

  const applyPdfMark = useCallback(
    async (annotationType: 'highlight' | 'underline', color: string) => {
      if (!onCreateAnnotation || marking) return
      setMarking(true)
      try {
        const sel = await api.paperPdfNativeSelection(true)
        if (!sel || !sel.text.trim()) {
          flashHint(t('Select text in the PDF first'))
          return
        }
        await onCreateAnnotation({
          annotationType,
          color,
          text: sel.text.trim(),
          comment: '',
          pageHint: sel.pageIndex,
          pageLabel: sel.pageLabel,
          position: {
            pageIndex: sel.pageIndex,
            rects: sel.rects,
            ...(sel.nextPageRects?.length ? { nextPageRects: sel.nextPageRects } : {}),
          },
        })
        await api.paperPdfNativeSetAnnotations(docId)
      } catch (e) {
        flashHint(errorText(e))
      } finally {
        setMarking(false)
      }
    },
    [docId, flashHint, marking, onCreateAnnotation],
  )

  const syncFrameNow = useCallback((force = false) => {
    if (!openedRef.current) return
    const el = stageRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    // The native view always draws above the web page, so stop it at the inspector when that
    // floats over the paper as a drawer (narrow windows) instead of sitting beside it.
    let right = r.right
    const drawer = document.querySelector<HTMLElement>('.ann-shell')
    if (drawer && getComputedStyle(drawer).position === 'fixed') {
      const left = drawer.getBoundingClientRect().left
      if (left > r.left && left < right) right = left
    }
    const hidden = isOccludedByOverlay() || right - r.left < 24 || r.height < 24
    const dark = isDarkTheme()
    const x = Math.round(r.left)
    const y = Math.round(r.top)
    const w = Math.round(right - r.left)
    const h = Math.round(r.height)
    const sig = `${x},${y},${w},${h},${hidden ? 1 : 0},${dark ? 1 : 0}`
    if (!force && sig === lastSentRef.current) return
    lastSentRef.current = sig
    void api.paperPdfNativeFrame(x, y, w, h, hidden, dark)
  }, [])

  const syncFrame = useCallback(() => {
    if (!openedRef.current || rafRef.current) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0
      syncFrameNow(false)
    })
  }, [syncFrameNow])

  // Mount & load the native macOS PDFView inside the stage bounds.
  useEffect(() => {
    let dead = false
    openedRef.current = false
    lastSentRef.current = ''
    setLoading(true)
    setError(null)
    setPageCount(null)

    const el = stageRef.current
    const r = el?.getBoundingClientRect() ?? { left: 0, top: 88, width: 640, height: 480 }

    api
      .paperPdfNativeOpen(docId, r.left, r.top, r.width, r.height, isDarkTheme())
      .then(count => {
        if (dead) {
          void api.paperPdfNativeClose()
          return
        }
        openedRef.current = true
        setOpened(true)
        setPageCount(count)
        setLoading(false)
        void api.paperPdfNativeSetAnnotations(docId)
        // Re-sync with the exact latest layout rect & overlay visibility right after load.
        requestAnimationFrame(() => {
          if (!dead) syncFrameNow(true)
        })
      })
      .catch(e => {
        if (dead) return
        setError(errorText(e))
        setLoading(false)
      })

    return () => {
      dead = true
      openedRef.current = false
      setOpened(false)
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
      if (hintTimerRef.current) {
        window.clearTimeout(hintTimerRef.current)
        hintTimerRef.current = null
      }
      void api.paperPdfNativeClose()
    }
  }, [docId, reloadKey, syncFrameNow])

  // Sync saved highlights & underlines onto the live PDFView whenever annotations change.
  const annSig = annotations.map(a => `${a.id}:${a.annotationType}:${a.color}`).join('|')
  useEffect(() => {
    if (!openedRef.current) return
    void api.paperPdfNativeSetAnnotations(docId)
  }, [docId, annSig])

  // Keep native PDFView frame aligned with layout changes (window resize, sidebar drag/fold,
  // notes drawer toggle, theme switch, and HTML overlays like Settings or Model dropdown).
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const ro = new ResizeObserver(() => syncFrame())
    ro.observe(el)
    if (el.parentElement) ro.observe(el.parentElement)

    const onResize = () => syncFrame()
    window.addEventListener('resize', onResize)

    const mo = new MutationObserver(() => syncFrame())
    mo.observe(document.body, { childList: true, subtree: true })
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

    return () => {
      ro.disconnect()
      window.removeEventListener('resize', onResize)
      mo.disconnect()
    }
  }, [syncFrame])

  return (
    <div className="pdf-viewer">
      <div className="pdf-viewer-bar">
        <span className="pdf-viewer-title" title={title}>{title}</span>
        <div className="pdf-viewer-meta">
          {hint && <span className="pdf-ann-hint">{hint}</span>}
          {pageCount != null && !error && onCreateAnnotation && (
            <div className="pdf-ann-bar" role="group" aria-label={t('Highlight PDF selection')}>
              {QUICK_COLORS.map(c => (
                <button
                  key={c.hex}
                  type="button"
                  className="pdf-ann-swatch"
                  style={{ background: c.hex }}
                  disabled={marking}
                  title={t('Highlight selection ({color})', { color: t(c.name) })}
                  aria-label={t('Highlight selection ({color})', { color: t(c.name) })}
                  onClick={() => void applyPdfMark('highlight', c.hex)}
                />
              ))}
              <button
                type="button"
                className="pdf-ann-u"
                disabled={marking}
                title={t('Underline selection')}
                aria-label={t('Underline selection')}
                onClick={() => void applyPdfMark('underline', '#2ea8e5')}
              >
                U
              </button>
            </div>
          )}
          {pageCount != null && <span>{t('{n} pages', { n: pageCount })}</span>}
          {pageCount != null && !error && (
            <div className="pdf-zoom-group" role="group" aria-label={t('Zoom')}>
              <button type="button" onClick={() => void api.paperPdfNativeZoom(-1)} title={t('Zoom out')} aria-label={t('Zoom out')}>
                −
              </button>
              <button type="button" onClick={() => void api.paperPdfNativeZoom(0)} title={t('Fit width')}>
                {t('Fit')}
              </button>
              <button type="button" onClick={() => void api.paperPdfNativeZoom(1)} title={t('Zoom in')} aria-label={t('Zoom in')}>
                +
              </button>
            </div>
          )}
          <button
            type="button"
            className="pdf-open-ext"
            onClick={() => void api.paperPdfOpenExternal(docId).catch(e => setError(errorText(e)))}
          >
            {t('Open in Preview')} ↗
          </button>
        </div>
      </div>

      <div className="pdf-native-stage" ref={stageRef}>
        {loading && (
          <div className="pdf-viewer-state">
            <span className="working-spin" aria-hidden="true" />
            <span>{t('Loading original PDF…')}</span>
          </div>
        )}
        {error && !loading && (
          <div className="pdf-viewer-state err" role="alert">
            {error}
          </div>
        )}
      </div>
    </div>
  )
}
