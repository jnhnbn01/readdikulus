import { MapDock, MapSwitch } from './MapSwitch'
import type { MapKind } from './useTabs'
import { Glyph } from './Glyph'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  api,
  errorText,
  type AiDomainPlan,
  type AiSubfield,
  type CitationGraph,
  type CustomDomainConfig,
  type CustomDomainDef,
  type GraphEdge,
  type GraphNode,
  type Lang,
  type ZoteroCollection,
  type ZoteroGraphSeed,
  type ZoteroItem,
} from './api'
import { DockAssistantBar, DockAssistantChat, useMorphDockWidth, useWorkspaceAsk } from './Assistant'
import { DockScroll } from './DockScroll'
import { ChevronDownIcon, CloseIcon, GearIcon, RefreshMiniIcon } from './Icons'
import { t, useT } from './i18n'
import { Logo, type LogoId } from './logos'

type GroupMode = 'default' | 'collection' | 'ai' | 'custom' | 'role'
type LayoutMode = 'force' | 'timeline'
type SidebarTab = 'unindexed' | 'isolated'

type GroupMeta = {
  id: string
  label: string
  color: string
}

type SimNode = GraphNode & {
  displayLabel: string
  estLabelW: number
  groupId: string
  groupLabel: string
  groupColor: string
  x: number
  y: number
  vx: number
  vy: number
  r: number
}

type SimEdge = {
  sourceIdx: number
  targetIdx: number
  source: string
  target: string
  kind: string
}

type GraphPrefs = {
  repulsion: number
  linkDist: number
  centerForce: number
  clusterForce: number
  clusterByGroup: boolean
  groupMode: GroupMode
  showArrows: boolean
  showLabels: boolean
  hideUnindexed: boolean
  showRelated: boolean
}

const PREFS_KEY = 'readdikulus.graphPrefs.v3'
const UNIFORM_NODE_R = 7.5
const SPATIAL_CELL = 240

const DEFAULT_PREFS: GraphPrefs = {
  repulsion: 6400,
  linkDist: 245,
  centerForce: 0.01,
  clusterForce: 0.03,
  clusterByGroup: true,
  groupMode: 'default',
  showArrows: true,
  showLabels: true,
  hideUnindexed: false,
  showRelated: true,
}

const PALETTE = [
  '#3b82f6',
  '#8b5cf6',
  '#06b6d4',
  '#ec4899',
  '#10b981',
  '#f59e0b',
  '#6366f1',
  '#f97316',
  '#14b8a6',
  '#e11d48',
  '#84cc16',
  '#0ea5e9',
]

function loadPrefs(): GraphPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return DEFAULT_PREFS
    const p = JSON.parse(raw) as Partial<GraphPrefs>
    const validModes: GroupMode[] = ['default', 'collection', 'ai', 'custom', 'role']
    return {
      repulsion: typeof p.repulsion === 'number' ? Math.min(18000, Math.max(1200, p.repulsion)) : DEFAULT_PREFS.repulsion,
      linkDist: typeof p.linkDist === 'number' ? Math.min(460, Math.max(100, p.linkDist)) : DEFAULT_PREFS.linkDist,
      centerForce:
        typeof p.centerForce === 'number' ? Math.min(0.04, Math.max(0.002, p.centerForce)) : DEFAULT_PREFS.centerForce,
      clusterForce:
        typeof p.clusterForce === 'number' ? Math.min(0.08, Math.max(0, p.clusterForce)) : DEFAULT_PREFS.clusterForce,
      clusterByGroup:
        typeof p.clusterByGroup === 'boolean' ? p.clusterByGroup : DEFAULT_PREFS.clusterByGroup,
      groupMode: p.groupMode && validModes.includes(p.groupMode) ? p.groupMode : DEFAULT_PREFS.groupMode,
      showArrows: typeof p.showArrows === 'boolean' ? p.showArrows : DEFAULT_PREFS.showArrows,
      showRelated: typeof p.showRelated === 'boolean' ? p.showRelated : DEFAULT_PREFS.showRelated,
      showLabels: typeof p.showLabels === 'boolean' ? p.showLabels : DEFAULT_PREFS.showLabels,
      hideUnindexed: typeof p.hideUnindexed === 'boolean' ? p.hideUnindexed : DEFAULT_PREFS.hideUnindexed,
    }
  } catch {
    return DEFAULT_PREFS
  }
}

const ROLE_COLORS: Record<string, string> = {
  foundation: '#3b82f6',
  bridge: '#8b5cf6',
  frontier: '#10b981',
  isolated: '#6b7280',
}

function roleLabel(role: GraphNode['role']): string {
  if (role === 'foundation') return t('Foundation')
  if (role === 'bridge') return t('Bridge')
  if (role === 'frontier') return t('Frontier')
  return t('Standalone')
}

type TimelineMetrics = {
  yearX: Map<number, number>
  years: { year: number; x: number; count: number }[]
  unknownX: number
  unknownCount: number
  laneOrder: { id: string; label: string; color: string; y: number; count: number }[]
  laneY: Map<string, number>
  laneGap: number
}

/**
 * Shared chronological X-axis & swimlane Y-axis metrics for Timeline mode.
 * Gives every active publication year its own evenly spaced vertical column so dense recent years
 * (e.g. 2023-2026) never crush together while older foundational years (e.g. 2014, 2017) stay clear.
 */
function computeTimelineMetrics(nodes: SimNode[], anchors: Map<string, { x: number; y: number }>): TimelineMetrics {
  const counts = new Map<number, number>()
  let unknownCount = 0
  for (let i = 0; i < nodes.length; i++) {
    const yr = Number(nodes[i]!.year)
    if (Number.isFinite(yr) && yr > 1950) {
      counts.set(yr, (counts.get(yr) ?? 0) + 1)
    } else {
      unknownCount++
    }
  }
  const sortedYears = Array.from(counts.keys()).sort((a, b) => a - b)
  const colGap = Math.max(210, Math.min(300, 1900 / Math.max(2, sortedYears.length)))
  const startX = -((Math.max(1, sortedYears.length) - 1) * colGap) * 0.5

  const yearX = new Map<number, number>()
  const years: { year: number; x: number; count: number }[] = []
  sortedYears.forEach((yr, idx) => {
    const x = startX + idx * colGap
    yearX.set(yr, x)
    years.push({ year: yr, x, count: counts.get(yr) ?? 0 })
  })
  // Push N/A (unknown-year) column well to the right with an explicit gap from dated years
  const lastYearX = years.length > 0 ? years[years.length - 1]!.x : 0
  const unknownX = years.length > 0 ? lastYearX + colGap * 2.15 : 0

  // Swimlanes ordered by group presence
  const groupInfo = new Map<string, { label: string; color: string; count: number }>()
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!
    const prev = groupInfo.get(n.groupId)
    if (prev) prev.count++
    else groupInfo.set(n.groupId, { label: n.groupLabel, color: n.groupColor, count: 1 })
  }
  const orderedIds = Array.from(anchors.keys()).filter(id => groupInfo.has(id))
  for (const id of groupInfo.keys()) {
    if (!orderedIds.includes(id)) orderedIds.push(id)
  }
  const laneGap = Math.max(170, Math.min(240, 130 + Math.sqrt(Math.max(1, nodes.length / Math.max(1, orderedIds.length))) * 28))
  const laneY = new Map<string, number>()
  const laneOrder = orderedIds.map((id, idx) => {
    const y = (idx - (orderedIds.length - 1) / 2) * laneGap
    laneY.set(id, y)
    const info = groupInfo.get(id)!
    return { id, label: info.label, color: info.color, y, count: info.count }
  })

  return { yearX, years, unknownX, unknownCount, laneOrder, laneY, laneGap }
}

const SUBFIELD_ORDER: AiSubfield[] = [
  'llm',
  'vision',
  '3d',
  'generative',
  'rl_agent',
  'efficiency',
  'theory',
  'audio_sci',
  'other',
]

const SUBFIELD_META: Record<AiSubfield, { color: string; labelKey: string }> = {
  llm: { color: '#3b82f6', labelKey: 'LLM & NLP' },
  vision: { color: '#06b6d4', labelKey: 'Vision & VLM' },
  '3d': { color: '#8b5cf6', labelKey: '3D & Spatial' },
  generative: { color: '#ec4899', labelKey: 'Diffusion & Gen' },
  rl_agent: { color: '#f59e0b', labelKey: 'RL & Agents' },
  efficiency: { color: '#10b981', labelKey: 'Systems & Eff.' },
  theory: { color: '#6366f1', labelKey: 'Theory & Opt.' },
  audio_sci: { color: '#f97316', labelKey: 'Audio & AI4Sci' },
  other: { color: '#64748b', labelKey: 'General AI' },
}

function truncateLabel(s: string, max = 26): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function statusNoteLabel(note: GraphNode['indexNote']): string {
  if (note === 'no_id') return t('No DOI / arXiv ID')
  if (note === 'not_in_openalex') return t('Not in OpenAlex yet')
  if (note === 'not_checked') return t('Pending sync')
  return t('Unindexed')
}

function impactRingCount(inDegree: number): number {
  if (inDegree <= 0) return 0
  if (inDegree <= 2) return 1
  if (inDegree <= 5) return 2
  if (inDegree <= 10) return 3
  return 4
}

/** Converts hex color (#rrggbb) into rgba(r,g,b,a) for smooth 2D Gaussian radial falloff. */
function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h
  const n = parseInt(full, 16)
  if (!Number.isFinite(n)) return `rgba(100,116,139,${alpha})`
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return `rgba(${r},${g},${b},${alpha})`
}

function matchCustomDomain(node: GraphNode, cfg: CustomDomainConfig): CustomDomainDef | null {
  const manualId = cfg.overrides[node.id]
  if (manualId) {
    const hit = cfg.domains.find(d => d.id === manualId)
    if (hit) return hit
  }
  const hay = `${node.title} ${node.shortTitle}`.toLowerCase()
  const tokens = new Set(hay.replace(/[^a-z0-9가-힣]+/g, ' ').split(' ').filter(Boolean))
  let best: CustomDomainDef | null = null
  let bestScore = 0
  for (const d of cfg.domains) {
    let score = 0
    for (const rawKw of d.keywords) {
      const kw = rawKw.trim().toLowerCase()
      if (!kw) continue
      const hit = !kw.includes(' ') && kw.length <= 5 ? tokens.has(kw) : hay.includes(kw)
      if (hit) score += kw.includes(' ') || kw.length >= 7 ? 3 : 2
    }
    if (score > bestScore) {
      bestScore = score
      best = d
    }
  }
  return best
}

type ThemePalette = {
  isDark: boolean
  textCol: string
  mutedCol: string
  accentCol: string
  paperCol: string
  lineCol: string
}

function readThemePalette(): ThemePalette {
  const cs = getComputedStyle(document.documentElement)
  const isDark = document.documentElement.dataset.theme === 'dark'
  return {
    isDark,
    textCol: cs.getPropertyValue('--text').trim() || (isDark ? '#e6e6e6' : '#18181b'),
    mutedCol: cs.getPropertyValue('--muted').trim() || (isDark ? '#8e8e93' : '#71717a'),
    accentCol: cs.getPropertyValue('--accent').trim() || '#2563eb',
    paperCol: cs.getPropertyValue('--paper').trim() || (isDark ? '#1e1e1e' : '#ffffff'),
    lineCol: isDark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.14)',
  }
}

/**
 * High-speed O(N) spatial-grid + far-field centroid physics step.
 * Groups nodes cleanly by their active `groupId` (Default Subfield / Zotero Collection / AI Domain / Custom Domain / Role).
 */
