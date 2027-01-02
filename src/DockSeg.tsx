import { useLayoutEffect, useRef, type ReactNode } from 'react'

/** A switch in a dock, as the tabs of the sidebar: drawings, with the name beside the chosen one's and a plate that slides to it. */
export function DockSeg<T extends string>({ label, items, value, onPick }: { label: string; items: { id: T; name: string; icon: ReactNode; title?: string }[]; value: T; onPick: (id: T) => void }) {
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = row.current
    if (!el) return
    const fit = () => {
      const on = el.querySelector<HTMLElement>('button.on')
      el.style.setProperty('--x', `${on?.offsetLeft ?? 0}px`)
      el.style.setProperty('--w', `${on?.offsetWidth ?? 0}px`)
    }
    // Told at once, when the frame is laid out. The buttons also grow with the text size.
    const watch = new ResizeObserver(fit)
    for (const b of el.children) watch.observe(b)
    return () => watch.disconnect()
  }, [value])
  return (
    <div className="view-switch dock-named-seg" role="group" aria-label={label} ref={row}>
      {items.map(x => {
        const on = x.id === value
        return (
          <button key={x.id} type="button" className={on ? 'on' : ''} aria-pressed={on} aria-label={x.title ?? x.name} title={x.title ?? (on ? undefined : x.name)} onClick={() => onPick(x.id)}>
            {x.icon}
            {on && <span lang="en">{x.name}</span>}
          </button>
        )
      })}
    </div>
  )
}
