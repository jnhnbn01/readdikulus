// Turning pages by scrolling sideways (src/pageWheel.ts), with moves as a trackpad sends them: 16 ms apart, fading out.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pageWheel } from '../src/pageWheel.ts'

/** Pages with `room` pixels to scroll sideways each. */
function pages(room, from = 0) {
  const at = { page: 3, x: from, pulled: 0, most: 0 }
  let now = 1000
  const wheel = pageWheel({
    turn: by => ((at.page += by), (at.x = by > 0 ? 0 : room), (at.pulled = 0), true),
    atEdge: by => (by > 0 ? at.x >= room - 1 : at.x <= 1),
    pull: part => ((at.pulled = part), (at.most = Math.max(at.most, Math.abs(part)))),
  })
  const send = d => {
    now += 16
    if (!wheel(d, now)) at.x = Math.max(0, Math.min(room, at.x + d))
  }
  /** Fingers push at `speed` for some events, then let go. */
  const flick = (speed, pushes = 6) => {
    for (let i = 1; i <= pushes; i++) send((speed * i) / pushes)
    for (let v = speed * 0.92; Math.abs(v) > 0.5; v *= 0.92) send(v)
  }
  return { at, flick, send, rest: ms => (now += ms) }
}

test('a short push pulls the page and lets it spring back', () => {
  const p = pages(0)
  p.flick(14)
  assert.deepEqual([p.at.page, p.at.pulled], [3, 0])
  assert.ok(p.at.most > 0.3 && p.at.most < 1, `${p.at.most}`)
})

test('each full push turns one page, both ways', () => {
  const p = pages(0)
  for (const [speed, page] of [[45, 4], [80, 5], [-45, 4], [-45, 3]]) {
    p.flick(speed)
    p.rest(300)
    assert.equal(p.at.page, page)
  }
})

test('a page wider than the window is moved to its side, and turned by going on from there', () => {
  const p = pages(100)
  p.flick(10)
  assert.deepEqual([p.at.page, p.at.pulled], [3, 0])
  p.rest(300)
  p.flick(60)
  assert.deepEqual([p.at.page, p.at.x], [4, 0])
})

test('at its side it takes the same push as a page that fits', () => {
  for (const room of [0, 5, 300]) {
    const p = pages(room, room)
    p.flick(14)
    assert.deepEqual([p.at.page, p.at.pulled], [3, 0], `gently, ${room}`)
    p.rest(300)
    p.flick(45)
    assert.equal(p.at.page, 4, `firmly, ${room}`)
  }
})

test('a push before the last one has faded turns the next page', () => {
  const p = pages(0)
  for (let i = 0; i < 3; i++) {
    for (let k = 1; k <= 8; k++) p.send(k * 8)
    for (let v = 60, k = 0; k < 22; k++, v *= 0.92) p.send(v)
  }
  assert.equal(p.at.page, 6)
})

test('one notch of a mouse wheel turns a page', () => {
  const p = pages(0)
  p.send(100)
  assert.equal(p.at.page, 4)
})
