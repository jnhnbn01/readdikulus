// Cards, Questions and Ideas as the text of their notes, and what comes back later (src/research.ts).
// The notes in tests/notes are also taken to Zotero and back by the tests of the back end.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { commonTerms, dueCard, fits, isCard, newIdea, newQuestion, nextRecall, placeUrl, readCard, readItem, readPlace, writeCard, writeItem } from '../src/research.ts'
import { plainTags, roleOf, rolePatch, withRole } from '../src/roles.ts'

const note = name => readFileSync(new URL(`./notes/${name}.md`, import.meta.url), 'utf8').trim()

test('a Question is read from its note and written back just as it was', () => {
  const q = readItem(note('question'))
  assert.equal(q.kind, 'question')
  assert.equal(q.status, 'Open')
  assert.match(q.answer, /^횟수보다[\s\S]+20\$ 이면\?$/)
  assert.deepEqual(q.evidence.map(e => e.side), ['For', 'Against', 'Gap'])
  assert.deepEqual(q.evidence[0], {
    side: 'For', text: '10번으로 5%p 차이를 말한다', quote: 'We run 10 real-robot trials per task.', paper: 'Paper A: Small (2026)',
    url: 'zotero://open-pdf/library/items/ATTA0001?annotation=ANNA0001',
  })
  assert.deepEqual(q.terms, ['real-robot evaluation', 'statistical significance'])
  assert.equal(writeItem(q), note('question'))
})

test('an Idea keeps its parts, and a Card its three lines', () => {
  const i = readItem(note('idea'))
  assert.equal(i.status, 'Parked')
  assert.equal(i.wake, '여러 로봇의 평가 기록이 공개되면.')
  assert.deepEqual(i.nearest, [{ title: 'Paper D', url: 'https://arxiv.org/abs/2602.00002', text: '로봇 한 대만 다룬다.' }])
  assert.equal(writeItem(i), note('idea'))
  const c = readCard(note('card'))
  assert.match(c.doubt, /10번$/)
  assert.equal(writeCard(c), note('card'))
  assert.ok(isCard(note('card')) && !isCard('# Cards\n') && !isCard('## Card'))
})

test('what was added in Zotero by hand is neither lost nor moved into another part', () => {
  const text = '# Card\n\nread on the train\n\n## Claim\n\nx\n\n## Later\n\nmore'
  const c = readCard(text)
  assert.equal(c.claim, 'x')
  assert.equal(writeCard({ ...c, forMe: 'y' }), '# Card\n\nread on the train\n\n## Claim\n\nx\n\n## For me\n\ny\n\n## Later\n\nmore')
  assert.deepEqual(readCard(writeCard(c)), c)
  const q = readItem('Is it so?\n\nsome thoughts\n\n## Evidence\n\n- seen in A')
  assert.deepEqual([q.kind, q.title, q.extra, q.evidence[0].text], ['question', 'Is it so?', 'some thoughts', 'seen in A'])
  assert.deepEqual(readItem(writeItem(q)), q)
})

test('brackets, quotes and line breaks do not break a line of evidence', () => {
  const e = { side: 'Method', text: 'he said “no”\nand left', quote: 'a “b” c', paper: 'X [v2]', url: 'https://arxiv.org/abs/1' }
  const back = readItem(writeItem(newQuestion('t\nt', [e])))
  assert.equal(back.title, 't t')
  assert.deepEqual(back.evidence, [{ ...e, text: 'he said "no" and left', quote: 'a "b" c', paper: 'X (v2)' }])
  const only = { side: null, text: 'ends with “it”', quote: '', paper: '', url: '' }
  assert.equal(readItem(writeItem(newIdea('i', [only]))).from[0].quote, '')
})