function runPhysicsStep(
  nodes: SimNode[],
  edges: SimEdge[],
  anchors: Map<string, { x: number; y: number }>,
  dragIdx: number,
  p: {
    layoutMode: LayoutMode
    repulsion: number
    linkDist: number
    centerForce: number
    clusterForce: number
    clusterByGroup: boolean
  },
  related: SimEdge[] = []
) {
  const nCount = nodes.length
  if (nCount === 0) return

  const rep = p.repulsion * 1.72

  if (nCount <= 90) {
    for (let i = 0; i < nCount; i++) {
      const a = nodes[i]!
      for (let j = i + 1; j < nCount; j++) {
        const b = nodes[j]!
        let dx = b.x - a.x
        let dy = b.y - a.y
        let d2 = dx * dx + dy * dy
        if (d2 < 1) {
          dx = ((i - j) % 7) * 0.7 + 0.15
          dy = ((i + j) % 5) * 0.5 + 0.2
          d2 = dx * dx + dy * dy
        }
        if (d2 > 3_200_000) continue
        const d = Math.sqrt(d2)
        const diff = p.clusterByGroup && a.groupId !== b.groupId
        const minSep = a.r + b.r + (diff ? 96 : 68)
        const f = (rep * (diff ? 1.3 : 1.0)) / (d2 + 220) + (d < minSep ? (minSep - d) * 0.64 : 0)
        const fx = (dx / d) * f * 0.125
        const fy = (dy / d) * f * 0.125
        a.vx -= fx
        a.vy -= fy
        b.vx += fx
        b.vy += fy
      }
    }
  } else {
    const grid = new Map<number, number[]>()
    const hashKey = (cx: number, cy: number) => ((cx + 32768) << 16) ^ (cy + 32768)

    for (let i = 0; i < nCount; i++) {
      const n = nodes[i]!
      const cx = Math.floor(n.x / SPATIAL_CELL)
      const cy = Math.floor(n.y / SPATIAL_CELL)
      const k = hashKey(cx, cy)
      const bucket = grid.get(k)
      if (bucket) bucket.push(i)
      else grid.set(k, [i])
    }

    const centroids: { x: number; y: number; m: number; cx: number; cy: number }[] = []
    for (const bucket of grid.values()) {
      let sx = 0
      let sy = 0
      for (let k = 0; k < bucket.length; k++) {
        const nd = nodes[bucket[k]!]!
        sx += nd.x
        sy += nd.y
      }
      const m = bucket.length
      const avgX = sx / m
      const avgY = sy / m
      centroids.push({
        x: avgX,
        y: avgY,
        m,
        cx: Math.floor(avgX / SPATIAL_CELL),
        cy: Math.floor(avgY / SPATIAL_CELL),
      })
    }

    for (let i = 0; i < nCount; i++) {
      const a = nodes[i]!
      const cx = Math.floor(a.x / SPATIAL_CELL)
      const cy = Math.floor(a.y / SPATIAL_CELL)
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const bucket = grid.get(hashKey(cx + ox, cy + oy))
          if (!bucket) continue
          for (let bi = 0; bi < bucket.length; bi++) {
            const j = bucket[bi]!
            if (j <= i) continue
            const b = nodes[j]!
            let dx = b.x - a.x
            let dy = b.y - a.y
            let d2 = dx * dx + dy * dy
            if (d2 < 1) {
              dx = ((i - j) % 7) * 0.7 + 0.15
              dy = ((i + j) % 5) * 0.5 + 0.2
              d2 = dx * dx + dy * dy
            }
            if (d2 > 580_000) continue
            const d = Math.sqrt(d2)
            const diff = p.clusterByGroup && a.groupId !== b.groupId
            const minSep = a.r + b.r + (diff ? 96 : 68)
            const f = (rep * (diff ? 1.3 : 1.0)) / (d2 + 220) + (d < minSep ? (minSep - d) * 0.64 : 0)
            const fx = (dx / d) * f * 0.125
            const fy = (dy / d) * f * 0.125
            a.vx -= fx
            a.vy -= fy
            b.vx += fx
            b.vy += fy
          }
        }
      }

      for (let ci = 0; ci < centroids.length; ci++) {
        const c = centroids[ci]!
        if (Math.abs(c.cx - cx) <= 1 && Math.abs(c.cy - cy) <= 1) continue
        const dx = c.x - a.x
        const dy = c.y - a.y
        const d2 = dx * dx + dy * dy
        if (d2 > 3_600_000 || d2 < 100) continue
        const d = Math.sqrt(d2)
        const f = (rep * c.m * 0.65) / (d2 + 400)
        a.vx -= (dx / d) * f * 0.125
        a.vy -= (dy / d) * f * 0.125
      }
    }
  }

  // 2. Hooke's law spring edges along citation links
  const kSpring = 0.028
  const rest = p.linkDist
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei]!
    const a = nodes[e.sourceIdx]
    const b = nodes[e.targetIdx]
    if (!a || !b) continue
    const dx = b.x - a.x
    const dy = b.y - a.y
    const d = Math.sqrt(dx * dx + dy * dy) || 1
    const diff = p.clusterByGroup && a.groupId !== b.groupId
    const targetRest = diff ? rest * 1.35 : rest
    const disp = d - targetRest
    const k = diff ? kSpring * 0.52 : kSpring
    const fx = (dx / d) * disp * k
    const fy = (dy / d) * disp * k
    a.vx += fx
    a.vy += fy
    b.vx -= fx
    b.vy -= fy
  }

  // 2b. Weak springs along topic-similarity links, so standalone papers sit beside their topic.
  for (let ei = 0; ei < related.length; ei++) {
    const e = related[ei]!
    const a = nodes[e.sourceIdx]
    const b = nodes[e.targetIdx]
    if (!a || !b) continue
    const dx = b.x - a.x
    const dy = b.y - a.y
    const d = Math.sqrt(dx * dx + dy * dy) || 1
    const disp = d - rest * 0.8
    const k = kSpring * 0.45
    const fx = (dx / d) * disp * k
    const fy = (dy / d) * disp * k
    a.vx += fx
    a.vy += fy
    b.vx -= fx * 0.25
    b.vy -= fy * 0.25
  }

  // 3. Group cluster attraction + soft centering gravity (or Crisp Chronological Timeline + Swimlanes)
  const tl = p.layoutMode === 'timeline' ? computeTimelineMetrics(nodes, anchors) : null

  for (let i = 0; i < nCount; i++) {
    const n = nodes[i]!
    if (i === dragIdx) {
      n.vx = 0
      n.vy = 0
      continue
    }
    if (tl) {
      const yr = Number(n.year)
      const targetX =
        Number.isFinite(yr) && yr > 1950 ? (tl.yearX.get(yr) ?? tl.unknownX) : tl.unknownX
      // Strong X lock so each publication year aligns cleanly in its vertical timeline column
      n.vx += (targetX - n.x) * 0.16
      if (p.clusterByGroup && tl.laneOrder.length > 1) {
        const targetY = tl.laneY.get(n.groupId) ?? 0
        n.vy += (targetY - n.y) * Math.max(0.055, p.clusterForce * 1.8)
      } else {
        n.vy += (0 - n.y) * p.centerForce * 1.4
      }
    } else {
      // Papers with no citation link only feel repulsion, so they used to drift out past the
      // network's edge; pull them harder toward their own cluster (or the centre).
      const loose = n.inDegree + n.outDegree === 0 ? 2.4 : 1
      if (p.clusterByGroup && p.clusterForce > 0) {
        const anchor = anchors.get(n.groupId)
        if (anchor) {
          n.vx += (anchor.x - n.x) * p.clusterForce * loose
          n.vy += (anchor.y - n.y) * p.clusterForce * loose
        }
      }
      n.vx += (0 - n.x) * p.centerForce * loose
      n.vy += (0 - n.y) * p.centerForce * loose
    }

    n.vx *= 0.84
    n.vy *= 0.84
    const maxSpeed = 30
    const sp = Math.hypot(n.vx, n.vy)
    if (sp > maxSpeed) {
      n.vx = (n.vx / sp) * maxSpeed
      n.vy = (n.vy / sp) * maxSpeed
    }
    n.x += n.vx
    n.y += n.vy
  }
}

