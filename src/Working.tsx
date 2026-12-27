import { t, useT } from './i18n'

/** Papers being fetched in a background tab, by arXiv ID. */
export type Working = ReadonlySet<string>

/** The label of a paper's button while it is fetched in its own tab. */
export function WorkingLabel() {
  useT()
  return (
    <span className="working">
      <span className="working-spin" aria-hidden="true" />
      {t('Opening…')}
    </span>
  )
}
