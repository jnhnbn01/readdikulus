// The zoom at which a page is as large on the screen as it is printed. Only macOS knows how large the screen is.

import { api } from './api'
import { inTauri } from './appWindow'

/** Points per inch of a screen that doesn't say: about that of a MacBook. */
const USUAL = 127
let ppi = USUAL

/** Asks for the screen the window is on now; true when it is another one than before. */
export async function readScreen(): Promise<boolean> {
  const now = inTauri ? ((await api.screenPpi().catch(() => null)) ?? USUAL) : USUAL
  if (Math.abs(now - ppi) < 0.5) return false
  ppi = now
  return true
}

/** As a scale of pdf.js, which draws an inch of paper 96 pixels wide at 1. */
export const printScale = () => ppi / 96
