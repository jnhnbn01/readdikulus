import assert from 'node:assert/strict'
import { test } from 'node:test'
import { across, layTree } from '../src/mapTree.ts'

const node = (id, p = {}) => ({ id, title: id, arxiv: '', year: null, seed: false, docId: null, distill: null, ...p })
const link = (a, b, after = null) => ({ a, b, why: '', by: 'roadmap', after })
const seeds = Array.from({ length: 8 }, (_, i) => node(`s${i}`, { seed: true, distill: i % 3 ? null : 'text' }))
const items = Array.from({ length: 80 }, (_, i) => node(`i${i}`))
const nodes = [...seeds, ...items]
const links = [...items.map((n, i) => link(`s${i % 8}`, n.id, i % 3 === 0)), ...seeds.slice(1).map(s => link('s0', s.id))]
const of = (placed, id) => placed.find(p => p.node.id === id)

test('papers lie around the one in the middle and none on another', () => {
  for (const middle of nodes) {
    const placed = layTree(nodes, links, middle.id)
    assert.deepEqual([placed[0].node.id, placed[0].x, placed[0].y], [middle.id, 0, 0])
    assert.equal(new Set(placed.map(p => p.node.id)).size, placed.length)
    for (const [i, a] of placed.entries())
      for (const b of placed.slice(i + 1)) assert.ok(Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || Math.abs(a.y - b.y) >= (a.h + b.h) / 2, `${a.node.id} on ${b.node.id} around ${middle.id}`)
  }
  assert.equal(layTree(nodes, links, 'none').length, 0)
})

test('what is read before goes left and what comes after goes right', () => {
  const three = ['a', 'b', 'c'].map(id => node(id))
  const l = [link('b', 'a', false), link('b', 'c', true)]
  const from = id => layTree(three, l, id).slice(1).map(p => [p.node.id, p.side, p.depth])
  assert.deepEqual(from('b').sort(), [['a', -1, 1], ['c', 1, 1]])
  // Seen from the other end, the same order.
  assert.deepEqual(from('c'), [['b', -1, 1], ['a', -1, 2]])
})

test('both sides are used even when everything is read before', () => {
  const all = [node('m'), ...Array.from({ length: 11 }, (_, i) => node(`p${i}`))]
  const placed = layTree(all, all.slice(1).map(n => link('m', n.id, false)), 'm')
  const right = placed.filter(p => p.depth === 1 && p.side === 1).length
  assert.ok(right >= 2 && right <= 5, `${right}`)
})

test('a solid line joins two distilled papers', () => {
  const placed = layTree(nodes, links, 's0')
  assert.equal(of(placed, 's3').from.solid, true)
  assert.equal(of(placed, 's1').from.solid, false)
})

test('every paper is on the map, whichever is in the middle, and every link too', () => {
  const apart = [node('x0', { seed: true }), node('x1'), node('x2'), node('x3'), node('alone')]
  const all = [...nodes, ...apart]
  const every = [...links, link('x0', 'x1'), link('x1', 'x2'), link('x2', 'x3'), link('i1', 'i2'), link('x0', 'x2')]
  for (const middle of ['s0', 'i7', 'x3', 'alone']) {
    const placed = layTree(all, every, middle)
    assert.equal(placed.length, all.length)
    assert.equal(placed.filter(p => p.from).length + across(placed, every).length, every.length)
    for (const [i, a] of placed.entries())
      for (const b of placed.slice(i + 1)) assert.ok(Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || Math.abs(a.y - b.y) >= (a.h + b.h) / 2, `${a.node.id} on ${b.node.id}`)
  }
})

test('the whole of it is wider than high, as a window is', () => {
  const placed = layTree(nodes, links, 's0')
  const span = (f, s) => Math.max(...placed.map(p => p[f] + p[s] / 2)) - Math.min(...placed.map(p => p[f] - p[s] / 2))
  const shape = span('x', 'w') / span('y', 'h')
  assert.ok(shape > 1.1 && shape < 3.2, `${shape}`)
})
