// How the mind map lies: every paper on it, around the one in its middle. A paper that much hangs on, as a Roadmap hangs on the
// one it was made of, stands in the middle of an island of its own: what is read before it to its left, what comes after it to
// its right. The islands lie around the one that is looked from, those linked to it nearest, and bridges join them.

import type { MapLink, MapNode } from './api'

type Point = { x: number; y: number }
export type Placed = {
  node: MapNode
  /** How many links away from the paper in the middle; the first paper of a group that stands apart has 1. */
  depth: number
  /** The middle of its box. */
  x: number
  y: number
  w: number
  h: number
  side: 1 | -1
  /** In the middle of an island. */
  hub: boolean
  /** Which island it is on. */
  island: number
  /** The paper it hangs on, and whether both are distilled. `bridge`: that one is on another island. */
  from: { id: string; solid: boolean; bridge: boolean } | null
}

const MIDDLE = { w: 372, h: 148 }
const HUB = { w: 300, h: 92 }
const DISTILLED = { w: 284, h: 84 }
const PAPER = { w: 250, h: 54 }
/** One the reader has never seen: a name alone. */
const NAME = { w: 230, h: 40 }
const GAP = { across: 64, papers: 8, islands: 74 }
/** With so many papers of its own, a paper is an island. */
const MANY = 4

type Near = Map<string, { node: MapNode; after: boolean | null }[]>
type Branch = { node: MapNode; after: boolean | null; on: Branch | null; depth: number; kids: Branch[]; w: number; h: number; room: number; hub: boolean }
type Box = { x0: number; y0: number; x1: number; y1: number }

