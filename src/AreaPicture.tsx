import { useEffect, useRef, useState } from 'react'
import type { AnnotationPosition } from './api'
import { cropPage } from './pdfCrop'
import { acquirePdf } from './pdfOpen'

/** The last pictures made, by paper and place. */
const made = new Map<string, string>()
const KEEP = 60

/** The part of the PDF an area is around. Drawn once its card is in sight; nothing where there is no PDF. */
export function AreaPicture({ docId, position }: { docId: string; position: AnnotationPosition }) {
  const rect = position.rects?.[0]
  const key = `${docId}|${position.pageIndex}|${rect?.join(',')}`
  const [src, setSrc] = useState(made.get(key))
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const known = made.get(key)
    setSrc(known)
    const el = host.current
    if (known || !rect || !el) return
    let gone = false
    let release: (() => void) | undefined
    const seen = new IntersectionObserver(list => {
      if (!list.some(x => x.isIntersecting)) return
      seen.disconnect()
      const file = acquirePdf(docId, false)
      release = file.release
      void file.opened
        .then(({ pdf }) => cropPage(pdf, position.pageIndex, rect, Math.min(3, 640 / Math.max(1, rect[2] - rect[0]))))
        .then(canvas => {
          const url = canvas.toDataURL('image/png')
          made.set(key, url)
          if (made.size > KEEP) made.delete(made.keys().next().value!)
          if (!gone) setSrc(url)
        })
        .catch(() => {})
        .finally(() => {
          release?.()
          release = undefined
        })
    })
    seen.observe(el)
    return () => {
      gone = true
      seen.disconnect()
    }
    // `key` stands for the place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return (
    <div ref={host} className={`ann-area${src ? '' : ' empty'}`}>
      {src && <img src={src} alt="" draggable={false} />}
    </div>
  )
}
