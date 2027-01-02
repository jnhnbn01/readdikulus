import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Glyph, type GlyphName } from './Glyph'
import { CloseIcon, PlusIcon } from './Icons'
import { ZoteroIcon } from './Zotero'
import { t, useT } from './i18n'
import { shortcutFor } from './keymap'
import { shortcut } from './platform'
import type { Tab } from './useTabs'

/** Always-on unified top tab strip: sits inside the top bar across the paper area. */
export function TabStrip({
  tabs,
  active,
  busy,
  label,
  splitLabel,
  onPick,
  onClose,
  onCloseHalf,
  onNew,
  onReorder,
  onKeep,
  onPin,
  onDetach,
  onCloseOthers,
}: {
  tabs: Tab[]
  active: number
  busy: Set<number>
  label: (tab: Tab) => string
  splitLabel: (tab: Tab) => string | null
  onPick: (id: number) => void
  onClose: (id: number) => void
  /** Closes one paper of a split tab; the other one goes on in it. */
  onCloseHalf: (id: number, side: 'left' | 'right') => void
  onNew: () => void
  onReorder: (fromId: number, toIndex: number) => void
  onKeep: (id: number) => void
  onPin: (id: number) => void
  onDetach: ((id: number) => void) | null
  onCloseOthers: (id: number) => void
}) {
  useT()
  const stripRef = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null)
  const [tearing, setTearing] = useState<number | null>(null)
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(null)
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', close)
    }
  }, [menu])
  // With more tabs than fit, the strip scrolls: the one being read stays in sight.
  useEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const show = () => strip.querySelector(`[data-tab-id="${active}"]`)?.parentElement?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    // Told at once, when the frame has been laid out; asking before would have it laid out twice.
    const watch = new ResizeObserver(show)
    watch.observe(strip)
    return () => watch.disconnect()
  }, [active, tabs.length])
  // A tab is one with the page under it. The page may end before the tabs do, at the panel beside it.
  useLayoutEffect(() => {
    const strip = stripRef.current
    const page = document.querySelector('.main-col > .main')
    const panel = document.querySelector('.reader-shell > .tr-shell')
    if (!strip || !page) return
    const look = () => {
      const tab = strip.querySelector(`[data-tab-id="${active}"]`)
      const end = panel ? panel.getBoundingClientRect().left - 10 : page.getBoundingClientRect().right
      if (tab) strip.classList.toggle('loose', tab.getBoundingClientRect().right + 8 > end - 14)
    }
    const watch = new ResizeObserver(look)
    watch.observe(strip)
    watch.observe(page)
    if (panel) watch.observe(panel)
    strip.addEventListener('scroll', look, { passive: true })
    return () => {
      watch.disconnect()
      strip.removeEventListener('scroll', look)
    }
  })
  const [draggingId, setDraggingId] = useState<number | null>(null)
  const [dropIdx, setDropIdx] = useState<number | null>(null)
  const didDragRef = useRef(false)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs

  const startTabDrag = (id: number, e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement | null)?.closest('.tab-x')) return
    const canReorder = tabsRef.current.length > 1
    const tab = tabsRef.current.find(x => x.id === id)
    // Dragging a paper tab well below the strip moves it into its own window.
    const canTear = !!onDetach && !!tab?.docId && tab.view === 'doc'
    if (!canReorder && !canTear) return
    const startX = e.clientX
    const startY = e.clientY
    let dragging = false
    let tear = false
    let latestDrop: number | null = null

    const calcDropIdx = (clientX: number) => {
      const container = stripRef.current
      if (!container) return 0
      const els = Array.from(container.querySelectorAll<HTMLElement>('.tab[data-tab-id]'))
      for (let i = 0; i < els.length; i++) {
        const r = els[i]!.getBoundingClientRect()
        if (clientX < r.left + r.width / 2) return i
      }
      return els.length
    }

    const onMove = (ev: PointerEvent) => {
      const nextTear = canTear && ev.clientY - startY > 70
      if (nextTear !== tear) {
        tear = nextTear
        setTearing(tear ? id : null)
      }
      if (!canReorder) return
      if (!dragging && Math.abs(ev.clientX - startX) < 6) return
      if (!dragging) {
        dragging = true
        didDragRef.current = true
        setDraggingId(id)
        document.body.classList.add('rail-dragging')
      }
      latestDrop = calcDropIdx(ev.clientX)
      setDropIdx(latestDrop)
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      document.body.classList.remove('rail-dragging')
      setTearing(null)
      if (tear && onDetach) {
        didDragRef.current = true
        onDetach(id)
        window.setTimeout(() => {
          didDragRef.current = false
        }, 0)
      } else if (dragging && latestDrop !== null) {
        onReorder(id, latestDrop)
        window.setTimeout(() => {
          didDragRef.current = false
        }, 0)
      }
      setDraggingId(null)
      setDropIdx(null)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  /** A double-click on the empty strip opens a tab, so its second press must not reach Tauri, which would zoom the window. */
  const keepFromZoom = (e: React.MouseEvent) => {
    if (e.detail < 2 || e.target !== e.currentTarget) return
    e.preventDefault()
    e.stopPropagation()
  }

  return (
    <div
      className="tabs-room"
      data-tauri-drag-region
      onMouseDown={keepFromZoom}
      onMouseUp={keepFromZoom}
      onDoubleClick={e => {
        if (e.target === e.currentTarget) onNew()
      }}
    >
    <div
      ref={stripRef}
      className="tabs-inline"
      role="tablist"
      aria-label={t('Tabs')}
      onWheel={e => {
        // A mouse wheel only turns one way.
        if (!e.deltaX && e.deltaY) e.currentTarget.scrollLeft += e.deltaY
      }}
    >
      {tabs.map((tab, idx) => {
        const rightTitle = splitLabel(tab)
        const isSplitTab = !!rightTitle
        const isDragging = draggingId === tab.id
        const showDropBefore = draggingId !== null && dropIdx === idx
        return (
          <div key={tab.id} className="tab-slot">
            {showDropBefore && <span className="tab-drop-line" aria-hidden="true" />}
            <div
              data-tab-id={tab.id}
              data-tauri-drag-region="false"
              className={`tab${tab.id === active ? ' active' : ''}${tab.view === 'zotero' ? ' is-zotero' : ''}${isSplitTab ? ' is-split' : ''}${isDragging ? ' dragging' : ''}${tab.preview ? ' is-preview' : ''}${tab.pinned ? ' is-pinned' : ''}${tearing === tab.id ? ' tearing' : ''}`}
              onPointerDown={e => startTabDrag(tab.id, e)}
              onAuxClick={e => e.button === 1 && tabs.length > 1 && !tab.pinned && onClose(tab.id)}
              onDoubleClick={() => tab.preview && onKeep(tab.id)}
              onContextMenu={e => {
                e.preventDefault()
                setMenu({ id: tab.id, x: e.clientX, y: e.clientY })
              }}
            >
              {isSplitTab ? (
                (['left', 'right'] as const).map(side => {
                  const name = side === 'left' ? label(tab) : rightTitle
                  return (
                    <Fragment key={side}>
                      {side === 'right' && <span className="tab-split-div" aria-hidden="true" />}
                      <button
                        className="tab-pick is-split-pick"
                        {...(side === 'left' ? { role: 'tab', 'aria-selected': tab.id === active, 'aria-label': `${label(tab)} | ${rightTitle}` } : { 'aria-hidden': true, tabIndex: -1 })}
                        onClick={() => {
                          if (!didDragRef.current) onPick(tab.id)
                        }}
                        title={name}
                      >
                        {side === 'left' && busy.has(tab.id) && <span className="working-spin" aria-hidden="true" />}
                        <span className="tab-t">{name}</span>
                      </button>
                      <button className="tab-x" onClick={() => onCloseHalf(tab.id, side)} title={t('Close “{name}”', { name })} aria-label={t('Close “{name}”', { name })}>
                        <CloseIcon size={12} />
                      </button>
                    </Fragment>
                  )
                })
              ) : (
                <button
                  className="tab-pick"
                  role="tab"
                  aria-selected={tab.id === active}
                  onClick={() => {
                    if (didDragRef.current) return
                    onPick(tab.id)
                  }}
                  title={label(tab)}
                >
                  {busy.has(tab.id) ? (
                    <span className="working-spin" aria-hidden="true" />
                  ) : tab.view === 'zotero' ? (
                    <ZoteroIcon size={13} />
                  ) : tab.pinned ? (
                    <svg className="tab-pin-ic" width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                      <path d="M10.2 1.6 14.4 5.8l-1.3.6-2.6 2.6.3 3.2-1.4 1.4-2.8-2.8-3.7 3.7-.8-.8 3.7-3.7L3 7.2l1.4-1.4 3.2.3 2.6-2.6z" />
                    </svg>
                  ) : null}
                  <span className="tab-t">{label(tab)}</span>
                </button>
              )}
              {!isSplitTab && tabs.length > 1 && !tab.pinned && (
                <button
                  className="tab-x"
                  onClick={() => onClose(tab.id)}
                  title={t('Close tab ({shortcut})', { shortcut: shortcut('W') })}
                  aria-label={t('Close tab')}
                >
                  <CloseIcon size={12} />
                </button>
              )}
            </div>
          </div>
        )
      })}
      {draggingId !== null && dropIdx === tabs.length && <span className="tab-drop-line" aria-hidden="true" />}
      </div>
      <button className="tab-new" onClick={onNew} title={t('New tab ({shortcut})', { shortcut: shortcut('T') })} aria-label={t('New tab')}>
        <PlusIcon size={14} />
      </button>
      {menu &&
        (() => {
          const tab = tabs.find(x => x.id === menu.id)
          if (!tab) return null
          const item = (icon: GlyphName, labelText: string, run: () => void, hint?: string, disabled = false) => (
            <button
              type="button"
              role="menuitem"
              className="ctx-item"
              disabled={disabled}
              onPointerDown={e => e.stopPropagation()}
              onClick={() => {
                setMenu(null)
                run()
              }}
            >
              <Glyph name={icon} size={15} />
              <span>{labelText}</span>
              {hint && <kbd>{hint}</kbd>}
            </button>
          )
          return (
            <div className="ctx-menu" role="menu" style={{ left: Math.min(menu.x, window.innerWidth - 230), top: menu.y + 4 }}>
              {tab.preview && item('check', t('Keep open'), () => onKeep(tab.id))}
              {item('pin', tab.pinned ? t('Unpin tab') : t('Pin tab'), () => onPin(tab.id), shortcutFor('togglePinTab'))}
              {onDetach && item('window', t('Move to new window'), () => onDetach(tab.id), shortcutFor('detachTab'), !(tab.docId && tab.view === 'doc'))}
              <div className="ctx-sep" />
              {item('pageOnly', t('Close other tabs'), () => onCloseOthers(tab.id), undefined, tabs.length < 2)}
              {item('close', t('Close tab'), () => onClose(tab.id), shortcut('W'), tabs.length < 2 || !!tab.pinned)}
            </div>
          )
        })()}
    </div>
  )
}
