// Which cited paper a link leads to (src/pdfRefs.ts) and a citation by name means (src/references.ts).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { entryAt } from '../src/pdfRefs.ts'
import { buildReferenceIndex, linkCitationsInHtml } from '../src/references.ts'

const entries = [
  'Y. Chen, G. Lin, and C. Zhang (2026) Code world models for simulated streets. arXiv preprint.',
  'J. Chi, S. Miao, Z. Shi, and K. Wu (2026) Agents that tend a garden of tools. In ICML.',
  'X. Huang, Z. Li, and G. He (2025) Self forcing bridges the gap in video diffusion. In NeurIPS.',
  'X. Huang, B. Other (2024) Another study of the same surname. In ICLR.',
  'D. Ha and J. Schmidhuber (2018a) World models. arXiv preprint.',
  'D. Ha and J. Schmidhuber (2018b) Recurrent world models facilitate policy evolution.',
]
const doc = {
  id: 'p', title: 'P', source: 's', math: [],
  blocks: [{ kind: 'heading', level: 2, unit: { id: 1, sentences: ['References'] } }, ...entries.map((text, i) => ({ kind: 'static', text: `[${i + 1}] ${text}`, code: false }))],
}
const refs = buildReferenceIndex(doc)
/** Lines as pdf.js gives them, 12 points apart. */
const lines = (x, top, all) => all.map((str, i) => ({ str, transform: [9, 0, 0, 9, x, top - 12 * i], width: str.length * 3.6, height: 9 }))
const page = [
  ...lines(60, 700, ['[1] Yiwen Chen, Guosheng Lin, and Chi Zhang. Code world models for', 'simulated streets. arXiv preprint, 2026.', '[2] Jiawei Chi, Shangchen Miao, Zhiyuan Shi, and Kailun Wu. Agents that', 'tend a garden of tools. In ICML, 2026.']),
  ...lines(330, 700, ['[9] Somebody Else. A paper that the bibliography of the text does not', 'have at all. Journal of Missing Things, 2020.']),
]

test('the entry is told by its words, not by which one is near', () => {
  // LaTeX's link leads to a little above the line.
  assert.equal(entryAt(page, 60, 685, refs).num, 2)
  assert.equal(entryAt(page, 60, 685, refs, 1).num, 2)
  assert.equal(entryAt(page, 60, 709, refs, 1).num, 1)
})

test('one that the text does not have is read from the page', () => {
  const entry = entryAt(page, 330, 709, refs)
  assert.equal(entry.num, null)
  assert.match(entry.text, /^\[9\] Somebody Else.*Missing Things, 2020\.$/)
})

test('a citation by name is linked when only one entry can be meant', () => {
  assert.equal(refs.byAuthor('Chi', '2026'), 2)
  assert.equal(refs.byAuthor('Huang', '2025'), 3)
  assert.equal(refs.byAuthor('Ha', '2018b'), 6)
  assert.equal(refs.byAuthor('Ha', '2018'), null)
  assert.equal(refs.byAuthor('Lin', '2025'), null)
  const html = linkCitationsInHtml('As Huang et al. (2025) show, and Nobody et al. (2025) do not.', refs)
  assert.match(html, /data-ref="3">Huang et al\. \(2025\)<\/a>/)
  assert.equal(html.match(/<a /g).length, 1)
})
