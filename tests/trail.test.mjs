// Going back and forward in a paper, and telling a visit from reading (src/trail.ts).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keepTrails, leave, moveTrail, rest, step, VISIT, visited } from '../src/trail.ts'

const at = n => ({ s: `${n}:0`, dy: 0, label: `Section ${n}`, pdf: { pageIndex: n, y: 500, left: 12, zoom: '1.8', frame: 'one' } })

test('back goes one step at a time, and forward again, with all that belongs to a place', () => {
  leave('a', at(1), 'visit', 0)
  leave('a', at(2), 'visit', 0)
  assert.deepEqual(step('a', -1, at(3), 0), at(2))
  assert.deepEqual(step('a', -1, at(2), 0), at(1))
  assert.equal(step('a', -1, at(1), 0), null)
  assert.deepEqual(step('a', 1, at(1), 0), at(2))
  assert.deepEqual(step('a', 1, at(2), 0), at(3))
  assert.equal(step('a', 1, at(3), 0), null)
})

test('a new jump ends the way forward, and the same place is not kept twice', () => {
  leave('b', at(1), 'visit', 0)
  step('b', -1, at(2), 0)
  leave('b', at(1), 'visit', 0)
  leave('b', at(1), 'visit', 0)
  assert.equal(step('b', 1, at(5), 0), null)
  assert.deepEqual(step('b', -1, at(5), 0), at(1))
  assert.equal(step('b', -1, at(1), 0), null)
})

test('a place that was looked up is not where the paper is read', () => {
  assert.equal(rest('c', at(1), 0), true)
  leave('c', at(1), 'visit', 1000)
  assert.equal(rest('c', at(9), 2000), false)
  assert.deepEqual(visited('c'), at(9))
  // Back: read on as before, at once.
  step('c', -1, at(9), 3000)
  assert.equal(visited('c'), null)
  assert.equal(rest('c', at(1), 3100), true)
})

test('who goes on there for a while, or chose to stay, reads there', () => {
  leave('d', at(1), 'visit', 1000)
  assert.equal(rest('d', at(9), 1000 + VISIT - 1), false)
  assert.equal(rest('d', at(9), 1000 + VISIT), true)
  assert.equal(rest('d', at(9), 1001 + VISIT), true)
  leave('e', at(1), 'stay', 1000)
  assert.equal(rest('e', at(9), 1001), true)
})

test('of a walk over the headings only its start is kept', () => {
  leave('w', at(1), 'walk', 0)
  leave('w', at(2), 'walk', 100)
  leave('w', at(3), 'walk', 200)
  assert.deepEqual(step('w', -1, at(4), 300), at(1))
  assert.equal(step('w', -1, at(1), 300), null)
  // From a link that was followed, a walk starts there.
  leave('w', at(1), 'visit', 400)
  leave('w', at(5), 'walk', 500)
  assert.deepEqual(step('w', -1, at(6), 600), at(5))
})

test('trails follow a paper to its new ID and go with its tab', () => {
  leave('old', at(1), 'visit', 0)
  moveTrail('old', 'new')
  keepTrails(new Set(['new']))
  assert.deepEqual(step('new', -1, null, 0), at(1))
  leave('new', at(1), 'visit', 0)
  keepTrails(new Set())
  assert.equal(step('new', -1, null, 0), null)
})
