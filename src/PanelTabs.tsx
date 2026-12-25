import { useLayoutEffect, useRef } from 'react'
import { Glyph } from './Glyph'

/**
 * The tabs of the right sidebar: drawings, with the name beside the open one's. The others tell
 * theirs when pointed at.
 */
export function PanelTabs<T extends string>({ label, tabs, open, onOpen, onWidth }: { label: string; tabs: { id: T; name: string; icon: React.ComponentProps<typeof Glyph>['name'] }[]; open: T; onOpen: (id: T) => void; /** Told how wide the row is with its longest name showing. */ onWidth?: (w: number) => void }) {
  const row = useRef<HTMLDivElement>(null)
  const names = tabs.map(x => x.name).join('|')
  useLayoutEffect(() => {
    const el = row.current
    if (!el) return
    const fit = () => {
      const on = el.querySelector<HTMLElement>('button.on')
      el.style.setProperty('--x', `${on?.offsetLeft ?? 0}px`)
      el.style.setProperty('--w', `${on?.offsetWidth ?? 0}px`)
      const name = on?.querySelector('span')
      const last = el.lastElementChild as HTMLElement | null
      const ctx = document.createElement('canvas').getContext('2d')
      if (!onWidth || !name || !last || !ctx) return
      // The `font` shorthand reads back empty here.
      const type = getComputedStyle(name)
      ctx.font = `${type.fontWeight} ${type.fontSize} ${type.fontFamily}`
      const longest = Math.max(...names.split('|').map(n => ctx.measureText(n).width))
      onWidth(Math.ceil(last.offsetLeft + last.offsetWidth + 3 + Math.max(0, longest - name.offsetWidth)))
    }
    fit()
    // The tabs grow with the text size.
    const watch = new ResizeObserver(fit)
    for (const b of el.children) watch.observe(b)
    return () => watch.disconnect()
  }, [open, names, onWidth])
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
