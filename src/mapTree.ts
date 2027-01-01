// How the mind map lies around the paper in its middle: the papers it is linked to spread out to both sides, and theirs
// beyond them. What is read before it goes left and what comes after it right, as far as a roadmap says so.

import type { MapLink, MapNode } from './api'

export type Placed = {
  node: MapNode
  /** `0` is the paper in the middle. */
  depth: 0 | 1 | 2
  /** The middle of its box. */
  x: number
  y: number
  w: number
  h: number
  side: 1 | -1
  /** Where its line comes from, and whether that paper and this one are both distilled. */
  from: { x: number; y: number; solid: boolean } | null
  /** Linked papers that are not drawn: with this one in the middle they are. */
  more: number
}

const MIDDLE = { w: 372, h: 148 }
const DISTILLED = { w: 284, h: 84 }
const PAPER = { w: 250, h: 54 }
/** One the reader has never seen: a name alone. */
const NAME = { w: 230, h: 40 }
const GAP = { across: 92, papers: 10 }
/** Beyond the first ring a paper shows this many of its own. */
const MOST = 6

export function layTree(nodes: MapNode[], links: MapLink[], middle: string, known: (n: MapNode) => boolean = () => false): Placed[] {
  const byId = new Map(nodes.map(n => [n.id, n]))
  const root = byId.get(middle)
  if (!root) return []
  const near = new Map<string, { node: MapNode; after: boolean | null }[]>()
  for (const l of links) {
    const [a, b] = [byId.get(l.a), byId.get(l.b)]
    if (!a || !b) continue
    near.set(a.id, [...(near.get(a.id) ?? []), { node: b, after: l.after ?? null }])
    near.set(b.id, [...(near.get(b.id) ?? []), { node: a, after: l.after == null ? null : !l.after }])
  }
  // What the reader distilled first, then what leads on, then what they have, then the rest.
  const rank = (n: MapNode) => (n.distill ? 0 : n.seed ? 1 : known(n) ? 2 : 3)
  const first = [...(near.get(root.id) ?? [])].sort((a, b) => rank(a.node) - rank(b.node))
  const drawn = new Set([root.id, ...first.map(x => x.node.id)])
  const size = (n: MapNode) => (n.distill ? DISTILLED : known(n) || n.seed ? PAPER : NAME)
  const branches = first.map(({ node, after }) => {
    const kids = (near.get(node.id) ?? [])
      .map(x => x.node)
      .filter(n => !drawn.has(n.id))
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, MOST)
    for (const k of kids) drawn.add(k.id)
    const room = Math.max(size(node).h, kids.reduce((h, k) => h + size(k).h + GAP.papers, -GAP.papers))
    return { node, after, kids, room }
  })
  const sides: Record<1 | -1, typeof branches> = { 1: [], [-1]: [] }
  const load = { 1: 0, [-1]: 0 }
  const put = (b: (typeof branches)[number], side: 1 | -1) => {
    sides[side].push(b)
    load[side] += b.room + GAP.papers
  }
  for (const b of branches) if (b.after !== null) put(b, b.after ? 1 : -1)
  for (const b of branches) if (b.after === null) put(b, load[1] <= load[-1] ? 1 : -1)
  // The map spreads both ways: a side with far too little takes over from the other, from its end.
  for (const [full, thin] of [[1, -1], [-1, 1]] as const)
    while (sides[full].length > 1 && load[thin] < load[full] * 0.35) {
      const b = sides[full].pop()!
      load[full] -= b.room + GAP.papers
      put(b, thin)
    }

  const more = (id: string) => (near.get(id) ?? []).filter(x => !drawn.has(x.node.id)).length
  const out: Placed[] = [{ node: root, depth: 0, x: 0, y: 0, ...MIDDLE, side: 1, from: null, more: 0 }]
  for (const side of [-1, 1] as const) {
    let y = -(load[side] - GAP.papers) / 2
    for (const b of sides[side]) {
      const { w, h } = size(b.node)
      const inner = MIDDLE.w / 2 + GAP.across
      const at = y + b.room / 2
      out.push({ node: b.node, depth: 1, x: side * (inner + w / 2), y: at, w, h, side, from: { x: (side * MIDDLE.w) / 2, y: 0, solid: !!root.distill && !!b.node.distill }, more: more(b.node.id) })
      let ky = at - (b.kids.reduce((s, k) => s + size(k).h + GAP.papers, -GAP.papers)) / 2
      for (const k of b.kids) {
        const box = size(k)
        out.push({ node: k, depth: 2, x: side * (inner + w + GAP.across + box.w / 2), y: ky + box.h / 2, ...box, side, from: { x: side * (inner + w), y: at, solid: !!b.node.distill && !!k.distill }, more: more(k.id) })
        ky += box.h + GAP.papers
      }
      y += b.room + GAP.papers
    }
  }
  return out
}

/** A branch's line: it leaves and arrives level. */
export function branch(from: { x: number; y: number }, to: { x: number; y: number }) {
  const mid = (from.x + to.x) / 2
  return `M${from.x},${from.y}C${mid},${from.y} ${mid},${to.y} ${to.x},${to.y}`
}