export function layTree(nodes: MapNode[], links: MapLink[], middle: string, known: (n: MapNode) => boolean = () => false): Placed[] {
  const byId = new Map(nodes.map(n => [n.id, n]))
  const root = byId.get(middle)
  if (!root) return []
  const near: Near = new Map()
  const add = (a: MapNode, b: MapNode, after: boolean | null) => {
    const list = near.get(a.id)
    if (list) list.push({ node: b, after })
    else near.set(a.id, [{ node: b, after }])
  }
  for (const l of links) {
    const [a, b] = [byId.get(l.a), byId.get(l.b)]
    if (!a || !b || a === b) continue
    add(a, b, l.after ?? null)
    add(b, a, l.after == null ? null : !l.after)
  }
  // What the reader distilled first, then what leads on, then what they have, then the rest.
  const rank = (n: MapNode) => (n.distill ? 0 : n.seed ? 1 : known(n) ? 2 : 3)
  const size = (n: MapNode) => (n.distill ? DISTILLED : known(n) || n.seed ? PAPER : NAME)
  const drawn = new Set<string>()
  const boxes: Box[] = []

  /** A paper and all it leads to, ring by ring, so that each hangs on the paper nearest to the first. Its islands, that one first. */
  const grow = (from: MapNode, depth: number): Branch[] => {
    const make = (node: MapNode, after: boolean | null, on: Branch | null): Branch => ({ node, after, on, depth: on ? on.depth + 1 : depth, kids: [], ...size(node), room: 0, hub: false })
    const all = [make(from, null, null)]
    drawn.add(from.id)
    for (let i = 0; i < all.length; i++) {
      const b = all[i]!
      for (const { node, after } of (near.get(b.node.id) ?? []).filter(x => !drawn.has(x.node.id)).sort((p, q) => rank(p.node) - rank(q.node))) {
        if (drawn.has(node.id)) continue
        drawn.add(node.id)
        const kid = make(node, after, b)
        b.kids.push(kid)
        all.push(kid)
      }
    }
    for (const b of all)
      if (!b.on || b.kids.length >= MANY) {
        b.hub = true
        if (b.on || depth) Object.assign(b, b.kids.length >= MANY ? HUB : size(b.node))
      }
    if (!depth) Object.assign(all[0]!, MIDDLE)
    // From the ends back: the room a branch needs is that of its branches on the same island.
    for (let i = all.length - 1; i >= 0; i--) {
      const b = all[i]!
      b.room = Math.max(b.h, b.kids.reduce((h, k) => (k.hub ? h : h + k.room + GAP.papers), -GAP.papers))
    }
    return all.filter(b => b.hub)
  }

  /** An island, its hub at 0, 0. */
  const island = (hub: Branch): Placed[] => {
    const sides: Record<1 | -1, Branch[]> = { 1: [], [-1]: [] }
    const load = { 1: 0, [-1]: 0 }
    const put = (b: Branch, side: 1 | -1) => {
      sides[side].push(b)
      load[side] += b.room + GAP.papers
    }
    const own = hub.kids.filter(k => !k.hub)
    for (const b of own) if (b.after !== null) put(b, b.after ? 1 : -1)
    for (const b of own) if (b.after === null) put(b, load[1] <= load[-1] ? 1 : -1)
    // It spreads both ways: a side with far too little takes over from the other, from its end.
    for (const [full, thin] of [[1, -1], [-1, 1]] as const)
      while (sides[full].length > 1 && load[thin] < load[full] * 0.35) {
        const b = sides[full].pop()!
        load[full] -= b.room + GAP.papers
        put(b, thin)
      }
    const said = (b: Branch) => (b.on ? { id: b.on.node.id, solid: !!b.on.node.distill && !!b.node.distill, bridge: b.hub } : null)
    const out: Placed[] = [{ node: hub.node, depth: hub.depth, x: 0, y: 0, w: hub.w, h: hub.h, side: 1, hub: true, island: boxes.length, from: said(hub) }]
    const hang = (list: Branch[], edge: number, y: number, side: 1 | -1) => {
      let at = y - list.reduce((h, b) => h + b.room + GAP.papers, -GAP.papers) / 2
      for (const b of list) {
        const by = at + b.room / 2
        out.push({ node: b.node, depth: b.depth, x: edge + side * (GAP.across + b.w / 2), y: by, w: b.w, h: b.h, side, hub: false, island: boxes.length, from: said(b) })
        hang(b.kids.filter(k => !k.hub), edge + side * (GAP.across + b.w), by, side)
        at += b.room + GAP.papers
      }
    }
    for (const side of [-1, 1] as const) hang(sides[side], (side * hub.w) / 2, 0, side)
    return out
  }

  const out: Placed[] = []
  const at = new Map<string, Placed>()
  /** Where there is room, as near as can be to the paper it hangs on and to the middle. A window is wider than it is high. */
  const settle = (group: Placed[]) => {
    const own = group.reduce<Box>((b, p) => ({ x0: Math.min(b.x0, p.x - p.w / 2), y0: Math.min(b.y0, p.y - p.h / 2), x1: Math.max(b.x1, p.x + p.w / 2), y1: Math.max(b.y1, p.y + p.h / 2) }), { x0: 0, y0: 0, x1: 0, y1: 0 })
    let best: Point = { x: 0, y: 0 }
    if (boxes.length) {
      const to = group[0]!.from && at.get(group[0]!.from.id)
      const free = (dx: number, dy: number) =>
        boxes.every(b => own.x1 + dx + GAP.islands <= b.x0 || own.x0 + dx - GAP.islands >= b.x1 || own.y1 + dy + GAP.islands <= b.y0 || own.y0 + dy - GAP.islands >= b.y1)
      let least = Infinity
      for (const b of boxes) {
        const [left, right, up, down] = [b.x0 - GAP.islands - own.x1, b.x1 + GAP.islands - own.x0, b.y0 - GAP.islands - own.y1, b.y1 + GAP.islands - own.y0]
        const [cx, cy] = [(b.x0 + b.x1) / 2 - (own.x0 + own.x1) / 2, (b.y0 + b.y1) / 2 - (own.y0 + own.y1) / 2]
        const [tx, ty] = [b.x0 - own.x0, b.y0 - own.y0]
        const [ex, ey] = [b.x1 - own.x1, b.y1 - own.y1]
        for (const [dx, dy] of [...[left, right].flatMap(x => [cy, ty, ey, 0].map(y => [x, y] as const)), ...[up, down].flatMap(y => [cx, tx, ex, 0].map(x => [x, y] as const))]) {
          const far = Math.hypot(dx / 1.8, dy) + (to ? 0.7 * Math.hypot((dx - to.x) / 1.8, dy - to.y) : 0)
          if (far < least && free(dx, dy)) {
            least = far
            best = { x: dx, y: dy }
          }
        }
      }
    }
    for (const p of group) {
      p.x += best.x
      p.y += best.y
      out.push(p)
      at.set(p.node.id, p)
    }
    boxes.push({ x0: own.x0 + best.x, y0: own.y0 + best.y, x1: own.x1 + best.x, y1: own.y1 + best.y })
  }

  for (const hub of grow(root, 0)) settle(island(hub))
  // The groups that stand apart, the one that says most first; single papers last.
  const weight = (n: MapNode) => (near.get(n.id)?.length ?? 0) + (n.seed ? 100 : 0) + (n.distill ? 1000 : 0)
  for (const n of [...nodes].sort((a, b) => weight(b) - weight(a))) if (!drawn.has(n.id)) for (const hub of grow(n, 1)) settle(island(hub))
  return out
}

