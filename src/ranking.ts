import type { RankingData } from './api'

/**
 * The CSRankings ranking for AI, worked out as the site does it: for each area, papers divided by their number of
 * authors are added up over an institution's faculty, and the score is the geometric mean of (sum + 1) over the
 * chosen areas, rounded to one decimal. Equal scores share a rank.
 */

export type AreaId = 'ai' | 'vision' | 'mlmining' | 'nlp' | 'inforet'

/** Places in `VENUES` of `src-tauri/src/ranking.rs`. */
export const VENUE_NAMES = ['AAAI', 'IJCAI', 'CVPR', 'ECCV', 'ICCV', 'ICML', 'ICLR', 'NeurIPS', 'KDD', 'ACL', 'EMNLP', 'NAACL', 'SIGIR', 'WWW'] as const

/** `venues` count when an area is turned on; `extra` ones only when picked, as on the site. */
export const AREAS: { id: AreaId; label: string; name: string; venues: number[]; extra: number[] }[] = [
  { id: 'ai', label: 'AI', name: 'Artificial intelligence', venues: [0, 1], extra: [] },
  { id: 'vision', label: 'Vision', name: 'Computer vision', venues: [2, 3, 4], extra: [] },
  { id: 'mlmining', label: 'ML', name: 'Machine learning', venues: [5, 6, 7], extra: [8] },
  { id: 'nlp', label: 'NLP', name: 'Natural language processing', venues: [9, 10, 11], extra: [] },
  { id: 'inforet', label: 'Web & IR', name: 'The Web & information retrieval', venues: [12, 13], extra: [] },
]
const AREA_OF = VENUE_NAMES.map((_, v) => AREAS.findIndex(a => a.venues.includes(v) || a.extra.includes(v)))

export const DEFAULT_VENUES = AREAS.flatMap(a => a.venues)
export const FIRST_YEAR = 1970
/** The site's own default: this year and the ten before it. */
export const DEFAULT_SPAN = 10

export const CONTINENTS = ['africa', 'asia', 'australasia', 'europe', 'northamerica', 'southamerica'] as const

export interface RankingFilter {
  venues: number[]
  from: number
  to: number
  /** `world`, one of `CONTINENTS`, or a two-letter country code. */
  region: string
}

export interface RankedPerson {
  person: number
  papers: number
  adjusted: number
  /** Papers in each of `AREAS`. */
  areas: number[]
}

export interface RankedPlace {
  place: number
  rank: number
  score: number
  /** Adjusted papers in each of `AREAS`. */
  areas: number[]
  faculty: RankedPerson[]
}

const round1 = (n: number) => Math.round(10 * n) / 10
export const areaOn = (area: (typeof AREAS)[number], venues: number[]) => [...area.venues, ...area.extra].some(v => venues.includes(v))

export function rank(data: RankingData, filter: RankingFilter): RankedPlace[] {
  const on = VENUE_NAMES.map((_, v) => filter.venues.includes(v))
  const areas = AREAS.map(a => areaOn(a, filter.venues))
  const areaCount = areas.filter(Boolean).length
  if (!areaCount) return []
  const inside = data.places.map(
    p => filter.region === 'world' || p.region === filter.region || p.country === filter.region
  )
  const people = new Map<number, RankedPerson>()
  const places = new Map<number, RankedPlace>()
  for (const [person, venue, year, count, adjusted] of data.rows) {
    if (!on[venue] || year < filter.from || year > filter.to) continue
    const place = data.people[person]!.place
    if (!inside[place]) continue
    let at = places.get(place)
    if (!at) places.set(place, (at = { place, rank: 0, score: 0, areas: AREAS.map(() => 0), faculty: [] }))
    let who = people.get(person)
    if (!who) {
      people.set(person, (who = { person, papers: 0, adjusted: 0, areas: AREAS.map(() => 0) }))
      at.faculty.push(who)
    }
    const area = AREA_OF[venue]!
    at.areas[area]! += adjusted
    who.areas[area]! += count
    who.papers += count
    who.adjusted += adjusted
  }

  const name = (p: RankedPlace) => data.places[p.place]!.name
  const list = [...places.values()]
  for (const p of list) {
    p.score = round1(Math.pow(p.areas.reduce((all, sum, i) => (areas[i] ? all * (sum + 1) : all), 1), 1 / areaCount))
    p.faculty.sort(
      (a, b) =>
        b.papers - a.papers ||
        round1(b.adjusted) - round1(a.adjusted) ||
        data.people[a.person]!.name.localeCompare(data.people[b.person]!.name)
    )
  }
  list.sort((a, b) => b.score - a.score || name(a).localeCompare(name(b)))
  list.forEach((p, i) => (p.rank = i > 0 && list[i - 1]!.score === p.score ? list[i - 1]!.rank : i + 1))
  return list
}

/** The same areas, years and region on csrankings.org, whose addresses can't name single conferences. */
export function siteUrl(filter: RankingFilter, thisYear: number): string {
  const picked = AREAS.filter(a => areaOn(a, filter.venues)).map(a => a.id)
  const years = filter.from === thisYear - DEFAULT_SPAN && filter.to === thisYear ? '' : `/fromyear/${filter.from}/toyear/${filter.to}`
  return `https://csrankings.org/#${years}/index?${picked.join('&') || 'none'}&${filter.region}`
}

/** "Wei Wang 0001" tells namesakes apart in DBLP; people just read "Wei Wang". */
export const shownName = (name: string) => name.replace(/ \d{4}$/, '')

const KEY = 'readdikulus.ranking.v1'
/** Years are kept only when they differ from the default, so a new year moves the default along. */
interface Saved {
  venues?: number[]
  from?: number
  to?: number
  region?: string
}

export function loadFilter(thisYear: number): RankingFilter {
  let s: Saved = {}
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (raw && typeof raw === 'object') s = raw as Saved
  } catch {
    // A damaged entry means the defaults.
  }
  const year = (y: unknown, usual: number) => (typeof y === 'number' && y >= FIRST_YEAR && y <= thisYear ? Math.round(y) : usual)
  const from = year(s.from, thisYear - DEFAULT_SPAN)
  return {
    venues: Array.isArray(s.venues) ? s.venues.filter(v => v in VENUE_NAMES) : DEFAULT_VENUES,
    from,
    to: Math.max(from, year(s.to, thisYear)),
    region: typeof s.region === 'string' ? s.region : 'world',
  }
}

export function saveFilter(f: RankingFilter, thisYear: number) {
  const s: Saved = { venues: f.venues, region: f.region }
  if (f.from !== thisYear - DEFAULT_SPAN) s.from = f.from
  if (f.to !== thisYear) s.to = f.to
  localStorage.setItem(KEY, JSON.stringify(s))
}
