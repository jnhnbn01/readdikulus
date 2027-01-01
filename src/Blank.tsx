import type { ReactNode } from 'react'
import { Glyph, type GlyphName } from './Glyph'

/** A place with nothing in it yet: what it is for, in a few words, and the one thing to do. */
export function Blank({ icon, title, children }: { icon: GlyphName; title: string; children?: ReactNode }) {
  return (
    <div className="blank">
      <span className="blank-icon" aria-hidden="true"><Glyph name={icon} size={20} /></span>
      <h3>{title}</h3>
      {children}
    </div>
  )
}
