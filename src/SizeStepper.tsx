import { inPt, stepPt, type TextArea } from './appearance'
import { t, useT } from './i18n'

/** Text size in points: smaller, the size it is (a click goes back to the usual one), larger. */
export function SizeStepper({ label, area, value, min, max, onChange }: { label: string; area: TextArea; value: number; min: number; max: number; onChange: (v: number) => void }) {
  useT()
  return (
    <div className="size-stepper" role="group" aria-label={label}>
      <button type="button" disabled={value <= min + 0.001} onClick={() => onChange(stepPt(area, value, -1))} title={t('Smaller')} aria-label={t('Smaller')}>
        <span className="size-a small">A</span>
      </button>
      <button type="button" className="size-now" onClick={() => onChange(1)} title={t('Back to {n} pt', { n: inPt(area, 1) })}>
        {inPt(area, value)} pt
      </button>
      <button type="button" disabled={value >= max - 0.001} onClick={() => onChange(stepPt(area, value, 1))} title={t('Larger')} aria-label={t('Larger')}>
        <span className="size-a">A</span>
      </button>
    </div>
  )
}
