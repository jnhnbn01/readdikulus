import { useState } from 'react'
import type { ZoteroCollection, ZoteroItem } from './api'
import { CollapsibleCollectionPicker } from './Zotero'
import { t } from './i18n'

/** The collections of several papers at once: checked when all of them are in it, a dash when only some are. */
export function BatchCollections({ collections, items, busy, onApply }: { collections: ZoteroCollection[]; items: ZoteroItem[]; busy: boolean; onApply: (add: string[], remove: string[]) => void }) {
  /** Only what was changed here; the rest stays as it is for each paper. */
  const [changed, setChanged] = useState<Map<string, boolean>>(() => new Map())
  const inAll = new Set<string>()
  const inSome = new Set<string>()
  for (const { key } of collections) {
    const n = items.filter(it => it.collections.includes(key)).length
    if (n) (n === items.length ? inAll : inSome).add(key)
  }
  const checked = new Set(collections.map(c => c.key).filter(k => changed.get(k) ?? inAll.has(k)))
  const mixed = new Set([...inSome].filter(k => !changed.has(k)))
  const toggle = (key: string) =>
    setChanged(prev => {
      const next = new Map(prev)
      const on = !checked.has(key)
      if (!inSome.has(key) && on === inAll.has(key)) next.delete(key)
      else next.set(key, on)
      return next
    })
  const picked = (on: boolean) => [...changed].filter(([, x]) => x === on).map(([k]) => k)
  return (
    <>
      <CollapsibleCollectionPicker collections={collections} selected={checked} mixed={mixed} onToggle={toggle} emptyLabel={t('No collections yet')} />
      <div className="zotero-batch-apply">
        <button type="button" className="ui-btn primary" disabled={busy || !changed.size} onClick={() => onApply(picked(true), picked(false))}>
          {busy ? t('Saving…') : t('Apply')}
        </button>
      </div>
    </>
  )
}
