import { useLayoutEffect, useRef, useState } from 'react'
import { Glyph } from './Glyph'

/**
 * The tabs of a sidebar: drawings, with the name beside the open one's. The others tell theirs when pointed at,
 * and so does the open one where the sidebar is too narrow for its name.
 */
export function PanelTabs<T extends string>({ label, tabs, open, onOpen }: { label: string; tabs: { id: T; name: string; icon: React.ComponentProps<typeof Glyph>['name']; /** Something waits there. */ dot?: boolean }[]; open: T; onOpen: (id: T) => void }) {
  const room = useRef<HTMLDivElement>(null)
  const row = useRef<HTMLDivElement>(null)
  const [named, setNamed] = useState(true)
  const name = tabs.find(x => x.id === open)?.name ?? ''
  useLayoutEffect(() => {
    const el = row.current
    const box = room.current
    if (!el || !box) return
    const fit = () => {
      const on = el.querySelector<HTMLElement>('button.on')
      el.style.setProperty('--x', `${on?.offsetLeft ?? 0}px`)
      el.style.setProperty('--w', `${on?.offsetWidth ?? 0}px`)
      const ctx = document.createElement('canvas').getContext('2d')
      if (!on || !ctx || !box.clientWidth) return
      // The `font` shorthand reads back empty here.
      const type = getComputedStyle(on)
      ctx.font = `${type.fontWeight} ${type.fontSize} ${type.fontFamily}`
      const size = parseFloat(type.fontSize) / 12
      setNamed(4 + (tabs.length - 1) * 28 * size + 44 + ctx.measureText(name).width <= box.clientWidth)
    }
    fit()
    // The tabs grow with the text size, and have what room the sidebar gives them.
    const watch = new ResizeObserver(fit)
    watch.observe(box)
    for (const b of el.children) watch.observe(b)
    return () => watch.disconnect()
  }, [open, name, named, tabs.length])
  return (
    <div className="panel-tabs-room" ref={room}>
      <div className="side-switch panel-tabs" role="tablist" aria-label={label} ref={row}>
        {tabs.map(x => {
          const on = open === x.id
          return (
            <button key={x.id} type="button" role="tab" aria-selected={on} className={`${on ? 'on' : ''}${on && named ? ' named' : ''}`} onClick={() => onOpen(x.id)} title={on && named ? undefined : x.name} aria-label={x.name}>
              <Glyph name={x.icon} size={15} />
              {x.dot && !on && <span className="tab-dot" aria-hidden="true" />}
              {on && named && <span>{x.name}</span>}
            </button>
          )
        })}
      </div>
    </div>
  )
}
