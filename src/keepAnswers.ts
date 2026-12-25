// Whether answers about a selected passage are kept as notes on it without being asked to.
// Off by default: each note is one more short request to the AI.

const KEY = 'readdikulus.keepAnswers.v1'

export const keepsAnswers = () => localStorage.getItem(KEY) === '1'

export function setKeepsAnswers(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? '1' : '0')
  } catch {
    /* ignore */
  }
}
