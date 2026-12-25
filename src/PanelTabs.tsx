import { useLayoutEffect, useRef } from 'react'
import { Glyph } from './Glyph'

/**
 * The tabs of the right sidebar: drawings, with the name beside the open one's. The others tell
 * theirs when pointed at.
 */
export function PanelTabs<T extends string>({ label, tabs, open, onOpen }: { label: string; tabs: { id: T; name: string; icon: React.ComponentProps<typeof Glyph>['name'] }[]; open: T; onOpen: (id: T) => void }) {
  const row = useRef<HTMLDivElement>(null)
  const names = tabs.map(x => x.name).join('|')
  useLayoutEffect(() => {
    const el = row.current
    if (!el) return
    const fit = () => {
      const on = el.querySelector<HTMLElement>('button.on')
      el.style.setProperty('--x', `${on?.offsetLeft ?? 0}px`)
      el.style.setProperty('--w', `${on?.offsetWidth ?? 0}px`)
    }
    fit()
    // The tabs grow with the text size.
    const watch = new ResizeObserver(fit)
    for (const b of el.children) watch.observe(b)
    return () => watch.disconnect()
  }, [open, names])
  return (
    <div className="side-switch panel-tabs" role="tablist" aria-label={label} ref={row}>
      {tabs.map(x => (
        <button key={x.id} type="button" role="tab" aria-selected={open === x.id} className={open === x.id ? 'on' : ''} onClick={() => onOpen(x.id)} title={open === x.id ? undefined : x.name} aria-label={x.name}>
          <Glyph name={x.icon} size={15} />
          {open === x.id && <span>{x.name}</span>}
        </button>
      ))}
    </div>
  )
}
