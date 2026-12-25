// Which view a paper opens in: its PDF, or the text beside its translation.

export type ReadingView = 'pdf' | 'reader'

const KEY = 'readdikulus.defaultView'

export const defaultView = (): ReadingView => (localStorage.getItem(KEY) === 'reader' ? 'reader' : 'pdf')
export const setDefaultView = (v: ReadingView) => localStorage.setItem(KEY, v)

/** True once, after the update that made the PDF the default: tabs saved before it open in the PDF too. */
export function pdfDefaultIsNew(): boolean {
  if (localStorage.getItem(KEY)) return false
  setDefaultView('pdf')
  return true
}