/** The links that are no branch: between two papers that are both on the map by another way. */
export function across(placed: Placed[], links: MapLink[]): { key: string; a: Placed; b: Placed }[] {
  const at = new Map(placed.map(p => [p.node.id, p]))
  return links.flatMap(l => {
    const [a, b] = [at.get(l.a), at.get(l.b)]
    return a && b && a !== b && a.from?.id !== l.b && b.from?.id !== l.a ? [{ key: `${l.a}|${l.b}`, a, b }] : []
  })
}

/** A branch's line: it leaves and arrives level. */
export function branch(on: Placed, p: Placed) {
  const [from, to] = [{ x: on.x + (p.side * on.w) / 2, y: on.y }, { x: p.x - (p.side * p.w) / 2, y: p.y }]
  const mid = (from.x + to.x) / 2
  return `M${from.x},${from.y}C${mid},${from.y} ${mid},${to.y} ${to.x},${to.y}`
}

/** A line between islands. A hub is left and reached from above or below, where nothing hangs on it; any other at its outer end. */
export function bridge(a: Placed, b: Placed) {
  const end = (p: Placed, other: Placed): { at: Point; out: Point } => {
    if (!p.hub) return { at: { x: p.x + (p.side * p.w) / 2, y: p.y }, out: { x: p.side, y: 0 } }
    const down = other.y >= p.y ? 1 : -1
    return { at: { x: p.x, y: p.y + (down * p.h) / 2 }, out: { x: 0, y: down } }
  }
  const [s, e] = [end(a, b), end(b, a)]
  const pull = Math.max(60, Math.hypot(e.at.x - s.at.x, e.at.y - s.at.y) * 0.42)
  return `M${s.at.x},${s.at.y}C${s.at.x + s.out.x * pull},${s.at.y + s.out.y * pull} ${e.at.x + e.out.x * pull},${e.at.y + e.out.y * pull} ${e.at.x},${e.at.y}`
}

/** The ground each island covers, with a margin. */
export function islands(placed: Placed[], margin = 22): { id: number; x: number; y: number; w: number; h: number; middle: boolean }[] {
  const all = new Map<number, { x0: number; y0: number; x1: number; y1: number; middle: boolean }>()
  for (const p of placed) {
    const b = all.get(p.island) ?? { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, middle: false }
    all.set(p.island, { x0: Math.min(b.x0, p.x - p.w / 2), y0: Math.min(b.y0, p.y - p.h / 2), x1: Math.max(b.x1, p.x + p.w / 2), y1: Math.max(b.y1, p.y + p.h / 2), middle: b.middle || p.depth === 0 })
  }
  return [...all].map(([id, b]) => ({ id, x: b.x0 - margin, y: b.y0 - margin, w: b.x1 - b.x0 + 2 * margin, h: b.y1 - b.y0 + 2 * margin, middle: b.middle }))
}