test('a link leads back to the paper and the mark', () => {
  const zotero = { docId: 'zotero-item0001', itemKey: 'ITEM0001', attachmentKey: 'ATTA0001' }
  assert.deepEqual(readPlace(placeUrl(zotero, 'ANNA0001')), { key: 'ATTA0001', arxiv: null, docId: null, mark: 'ANNA0001' })
  assert.deepEqual(readPlace(placeUrl(zotero)), { key: 'ITEM0001', arxiv: null, docId: null, mark: null })
  const arxiv = { docId: 'arxiv-2402.03300', itemKey: null, attachmentKey: null }
  assert.deepEqual(readPlace(placeUrl(arxiv, 'a b')), { key: null, arxiv: '2402.03300', docId: null, mark: 'a b' })
  assert.deepEqual(readPlace(placeUrl({ docId: 'pdf-논문', itemKey: null, attachmentKey: null })), { key: null, arxiv: null, docId: 'pdf-논문', mark: null })
  assert.equal(readPlace('https://example.com/abs/1'), null)
})

test('a new paper fits with words that say what it is about, in whatever form', () => {
  const terms = ['real-robot evaluation', 'statistical significance', 'robot', 'benchmark']
  const paper = (title, summary) => ({ title, summary })
  assert.deepEqual(fits(terms, paper('How many trials?', 'Evaluating policies on real robots takes time.')), ['real-robot evaluation', 'robot'], 'three words say enough')
  assert.deepEqual(fits(terms, paper('On statistical significance', 'Text.')), ['statistical significance'], 'two do in the title')
  assert.equal(fits(terms, paper('On trials', 'We test statistical significance.')), null, 'but not in the abstract')
  assert.equal(fits(terms, paper('A robot that cooks', 'It passes a benchmark.')), null, 'single words say little')
  assert.equal(fits([], paper('x', 'y')), null)
  assert.deepEqual(fits(['consumer gpu'], paper('x', 'It runs on consumer-grade GPUs.')), ['consumer gpu'])
  assert.equal(fits(['art gallery', 'art'], paper('Smart galleries', 'start')), null, 'whole words')
  assert.equal(fits(['novelty assessment'], paper('On novelty', 'There is no assessment.')), null, 'the title and the abstract are two texts')
})

test('terms that many papers have do not make one fit', () => {
  const papers = Array.from({ length: 200 }, (_, i) => ({ title: `Paper ${i}`, summary: i < 20 ? 'Robot manipulation from demonstrations.' : i === 30 ? 'Object generalization.' : 'Text.' }))
  const terms = ['manipulation', 'demonstrations', 'object generalization', 'few-shot']
  const common = new Set(commonTerms(terms, papers))
  assert.deepEqual([...common], ['manipulation', 'demonstrations'])
  const paper = { title: 'Manipulation', summary: 'From demonstrations.' }
  assert.equal(fits(terms, paper, common), null)
  assert.deepEqual(fits(terms, { title: 'Manipulation that generalizes to new objects', summary: '' }, common), ['manipulation', 'object generalization'])
})

test('one Card comes back a day: later when it was remembered, soon when it was not', () => {
  const day = 86_400_000
  const at = Date.parse('2027-01-01T00:00:00Z')
  const cards = [{ docId: 'a', date: '2027-01-01T00:00:00Z' }, { docId: 'b', date: '2026-12-31T00:00:00Z' }]
  assert.equal(dueCard(cards, {}, at + day), null)
  assert.equal(dueCard(cards, {}, at + 3 * day).docId, 'b')
  let r = nextRecall(undefined, true, at + 3 * day)
  assert.equal(r.step, 0)
  r = nextRecall(r, true, at + 6 * day)
  assert.equal(dueCard([cards[1]], { b: r }, at + 12 * day), null)
  assert.equal(dueCard([cards[1]], { b: r }, at + 13 * day).docId, 'b')
  assert.equal(nextRecall(r, false, at).step, 0)
})

test('a mark has one role, beside its other tags', () => {
  const a = { tags: ['ipad', 'Doubt'] }
  assert.equal(roleOf(a), 'Doubt')
  assert.deepEqual(withRole(a.tags, 'Use'), ['Use', 'ipad'])
  assert.deepEqual(rolePatch(a, null), { tags: ['ipad'] })
  assert.deepEqual(rolePatch(a, 'Key'), { tags: ['Key', 'ipad'], color: '#ffd400' })
  assert.deepEqual(plainTags(a.tags), ['ipad'])
  assert.equal(roleOf({ tags: ['doubtful'] }), null)
})
