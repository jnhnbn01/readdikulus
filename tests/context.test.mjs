import assert from 'node:assert/strict'
import { test } from 'node:test'
import { around as all, titleOf } from '../src/context.ts'
import { buildReferenceIndex } from '../src/references.ts'

const around = (d, key, at) => all(d, buildReferenceIndex(d), key, at)

const para = (id, ...sentences) => ({ kind: 'para', unit: { id, sentences } })
const doc = {
  id: 'x', title: 'X', source: '', math: [],
  blocks: [
    { kind: 'figure', images: [], caption: { id: 1, sentences: ['Figure 1: Overview.'] } },
    { kind: 'equation', tex: ['a=b \\tag{2}'] },
    para(2, 'We start here [3].', 'As Figure [1](#S1.F1) and Tables 2 and 3 show, Equation [2](#S3.E2) holds [1–2].'),
    { kind: 'table', rows: [], caption: { id: 3, sentences: ['Table 2: Scores.'] } },
    para(4, 'No such thing as Figure 9.'),
    { kind: 'heading', level: 2, unit: { id: 5, sentences: ['References'] } },
    { kind: 'static', text: '[1] A. Kim and B. Lee. First title. In *ICML*, 2020.', code: false },
    { kind: 'static', text: '[2] C. Park. Second title. *arXiv preprint arXiv:2301.04104*, 2023.', code: false },
    { kind: 'static', text: '[3] D. Choi. Third title. 2019.', code: false },
  ],
}

test('a page shows what it names, once each, and nothing that is not in the paper', () => {
  const { things, cited } = around(doc, '2:0', null)
  assert.deepEqual(things.map(x => [x.label, x.block]), [['Figure 1', 0], ['Table 2', 3], ['Equation 2', 1]])
  assert.deepEqual(cited.map(x => x.entry.num), [3, 1, 2])
  assert.deepEqual(things[0].from, ['2:1'])
})

test('what was said above the place is over', () => {
  assert.deepEqual(around(doc, '2:1', null).cited.map(x => x.entry.num), [1, 2])
  assert.deepEqual(around(doc, '4:0', null), { things: [], cited: [] })
})

test('titles are told from authors and venues', () => {
  for (const [entry, title, rest] of [
    ['Nicklas Hansen, Xiaolong Wang, and Hao Su. Temporal difference learning for model predictive control. In *ICML*, 2022.', 'Temporal difference learning for model predictive control', 'Nicklas Hansen, Xiaolong Wang, and Hao Su'],
    ['Tuomas Haarnoja, Aurick Zhou, and S. Levine. Soft actor-critic algorithms and applications. *ArXiv*, abs/1812.05905, 2018.', 'Soft actor-critic algorithms and applications', 'Tuomas Haarnoja, Aurick Zhou, and S. Levine'],
    ['Danijar Hafner, et al. Mastering diverse domains through world models. *arXiv preprint arXiv:2301.04104*, 2023.', 'Mastering diverse domains through world models', 'Danijar Hafner, et al'],
  ])
    assert.deepEqual(titleOf(entry), { title, rest })
})