export function CitationGraphView({
  lang = 'ko',
  modelLogoId = 'claude',
  allZoteroItems = [],
  collections = [],
  onOpenPaper,
  onBuildRoadmap,
  onMap,
}: {
  /** Goes to the Mind Map, which has the same tab. */
  onMap: (map: MapKind) => void
  lang?: Lang
  modelLogoId?: LogoId
  allZoteroItems?: ZoteroItem[]
  collections?: ZoteroCollection[]
  onOpenPaper: (docId: string, zoteroKey?: string | null) => void | Promise<void>
  onBuildRoadmap?: (docId: string, title: string) => void
}) {
  useT()
  const initialPrefs = useMemo(() => loadPrefs(), [])
  const [graph, setGraph] = useState<CitationGraph | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [collectionKey, setCollectionKey] = useState<string>('')
  const [groupMode, setGroupMode] = useState<GroupMode>(initialPrefs.groupMode)
  const [groupFilter, setGroupFilter] = useState<string>('all')
  const [subTopicFilter, setSubTopicFilter] = useState<string>('all')
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('force')
  const [searchQ, setSearchQ] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [controlsOpen, setControlsOpen] = useState(false)
  const [legendOpen, setLegendOpen] = useState(true)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('unindexed')
  const [sidebarSearch, setSidebarSearch] = useState('')
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set())
  const [showArrows, setShowArrows] = useState(initialPrefs.showArrows)
  const [showRelated, setShowRelated] = useState(initialPrefs.showRelated)
  const [remoteNote, setRemoteNote] = useState<'' | 'rate_limited' | 'offline'>('')
  const [keySet, setKeySet] = useState(false)
  const [keyDraft, setKeyDraft] = useState('')
  const [keyBusy, setKeyBusy] = useState(false)
  const [showLabels, setShowLabels] = useState(initialPrefs.showLabels)
  const [hideUnindexed, setHideUnindexed] = useState(initialPrefs.hideUnindexed)
  const [clusterByGroup, setClusterByGroup] = useState(initialPrefs.clusterByGroup)
  const [physicsPaused, setPhysicsPaused] = useState(false)
  const [repulsion, setRepulsion] = useState(initialPrefs.repulsion)
  const [linkDist, setLinkDist] = useState(initialPrefs.linkDist)
  const [centerForce, setCenterForce] = useState(initialPrefs.centerForce)
  const [clusterForce, setClusterForce] = useState(initialPrefs.clusterForce)
  const [zoomPct, setZoomPct] = useState(100)
  const [importingId, setImportingId] = useState<string | null>(null)

  // AI Agent Domain Classification & Custom Research Domains state
  const [aiDomains, setAiDomains] = useState<AiDomainPlan>({ domains: [], assignments: {}, updatedAt: 0 })
  const [aiClassifying, setAiClassifying] = useState(false)
  const [aiClassifyErr, setAiClassifyErr] = useState<string | null>(null)
  const [customConfig, setCustomConfig] = useState<CustomDomainConfig>({ domains: [], overrides: {} })
  const [customModalOpen, setCustomModalOpen] = useState(false)
  const [draftDomains, setDraftDomains] = useState<CustomDomainDef[]>([])

  // Manual edge linking UI inside Inspector
  const [linkPanelOpen, setLinkPanelOpen] = useState(false)
  const [linkDir, setLinkDir] = useState<'cites' | 'cited_by'>('cites')
  const [linkQuery, setLinkQuery] = useState('')

  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const tooltipRef = useRef<HTMLDivElement>(null)
  const hoverCoordsRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  const dirtyRef = useRef(true)
  const themeRef = useRef<ThemePalette>(readThemePalette())
  const autoSyncedKeysRef = useRef<Set<string>>(new Set())

  const markDirty = useCallback(() => {
    dirtyRef.current = true
  }, [])

  const simRef = useRef<{
    nodes: SimNode[]
    edges: SimEdge[]
    related: SimEdge[]
    clusterAnchors: Map<string, { x: number; y: number }>
    camX: number
    camY: number
    zoom: number
    dragIdx: number
    panning: boolean
    pointerMoved: boolean
    lastClientX: number
    lastClientY: number
    alpha: number
  }>({
    nodes: [],
    edges: [],
    related: [],
    clusterAnchors: new Map(),
    camX: 0,
    camY: 0,
    zoom: 0.72,
    dragIdx: -1,
    panning: false,
    pointerMoved: false,
    lastClientX: 0,
    lastClientY: 0,
    alpha: 1,
  })

  // Load persisted AI domain plan & Custom domain config on mount
  useEffect(() => {
    void api.graphAiDomainsLoad().then(setAiDomains).catch(() => {})
    void api.graphCustomDomainsLoad().then(setCustomConfig).catch(() => {})
  }, [])

  // Reset active group filter when switching grouping mode
  useEffect(() => {
    setGroupFilter('all')
    setAiClassifyErr(null)
  }, [groupMode])

  // Cache CSS theme variables (zero getComputedStyle calls inside rAF loop!)
  useEffect(() => {
    themeRef.current = readThemePalette()
    const mo = new MutationObserver(() => {
      themeRef.current = readThemePalette()
      dirtyRef.current = true
    })
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => mo.disconnect()
  }, [])

  useEffect(() => {
    const el = stageRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      dirtyRef.current = true
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    try {
      const prefs: GraphPrefs = {
        repulsion,
        linkDist,
        centerForce,
        clusterForce,
        clusterByGroup,
        groupMode,
        showArrows,
        showLabels,
        hideUnindexed,
        showRelated,
      }
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
    } catch {
      /* ignore */
    }
  }, [repulsion, linkDist, centerForce, clusterForce, clusterByGroup, groupMode, showArrows, showLabels, hideUnindexed, showRelated])

  // Collection lookup map with deterministic vibrant colors
  const collectionMetaMap = useMemo(() => {
    const m = new Map<string, GroupMeta>()
    collections.forEach((c, idx) => {
      m.set(c.key, {
        id: c.key,
        label: c.name,
        color: PALETTE[idx % PALETTE.length]!,
      })
    })
    return m
  }, [collections])

  const aiDomainMap = useMemo(() => {
    const m = new Map<string, GroupMeta>()
    aiDomains.domains.forEach((d, idx) => {
      m.set(d.id, {
        id: d.id,
        label: d.name,
        color: d.color || PALETTE[idx % PALETTE.length]!,
      })
    })
    return m
  }, [aiDomains])

  // Resolve active group (id, label, color) for any paper under the current `groupMode`
  const resolveGroup = useCallback(
    (n: GraphNode): GroupMeta => {
      if (groupMode === 'role') {
        const label =
          n.role === 'foundation'
            ? t('Foundation')
            : n.role === 'bridge'
              ? t('Bridge')
              : n.role === 'frontier'
                ? t('Frontier')
                : t('Standalone')
        return { id: n.role, label, color: ROLE_COLORS[n.role] ?? '#6b7280' }
      }
      if (groupMode === 'collection') {
        const firstCol = n.collections.find(k => collectionMetaMap.has(k))
        if (firstCol) return collectionMetaMap.get(firstCol)!
        return { id: '__unfiled__', label: t('Unfiled'), color: '#64748b' }
      }
      if (groupMode === 'ai') {
        const assigned = aiDomains.assignments[n.id]
        if (assigned && aiDomainMap.has(assigned)) return aiDomainMap.get(assigned)!
        return { id: '__unclassified__', label: t('Unclassified'), color: '#64748b' }
      }
      if (groupMode === 'custom') {
        const hit = matchCustomDomain(n, customConfig)
        if (hit) return { id: hit.id, label: hit.name, color: hit.color }
        return { id: '__other__', label: t('Other'), color: '#64748b' }
      }
      const meta = SUBFIELD_META[n.subfield] ?? SUBFIELD_META.other
      return { id: n.subfield, label: t(meta.labelKey), color: meta.color }
    },
    [groupMode, collectionMetaMap, aiDomains, aiDomainMap, customConfig]
  )

  const paramsRef = useRef({
    layoutMode,
    groupMode,
    repulsion,
    linkDist,
    centerForce,
    clusterForce,
    clusterByGroup,
    showArrows,
    showLabels,
    physicsPaused,
    hoveredId: null as string | null,
    selectedId: null as string | null,
    searchQ: '',
  })
  paramsRef.current = {
    layoutMode,
    groupMode,
    repulsion,
    linkDist,
    centerForce,
    clusterForce,
    clusterByGroup,
    showArrows,
    showLabels,
    physicsPaused,
    hoveredId,
    selectedId,
    searchQ: searchQ.trim().toLowerCase(),
  }

  useEffect(() => {
    dirtyRef.current = true
  }, [groupMode, showArrows, showLabels, hoveredId, selectedId, searchQ, layoutMode, clusterByGroup, aiDomains, customConfig])

  const zoteroSeeds = useMemo<ZoteroGraphSeed[]>(() => {
    return allZoteroItems.map(it => ({
      key: it.key,
      title: it.title,
      shortTitle: it.shortTitle ?? '',
      year: it.year ?? '',
      doi: it.doi ?? '',
      url: it.url ?? '',
      arxivId: it.arxivId ?? null,
      collections: it.collections ?? [],
      tags: it.tags ?? [],
      attachmentKey: it.attachmentKey ?? null,
    }))
  }, [allZoteroItems])

  const loadGraph = useCallback(
    async (opts?: { fetchRemote?: boolean; retryIds?: string[] }) => {
      const remote = Boolean(opts?.fetchRemote || (opts?.retryIds && opts.retryIds.length > 0))
      if (remote) setSyncing(true)
      try {
        const g = await api.libraryCitationGraph({
          zoteroItems: zoteroSeeds,
          collectionKey: collectionKey || null,
          fetchRemote: opts?.fetchRemote ?? false,
          retryIds: opts?.retryIds,
        })
        setGraph(g)
        setErr(null)
        if (typeof g.remoteKeySet === 'boolean') setKeySet(g.remoteKeySet)
        if (g.remoteStatus === 'ok') setRemoteNote('')
        else if (g.remoteStatus === 'rate_limited' || g.remoteStatus === 'offline') setRemoteNote(g.remoteStatus)
        return g
      } catch (e) {
        setErr(errorText(e))
        return null
      } finally {
        if (remote) setSyncing(false)
      }
    },
    [zoteroSeeds, collectionKey]
  )

  useEffect(() => {
    let alive = true
    const syncScope = `${collectionKey}:${zoteroSeeds.length}`
    void (async () => {
      let g = await loadGraph({ fetchRemote: false })
      if (!alive || !g) return
      if (g.uncachedCount > 0 && !autoSyncedKeysRef.current.has(syncScope)) {
        autoSyncedKeysRef.current.add(syncScope)
        for (let round = 0; round < 6 && alive && g && g.uncachedCount > 0; round++) {
          const prevUncached = g.uncachedCount
          g = await loadGraph({ fetchRemote: true })
          if (!g || g.uncachedCount >= prevUncached) break
        }
      }
    })()
    return () => {
      alive = false
    }
  }, [loadGraph, collectionKey, zoteroSeeds.length])

  // Compute group counts & ordered legend items for current `groupMode`
  const groupLegend = useMemo(() => {
    if (!graph) return [] as (GroupMeta & { count: number })[]
    const map = new Map<string, GroupMeta & { count: number }>()
    for (const n of graph.nodes) {
      const gm = resolveGroup(n)
      const prev = map.get(gm.id)
      if (prev) prev.count++
      else map.set(gm.id, { ...gm, count: 1 })
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count)
  }, [graph, resolveGroup])

  const maxInDegree = useMemo(() => {
    if (!graph || graph.nodes.length === 0) return 1
    let m = 1
    for (const n of graph.nodes) {
      if (n.inDegree > m) m = n.inDegree
    }
    return m
  }, [graph])

  const unindexedNodes = useMemo(
    () => (graph ? graph.nodes.filter(n => n.indexStatus === 'unindexed') : []),
    [graph]
  )
  const isolatedNodes = useMemo(
    () => (graph ? graph.nodes.filter(n => n.inDegree === 0 && n.outDegree === 0) : []),
    [graph]
  )

  const sidebarList = useMemo(() => {
    const base = sidebarTab === 'unindexed' ? unindexedNodes : isolatedNodes
    const q = sidebarSearch.trim().toLowerCase()
    if (!q) return base
    return base.filter(n =>
      `${n.shortTitle} ${n.title} ${n.year ?? ''} ${n.arxivId ?? ''} ${n.doi ?? ''}`.toLowerCase().includes(q)
    )
  }, [sidebarTab, unindexedNodes, isolatedNodes, sidebarSearch])

  useEffect(() => {
    if (!graph) return
    const valid = new Set(graph.nodes.map(n => n.id))
    setCheckedIds(prev => {
      let changed = false
      const next = new Set<string>()
      for (const id of prev) {
        if (valid.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [graph])

  // Reset sub-topic filter whenever macro group or grouping mode changes
  useEffect(() => {
    setSubTopicFilter('all')
  }, [groupFilter, groupMode])

  // Macro-to-Micro Drill-Down: when user clicks a macro group in the legend, automatically subdivide
  // that domain's papers into fine-grained OpenAlex topic clusters!
  const drilldown = useMemo(() => {
    if (!graph || groupFilter === 'all') {
      return {
        active: false,
        parentMeta: null as GroupMeta | null,
        subLegend: [] as (GroupMeta & { count: number })[],
        subGroupByPaperId: new Map<string, GroupMeta>(),
      }
    }
    const macroNodes = graph.nodes.filter(n => {
      if (hideUnindexed && n.indexStatus === 'unindexed' && n.inDegree === 0 && n.outDegree === 0) {
        return false
      }
      return resolveGroup(n).id === groupFilter
    })
    const parentMeta = groupLegend.find(g => g.id === groupFilter) ?? null

    // Count OpenAlex primary topics (fallback to OpenAlex 252-level subfield) across macroNodes
    const topicCounts = new Map<string, number>()
    let realTopicPapers = 0
    for (const n of macroNodes) {
      const raw = n.topics?.[0] || n.oaSubfield || ''
      if (raw) {
        realTopicPapers++
        topicCounts.set(raw, (topicCounts.get(raw) ?? 0) + 1)
      }
    }

    if (macroNodes.length < 2 || realTopicPapers === 0) {
      return {
        active: false,
        parentMeta,
        subLegend: [] as (GroupMeta & { count: number })[],
        subGroupByPaperId: new Map<string, GroupMeta>(),
      }
    }

    // Keep top 9 fine-grained topics with vivid distinct colors; group overflow tail into "Other topics"
    const sortedTopics = Array.from(topicCounts.entries()).sort((a, b) => b[1] - a[1])
    const MAX_TOPICS = 9
    const topSet = new Set(sortedTopics.slice(0, MAX_TOPICS).map(([name]) => name))
    const colorByTopic = new Map<string, string>()
    sortedTopics.slice(0, MAX_TOPICS).forEach(([name], idx) => {
      colorByTopic.set(name, PALETTE[idx % PALETTE.length]!)
    })

    const subGroupByPaperId = new Map<string, GroupMeta>()
    const legendMap = new Map<string, GroupMeta & { count: number }>()

    for (const n of macroNodes) {
      const raw = n.topics?.[0] || n.oaSubfield || ''
      let gm: GroupMeta
      if (!raw) {
        gm = { id: '__no_topic__', label: t('No OpenAlex topic'), color: '#64748b' }
      } else if (topSet.has(raw)) {
        gm = {
          id: `oa:${raw}`,
          label: truncateLabel(raw, 30),
          color: colorByTopic.get(raw) ?? '#3b82f6',
        }
      } else {
        gm = { id: '__other_topics__', label: t('Other topics'), color: '#94a3b8' }
      }
      subGroupByPaperId.set(n.id, gm)
      const prev = legendMap.get(gm.id)
      if (prev) prev.count++
      else legendMap.set(gm.id, { ...gm, count: 1 })
    }

    const subLegend = Array.from(legendMap.values()).sort((a, b) => {
      const aTail = a.id.startsWith('__') ? 1 : 0
      const bTail = b.id.startsWith('__') ? 1 : 0
      return aTail - bTail || b.count - a.count
    })

    return { active: true, parentMeta, subLegend, subGroupByPaperId }
  }, [graph, groupFilter, groupLegend, hideUnindexed, resolveGroup])

  const filteredData = useMemo(() => {
    if (!graph) return { nodes: [] as (GraphNode & { group: GroupMeta })[], edges: [] as GraphEdge[], related: [] as GraphEdge[] }
    const nodes = graph.nodes
      .filter(n => {
        if (hideUnindexed && n.indexStatus === 'unindexed' && n.inDegree === 0 && n.outDegree === 0) {
          return false
        }
        if (groupFilter !== 'all' && resolveGroup(n).id !== groupFilter) return false
        return true
      })
      .map(n => ({
        ...n,
        group: drilldown.active ? (drilldown.subGroupByPaperId.get(n.id) ?? resolveGroup(n)) : resolveGroup(n),
      }))
      .filter(n => {
        if (drilldown.active && subTopicFilter !== 'all' && n.group.id !== subTopicFilter) return false
        return true
      })
    const idSet = new Set(nodes.map(n => n.id))
    const edges = graph.edges.filter(e => idSet.has(e.source) && idSet.has(e.target))
    const related = showRelated ? (graph.related ?? []).filter(e => idSet.has(e.source) && idSet.has(e.target)) : []
    return { nodes, edges, related }
  }, [graph, resolveGroup, groupFilter, subTopicFilter, drilldown, hideUnindexed, showRelated])

  const fitView = useCallback(() => {
    const stage = stageRef.current
    const sim = simRef.current
    if (!stage || sim.nodes.length === 0) {
      sim.camX = 0
      sim.camY = 0
      sim.zoom = 1
      setZoomPct(100)
      dirtyRef.current = true
      return
    }
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const n of sim.nodes) {
      if (n.x < minX) minX = n.x
      if (n.x > maxX) maxX = n.x
      if (n.y < minY) minY = n.y
      if (n.y > maxY) maxY = n.y
    }
    const w = Math.max(260, maxX - minX + 260)
    const h = Math.max(260, maxY - minY + 260)
    const rect = stage.getBoundingClientRect()
    const nextZoom = Math.min(1.4, Math.max(0.16, Math.min(rect.width / w, rect.height / h)))
    sim.camX = (minX + maxX) / 2
    sim.camY = (minY + maxY) / 2
    sim.zoom = nextZoom
    setZoomPct(Math.round(nextZoom * 100))
    dirtyRef.current = true
  }, [])

  const didInitialFitRef = useRef(false)
  const prevDrillKeyRef = useRef<string>('all')
  useEffect(() => {
    const drillKey = `${groupMode}:${groupFilter}:${subTopicFilter}`
    const drillChanged = prevDrillKeyRef.current !== drillKey
    prevDrillKeyRef.current = drillKey

    const prevById = drillChanged ? new Map<string, SimNode>() : new Map(simRef.current.nodes.map(n => [n.id, n]))
    const isFresh = prevById.size === 0
    const count = filteredData.nodes.length

    const presentGroups: string[] = []
    for (const n of filteredData.nodes) {
      if (!presentGroups.includes(n.group.id)) presentGroups.push(n.group.id)
    }

    const anchors = new Map<string, { x: number; y: number }>()
    const clusterRadius = Math.max(380, Math.sqrt(Math.max(1, count)) * 112)
    presentGroups.forEach((gid, idx) => {
      if (presentGroups.length === 1) {
        anchors.set(gid, { x: 0, y: 0 })
      } else {
        const angle = (idx / presentGroups.length) * Math.PI * 2 - Math.PI / 2
        anchors.set(gid, {
          x: Math.cos(angle) * clusterRadius,
          y: Math.sin(angle) * clusterRadius,
        })
      }
    })
    simRef.current.clusterAnchors = anchors

    const localSpread = Math.max(150, Math.sqrt(Math.max(1, count / Math.max(1, presentGroups.length))) * 92)
    const simNodes: SimNode[] = filteredData.nodes.map((n, i) => {
      const prev = prevById.get(n.id)
      const anchor = anchors.get(n.group.id) ?? { x: 0, y: 0 }
      const angle = (i * 2.399963) % (Math.PI * 2)
      const dist = localSpread * (0.3 + ((i * 37) % 100) / 112)
      const displayLabel = n.shortTitle || truncateLabel(n.title, 26)
      return {
        ...n,
        displayLabel,
        estLabelW: displayLabel.length * 6.5,
        groupId: n.group.id,
        groupLabel: n.group.label,
        groupColor: n.group.color,
        x: prev ? prev.x : anchor.x + Math.cos(angle) * dist,
        y: prev ? prev.y : anchor.y + Math.sin(angle) * dist,
        vx: prev ? prev.vx * 0.4 : 0,
        vy: prev ? prev.vy * 0.4 : 0,
        r: UNIFORM_NODE_R,
      }
    })
    const idxById = new Map(simNodes.map((n, i) => [n.id, i]))
    const simEdges: SimEdge[] = []
    for (const e of filteredData.edges) {
      const si = idxById.get(e.source)
      const ti = idxById.get(e.target)
      if (si !== undefined && ti !== undefined && si !== ti) {
        simEdges.push({ sourceIdx: si, targetIdx: ti, source: e.source, target: e.target, kind: e.kind })
      }
    }
    const relEdges: SimEdge[] = []
    for (const e of filteredData.related) {
      const si = idxById.get(e.source)
      const ti = idxById.get(e.target)
      if (si !== undefined && ti !== undefined && si !== ti) {
        relEdges.push({ sourceIdx: si, targetIdx: ti, source: e.source, target: e.target, kind: 'related' })
      }
    }
    simRef.current.related = relEdges

    if (isFresh && simNodes.length > 0) {
      const warmupSteps = simNodes.length > 300 ? 22 : 36
      for (let step = 0; step < warmupSteps; step++) {
        runPhysicsStep(simNodes, simEdges, anchors, -1, paramsRef.current, relEdges)
      }
    }

    simRef.current.nodes = simNodes
    simRef.current.edges = simEdges
    simRef.current.alpha = isFresh ? 0.55 : 0.9
    dirtyRef.current = true

    if ((!didInitialFitRef.current || drillChanged) && simNodes.length > 0) {
      didInitialFitRef.current = true
      requestAnimationFrame(() => fitView())
    }
  }, [filteredData, fitView, groupMode, groupFilter, subTopicFilter])

  const prevLayoutRef = useRef<LayoutMode>(layoutMode)
  useEffect(() => {
    const sim = simRef.current
    if (prevLayoutRef.current !== layoutMode && sim.nodes.length > 0) {
      prevLayoutRef.current = layoutMode
      for (let step = 0; step < 26; step++) {
        runPhysicsStep(sim.nodes, sim.edges, sim.clusterAnchors, -1, paramsRef.current, sim.related)
      }
      requestAnimationFrame(() => fitView())
    }
    sim.alpha = Math.max(sim.alpha, 0.85)
    dirtyRef.current = true
  }, [layoutMode, repulsion, linkDist, centerForce, clusterForce, clusterByGroup, groupMode, fitView])

  const focusNodeOnCanvas = useCallback((id: string) => {
    setSelectedId(id)
    const sn = simRef.current.nodes.find(x => x.id === id)
    if (sn) {
      simRef.current.camX = sn.x
      simRef.current.camY = sn.y
      simRef.current.zoom = Math.max(simRef.current.zoom, 1.0)
      setZoomPct(Math.round(simRef.current.zoom * 100))
    }
    dirtyRef.current = true
  }, [])

  const applyZoom = useCallback((factor: number) => {
    const sim = simRef.current
    sim.zoom = Math.min(2.6, Math.max(0.15, sim.zoom * factor))
    setZoomPct(Math.round(sim.zoom * 100))
    dirtyRef.current = true
  }, [])

  const screenToWorld = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current
    if (!canvas) return { x: 0, y: 0 }
    const rect = canvas.getBoundingClientRect()
    const sim = simRef.current
    return {
      x: (clientX - rect.left - rect.width / 2) / sim.zoom + sim.camX,
      y: (clientY - rect.top - rect.height / 2) / sim.zoom + sim.camY,
    }
  }, [])

  const hitTestNode = useCallback((wx: number, wy: number): number => {
    const nodes = simRef.current.nodes
    const zoom = simRef.current.zoom
    const effectiveR = Math.min(26, Math.max(UNIFORM_NODE_R, 4.6 / zoom))
    const hitR = effectiveR + 6 / zoom
    const hitR2 = hitR * hitR
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i]!
      const dx = wx - n.x
      const dy = wy - n.y
      if (dx * dx + dy * dy <= hitR2) return i
    }
    return -1
  }, [])

  const positionTooltipDom = useCallback((localX: number, localY: number) => {
    const el = tooltipRef.current
    const stage = stageRef.current
    if (!el || !stage) return
    const w = stage.clientWidth || 600
    const h = stage.clientHeight || 420
    const x = Math.min(w - 266, Math.max(14, localX + 18))
    const y = Math.min(h - 144, Math.max(58, localY - 24))
    el.style.transform = `translate3d(${x}px, ${y}px, 0)`
  }, [])

  useEffect(() => {
    if (hoveredId) {
      positionTooltipDom(hoverCoordsRef.current.x, hoverCoordsRef.current.y)
    }
  }, [hoveredId, positionTooltipDom])

  // On-Demand Dirty-Flag rAF Loop + 2D Covariance Gaussian Clusters + High-Clarity Zoom-Out Dots
  useEffect(() => {
    if (!graph) return
    let raf = 0
    let alive = true

    const draw = (now: number) => {
      const canvas = canvasRef.current
      const stage = stageRef.current
      if (!canvas || !stage) return
      const width = stage.clientWidth
      const height = stage.clientHeight
      if (width <= 0 || height <= 0) return

      const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      const pw = Math.max(1, Math.floor(width * dpr))
      const ph = Math.max(1, Math.floor(height * dpr))
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw
        canvas.height = ph
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return

      const { isDark, textCol, mutedCol, accentCol, paperCol, lineCol } = themeRef.current

      ctx.save()
      ctx.scale(dpr, dpr)
      ctx.clearRect(0, 0, width, height)

      const sim = simRef.current
      const p = paramsRef.current
      const nodes = sim.nodes
      const edges = sim.edges
      const zoom = sim.zoom
      const invSqrtZoom = 1 / Math.sqrt(zoom)
      const invZoom = 1 / zoom

      // Screen-compensated crisp node radius: stays clearly legible even when zoomed way out!
      const baseDrawR = Math.min(26, Math.max(UNIFORM_NODE_R, 4.6 * invZoom))

      const halfW = width / (2 * zoom) + 160
      const halfH = height / (2 * zoom) + 160
      const viewMinX = sim.camX - halfW
      const viewMaxX = sim.camX + halfW
      const viewMinY = sim.camY - halfH
      const viewMaxY = sim.camY + halfH

      ctx.translate(width / 2, height / 2)
      ctx.scale(zoom, zoom)
      ctx.translate(-sim.camX, -sim.camY)

      const focusId = p.hoveredId ?? p.selectedId
      let neighbors: Set<string> | null = null
      let citedByFocus: Set<string> | null = null
      let citingFocus: Set<string> | null = null
      if (focusId) {
        neighbors = new Set([focusId])
        citedByFocus = new Set()
        citingFocus = new Set()
        for (let ei = 0; ei < edges.length; ei++) {
          const e = edges[ei]!
          if (e.source === focusId) {
            neighbors.add(e.target)
            citedByFocus.add(e.target)
          }
          if (e.target === focusId) {
            neighbors.add(e.source)
            citingFocus.add(e.source)
          }
        }
      }

      const searchActive = p.searchQ.length > 0
      const matchSet = searchActive
        ? new Set(
            nodes
              .filter(n =>
                `${n.shortTitle} ${n.title} ${n.year ?? ''} ${n.arxivId ?? ''} ${n.doi ?? ''}`
                  .toLowerCase()
                  .includes(p.searchQ)
              )
              .map(n => n.id)
          )
        : null

      // 0. Full-Coverage Oriented 2D Gaussian Envelope + Per-Node KDE Density Clouds
      if (p.clusterByGroup && p.layoutMode === 'force' && nodes.length > 0) {
        const groups = new Map<string, { label: string; color: string; pts: SimNode[] }>()
        for (let i = 0; i < nodes.length; i++) {
          const n = nodes[i]!
          const g = groups.get(n.groupId)
          if (g) g.pts.push(n)
          else groups.set(n.groupId, { label: n.groupLabel, color: n.groupColor, pts: [n] })
        }

        const headerFont = Math.max(11, Math.min(20, 13.5 / Math.pow(zoom, 0.38)))
        const labelQueue: { text: string; color: string; x: number; y: number }[] = []

        for (const g of groups.values()) {
          const m = g.pts.length
          if (m < 2) continue

          // Mean used only to compute principal covariance orientation
          let mx = 0
          let my = 0
          for (let k = 0; k < m; k++) {
            mx += g.pts[k]!.x
            my += g.pts[k]!.y
          }
          mx /= m
          my /= m

          let sxx = 0
          let syy = 0
          let sxy = 0
          for (let k = 0; k < m; k++) {
            const dx = g.pts[k]!.x - mx
            const dy = g.pts[k]!.y - my
            sxx += dx * dx
            syy += dy * dy
            sxy += dx * dy
          }
          const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy)
          const cosT = Math.cos(theta)
          const sinT = Math.sin(theta)

          // Project all cluster points onto principal axes (u, v) to cover the actual cluster extent (not just mean!)
          const us: number[] = new Array(m)
          const vs: number[] = new Array(m)
          for (let k = 0; k < m; k++) {
            const pt = g.pts[k]!
            us[k] = pt.x * cosT + pt.y * sinT
            vs[k] = -pt.x * sinT + pt.y * cosT
          }
          us.sort((a, b) => a - b)
          vs.sort((a, b) => a - b)

          // Trim only extreme >95% stray outliers when cluster is large; otherwise cover 100% of nodes
          const trim = m >= 16 ? Math.max(1, Math.floor(m * 0.04)) : 0
          const minU = us[trim]!
          const maxU = us[m - 1 - trim]!
          const minV = vs[trim]!
          const maxV = vs[m - 1 - trim]!

          // Geometric bounding center (rotated back to world coords) so envelope wraps the whole cluster evenly
          const midU = (minU + maxU) * 0.5
          const midV = (minV + maxV) * 0.5
          const envX = midU * cosT - midV * sinT
          const envY = midU * sinT + midV * cosT
          const halfU = (maxU - minU) * 0.5
          const halfV = (maxV - minV) * 0.5

          const rx = Math.min(1250, Math.max(115, halfU * 1.36 + 96))
          const ry = Math.min(1150, Math.max(95, halfV * 1.36 + 86))
          const boundR = Math.max(rx, ry)

          // Layer A: Broad oriented 2D Gaussian bounding envelope covering cluster members
          if (envX + boundR >= viewMinX && envX - boundR <= viewMaxX && envY + boundR >= viewMinY && envY - boundR <= viewMaxY) {
            const envPeak = focusId ? 0.03 : isDark ? 0.13 : 0.1
            ctx.save()
            ctx.translate(envX, envY)
            ctx.rotate(theta)
            ctx.scale(rx, ry)
            const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
            grad.addColorStop(0.0, hexToRgba(g.color, envPeak))
            grad.addColorStop(0.38, hexToRgba(g.color, envPeak * 0.84))
            grad.addColorStop(0.68, hexToRgba(g.color, envPeak * 0.45))
            grad.addColorStop(0.88, hexToRgba(g.color, envPeak * 0.14))
            grad.addColorStop(1.0, hexToRgba(g.color, 0))
            ctx.fillStyle = grad
            ctx.beginPath()
            ctx.arc(0, 0, 1, 0, Math.PI * 2)
            ctx.fill()
            ctx.restore()
          }

          const topExtent = Math.hypot(rx * sinT, ry * cosT)
          labelQueue.push({
            text: `${g.label} (${m})`,
            color: g.color,
            x: envX,
            y: envY - topExtent * 0.74,
          })
        }

        // Draw cluster labels cleanly on top of the Gaussian clouds
        ctx.font = `650 ${headerFont}px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'bottom'
        ctx.globalAlpha = focusId ? 0.22 : isDark ? 0.8 : 0.84
        for (let i = 0; i < labelQueue.length; i++) {
          const lb = labelQueue[i]!
          ctx.fillStyle = lb.color
          ctx.fillText(lb.text, lb.x, lb.y)
        }
      }

      // 0b. Chronological Timeline Axis Grid & Horizontal Group Swimlanes (when in Timeline mode)
      const timelineMetrics =
        p.layoutMode === 'timeline' && nodes.length > 0
          ? computeTimelineMetrics(nodes, sim.clusterAnchors)
          : null

      if (timelineMetrics) {
        const topWorldY = sim.camY - height / (2 * zoom)
        const botWorldY = sim.camY + height / (2 * zoom)
        const leftWorldX = sim.camX - width / (2 * zoom)
        const rightWorldX = sim.camX + width / (2 * zoom)

        // Horizontal swimlane bands per domain/group
        if (p.clusterByGroup && timelineMetrics.laneOrder.length > 1) {
          const halfLane = timelineMetrics.laneGap * 0.48
          for (let li = 0; li < timelineMetrics.laneOrder.length; li++) {
            const lane = timelineMetrics.laneOrder[li]!
            if (lane.y + halfLane < viewMinY || lane.y - halfLane > viewMaxY) continue
            ctx.fillStyle = hexToRgba(lane.color, isDark ? 0.055 : 0.038)
            ctx.fillRect(leftWorldX, lane.y - halfLane, rightWorldX - leftWorldX, halfLane * 2)
            ctx.beginPath()
            ctx.moveTo(leftWorldX, lane.y + halfLane)
            ctx.lineTo(rightWorldX, lane.y + halfLane)
            ctx.strokeStyle = hexToRgba(lane.color, isDark ? 0.16 : 0.14)
            ctx.lineWidth = 1 * invZoom
            ctx.stroke()
          }
        }

        // Vertical year column guidelines
        ctx.save()
        ctx.setLineDash([4 * invZoom, 5 * invZoom])
        ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.11)'
        ctx.lineWidth = 1 * invZoom
        for (const yc of timelineMetrics.years) {
          if (yc.x < viewMinX || yc.x > viewMaxX) continue
          ctx.beginPath()
          ctx.moveTo(yc.x, topWorldY)
          ctx.lineTo(yc.x, botWorldY)
          ctx.stroke()
        }
        if (timelineMetrics.unknownCount > 0 && timelineMetrics.unknownX >= viewMinX && timelineMetrics.unknownX <= viewMaxX) {
          // Subtle separator halfway between the last dated year and the isolated N/A column
          if (timelineMetrics.years.length > 0) {
            const sepX = (timelineMetrics.years[timelineMetrics.years.length - 1]!.x + timelineMetrics.unknownX) * 0.5
            ctx.save()
            ctx.setLineDash([])
            ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.15)'
            ctx.lineWidth = 1.5 * invZoom
            ctx.beginPath()
            ctx.moveTo(sepX, topWorldY)
            ctx.lineTo(sepX, botWorldY)
            ctx.stroke()
            ctx.restore()
          }
          ctx.beginPath()
          ctx.moveTo(timelineMetrics.unknownX, topWorldY)
          ctx.lineTo(timelineMetrics.unknownX, botWorldY)
          ctx.stroke()
        }
        ctx.restore()
      }

      // 1. Batched Edges (curved Bezier arcs in Timeline mode so same-year / same-lane edges stay distinct!)
      const isTl = p.layoutMode === 'timeline'
      const edgeCtrl = (a: SimNode, b: SimNode) => {
        const mx = (a.x + b.x) * 0.5
        const my = (a.y + b.y) * 0.5
        const dx = b.x - a.x
        const dy = b.y - a.y
        const dist = Math.hypot(dx, dy) || 1
        // Arch gently upward/outward so vertical or horizontal collinear links never hide each other
        const bend = Math.min(72, Math.max(22, dist * 0.18))
        return { cx: mx - (dy / dist) * bend, cy: my + (dx / dist) * bend * (dx >= 0 ? -1 : 1) }
      }

      const flowPhase = (now * 0.00055) % 1
      const rel = sim.related
      if (rel.length > 0) {
        ctx.save()
        ctx.beginPath()
        ctx.setLineDash([3 * invSqrtZoom, 4 * invSqrtZoom])
        ctx.strokeStyle = lineCol
        ctx.globalAlpha = focusId ? 0.05 : 0.32
        ctx.lineWidth = Math.max(0.7, 0.85 * invSqrtZoom)
        for (let ri = 0; ri < rel.length; ri++) {
          const e = rel[ri]!
          const a = nodes[e.sourceIdx]
          const b = nodes[e.targetIdx]
          if (!a || !b) continue
          ctx.moveTo(a.x, a.y)
          ctx.lineTo(b.x, b.y)
        }
        ctx.stroke()
        ctx.restore()
      }

      ctx.beginPath()
      ctx.strokeStyle = lineCol
      ctx.globalAlpha = focusId ? 0.06 : zoom < 0.45 ? 0.3 : 0.48
      ctx.lineWidth = Math.max(0.8, 1.0 * invSqrtZoom)
      const specialEdges: SimEdge[] = []

      for (let ei = 0; ei < edges.length; ei++) {
        const e = edges[ei]!
        const a = nodes[e.sourceIdx]
        const b = nodes[e.targetIdx]
        if (!a || !b) continue
        if (
          (a.x < viewMinX && b.x < viewMinX) ||
          (a.x > viewMaxX && b.x > viewMaxX) ||
          (a.y < viewMinY && b.y < viewMinY) ||
          (a.y > viewMaxY && b.y > viewMaxY)
        ) {
          continue
        }
        const isIncident = focusId ? e.source === focusId || e.target === focusId : false
        if (isIncident || e.kind === 'manual') {
          specialEdges.push(e)
        } else {
          ctx.moveTo(a.x, a.y)
          if (isTl) {
            const { cx, cy } = edgeCtrl(a, b)
            ctx.quadraticCurveTo(cx, cy, b.x, b.y)
          } else {
            ctx.lineTo(b.x, b.y)
          }
        }
      }
      ctx.stroke()

      for (let si = 0; si < specialEdges.length; si++) {
        const e = specialEdges[si]!
        const a = nodes[e.sourceIdx]!
        const b = nodes[e.targetIdx]!
        const isIncomingImpact = focusId ? e.target === focusId : false
        const isOutgoingRef = focusId ? e.source === focusId : false
        const isDim = (focusId && !isIncomingImpact && !isOutgoingRef) || (matchSet && !matchSet.has(e.source) && !matchSet.has(e.target))
        const ctrl = isTl ? edgeCtrl(a, b) : null

        ctx.beginPath()
        if (e.kind === 'manual' || isOutgoingRef) {
          ctx.setLineDash([4.5 * invSqrtZoom, 3.5 * invSqrtZoom])
        }
        ctx.moveTo(a.x, a.y)
        if (ctrl) ctx.quadraticCurveTo(ctrl.cx, ctrl.cy, b.x, b.y)
        else ctx.lineTo(b.x, b.y)
        if (isIncomingImpact) {
          ctx.strokeStyle = '#0ea5e9'
          ctx.globalAlpha = 0.94
          ctx.lineWidth = 2.2 * invSqrtZoom
        } else if (isOutgoingRef) {
          ctx.strokeStyle = '#8b5cf6'
          ctx.globalAlpha = 0.82
          ctx.lineWidth = 1.65 * invSqrtZoom
        } else {
          ctx.strokeStyle = accentCol
          ctx.globalAlpha = isDim ? 0.08 : 0.55
          ctx.lineWidth = 1.15 * invSqrtZoom
        }
        ctx.stroke()
        ctx.setLineDash([])

        if (isIncomingImpact && p.hoveredId === focusId) {
          let px: number
          let py: number
          if (ctrl) {
            const t1 = 1 - flowPhase
            px = t1 * t1 * b.x + 2 * t1 * flowPhase * ctrl.cx + flowPhase * flowPhase * a.x
            py = t1 * t1 * b.y + 2 * t1 * flowPhase * ctrl.cy + flowPhase * flowPhase * a.y
          } else {
            px = b.x + (a.x - b.x) * flowPhase
            py = b.y + (a.y - b.y) * flowPhase
          }
          ctx.beginPath()
          ctx.arc(px, py, Math.max(3.2 * invSqrtZoom, 3.0 * invZoom), 0, Math.PI * 2)
          ctx.fillStyle = '#38bdf8'
          ctx.globalAlpha = 0.96
          ctx.fill()
        }

        if (p.showArrows && !isDim) {
          const fromX = ctrl ? ctrl.cx : a.x
          const fromY = ctrl ? ctrl.cy : a.y
          const dx = b.x - fromX
          const dy = b.y - fromY
          const d = Math.hypot(dx, dy)
          if (d > baseDrawR + 6) {
            const ux = dx / d
            const uy = dy / d
            const tipX = b.x - ux * (baseDrawR + 3)
            const tipY = b.y - uy * (baseDrawR + 3)
            const sz = Math.max(5.2 * invSqrtZoom, 5.0 * invZoom)
            ctx.beginPath()
            ctx.moveTo(tipX, tipY)
            ctx.lineTo(tipX - ux * sz - uy * sz * 0.55, tipY - uy * sz + ux * sz * 0.55)
            ctx.lineTo(tipX - ux * sz + uy * sz * 0.55, tipY - uy * sz - ux * sz * 0.55)
            ctx.closePath()
            ctx.fillStyle = isIncomingImpact ? '#0ea5e9' : isOutgoingRef ? '#8b5cf6' : accentCol
            ctx.fill()
          }
        }
      }

      if (p.showArrows && !focusId && zoom >= 0.48) {
        ctx.beginPath()
        ctx.fillStyle = lineCol
        ctx.globalAlpha = 0.68
        const sz = 4.6 * invSqrtZoom
        for (let ei = 0; ei < edges.length; ei++) {
          const e = edges[ei]!
          if (e.kind === 'manual') continue
          const a = nodes[e.sourceIdx]
          const b = nodes[e.targetIdx]
          if (!a || !b) continue
          if (b.x < viewMinX || b.x > viewMaxX || b.y < viewMinY || b.y > viewMaxY) continue
          const dx = b.x - a.x
          const dy = b.y - a.y
          const d = Math.hypot(dx, dy)
          if (d > baseDrawR * 2 + 10) {
            const ux = dx / d
            const uy = dy / d
            const tipX = b.x - ux * (baseDrawR + 2.5)
            const tipY = b.y - uy * (baseDrawR + 2.5)
            ctx.moveTo(tipX, tipY)
            ctx.lineTo(tipX - ux * sz - uy * sz * 0.52, tipY - uy * sz + ux * sz * 0.52)
            ctx.lineTo(tipX - ux * sz + uy * sz * 0.52, tipY - uy * sz - ux * sz * 0.52)
            ctx.closePath()
          }
        }
        ctx.fill()
      }

      // What many of the library build on is larger.
      const radiusOf = (n: SimNode) => baseDrawR * (0.78 + Math.min(1, Math.sqrt(n.inDegree) * 0.24))

      // 2. Draw visible nodes (screen-compensated crisp minimum radius + high-contrast rim!)
      const pulse = p.hoveredId ? 0.5 + 0.5 * Math.sin(now * 0.004) : 0
      const normalBorderW = Math.max(1.3 * invSqrtZoom, 1.45 * invZoom)
      const hollowBorderW = Math.max(2.0 * invSqrtZoom, 2.2 * invZoom)
      const focusBorderW = Math.max(2.5 * invSqrtZoom, 2.4 * invZoom)

      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i]!
        if (n.x < viewMinX || n.x > viewMaxX || n.y < viewMinY || n.y > viewMaxY) continue

        const isHovered = n.id === p.hoveredId
        const isSel = n.id === p.selectedId
        const isFocus = n.id === focusId
        const isNeighbor = neighbors ? neighbors.has(n.id) : true
        const isSearchHit = matchSet ? matchSet.has(n.id) : false
        const dim = (neighbors && !isNeighbor) || (matchSet && !isSearchHit)
        const baseColor = n.groupColor
        const drawR = radiusOf(n) * (isHovered || isSel ? 1.18 : 1)

        ctx.globalAlpha = dim ? 0.14 : 1

        // Hover / Selected: Concentric Impact Ripple Rings proportional to citations
        if (isHovered || isSel) {
          const rings = impactRingCount(n.inDegree)
          if (rings > 0) {
            const stepR = Math.max(8.5 * invSqrtZoom, 8 * invZoom)
            for (let k = 1; k <= rings; k++) {
              const ringR = drawR + k * stepR + (isHovered ? pulse * 2.2 * invSqrtZoom : 0)
              ctx.beginPath()
              ctx.arc(n.x, n.y, ringR, 0, Math.PI * 2)
              ctx.strokeStyle = baseColor
              ctx.lineWidth = Math.max(1.0, 2.2 - k * 0.35) * invSqrtZoom
              ctx.globalAlpha = Math.max(0.16, 0.58 - k * 0.11)
              ctx.stroke()
            }
            ctx.globalAlpha = 1
          } else {
            ctx.beginPath()
            ctx.arc(n.x, n.y, drawR + 6.5 * invSqrtZoom, 0, Math.PI * 2)
            ctx.fillStyle = baseColor
            ctx.globalAlpha = 0.22
            ctx.fill()
            ctx.globalAlpha = 1
          }
        } else if (isSearchHit) {
          ctx.beginPath()
          ctx.arc(n.x, n.y, drawR + 7 * invSqrtZoom, 0, Math.PI * 2)
          ctx.fillStyle = baseColor
          ctx.globalAlpha = 0.22
          ctx.fill()
          ctx.globalAlpha = 1
        }

        if (focusId && !isFocus && isNeighbor) {
          const nbCol = citingFocus?.has(n.id) ? '#0ea5e9' : citedByFocus?.has(n.id) ? '#8b5cf6' : baseColor
          ctx.beginPath()
          ctx.arc(n.x, n.y, drawR + Math.max(4 * invSqrtZoom, 3.5 * invZoom), 0, Math.PI * 2)
          ctx.strokeStyle = nbCol
          ctx.lineWidth = Math.max(1.5 * invSqrtZoom, 1.5 * invZoom)
          ctx.globalAlpha = 0.65
          ctx.stroke()
          ctx.globalAlpha = 1
        }

        ctx.beginPath()
        ctx.arc(n.x, n.y, drawR, 0, Math.PI * 2)
        if (n.downloaded) {
          ctx.fillStyle = baseColor
          ctx.fill()
          ctx.lineWidth = isSel || isHovered ? focusBorderW : normalBorderW
          ctx.strokeStyle = isSel || isHovered ? textCol : paperCol
          ctx.stroke()
        } else {
          // Crisp high-visibility ringed dot for Zotero-only papers
          ctx.fillStyle = paperCol
          ctx.fill()
          ctx.globalAlpha = dim ? 0.06 : 0.32
          ctx.fillStyle = baseColor
          ctx.fill()
          ctx.globalAlpha = dim ? 0.14 : 1
          ctx.lineWidth = isSel || isHovered ? focusBorderW : hollowBorderW
          ctx.strokeStyle = isSel || isHovered ? textCol : baseColor
          ctx.stroke()
        }
      }

      // 3. Fast Non-Overlapping Labels
      if (p.showLabels) {
        const fontSize = Math.max(9.5, Math.min(13, 11 / Math.pow(zoom, 0.28)))
        const placedX1: number[] = []
        const placedY1: number[] = []
        const placedX2: number[] = []
        const placedY2: number[] = []

        const overlaps = (x1: number, y1: number, x2: number, y2: number) => {
          for (let k = 0; k < placedX1.length; k++) {
            if (x1 < placedX2[k]! && x2 > placedX1[k]! && y1 < placedY2[k]! && y2 > placedY1[k]!) {
              return true
            }
          }
          return false
        }

        /** A name is not written over another paper's dot. */
        const overNode = (own: SimNode, x1: number, y1: number, x2: number, y2: number) => {
          for (let k = 0; k < nodes.length; k++) {
            const o = nodes[k]!
            if (o === own) continue
            const r = radiusOf(o)
            if (o.x + r > x1 && o.x - r < x2 && o.y + r > y1 && o.y - r < y2) return true
          }
          return false
        }

        const scaleW = fontSize / 11
        const padX = 8 * invZoom
        const padY = 4 * invZoom
        ctx.textAlign = 'center'
        ctx.textBaseline = 'top'
        ctx.globalAlpha = 1

        const drawnIds = new Set<string>()
        const drawLabel = (n: SimNode, isFocus: boolean) => {
          const tw = n.estLabelW * scaleW
          const ly = n.y + radiusOf(n) + 5 * invSqrtZoom
          const x1 = n.x - tw * 0.5 - padX
          const y1 = ly - padY
          const x2 = n.x + tw * 0.5 + padX
          const y2 = ly + fontSize + padY
          if (!isFocus && (overlaps(x1, y1, x2, y2) || overNode(n, x1 + padX, ly, x2 - padX, ly + fontSize))) return
          placedX1.push(x1)
          placedY1.push(y1)
          placedX2.push(x2)
          placedY2.push(y2)
          drawnIds.add(n.id)

          ctx.font = `${isFocus ? '600' : '500'} ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif`
          ctx.fillStyle = isFocus ? textCol : mutedCol
          ctx.fillText(n.displayLabel, n.x, ly)
        }

        for (let i = 0; i < nodes.length; i++) {
          const n = nodes[i]!
          if (n.x < viewMinX || n.x > viewMaxX || n.y < viewMinY || n.y > viewMaxY) continue
          const isFocus = n.id === focusId
          const isSearchHit = matchSet ? matchSet.has(n.id) : false
          const isNeighbor = neighbors ? neighbors.has(n.id) : false
          if (isFocus || isSearchHit || (focusId && isNeighbor)) {
            drawLabel(n, isFocus)
          }
        }

        if (!focusId && !searchActive && zoom >= 0.48) {
          let count = 0
          for (let i = 0; i < nodes.length && count < 90; i++) {
            const n = nodes[i]!
            if (drawnIds.has(n.id)) continue
            if (n.x < viewMinX || n.x > viewMaxX || n.y < viewMinY || n.y > viewMaxY) continue
            drawLabel(n, false)
            count++
          }
        }
      }

      ctx.restore()

      // 4. Screen-space Sticky Timeline Diagonal Year Labels (45-deg y=x tilt, zero overlap!) & Left Swimlanes
      if (timelineMetrics) {
        ctx.save()
        ctx.scale(dpr, dpr)
        const axisY = 92
        ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace'

        // Subtle horizontal timeline baseline
        ctx.beginPath()
        ctx.moveTo(16, axisY)
        ctx.lineTo(width - 16, axisY)
        ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.13)'
        ctx.lineWidth = 1
        ctx.stroke()

        const drawDiagonalYear = (wx: number, label: string, count: number, isNa = false) => {
          const sx = (wx - sim.camX) * zoom + width / 2
          if (sx < 22 || sx > width - 22) return
          const txt = `${label} (${count})`

          // Small anchor tick dot on the baseline
          ctx.beginPath()
          ctx.arc(sx, axisY, 3, 0, Math.PI * 2)
          ctx.fillStyle = isNa ? mutedCol : accentCol
          ctx.fill()

          // Diagonal y=x tilted pill (-42 deg from horizontal) so adjacent years never collide
          ctx.save()
          ctx.translate(sx, axisY - 6)
          ctx.rotate(-Math.PI / 4.2)
          const tw = Math.max(48, txt.length * 6.4 + 12)
          const th = 19
          ctx.beginPath()
          ctx.roundRect(0, -th / 2, tw, th, 999)
          ctx.fillStyle = isDark ? 'rgba(28,28,32,0.88)' : 'rgba(255,255,255,0.92)'
          ctx.fill()
          ctx.strokeStyle = isNa
            ? (isDark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.12)')
            : (isDark ? 'rgba(255,255,255,0.2)' : 'rgba(15,23,42,0.16)')
          ctx.lineWidth = 1
          ctx.stroke()
          ctx.textAlign = 'left'
          ctx.textBaseline = 'middle'
          ctx.fillStyle = isNa ? mutedCol : textCol
          ctx.fillText(txt, 7, 0.5)
          ctx.restore()
        }

        for (const yc of timelineMetrics.years) {
          drawDiagonalYear(yc.x, String(yc.year), yc.count, false)
        }
        if (timelineMetrics.unknownCount > 0) {
          drawDiagonalYear(timelineMetrics.unknownX, 'N/A', timelineMetrics.unknownCount, true)
        }

        // Left-pinned swimlane labels (when clustering is ON)
        if (p.clusterByGroup && timelineMetrics.laneOrder.length > 1) {
          ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif'
          ctx.textAlign = 'left'
          ctx.textBaseline = 'middle'
          for (const lane of timelineMetrics.laneOrder) {
            const sy = (lane.y - sim.camY) * zoom + height / 2
            if (sy < 108 || sy > height - 62) continue
            const txt = `${lane.label} (${lane.count})`
            const lw = Math.min(180, txt.length * 6.8 + 24)
            ctx.beginPath()
            ctx.roundRect(12, sy - 11, lw, 22, 7)
            ctx.fillStyle = isDark ? 'rgba(24,24,28,0.82)' : 'rgba(255,255,255,0.86)'
            ctx.fill()
            ctx.strokeStyle = hexToRgba(lane.color, 0.45)
            ctx.lineWidth = 1
            ctx.stroke()
            ctx.beginPath()
            ctx.arc(22, sy, 4, 0, Math.PI * 2)
            ctx.fillStyle = lane.color
            ctx.fill()
            ctx.fillStyle = textCol
            ctx.fillText(truncateLabel(txt, 22), 31, sy + 0.5)
          }
        }
        ctx.restore()
      }
    }

    const tick = (now: number) => {
      if (!alive) return
      const sim = simRef.current
      const p = paramsRef.current
      const physicsActive = (!p.physicsPaused || sim.dragIdx >= 0) && (sim.dragIdx >= 0 || sim.alpha >= 0.005)

      if (physicsActive) {
        runPhysicsStep(sim.nodes, sim.edges, sim.clusterAnchors, sim.dragIdx, p, sim.related)
        if (sim.dragIdx < 0) {
          sim.alpha *= 0.99
        }
        dirtyRef.current = true
      }

      if (dirtyRef.current || p.hoveredId !== null) {
        dirtyRef.current = false
        draw(now)
      }

      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      alive = false
      cancelAnimationFrame(raf)
    }
  }, [graph])

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.setPointerCapture(e.pointerId)
    const sim = simRef.current
    const world = screenToWorld(e.clientX, e.clientY)
    const idx = hitTestNode(world.x, world.y)
    sim.pointerMoved = false
    sim.lastClientX = e.clientX
    sim.lastClientY = e.clientY
    if (idx >= 0) {
      sim.dragIdx = idx
      sim.panning = false
      sim.alpha = Math.max(sim.alpha, 0.55)
    } else {
      sim.dragIdx = -1
      sim.panning = true
    }
    markDirty()
  }

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const sim = simRef.current
    const dx = e.clientX - sim.lastClientX
    const dy = e.clientY - sim.lastClientY
    if (Math.hypot(dx, dy) > 2.5) sim.pointerMoved = true
    sim.lastClientX = e.clientX
    sim.lastClientY = e.clientY

    if (sim.dragIdx >= 0) {
      const world = screenToWorld(e.clientX, e.clientY)
      const node = sim.nodes[sim.dragIdx]
      if (node) {
        node.x = world.x
        node.y = world.y
        node.vx = 0
        node.vy = 0
        sim.alpha = Math.max(sim.alpha, 0.45)
        markDirty()
      }
      return
    }
    if (sim.panning) {
      sim.camX -= dx / sim.zoom
      sim.camY -= dy / sim.zoom
      markDirty()
      return
    }
    const world = screenToWorld(e.clientX, e.clientY)
    const idx = hitTestNode(world.x, world.y)
    const nextHover = idx >= 0 ? sim.nodes[idx]!.id : null
    if (idx >= 0 && stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect()
      const lx = e.clientX - rect.left
      const ly = e.clientY - rect.top
      hoverCoordsRef.current = { x: lx, y: ly }
      positionTooltipDom(lx, ly)
    }
    setHoveredId(prev => {
      if (prev === nextHover) return prev
      markDirty()
      return nextHover
    })
    if (canvasRef.current) {
      canvasRef.current.style.cursor = idx >= 0 ? 'pointer' : 'grab'
    }
  }

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const sim = simRef.current
    if (!sim.pointerMoved) {
      const world = screenToWorld(e.clientX, e.clientY)
      const idx = hitTestNode(world.x, world.y)
      if (idx >= 0) {
        setSelectedId(sim.nodes[idx]!.id)
        setLinkPanelOpen(false)
      } else {
        setSelectedId(null)
        setLinkPanelOpen(false)
      }
      markDirty()
    }
    sim.dragIdx = -1
    sim.panning = false
  }

  const onPointerLeave = () => {
    setHoveredId(prev => {
      if (prev === null) return null
      markDirty()
      return null
    })
  }

  const triggerOpenNode = useCallback(
    async (node: GraphNode) => {
      if (!node.downloaded && node.zoteroKey) {
        setImportingId(node.id)
        try {
          await onOpenPaper(node.id, node.zoteroKey)
          void loadGraph({ fetchRemote: false })
        } finally {
          setImportingId(null)
        }
      } else {
        await onOpenPaper(node.id, node.zoteroKey)
      }
    },
    [onOpenPaper, loadGraph]
  )

  const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const world = screenToWorld(e.clientX, e.clientY)
    const idx = hitTestNode(world.x, world.y)
    if (idx >= 0) void triggerOpenNode(simRef.current.nodes[idx]!)
  }

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault()
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const sim = simRef.current
    const beforeX = (e.clientX - rect.left - rect.width / 2) / sim.zoom + sim.camX
    const beforeY = (e.clientY - rect.top - rect.height / 2) / sim.zoom + sim.camY
    const factor = e.deltaY < 0 ? 1.1 : 0.91
    const nextZoom = Math.min(2.6, Math.max(0.15, sim.zoom * factor))
    sim.zoom = nextZoom
    sim.camX = beforeX - (e.clientX - rect.left - rect.width / 2) / nextZoom
    sim.camY = beforeY - (e.clientY - rect.top - rect.height / 2) / nextZoom
    setZoomPct(Math.round(nextZoom * 100))
    markDirty()
  }

  const hoveredNode = useMemo(() => {
    if (!hoveredId || !graph) return null
    return graph.nodes.find(n => n.id === hoveredId) ?? null
  }, [hoveredId, graph])

  const selectedNode = useMemo(() => {
    if (!selectedId || !graph) return null
    return graph.nodes.find(n => n.id === selectedId) ?? null
  }, [selectedId, graph])

  const selectedNeighbors = useMemo(() => {
    if (!selectedNode || !graph)
      return { citing: [] as { node: GraphNode; kind: string }[], cited: [] as { node: GraphNode; kind: string }[] }
    const byId = new Map(graph.nodes.map(n => [n.id, n]))
    const citing: { node: GraphNode; kind: string }[] = []
    const cited: { node: GraphNode; kind: string }[] = []
    for (const e of graph.edges) {
      if (e.target === selectedNode.id) {
        const src = byId.get(e.source)
        if (src) citing.push({ node: src, kind: e.kind })
      } else if (e.source === selectedNode.id) {
        const dst = byId.get(e.target)
        if (dst) cited.push({ node: dst, kind: e.kind })
      }
    }
    return { citing, cited }
  }, [selectedNode, graph])

  const linkCandidates = useMemo(() => {
    if (!selectedNode || !graph || !linkPanelOpen) return []
    const existing = new Set<string>([selectedNode.id])
    for (const e of graph.edges) {
      if (linkDir === 'cites' && e.source === selectedNode.id) existing.add(e.target)
      if (linkDir === 'cited_by' && e.target === selectedNode.id) existing.add(e.source)
    }
    const q = linkQuery.trim().toLowerCase()
    return graph.nodes
      .filter(n => !existing.has(n.id))
      .filter(n =>
        !q ? true : `${n.shortTitle} ${n.title} ${n.year ?? ''} ${n.arxivId ?? ''}`.toLowerCase().includes(q)
      )
      .slice(0, 12)
  }, [selectedNode, graph, linkPanelOpen, linkDir, linkQuery])

  const handleAddManualLink = async (otherId: string) => {
    if (!selectedNode) return
    const source = linkDir === 'cites' ? selectedNode.id : otherId
    const target = linkDir === 'cites' ? otherId : selectedNode.id
    await api.graphAddManualEdge(source, target)
    setLinkQuery('')
    await loadGraph({ fetchRemote: false })
  }

  const handleRemoveManualLink = async (source: string, target: string) => {
    await api.graphRemoveManualEdge(source, target)
    await loadGraph({ fetchRemote: false })
  }

  const handleChangeSubfield = async (paperId: string, next: AiSubfield) => {
    await api.graphSetSubfield(paperId, next)
    await loadGraph({ fetchRemote: false })
  }

  const handleChangeCustomOverride = async (paperId: string, nextDomainId: string) => {
    const nextOverrides = { ...customConfig.overrides }
    if (!nextDomainId) delete nextOverrides[paperId]
    else nextOverrides[paperId] = nextDomainId
    const saved = await api.graphCustomDomainsSave({ ...customConfig, overrides: nextOverrides })
    setCustomConfig(saved)
  }

  const handleRunAiClassify = async () => {
    if (!graph || graph.nodes.length === 0 || aiClassifying) return
    setAiClassifying(true)
    setAiClassifyErr(null)
    try {
      const inputs = graph.nodes.map(n => ({
        id: n.id,
        title: n.title,
        year: n.year,
        tags: [],
      }))
      const plan = await api.graphAiClassify(inputs, lang)
      setAiDomains(plan)
      setGroupMode('ai')
    } catch (e) {
      setAiClassifyErr(errorText(e))
    } finally {
      setAiClassifying(false)
    }
  }

  const openCustomEditor = () => {
    setDraftDomains(customConfig.domains.map(d => ({ ...d, keywords: [...d.keywords] })))
    setCustomModalOpen(true)
  }

  const handleSaveCustomDomains = async () => {
    const clean = draftDomains
      .filter(d => d.name.trim().length > 0)
      .map((d, i) => ({
        id: d.id || `c_${Date.now()}_${i}`,
        name: d.name.trim(),
        color: d.color || PALETTE[i % PALETTE.length]!,
        keywords: d.keywords.map(k => k.trim()).filter(Boolean),
      }))
    const saved = await api.graphCustomDomainsSave({ ...customConfig, domains: clean })
    setCustomConfig(saved)
    setCustomModalOpen(false)
    setGroupMode('custom')
  }

  const handleRetrySelected = async (ids?: string[]) => {
    const targets = ids ?? Array.from(checkedIds)
    if (targets.length === 0) return
    await loadGraph({ fetchRemote: true, retryIds: targets })
    if (!ids) setCheckedIds(new Set())
  }

  const toggleChecked = (id: string) => {
    setCheckedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allSidebarChecked =
    sidebarList.length > 0 && sidebarList.every(n => checkedIds.has(n.id))

  const graphAsk = useWorkspaceAsk(
    'workspace:citation-graph',
    lang,
    () => {
      if (!graph || filteredData.nodes.length === 0) return null
      const topHubs = [...filteredData.nodes]
        .sort((a, b) => b.inDegree - a.inDegree || (b.outDegree - a.outDegree))
        .slice(0, 18)
        .map(n => `- ${n.shortTitle || n.title} (${n.year ?? 'N/A'}, role=${n.role}, citedBy=${n.inDegree}, refs=${n.outDegree})`)
      const domainsSummary = groupLegend.slice(0, 12).map(g => `${g.label} (${g.count})`).join(', ')
      const focusLine = selectedNode
        ? `\nCurrently selected paper: ${selectedNode.title} (${selectedNode.year ?? 'N/A'}, citedBy=${selectedNode.inDegree}, refs=${selectedNode.outDegree})`
        : ''
      return `Citation Lineage Graph (${filteredData.nodes.length}/${graph.nodes.length} papers, ${filteredData.edges.length} citation links, mode=${groupMode}, layout=${layoutMode}):\nDomains: ${domainsSummary}${focusLine}\nKey papers:\n${topHubs.join('\n')}`
    },
    {
      label: t('Analyze graph'),
      prompt: t('Analyze this citation lineage graph: identify the foundational papers, key bridges, research evolution across clusters, and suggest what to read next.'),
    }
  )

  const graphDockMorph = useMorphDockWidth(graphAsk.open)
  useEffect(() => {
    const focusAi = () => graphAsk.setOpen(true)
    window.addEventListener('readdikulus-focus-ai', focusAi)
    return () => window.removeEventListener('readdikulus-focus-ai', focusAi)
  }, [graphAsk.setOpen])

  if (err) return <div className="workspace-view"><div className="prompt-status err">{err}</div><MapDock map="graph" onMap={onMap} /></div>
  if (!graph) return <div className="workspace-view"><div className="split-empty-state muted">{t('Loading…')}</div><MapDock map="graph" onMap={onMap} /></div>

  const hoverImpactPct = hoveredNode ? Math.round((hoveredNode.inDegree / maxInDegree) * 100) : 0
  const hoveredGroup = hoveredNode
    ? drilldown.active
      ? (drilldown.subGroupByPaperId.get(hoveredNode.id) ?? resolveGroup(hoveredNode))
      : resolveGroup(hoveredNode)
    : null
  const selectedGroup = selectedNode
    ? drilldown.active
      ? (drilldown.subGroupByPaperId.get(selectedNode.id) ?? resolveGroup(selectedNode))
      : resolveGroup(selectedNode)
    : null

  return (
    <section className="workspace-view graph-view">
      <div className="graph-body-shell">
        <div className="graph-stage obsidian-graph-stage" ref={stageRef}>
          {remoteNote && (
            <div className="graph-remote-banner" role="status">
              <div className="graph-remote-text">
                <strong>{remoteNote === 'rate_limited' ? t('OpenAlex limit reached') : t("Couldn't reach OpenAlex")}</strong>
                <span>
                  {remoteNote === 'rate_limited'
                    ? keySet
                      ? t("Your OpenAlex key's budget is used up for today. Links from local references still work; try syncing again tomorrow")
                      : t('Without a key, OpenAlex shares one small daily budget per network, so some papers were not looked up. A free OpenAlex API key gives you your own budget')
                    : t('Citations from OpenAlex will be added when the connection is back. Links from local references still work')}
                </span>
              </div>
              {remoteNote === 'rate_limited' && (
                <form
                  className="graph-remote-key"
                  onSubmit={e => {
                    e.preventDefault()
                    if (!keyDraft.trim() || keyBusy) return
                    setKeyBusy(true)
                    void api
                      .graphSetOpenAlexKey(keyDraft.trim())
                      .then(ok => {
                        setKeySet(ok)
                        setKeyDraft('')
                        setRemoteNote('')
                        return loadGraph({ fetchRemote: true })
                      })
                      .catch(e2 => setErr(errorText(e2)))
                      .finally(() => setKeyBusy(false))
                  }}
                >
                  <input
                    type="password"
                    value={keyDraft}
                    onChange={e => setKeyDraft(e.target.value)}
                    placeholder={keySet ? t('Replace OpenAlex API key') : t('OpenAlex API key')}
                    aria-label={t('OpenAlex API key')}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button type="submit" className="primary ico" disabled={!keyDraft.trim() || keyBusy} title={t('Save & sync')} aria-label={t('Save & sync')}><Glyph name="check" /></button>
                </form>
              )}
              <button type="button" className="graph-remote-close" onClick={() => setRemoteNote('')} aria-label={t('Close')}>
                <CloseIcon size={11} />
              </button>
            </div>
          )}
          <canvas
            ref={canvasRef}
            className="obsidian-graph-canvas"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onPointerLeave={onPointerLeave}
            onDoubleClick={onDoubleClick}
            onWheel={onWheel}
          />

          {/* Top-Left Floating HUD Stack: Controls Popup + Vertical Domain Legend directly beneath */}
          <div className="graph-tl-stack">
            <div className="graph-quick-hud">
              {groupFilter !== 'all' && drilldown.parentMeta ? (
                <div className="graph-drill-crumb">
                  <button
                    type="button"
                    className="ui-btn graph-hud-btn"
                    onClick={() => {
                      setGroupFilter('all')
                      setSubTopicFilter('all')
                    }}
                  >
                    ← {t('All')}
                  </button>
                  <span className="graph-drill-label">
                    <i className="graph-dot" style={{ background: drilldown.parentMeta.color }} />
                    <b>{drilldown.parentMeta.label}</b>
                    {drilldown.active && <small>· {t('OpenAlex sub-topics')}</small>}
                  </span>
                </div>
              ) : (
                <select
                  className="graph-mode-select"
                  value={groupMode}
                  onChange={e => setGroupMode(e.target.value as GroupMode)}
                  aria-label={t('Color nodes by')}
                >
                  <option value="default">{t('AI Subfield (Default)')}</option>
                  <option value="ai">{t('AI Agent Domains')}</option>
                  <option value="collection">{t('Zotero Collections')}</option>
                  <option value="custom">{t('Custom Domains')}</option>
                  <option value="role">{t('Lineage Role')}</option>
                </select>
              )}

              {groupMode === 'ai' && (
                <button
                  type="button"
                  className="ui-btn primary graph-hud-btn"
                  disabled={aiClassifying}
                  onClick={() => void handleRunAiClassify()}
                  title={t('Classify library papers with connected AI agent')}
                >
                  {aiClassifying
                    ? t('Classifying…')
                    : aiDomains.domains.length > 0
                      ? t('Re-classify')
                      : <><Glyph name="spark" size={13} /> {t('Classify with AI')}</>}
                </button>
              )}

              {groupMode === 'custom' && (
                <button
                  type="button"
                  className="ui-btn graph-hud-btn ico"
                  onClick={openCustomEditor}
                  title={t('Edit custom domains and keywords')} aria-label={t('Edit domains')}><Glyph name="pencil" /></button>
              )}

              {collections.length > 0 && (
                <select
                  className="graph-mode-select graph-col-hud-select"
                  value={collectionKey}
                  onChange={e => setCollectionKey(e.target.value)}
                  aria-label={t('Filter by collection')}
                >
                  <option value="">{t('All library')}</option>
                  {collections.map(c => (
                    <option key={c.key} value={c.key}>
                      {c.name} ({c.numItems})
                    </option>
                  ))}
                </select>
              )}

              <label className="graph-cluster-toggle" title={t('Pull papers of the same group into Gaussian clusters')}>
                <input
                  type="checkbox"
                  checked={clusterByGroup}
                  onChange={e => setClusterByGroup(e.target.checked)}
                />
                <span>{t('Cluster')}</span>
              </label>

              <label className="graph-repulsion-inline" title={t('Adjust node repulsion interactively')}>
                <span>{t('Repulsion')}</span>
                <input
                  type="range"
                style={{ '--at': `${((Number(repulsion) - 1200) / (18000 - 1200)) * 100}%` } as React.CSSProperties}
                  min={1200}
                  max={18000}
                  step={200}
                  value={repulsion}
                  onChange={e => setRepulsion(Number(e.target.value))}
                />
                <em>{Math.round(repulsion / 100)}</em>
              </label>

              <div className="graph-hud-settings-wrap">
                <button
                  type="button"
                  className={`ico${controlsOpen ? ' on' : ''}`}
                  onClick={() => setControlsOpen(v => !v)}
                  title={t('Graph display & physics controls')}
                  aria-label={t('Graph display & physics controls')}
                  aria-expanded={controlsOpen}
                >
                  <GearIcon size={14} />
                </button>

                {/* Floating Display & Forces popover anchored cleanly beneath the HUD gear button */}
                {controlsOpen && (
                  <div className="graph-controls-pop settings-card">
                    <div className="graph-insp-top">
                      <b>{t('Forces & Display')}</b>
                      <button type="button" className="asst-close" onClick={() => setControlsOpen(false)} aria-label={t('Close')}>
                        <CloseIcon size={13} />
                      </button>
                    </div>
                    <label className="graph-slider-row">
                      <span>{t('Repulsion')}<b>{repulsion}</b></span>
                      <input
                        type="range"
                style={{ '--at': `${((Number(repulsion) - 1200) / (18000 - 1200)) * 100}%` } as React.CSSProperties}
                        min={1200}
                        max={18000}
                        step={200}
                        value={repulsion}
                        onChange={e => setRepulsion(Number(e.target.value))}
                      />
                    </label>
                    <label className="graph-slider-row">
                      <span>{t('Link distance')}<b>{linkDist}</b></span>
                      <input
                        type="range"
                style={{ '--at': `${((Number(linkDist) - 100) / (460 - 100)) * 100}%` } as React.CSSProperties}
                        min={100}
                        max={460}
                        step={10}
                        value={linkDist}
                        onChange={e => setLinkDist(Number(e.target.value))}
                      />
                    </label>
                    <label className="graph-slider-row">
                      <span>{t('Cluster attraction')}<b>{Math.round(clusterForce * 1000)}</b></span>
                      <input
                        type="range"
                style={{ '--at': `${((Number(clusterForce) - 0) / (0.08 - 0)) * 100}%` } as React.CSSProperties}
                        min={0}
                        max={0.08}
                        step={0.004}
                        value={clusterForce}
                        onChange={e => setClusterForce(Number(e.target.value))}
                      />
                    </label>
                    <label className="graph-slider-row">
                      <span>{t('Center force')}</span>
                      <input
                        type="range"
                style={{ '--at': `${((Number(centerForce) - 0.002) / (0.04 - 0.002)) * 100}%` } as React.CSSProperties}
                        min={0.002}
                        max={0.04}
                        step={0.002}
                        value={centerForce}
                        onChange={e => setCenterForce(Number(e.target.value))}
                      />
                    </label>
                    <div className="graph-toggles">
                      <label>
                        <input type="checkbox" checked={clusterByGroup} onChange={e => setClusterByGroup(e.target.checked)} />
                        <span>{t('Subfield clusters')}</span>
                      </label>
                      <label>
                        <input type="checkbox" checked={showArrows} onChange={e => setShowArrows(e.target.checked)} />
                        <span>{t('Arrows')}</span>
                      </label>
                      <label title={t('Dashed lines tie papers with no citation link to the most similar papers. They are not citations')}>
                        <input type="checkbox" checked={showRelated} onChange={e => setShowRelated(e.target.checked)} />
                        <span>{t('Similar-topic links')}</span>
                      </label>
                      <label>
                        <input type="checkbox" checked={showLabels} onChange={e => setShowLabels(e.target.checked)} />
                        <span>{t('Labels')}</span>
                      </label>
                      <label>
                        <input type="checkbox" checked={hideUnindexed} onChange={e => setHideUnindexed(e.target.checked)} />
                        <span>{t('Hide unindexed')}</span>
                      </label>
                      <label>
                        <input type="checkbox" checked={physicsPaused} onChange={e => setPhysicsPaused(e.target.checked)} />
                        <span>{t('Freeze physics')}</span>
                      </label>
                    </div>
                    <div className="settings-row-actions">
                      <button
                        type="button"
                        className="ui-btn ico"
                        onClick={() => {
                          simRef.current.alpha = 1
                          for (const n of simRef.current.nodes) {
                            n.vx += (Math.random() - 0.5) * 18
                            n.vy += (Math.random() - 0.5) * 18
                          }
                          markDirty()
                        }} title={t('Re-layout')} aria-label={t('Re-layout')}><Glyph name="shuffle" /></button>
                      <button type="button" className="ui-btn ico" onClick={fitView} title={t('Fit view')} aria-label={t('Fit view')}><Glyph name="fit" /></button>
                    </div>
                  </div>
                )}
              </div>

              {syncing && <span className="graph-sync-pill">{t('Syncing…')}</span>}
              {aiClassifyErr && <span className="graph-hud-err">{aiClassifyErr}</span>}
            </div>
          </div>

          {/* Vertical Subfield / Domain Legend pinned at top-right */}
          <div className={`graph-legend-vertical${legendOpen ? '' : ' collapsed'}`}>
              <button
                type="button"
                className="graph-legend-v-head"
                onClick={() => setLegendOpen(v => !v)}
                aria-expanded={legendOpen}
              >
                <span className="graph-legend-v-title">
                  {drilldown.active ? t('OpenAlex sub-topics') : t('Domains')}
                </span>
                <span className="graph-legend-v-meta">
                  {filteredData.nodes.length} · {filteredData.edges.length}
                </span>
                <ChevronDownIcon size={12} className={`graph-legend-v-chev${legendOpen ? ' open' : ''}`} />
              </button>

              {legendOpen && (
                <>
                  <div className="graph-legend-v-list">
                    {drilldown.active ? (
                      <>
                        <button
                          type="button"
                          className="graph-legend-v-row active"
                          onClick={() => {
                            setGroupFilter('all')
                            setSubTopicFilter('all')
                          }}
                        >
                          <span className="graph-legend-v-label">← {t('All')}</span>
                          <small>{graph.nodes.length}</small>
                        </button>
                        {subTopicFilter !== 'all' && drilldown.parentMeta && (
                          <button
                            type="button"
                            className="graph-legend-v-row active"
                            onClick={() => setSubTopicFilter('all')}
                          >
                            <i style={{ background: drilldown.parentMeta.color }} />
                            <span className="graph-legend-v-label">{drilldown.parentMeta.label}</span>
                          </button>
                        )}
                        {drilldown.subLegend.map(sg => {
                          const active = subTopicFilter === sg.id
                          return (
                            <button
                              key={sg.id}
                              type="button"
                              className={`graph-legend-v-row${active ? ' active' : ''}`}
                              onClick={() => setSubTopicFilter(prev => (prev === sg.id ? 'all' : sg.id))}
                              title={`${sg.label} (${sg.count})`}
                            >
                              <i style={{ background: sg.color }} />
                              <span className="graph-legend-v-label">{sg.label}</span>
                              <small>{sg.count}</small>
                            </button>
                          )
                        })}
                      </>
                    ) : (
                      <>
                        {groupFilter !== 'all' && (
                          <button
                            type="button"
                            className="graph-legend-v-row active"
                            onClick={() => setGroupFilter('all')}
                          >
                            <span className="graph-legend-v-label">← {t('All')}</span>
                            <small>{graph.nodes.length}</small>
                          </button>
                        )}
                        {groupLegend.map(g => {
                          const active = groupFilter === g.id
                          return (
                            <button
                              key={g.id}
                              type="button"
                              className={`graph-legend-v-row${active ? ' active' : ''}`}
                              onClick={() => setGroupFilter(prev => (prev === g.id ? 'all' : g.id))}
                              title={`${g.label} (${g.count}) — ${t('Click to drill into fine-grained OpenAlex sub-topics')}`}
                            >
                              <i style={{ background: g.color }} />
                              <span className="graph-legend-v-label">{g.label}</span>
                              <small>{g.count}</small>
                            </button>
                          )
                        })}
                      </>
                    )}
                  </div>
                  <div className="graph-legend-v-foot">
                    <span className="graph-legend-shape" title={t('Downloaded locally')}>
                      <i className="solid" /> {t('Local')}
                    </span>
                    <span className="graph-legend-shape" title={t('In Zotero library (click to download)')}>
                      <i className="hollow" /> Zotero
                    </span>
                  </div>
                </>
              )}
            </div>

          {/* Hover-Only Impact Card (zero-rerender DOM-positioned tooltip) */}
          {hoveredNode && hoveredGroup && hoveredNode.id !== selectedId && (
            <div ref={tooltipRef} className="graph-impact-tooltip" aria-hidden="true">
              <div className="graph-impact-top">
                <span className="graph-dot" style={{ background: hoveredGroup.color }} />
                <span className="graph-impact-sf">{hoveredGroup.label}</span>
                {hoveredNode.year && <span className="graph-impact-yr">{hoveredNode.year}</span>}
                <span className={`cg-role-badge role-${hoveredNode.role}`}>{roleLabel(hoveredNode.role)}</span>
              </div>
              <div className="graph-impact-title" lang="en">
                {hoveredNode.shortTitle || hoveredNode.title}
              </div>
              {hoveredNode.topics?.[0] && !drilldown.active && (
                <div className="graph-impact-topic" lang="en">
                  {hoveredNode.topics[0]}
                </div>
              )}
              <div className="graph-impact-metrics">
                <span className="impact-in">
                  <b>{hoveredNode.inDegree}</b> {t('cited by')}
                </span>
                <span className="impact-out">
                  <b>{hoveredNode.outDegree}</b> {t('references')}
                </span>
              </div>
              <div className="graph-impact-bar-row">
                <span>{t('Library impact')}</span>
                <div className="graph-impact-track">
                  <div
                    className="graph-impact-fill"
                    style={{
                      width: `${hoveredNode.inDegree > 0 ? Math.max(10, hoverImpactPct) : 0}%`,
                      background: hoveredGroup.color,
                    }}
                  />
                </div>
                <em>{hoveredNode.inDegree > 0 ? `${hoverImpactPct}%` : '0%'}</em>
              </div>
            </div>
          )}

          {/* Floating dock for Citation Graph */}
          <div className="ws-dock-wrap graph-dock-wrap">
            {graphAsk.open && (
              <DockAssistantChat ask={graphAsk} docTitle={t('Citation lineage graph')} modelLogoId={modelLogoId} />
            )}
            <div
              ref={graphDockMorph.dockRef}
              style={graphDockMorph.style}
              className={`reader-dock${graphAsk.open ? ' is-ask' : ''}`}
              role="toolbar"
              aria-label={t('Citation lineage graph')}
            >
              {graphAsk.open ? (
                <DockAssistantBar
                  ask={graphAsk}
                  docTitle={null}
                  modelLogoId={modelLogoId}
                  placeholder={t('Ask about this citation graph…')}
                  quickActionLabel={t('Analyze graph')}
                />
              ) : (
                <DockScroll className="dock-tools">
                  <MapSwitch map="graph" onMap={onMap} />
                  <div className="view-switch" role="group" aria-label={t('Graph layout')}>
                    <button
                      type="button"
                      className={layoutMode === 'force' ? 'on' : ''}
                      aria-pressed={layoutMode === 'force'}
                      onClick={() => setLayoutMode('force')}
                    >
                      {t('Force')}
                    </button>
                    <button
                      type="button"
                      className={layoutMode === 'timeline' ? 'on' : ''}
                      aria-pressed={layoutMode === 'timeline'}
                      onClick={() => setLayoutMode('timeline')}
                    >
                      {t('Timeline')}
                    </button>
                  </div>

                  <span className="dock-sep" aria-hidden="true" />

                  <div className="dock-search-box">
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                      <circle cx="7" cy="7" r="4.8" />
                      <path d="m10.7 10.7 3.4 3.4" />
                    </svg>
                    <input
                      value={searchQ}
                      onChange={e => setSearchQ(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && searchQ.trim()) {
                          const q = searchQ.trim().toLowerCase()
                          const hit = simRef.current.nodes.find(n =>
                            `${n.shortTitle} ${n.title} ${n.year ?? ''}`.toLowerCase().includes(q)
                          )
                          if (hit) focusNodeOnCanvas(hit.id)
                        }
                      }}
                      placeholder={t('Find paper…')}
                      aria-label={t('Find paper in graph…')}
                      spellCheck={false}
                    />
                    {searchQ && (
                      <button type="button" className="dock-search-clear" onClick={() => setSearchQ('')} aria-label={t('Clear')}>
                        <CloseIcon size={11} />
                      </button>
                    )}
                  </div>

                  <span className="dock-sep" aria-hidden="true" />

                  <div className="view-switch dock-zoom-group" role="group" aria-label={t('Zoom')}>
                    <button type="button" onClick={() => applyZoom(0.85)} title={t('Zoom out')} aria-label={t('Zoom out')}>−</button>
                    <button type="button" className="zoom-pct" onClick={fitView} title={t('Fit view')}>{zoomPct}%</button>
                    <button type="button" onClick={() => applyZoom(1.18)} title={t('Zoom in')} aria-label={t('Zoom in')}>+</button>
                  </div>

                  <button
                    type="button"
                    className={`dock-btn dock-unindexed-btn${sidebarOpen ? ' active' : ''}`}
                    onClick={() => setSidebarOpen(v => !v)}
                    title={t('Unindexed & isolated papers sidebar')}
                  >
                    <span>{t('Unindexed')}</span>
                    <span className="dock-badge-count">{unindexedNodes.length}</span>
                  </button>

                  <button
                    type="button"
                    className={`dock-btn dock-icon-btn dock-refresh-btn${syncing ? ' spinning' : ''}`}
                    disabled={syncing}
                    onClick={() => void loadGraph({ fetchRemote: true })}
                    title={t('Sync')}
                    aria-label={t('Sync citations with OpenAlex')}
                  >
                    <RefreshMiniIcon size={14} />
                  </button>

                  <span className="dock-sep" aria-hidden="true" />

                  <button
                    type="button"
                    className={`dock-ai-trigger${graphAsk.messages.length > 0 ? ' has-chat' : ''}`}
                    onClick={() => graphAsk.setOpen(true)}
                    title={t('Ask AI')}
                    aria-label={t('Ask about this citation graph…')}
                  >
                    <Logo id={modelLogoId} size={15} />
                    {graphAsk.loading && <span className="dock-ai-dot" />}
                  </button>
                </DockScroll>
              )}
            </div>
          </div>

          {/* Custom Domains Editor Modal */}
          {customModalOpen && (
            <div className="graph-custom-modal settings-card">
              <div className="graph-insp-top">
                <b>{t('Custom research domains')}</b>
                <button type="button" className="asst-close" onClick={() => setCustomModalOpen(false)} aria-label={t('Close')}><CloseIcon size={12} /></button>
              </div>
              <p className="ws-meta">{t('Define your own domains and comma-separated keywords')}</p>
              <div className="graph-custom-rows">
                {draftDomains.map((d, idx) => (
                  <div key={d.id} className="graph-custom-row">
                    <input
                      type="color"
                      className="graph-color-pick"
                      value={d.color}
                      onChange={e => {
                        const next = [...draftDomains]
                        next[idx] = { ...d, color: e.target.value }
                        setDraftDomains(next)
                      }}
                    />
                    <input
                      className="graph-custom-name"
                      value={d.name}
                      placeholder={t('Domain name')}
                      onChange={e => {
                        const next = [...draftDomains]
                        next[idx] = { ...d, name: e.target.value }
                        setDraftDomains(next)
                      }}
                    />
                    <input
                      className="graph-custom-kws"
                      value={d.keywords.join(', ')}
                      placeholder={t('Keywords (comma-separated)')}
                      onChange={e => {
                        const next = [...draftDomains]
                        next[idx] = { ...d, keywords: e.target.value.split(',') }
                        setDraftDomains(next)
                      }}
                    />
                    <button
                      type="button"
                      className="asst-close"
                      title={t('Remove')}
                      onClick={() => setDraftDomains(draftDomains.filter((_, i) => i !== idx))}
                    >
                      <CloseIcon size={12} />
                    </button>
                  </div>
                ))}
              </div>
              <div className="settings-row-actions">
                <button
                  type="button"
                  className="ui-btn ico"
                  onClick={() =>
                    setDraftDomains([
                      ...draftDomains,
                      {
                        id: `c_${Date.now()}`,
                        name: '',
                        color: PALETTE[draftDomains.length % PALETTE.length]!,
                        keywords: [],
                      },
                    ])
                  } title={t('Add domain')} aria-label={t('Add domain')}><Glyph name="plus" /></button>
                <button type="button" className="ui-btn primary ico" onClick={() => void handleSaveCustomDomains()} title={t('Save')} aria-label={t('Save')}><Glyph name="check" /></button>
              </div>
            </div>
          )}

          {/* Selected Node Inspector */}
          {selectedNode && selectedGroup && (
            <div className={`graph-inspector settings-card${legendOpen ? ' beside-legend' : ' below-collapsed-legend'}`}>
              <div className="graph-insp-top">
                <div className="graph-insp-badges">
                  <span className={`cg-role-badge role-${selectedNode.role}`}>{roleLabel(selectedNode.role)}</span>
                  <span className={`graph-status-pill ${selectedNode.downloaded ? 'local' : 'remote'}`}>
                    {selectedNode.downloaded ? t('Local') : 'Zotero'}
                  </span>
                  {selectedNode.indexStatus === 'unindexed' && (
                    <span className="graph-status-pill warn">{statusNoteLabel(selectedNode.indexNote)}</span>
                  )}
                </div>
                <button
                  type="button"
                  className="asst-close"
                  onClick={() => {
                    setSelectedId(null)
                    setLinkPanelOpen(false)
                  }}
                  aria-label={t('Close')}
                >
                  <CloseIcon size={12} />
                </button>
              </div>

              {selectedNode.shortTitle && <span className="matrix-short-pill">{selectedNode.shortTitle}</span>}
              <h4 lang="en">{selectedNode.title}</h4>
              <p className="ws-meta">
                {[
                  selectedNode.year,
                  selectedNode.arxivId ? `arXiv:${selectedNode.arxivId}` : selectedNode.doi ? `DOI:${selectedNode.doi}` : null,
                  `← ${selectedNode.inDegree} / → ${selectedNode.outDegree}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>

              {selectedNode.topics && selectedNode.topics.length > 0 && (
                <div className="graph-oa-topics" lang="en">
                  {selectedNode.topics.slice(0, 3).map(tp => (
                    <span key={tp} className="graph-oa-topic-pill">{tp}</span>
                  ))}
                </div>
              )}

              {selectedNode.topics && selectedNode.topics.length > 0 && (
                <div className="graph-oa-topics" lang="en">
                  {selectedNode.topics.slice(0, 3).map(tp => (
                    <span key={tp} className="graph-oa-topic-pill">{tp}</span>
                  ))}
                </div>
              )}

              <div className="graph-impact-bar-row">
                <span>{t('Library impact')}</span>
                <div className="graph-impact-track">
                  <div
                    className="graph-impact-fill"
                    style={{
                      width: `${selectedNode.inDegree > 0 ? Math.max(10, Math.round((selectedNode.inDegree / maxInDegree) * 100)) : 0}%`,
                      background: selectedGroup.color,
                    }}
                  />
                </div>
                <em>{selectedNode.inDegree}</em>
              </div>

              {/* Domain / Subfield manual override matching active mode */}
              {groupMode === 'custom' ? (
                <label className="graph-subfield-row">
                  <span className="graph-dot" style={{ background: selectedGroup.color }} />
                  <span>{t('Custom Domains')}</span>
                  <select
                    value={customConfig.overrides[selectedNode.id] ?? ''}
                    onChange={e => void handleChangeCustomOverride(selectedNode.id, e.target.value)}
                  >
                    <option value="">{t('Auto')} ({selectedGroup.label})</option>
                    {customConfig.domains.map(d => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <label className="graph-subfield-row">
                  <span className="graph-dot" style={{ background: SUBFIELD_META[selectedNode.subfield].color }} />
                  <span>{t('AI Subfield')}</span>
                  <select
                    value={selectedNode.subfield}
                    onChange={e => void handleChangeSubfield(selectedNode.id, e.target.value as AiSubfield)}
                  >
                    {SUBFIELD_ORDER.map(sf => (
                      <option key={sf} value={sf}>
                        {t(SUBFIELD_META[sf].labelKey)}
                      </option>
                    ))}
                  </select>
                  {selectedNode.subfieldInferred && (
                    <em className="graph-inferred" title={t('The title gave no clear signal, so this follows the papers it cites and is cited by')}>
                      {t('Inferred')}
                    </em>
                  )}
                </label>
              )}

              {(selectedNeighbors.cited.length > 0 || selectedNeighbors.citing.length > 0) && (
                <div className="graph-neighbors">
                  {selectedNeighbors.cited.slice(0, 6).map(({ node: nb, kind }) => (
                    <span key={`c-${nb.id}`} className="graph-nb-wrap">
                      <button
                        type="button"
                        className="graph-nb-chip"
                        onClick={() => focusNodeOnCanvas(nb.id)}
                      >
                        → {nb.shortTitle || truncateLabel(nb.title, 26)}
                      </button>
                      {kind === 'manual' && (
                        <button
                          type="button"
                          className="graph-nb-del"
                          title={t('Remove manual link')}
                          onClick={() => void handleRemoveManualLink(selectedNode.id, nb.id)}
                        >
                          <CloseIcon size={12} />
                        </button>
                      )}
                    </span>
                  ))}
                  {selectedNeighbors.citing.slice(0, 6).map(({ node: nb, kind }) => (
                    <span key={`b-${nb.id}`} className="graph-nb-wrap">
                      <button
                        type="button"
                        className="graph-nb-chip incoming"
                        onClick={() => focusNodeOnCanvas(nb.id)}
                      >
                        ← {nb.shortTitle || truncateLabel(nb.title, 26)}
                      </button>
                      {kind === 'manual' && (
                        <button
                          type="button"
                          className="graph-nb-del"
                          title={t('Remove manual link')}
                          onClick={() => void handleRemoveManualLink(nb.id, selectedNode.id)}
                        >
                          <CloseIcon size={12} />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}

              {linkPanelOpen && (
                <div className="graph-manual-linker">
                  <div className="seg-control">
                    <button
                      type="button"
                      className={linkDir === 'cites' ? 'on' : ''}
                      onClick={() => setLinkDir('cites')}
                    >
                      {t('Cites →')}
                    </button>
                    <button
                      type="button"
                      className={linkDir === 'cited_by' ? 'on' : ''}
                      onClick={() => setLinkDir('cited_by')}
                    >
                      {t('← Cited by')}
                    </button>
                  </div>
                  <input
                    className="graph-manual-input"
                    value={linkQuery}
                    onChange={e => setLinkQuery(e.target.value)}
                    placeholder={t('Search paper to link…')}
                    spellCheck={false}
                  />
                  <div className="graph-manual-results">
                    {linkCandidates.map(cand => {
                      const cg = resolveGroup(cand)
                      return (
                        <button
                          key={cand.id}
                          type="button"
                          className="graph-manual-item"
                          onClick={() => void handleAddManualLink(cand.id)}
                        >
                          <span className="graph-dot" style={{ background: cg.color }} />
                          <span className="graph-manual-title">{cand.shortTitle || cand.title}</span>
                          {cand.year && <small>{cand.year}</small>}
                        </button>
                      )
                    })}
                    {linkCandidates.length === 0 && (
                      <div className="graph-manual-empty">{t('No matching papers')}</div>
                    )}
                  </div>
                </div>
              )}

              <div className="settings-row-actions">
                <button
                  type="button"
                  className="ui-btn primary"
                  disabled={importingId === selectedNode.id}
                  onClick={() => void triggerOpenNode(selectedNode)}
                >
                  {importingId === selectedNode.id
                    ? t('Loading…')
                    : selectedNode.downloaded
                      ? t('Open paper')
                      : t('Download & open')}
                </button>
                <button
                  type="button"
                  className={`ui-btn ${linkPanelOpen ? 'primary' : ''} ico`}
                  onClick={() => setLinkPanelOpen(v => !v)} title={t('Link')} aria-label={t('Link')}><Glyph name="link" /></button>
                {selectedNode.indexStatus === 'unindexed' && (
                  <button
                    type="button"
                    className="ui-btn"
                    disabled={syncing}
                    onClick={() => void handleRetrySelected([selectedNode.id])}
                  >
                    ↻
                  </button>
                )}
                {onBuildRoadmap && selectedNode.downloaded && (
                  <button
                    type="button"
                    className="ui-btn ico"
                    onClick={() => onBuildRoadmap(selectedNode.id, selectedNode.title)} title={t('Roadmap')} aria-label={t('Roadmap')}><Glyph name="roadmap" /></button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Dedicated Collapsible Sidebar for Unindexed & Isolated Papers */}
        {sidebarOpen && (
          <aside className="graph-unindexed-rail">
            <div className="graph-rail-head">
              <div>
                <h3>{t('Unindexed papers')}</h3>
                <span className="ws-meta">
                  {t('Indexed')} {graph.indexedCount} · {t('Unindexed')} {graph.unindexedCount}
                </span>
              </div>
              <button
                type="button"
                className="asst-close"
                onClick={() => setSidebarOpen(false)}
                aria-label={t('Close')}
              >
                <CloseIcon size={12} />
              </button>
            </div>

            <div className="graph-rail-controls">
              <div className="seg-control">
                <button
                  type="button"
                  className={sidebarTab === 'unindexed' ? 'on' : ''}
                  onClick={() => setSidebarTab('unindexed')}
                >
                  {t('Unindexed')} ({unindexedNodes.length})
                </button>
                <button
                  type="button"
                  className={sidebarTab === 'isolated' ? 'on' : ''}
                  onClick={() => setSidebarTab('isolated')}
                >
                  {t('Standalone')} ({isolatedNodes.length})
                </button>
              </div>

              <input
                className="graph-rail-search"
                value={sidebarSearch}
                onChange={e => setSidebarSearch(e.target.value)}
                placeholder={t('Filter papers…')}
                spellCheck={false}
              />

              <label className="graph-rail-hide-toggle">
                <input
                  type="checkbox"
                  checked={hideUnindexed}
                  onChange={e => setHideUnindexed(e.target.checked)}
                />
                <span>{t('Hide unindexed on canvas')}</span>
              </label>

              <div className="graph-rail-batch">
                <label className="graph-rail-selectall">
                  <input
                    type="checkbox"
                    checked={allSidebarChecked}
                    onChange={e => {
                      if (e.target.checked) {
                        setCheckedIds(new Set(sidebarList.map(n => n.id)))
                      } else {
                        setCheckedIds(new Set())
                      }
                    }}
                  />
                  <span>{t('Select all')}</span>
                </label>
                <button
                  type="button"
                  className="ui-btn primary"
                  disabled={checkedIds.size === 0 || syncing}
                  onClick={() => void handleRetrySelected()}
                >
                  {syncing ? t('Syncing OpenAlex…') : `${t('Re-query selected')} (${checkedIds.size})`}
                </button>
              </div>
            </div>

            <div className="graph-unindexed-list">
              {sidebarList.length === 0 ? (
                <div className="graph-rail-empty">
                  {sidebarTab === 'unindexed'
                    ? t('All papers in this view are indexed')
                    : t('All papers have citation links')}
                </div>
              ) : (
                sidebarList.map(n => {
                  const checked = checkedIds.has(n.id)
                  const isSel = selectedId === n.id
                  const ng = resolveGroup(n)
                  return (
                    <div key={n.id} className={`graph-unindexed-row ${isSel ? 'selected' : ''}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleChecked(n.id)}
                        aria-label={n.title}
                      />
                      <div className="graph-unindexed-main" onClick={() => focusNodeOnCanvas(n.id)}>
                        <div className="graph-unindexed-title-line">
                          <span className="graph-dot" style={{ background: ng.color }} />
                          <span className="graph-unindexed-title" lang="en">
                            {n.shortTitle || n.title}
                          </span>
                        </div>
                        <div className="graph-unindexed-meta">
                          {n.year && <span>{n.year}</span>}
                          <span>{n.downloaded ? t('Local') : 'Zotero'}</span>
                          {n.indexStatus === 'unindexed' && (
                            <span className="warn">{statusNoteLabel(n.indexNote)}</span>
                          )}
                        </div>
                      </div>
                      <div className="graph-unindexed-acts">
                        <button
                          type="button"
                          className="ui-btn"
                          title={t('Add manual citation link')}
                          onClick={() => {
                            focusNodeOnCanvas(n.id)
                            setLinkPanelOpen(true)
                          }}
                        >
                          +
                        </button>
                        <button
                          type="button"
                          className="ui-btn"
                          disabled={importingId === n.id}
                          title={n.downloaded ? t('Open paper') : t('Download & open')}
                          onClick={() => void triggerOpenNode(n)}
                        >
                          {n.downloaded ? '↗' : '↓'}
                        </button>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </aside>
        )}
      </div>
    </section>
  )
}
