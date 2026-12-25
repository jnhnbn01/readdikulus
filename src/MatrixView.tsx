import { Glyph } from './Glyph'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  api,
  errorText,
  type CompareRequestPaper,
  type Lang,
  type LiteratureMatrix,
  type MatrixColumn,
  type MatrixRow,
  type MatrixSummary,
  type Meta,
  type PromptId,
  type ZoteroItem,
} from './api'
import { copyToClipboard } from './citations'
import { ChevronDownIcon, CloseIcon, CompareIcon, ExternalIcon, PlusIcon } from './Icons'
import { t, useT } from './i18n'
import { PromptFeedbackButton } from './PromptHarness'

function yearFromMeta(m: Meta, zItem?: ZoteroItem): string {
  if (zItem?.year) return zItem.year
  const mId = m.id.match(/^arxiv-(\d{2})\d{2}\./)
  if (!mId) return ''
  const yy = Number(mId[1])
  return String(yy >= 90 ? 1900 + yy : 2000 + yy)
}

function escapeCsv(s: string): string {
  const v = s.replace(/"/g, '""')
  return /[",\n]/.test(v) ? `"${v}"` : v
}

function escapeLatex(s: string): string {
  return s
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([&%$#_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}')
}

function extractUrl(s: string): string | null {
  const m = s.match(/https?:\/\/[^\s)>,]+/i)
  return m ? m[0] : null
}

function shortUrlLabel(url: string): string {
  try {
    const u = new URL(url)
    const host = u.hostname.replace(/^www\./, '')
    const parts = u.pathname.split('/').filter(Boolean)
    if (host === 'github.com' && parts.length >= 2) return `GitHub: ${parts[0]}/${parts[1]}`
    if (host === 'huggingface.co' && parts.length >= 2) return `HF: ${parts[0]}/${parts[1]}`
    return host + (parts.length ? `/${parts[0]}` : '')
  } catch {
    return url
  }
}

type SchemaPreset = {
  id: string
  label: string
  columns: MatrixColumn[]
}

const SCHEMA_PRESETS: SchemaPreset[] = [
  {
    id: 'ai-general',
    label: 'AI General',
    columns: [
      { key: 'method', label: 'Method / Backbone', hint: 'Core architecture, backbone, representation, and technical novelty' },
      { key: 'objective', label: 'Objective / Loss', hint: 'Training objective, loss function, supervision, or optimization scheme' },
      { key: 'datasets', label: 'Datasets', hint: 'Primary training and evaluation benchmarks' },
      { key: 'metrics', label: 'Headline Metrics', hint: 'Main quantitative results and delta vs strongest baselines' },
      { key: 'compute', label: 'Compute / Scale', hint: 'Parameter size, GPU hardware, training cost, or inference latency' },
      { key: 'code', label: 'Official Code', hint: 'Verified GitHub / Hugging Face / Project URL' },
      { key: 'limitations', label: 'Limitations', hint: 'Concrete failure modes, assumptions, or open bottlenecks' },
    ],
  },
  {
    id: '3d-vision',
    label: '3D Vision',
    columns: [
      { key: 'representation', label: '3D Representation', hint: '3DGS, NeRF, mesh, pointmap, SDF, voxel, or hybrid representation' },
      { key: 'input_sup', label: 'Input & Supervision', hint: 'Monocular/multi-view/pose-free input and depth/photometric/3D supervision' },
      { key: 'datasets', label: 'Benchmarks', hint: '3D/depth/novel-view benchmarks (Mip-NeRF360, Tanks&Temples, DTU, NYUv2, etc.)' },
      { key: 'metrics', label: 'PSNR / AbsRel / CD', hint: 'Headline quantitative quality metrics vs strongest baselines' },
      { key: 'speed', label: 'Speed / Memory', hint: 'Training time, rendering FPS, VRAM usage, or point/Gaussian count' },
      { key: 'code', label: 'Official Code', hint: 'Verified GitHub / Hugging Face / Project URL' },
      { key: 'limitations', label: 'Limitations', hint: 'Dynamic scenes, reflective surfaces, pose sensitivity, or memory limits' },
    ],
  },
  {
    id: 'llm-agents',
    label: 'LLM / Agents',
    columns: [
      { key: 'base_model', label: 'Base Model & Arch', hint: 'Base LLM, parameter count, MoE/dense, context length' },
      { key: 'post_train', label: 'Training / Alignment', hint: 'SFT, RLHF, DPO, GRPO, verifier, or agent harness design' },
      { key: 'benchmarks', label: 'Benchmarks', hint: 'Evaluated benchmarks (SWE-bench, MATH, GPQA, MMLU, LiveCodeBench, etc.)' },
      { key: 'metrics', label: 'Score & Delta', hint: 'Primary pass@k or accuracy metrics with gain vs baselines' },
      { key: 'cost', label: 'Inference / Cost', hint: 'Token budget, latency, KV-cache/quantization, or API/GPU cost' },
      { key: 'code', label: 'Official Code', hint: 'Verified GitHub / Hugging Face weights or repo URL' },
      { key: 'limitations', label: 'Limitations', hint: 'Reward hacking, context degradation, tool errors, or compute cost' },
    ],
  },
  {
    id: 'generative',
    label: 'Diffusion / Gen',
    columns: [
      { key: 'backbone', label: 'Backbone & Sampler', hint: 'DiT, U-Net, autoregressive, flow matching, DDIM, distillation steps' },
      { key: 'conditioning', label: 'Conditioning', hint: 'Text encoder, CFG, ControlNet, layout, camera, or multimodal conditioning' },
      { key: 'datasets', label: 'Datasets', hint: 'Training and evaluation datasets' },
      { key: 'metrics', label: 'FID / CLIP / FVD', hint: 'Generation quality, alignment, or human preference metrics vs baselines' },
      { key: 'steps', label: 'Steps / Latency', hint: 'NFE sampling steps, resolution, and inference speed/GPU' },
      { key: 'code', label: 'Official Code', hint: 'Verified GitHub / Hugging Face weights URL' },
      { key: 'limitations', label: 'Limitations', hint: 'Artifacts, temporal consistency, bias, or training scale' },
    ],
  },
]

type RowFilter = 'all' | 'extracted' | 'pending' | 'rated'
type SortState = { key: string; dir: 'asc' | 'desc' }

export function MatrixView({
  matrixId,
  matrixName,
  seedPapers,
  allPapers,
  allZoteroItems = [],
  lang,
  onOpenPaper,
  onComparePapers,
  onOpenPromptSettings,
}: {
  matrixId: string
  matrixName: string
  seedPapers: Meta[]
  allPapers: Meta[]
  allZoteroItems?: ZoteroItem[]
  lang: Lang
  onOpenPaper: (docId: string, evidenceRef?: string) => void
  onComparePapers?: (papers: CompareRequestPaper[]) => void
  onOpenPromptSettings?: (id: PromptId) => void
}) {
  useT()
  const [activeId, setActiveId] = useState(matrixId)
  const [activeName, setActiveName] = useState(matrixName)
  const [savedMatrices, setSavedMatrices] = useState<MatrixSummary[]>([])
  const [matrix, setMatrix] = useState<LiteratureMatrix | null>(null)
  const [extracting, setExtracting] = useState<Set<string>>(new Set())
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null)
  const cancelBatchRef = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Toolbar controls & popovers
  const [viewMode, setViewMode] = useState<'table' | 'cards'>('table')
  const [searchQ, setSearchQ] = useState('')
  const [rowFilter, setRowFilter] = useState<RowFilter>('all')
  const [sort, setSort] = useState<SortState | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [addingCol, setAddingCol] = useState(false)
  const [colLabel, setColLabel] = useState('')
  const [colHint, setColHint] = useState('')
  const [editingCol, setEditingCol] = useState<MatrixColumn | null>(null)
  const [creatingMatrix, setCreatingMatrix] = useState(false)
  const [newMatrixName, setNewMatrixName] = useState('')
  const [addPaperSearch, setAddPaperSearch] = useState('')
  const [openMenu, setOpenMenu] = useState<'export' | 'preset' | 'add-paper' | null>(null)
  const [editingCell, setEditingCell] = useState<{ paperId: string; colKey: string; draft: string } | null>(null)

  // Map zotero-<key> doc IDs to their Zotero metadata (shortTitle, year, url)
  const zoteroByDocId = useMemo(() => {
    const map = new Map<string, ZoteroItem>()
    for (const it of allZoteroItems) {
      map.set(`zotero-${it.key.toLowerCase()}`, it)
      if (it.arxivId) {
        map.set(`arxiv-${it.arxivId.replace('/', '_')}`, it)
      }
    }
    return map
  }, [allZoteroItems])

  useEffect(() => {
    setActiveId(matrixId)
    setActiveName(matrixName)
  }, [matrixId, matrixName])

  const refreshSummaries = useCallback(() => {
    void api.matrixList().then(setSavedMatrices).catch(() => {})
  }, [])

  useEffect(() => {
    refreshSummaries()
  }, [refreshSummaries])

  useEffect(() => {
    let alive = true
    setError(null)
    setSelectedIds(new Set())
    setEditingCell(null)
    api
      .matrixLoad(activeId, activeName)
      .then(loaded => {
        if (!alive) return
        if (loaded.rows.length === 0 && seedPapers.length > 0 && activeId === matrixId) {
          const seeded: LiteratureMatrix = {
            ...loaded,
            rows: seedPapers.slice(0, 20).map(p => {
              const z = zoteroByDocId.get(p.id)
              return {
                paperId: p.id,
                title: p.title,
                shortTitle: z?.shortTitle || '',
                year: yearFromMeta(p, z),
                rating: 0,
                cells: {},
              }
            }),
          }
          setMatrix(seeded)
          void api.matrixSave(seeded).then(refreshSummaries).catch(() => {})
        } else {
          // Backfill missing shortTitles from live Zotero items
          const enriched: LiteratureMatrix = {
            ...loaded,
            rows: loaded.rows.map(r => {
              const z = zoteroByDocId.get(r.paperId)
              if (!z) return r
              const nextShort = r.shortTitle || z.shortTitle || ''
              const nextYear = r.year || z.year || ''
              if (nextShort === (r.shortTitle ?? '') && nextYear === r.year) return r
              return { ...r, shortTitle: nextShort, year: nextYear }
            }),
          }
          setMatrix(enriched)
        }
      })
      .catch(e => {
        if (alive) setError(errorText(e))
      })
    return () => {
      alive = false
    }
  }, [activeId, activeName, matrixId, seedPapers, zoteroByDocId, refreshSummaries])

  useEffect(() => {
    if (!openMenu && !editingCol) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (openMenu && !target?.closest('.matrix-pop-wrap')) setOpenMenu(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenu(null)
        setEditingCol(null)
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [openMenu, editingCol])

  const flashNotice = (msg: string) => {
    setNotice(msg)
    window.setTimeout(() => setNotice(cur => (cur === msg ? null : cur)), 2000)
  }

  const persist = useCallback(
    (next: LiteratureMatrix) => {
      setMatrix(next)
      void api
        .matrixSave(next)
        .then(refreshSummaries)
        .catch(e => setError(errorText(e)))
    },
    [refreshSummaries]
  )

  const extractRow = useCallback(
    async (paperId: string, cols: MatrixColumn[]) => {
      setExtracting(prev => new Set(prev).add(paperId))
      setError(null)
      try {
        const cells = await api.matrixExtractRow(paperId, cols, lang)
        setMatrix(cur => {
          if (!cur) return cur
          const next: LiteratureMatrix = {
            ...cur,
            rows: cur.rows.map(r => (r.paperId === paperId ? { ...r, cells: { ...r.cells, ...cells } } : r)),
          }
          void api.matrixSave(next).then(refreshSummaries).catch(() => {})
          return next
        })
      } catch (e) {
        setError(errorText(e))
      } finally {
        setExtracting(prev => {
          const next = new Set(prev)
          next.delete(paperId)
          return next
        })
      }
    },
    [lang, refreshSummaries]
  )

  const runBatchExtract = async (targetRows: MatrixRow[]) => {
    if (!matrix || targetRows.length === 0) return
    cancelBatchRef.current = false
    setBatchProgress({ done: 0, total: targetRows.length })
    let done = 0
    for (const row of targetRows) {
      if (cancelBatchRef.current) break
      await extractRow(row.paperId, matrix.columns)
      done += 1
      setBatchProgress({ done, total: targetRows.length })
    }
    setBatchProgress(null)
  }

  const handleExtractPrimary = () => {
    if (!matrix) return
    if (selectedIds.size > 0) {
      const targets = matrix.rows.filter(r => selectedIds.has(r.paperId))
      void runBatchExtract(targets)
      return
    }
    const pending = matrix.rows.filter(r => Object.keys(r.cells).length === 0)
    void runBatchExtract(pending.length > 0 ? pending : matrix.rows)
  }

  const commitCellEdit = (paperId: string, colKey: string, value: string) => {
    setEditingCell(null)
    if (!matrix) return
    const curVal = matrix.rows.find(r => r.paperId === paperId)?.cells[colKey]?.value ?? ''
    if (curVal === value) return
    const next: LiteratureMatrix = {
      ...matrix,
      rows: matrix.rows.map(r =>
        r.paperId === paperId
          ? {
              ...r,
              cells: {
                ...r.cells,
                [colKey]: {
                  value,
                  evidence: r.cells[colKey]?.evidence ?? '',
                  confidence: value.trim() && value.trim() !== '—' ? 'high' : 'low',
                },
              },
            }
          : r
      ),
    }
    persist(next)
  }

  const setRating = (paperId: string, rating: number) => {
    if (!matrix) return
    persist({
      ...matrix,
      rows: matrix.rows.map(r => (r.paperId === paperId ? { ...r, rating: r.rating === rating ? 0 : rating } : r)),
    })
  }

  const removeRows = (ids: Set<string>) => {
    if (!matrix || ids.size === 0) return
    persist({ ...matrix, rows: matrix.rows.filter(r => !ids.has(r.paperId)) })
    setSelectedIds(prev => {
      const next = new Set(prev)
      for (const id of ids) next.delete(id)
      return next
    })
  }

  const addRow = (pid: string) => {
    if (!matrix || !pid || matrix.rows.some(r => r.paperId === pid)) return
    const meta = allPapers.find(p => p.id === pid)
    if (!meta) return
    const z = zoteroByDocId.get(meta.id)
    const row: MatrixRow = {
      paperId: meta.id,
      title: meta.title,
      shortTitle: z?.shortTitle || '',
      year: yearFromMeta(meta, z),
      rating: 0,
      cells: {},
    }
    persist({ ...matrix, rows: [...matrix.rows, row] })
    setAddPaperSearch('')
    setOpenMenu(null)
  }

  const addColumn = () => {
    if (!matrix) return
    const label = colLabel.trim()
    if (!label) return
    const key =
      label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || `col_${Date.now()}`
    if (matrix.columns.some(c => c.key === key)) return
    persist({
      ...matrix,
      columns: [...matrix.columns, { key, label, hint: colHint.trim() }],
    })
    setColLabel('')
    setColHint('')
    setAddingCol(false)
  }

  const moveColumn = (key: string, delta: -1 | 1) => {
    if (!matrix) return
    const idx = matrix.columns.findIndex(c => c.key === key)
    const nextIdx = idx + delta
    if (idx < 0 || nextIdx < 0 || nextIdx >= matrix.columns.length) return
    const cols = [...matrix.columns]
    const [col] = cols.splice(idx, 1)
    cols.splice(nextIdx, 0, col!)
    persist({ ...matrix, columns: cols })
  }

  const saveColumnEdit = () => {
    if (!matrix || !editingCol || !editingCol.label.trim()) return
    persist({
      ...matrix,
      columns: matrix.columns.map(c =>
        c.key === editingCol.key ? { ...c, label: editingCol.label.trim(), hint: editingCol.hint.trim() } : c
      ),
    })
    setEditingCol(null)
  }

  const deleteColumn = (key: string) => {
    if (!matrix || matrix.columns.length <= 1) return
    persist({
      ...matrix,
      columns: matrix.columns.filter(c => c.key !== key),
    })
    setEditingCol(null)
  }

  const applyPreset = (preset: SchemaPreset) => {
    if (!matrix) return
    setOpenMenu(null)
    persist({ ...matrix, columns: preset.columns })
    flashNotice(t('Applied “{name}” schema', { name: preset.label }))
  }

  const createNewMatrix = () => {
    const clean = newMatrixName.trim()
    if (!clean) return
    const slug =
      clean
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || `matrix-${Date.now()}`
    const id = `custom-${slug}-${Date.now().toString(36).slice(-4)}`
    setActiveId(id)
    setActiveName(clean)
    setNewMatrixName('')
    setCreatingMatrix(false)
  }

  const deleteCurrentMatrix = async () => {
    if (!matrix || !activeId.startsWith('custom-')) return
    await api.matrixDelete(activeId).catch(e => setError(errorText(e)))
    setActiveId(matrixId)
    setActiveName(matrixName)
    refreshSummaries()
  }

  const buildMarkdownText = (rows: MatrixRow[], cols: MatrixColumn[]) => {
    const head = ['Paper', 'Year', ...cols.map(c => c.label), 'Rating']
    const sep = head.map(() => '---')
    return [
      `# ${matrix?.name ?? 'Literature Matrix'}`,
      '',
      `| ${head.join(' | ')} |`,
      `| ${sep.join(' | ')} |`,
      ...rows.map(r => {
        const paperLabel = r.shortTitle ? `**${r.shortTitle}** — ${r.title}` : r.title
        const vals = [
          paperLabel.replace(/\|/g, '\\|'),
          r.year || '—',
          ...cols.map(c => {
            const cell = r.cells[c.key]
            const v = (cell?.value || '—').replace(/\n+/g, ' ').replace(/\|/g, '\\|')
            return cell?.evidence ? `${v} (${cell.evidence})` : v
          }),
          r.rating ? '★'.repeat(r.rating) : '—',
        ]
        return `| ${vals.join(' | ')} |`
      }),
    ].join('\n')
  }

  const targetExportRows = useMemo(() => {
    if (!matrix) return []
    if (selectedIds.size > 0) return matrix.rows.filter(r => selectedIds.has(r.paperId))
    return matrix.rows
  }, [matrix, selectedIds])

  const exportMarkdown = (saveFile = false) => {
    if (!matrix) return
    setOpenMenu(null)
    const md = buildMarkdownText(targetExportRows, matrix.columns)
    if (saveFile) {
      void api.saveTextFile(`${matrix.id}.md`, md, 'md').then(saved => {
        if (saved) flashNotice(t('Saved Markdown file'))
      })
    } else {
      void copyToClipboard(md).then(() => flashNotice(t('Markdown copied')))
    }
  }

  const exportLatex = () => {
    if (!matrix) return
    setOpenMenu(null)
    const colsSpec = `p{4.2cm}${'l'.repeat(matrix.columns.length)}`
    const header = ['Paper', ...matrix.columns.map(c => escapeLatex(c.label))].join(' & ')
    const body = targetExportRows
      .map(r => {
        const label = r.shortTitle ? `${r.shortTitle} (${r.year || ''})` : r.title
        return [escapeLatex(label), ...matrix.columns.map(c => escapeLatex(r.cells[c.key]?.value || '--'))].join(' & ') + ' \\\\'
      })
      .join('\n')
    const tex = `\\begin{table*}[t]\n\\centering\n\\small\n\\begin{tabular}{${colsSpec}}\n\\toprule\n${header} \\\\\n\\midrule\n${body}\n\\bottomrule\n\\end{tabular}\n\\caption{${escapeLatex(matrix.name)}}\n\\label{tab:${matrix.id}}\n\\end{table*}`
    void copyToClipboard(tex).then(() => flashNotice(t('LaTeX table copied')))
  }

  const exportCsv = () => {
    if (!matrix) return
    setOpenMenu(null)
    const head = ['Short Title', 'Paper', 'Year', ...matrix.columns.map(c => c.label), 'Rating']
    const rows = [
      head.map(escapeCsv).join(','),
      ...targetExportRows.map(r =>
        [
          r.shortTitle || '',
          r.title,
          r.year,
          ...matrix.columns.map(c => r.cells[c.key]?.value || ''),
          String(r.rating || ''),
        ]
          .map(escapeCsv)
          .join(',')
      ),
    ]
    void api.saveTextFile(`${matrix.id}.csv`, rows.join('\n'), 'csv').then(saved => {
      if (saved) flashNotice(t('Saved CSV file'))
    })
  }

  const toggleSort = (key: string) => {
    setSort(prev => {
      if (!prev || prev.key !== key) return { key, dir: 'asc' }
      if (prev.dir === 'asc') return { key, dir: 'desc' }
      return null
    })
  }

  const visibleRows = useMemo(() => {
    if (!matrix) return []
    const q = searchQ.trim().toLowerCase()
    const filtered = matrix.rows.filter(r => {
      const hasCells = Object.values(r.cells).some(c => c.value && c.value.trim() && c.value.trim() !== '—')
      if (rowFilter === 'extracted' && !hasCells) return false
      if (rowFilter === 'pending' && hasCells) return false
      if (rowFilter === 'rated' && r.rating === 0) return false
      if (q) {
        const hay = [
          r.shortTitle ?? '',
          r.title,
          r.year,
          ...Object.values(r.cells).map(c => `${c.value} ${c.evidence}`),
        ]
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    if (!sort) return filtered
    const mult = sort.dir === 'asc' ? 1 : -1
    return [...filtered].sort((a, b) => {
      if (sort.key === '__paper') {
        return ((a.shortTitle || a.title).localeCompare(b.shortTitle || b.title)) * mult
      }
      if (sort.key === '__year') return (a.year || '').localeCompare(b.year || '') * mult
      if (sort.key === '__rating') return (a.rating - b.rating) * mult
      const va = a.cells[sort.key]?.value ?? ''
      const vb = b.cells[sort.key]?.value ?? ''
      return va.localeCompare(vb) * mult
    })
  }, [matrix, searchQ, rowFilter, sort])

  const stats = useMemo(() => {
    if (!matrix || matrix.rows.length === 0) return { extracted: 0, pct: 0 }
    const extracted = matrix.rows.filter(r =>
      Object.values(r.cells).some(c => c.value && c.value.trim() && c.value.trim() !== '—')
    ).length
    return { extracted, pct: Math.round((extracted / matrix.rows.length) * 100) }
  }, [matrix])

  if (!matrix) {
    return (
      <div className="workspace-view">
        <div className="split-empty-state muted">{t('Loading…')}</div>
      </div>
    )
  }

  const availableToAdd = allPapers.filter(p => !matrix.rows.some(r => r.paperId === p.id))
  const allVisibleSelected = visibleRows.length > 0 && visibleRows.every(r => selectedIds.has(r.paperId))
  const pendingCount = matrix.rows.length - stats.extracted

  return (
    <section className="workspace-view matrix-view">
      {/* Row 1: Primary IDE Header */}
      <header className="ws-head matrix-head">
        <div className="matrix-head-left">
          <select
            className="matrix-switcher"
            value={activeId}
            onChange={e => {
              const id = e.target.value
              if (id === '__new__') {
                setCreatingMatrix(true)
                return
              }
              const hit = savedMatrices.find(m => m.id === id)
              setActiveId(id)
              setActiveName(hit?.name ?? matrixName)
            }}
            aria-label={t('Select matrix')}
          >
            <option value={matrixId}>{matrixName}</option>
            {savedMatrices
              .filter(m => m.id !== matrixId)
              .map(m => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.rowCount})
                </option>
              ))}
            <option value="__new__">+ {t('New matrix…')}</option>
          </select>
          <span className="ws-meta">
            {matrix.rows.length} {t('papers')} · {matrix.columns.length} {t('columns')} · {stats.pct}%
          </span>
          {activeId.startsWith('custom-') && (
            <button
              type="button"
              className="ann-icon-btn"
              title={t('Delete matrix')}
              aria-label={t('Delete matrix')}
              onClick={() => void deleteCurrentMatrix()}
            >
              <CloseIcon size={12} />
            </button>
          )}
        </div>

        <div className="ws-actions">
          {batchProgress ? (
            <div className="matrix-progress-pill">
              <span className="working-spin" aria-hidden="true" />
              <span>
                {t('Extracting {done}/{total}', { done: batchProgress.done, total: batchProgress.total })}
              </span>
              <button
                type="button"
                className="ann-icon-btn"
                onClick={() => {
                  cancelBatchRef.current = true
                }}
                title={t('Stop')}
                aria-label={t('Stop')}
              >
                <CloseIcon size={12} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={extracting.size > 0 || matrix.rows.length === 0}
              onClick={handleExtractPrimary}
            >
              ✦{' '}
              {selectedIds.size > 0
                ? t('Extract selected ({n})', { n: selectedIds.size })
                : pendingCount > 0
                  ? t('AI extract ({n})', { n: pendingCount })
                  : t('Re-extract all')}
            </button>
          )}

          <div className="matrix-pop-wrap">
            <button
              type="button"
              className={`ui-btn${openMenu === 'preset' ? ' on' : ''}`}
              onClick={() => setOpenMenu(m => (m === 'preset' ? null : 'preset'))}
            >
              <span>{t('Presets')}</span>
              <ChevronDownIcon size={12} />
            </button>
            {openMenu === 'preset' && (
              <div className="matrix-pop" role="menu">
                <div className="matrix-pop-title">{t('AI research column schemas')}</div>
                {SCHEMA_PRESETS.map(p => (
                  <button key={p.id} type="button" role="menuitem" onClick={() => applyPreset(p)}>
                    <b>{p.label}</b>
                    <span>{p.columns.slice(0, 4).map(c => c.label).join(' · ')}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button type="button" className="ui-btn" onClick={() => setAddingCol(v => !v)}>
            <PlusIcon size={13} />
            <span>{t('Column')}</span>
          </button>

          <div className="matrix-pop-wrap">
            <button
              type="button"
              className={`ui-btn${openMenu === 'export' ? ' on' : ''} ico-menu`}
              onClick={() => setOpenMenu(m => (m === 'export' ? null : 'export'))} title={t('Export')} aria-label={t('Export')}><Glyph name="download" />
<ChevronDownIcon size={11} /></button>
            {openMenu === 'export' && (
              <div className="matrix-pop" role="menu">
                <button type="button" role="menuitem" onClick={() => exportMarkdown(false)}>
                  <b>{t('Copy Markdown table')}</b>
                  <span>{t('Paste directly into Notion, Obsidian, or GitHub')}</span>
                </button>
                <button type="button" role="menuitem" onClick={() => exportMarkdown(true)}>
                  <b>{t('Save as .md file')}</b>
                  <span>{t('Export full table with grounded evidence anchors')}</span>
                </button>
                <button type="button" role="menuitem" onClick={exportLatex}>
                  <b>{t('Copy LaTeX (booktabs)')}</b>
                  <span>{t('Ready-to-paste table* for NeurIPS / CVPR / ICML')}</span>
                </button>
                <button type="button" role="menuitem" onClick={exportCsv}>
                  <b>{t('Save as CSV')}</b>
                  <span>{t('Open in Excel, Google Sheets, or pandas')}</span>
                </button>
              </div>
            )}
          </div>

          <PromptFeedbackButton promptId="matrix_extract" lang={lang} onOpenSettings={onOpenPromptSettings} />
        </div>
      </header>

      {/* Row 2: Search, Filter Pills, Quick Paper Add & Contextual Batch Bar */}
      <div className="matrix-subbar">
        <div className="matrix-search-box">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <circle cx="7" cy="7" r="4.8" />
            <path d="m10.7 10.7 3.4 3.4" />
          </svg>
          <input
            value={searchQ}
            onChange={e => setSearchQ(e.target.value)}
            placeholder={t('Filter rows, metrics, datasets…')}
            spellCheck={false}
          />
          {searchQ && (
            <button type="button" className="matrix-clear-x" onClick={() => setSearchQ('')} aria-label={t('Clear')}>
              <CloseIcon size={12} />
            </button>
          )}
        </div>

        <div className="seg-control matrix-filter-seg" role="group" aria-label={t('Filter rows')}>
          {(['all', 'extracted', 'pending', 'rated'] as const).map(f => (
            <button key={f} type="button" className={rowFilter === f ? 'on' : ''} onClick={() => setRowFilter(f)}>
              {f === 'all'
                ? t('All')
                : f === 'extracted'
                  ? t('Extracted')
                  : f === 'pending'
                    ? t('Pending')
                    : '★'}
            </button>
          ))}
        </div>

        <div className="seg-control matrix-filter-seg" role="group" aria-label={t('View mode')}>
          <button type="button" className={`ico${viewMode === 'table' ? ' on' : ''}`} onClick={() => setViewMode('table')} title={t('Table')} aria-label={t('Table')}><Glyph name="table" /></button>
          <button type="button" className={`ico${viewMode === 'cards' ? ' on' : ''}`} onClick={() => setViewMode('cards')} title={t('Cards')} aria-label={t('Cards')}><Glyph name="cards" /></button>
        </div>

        {selectedIds.size > 0 ? (
          <div className="matrix-batch-inline">
            <span className="ws-meta">{t('{n} selected', { n: selectedIds.size })}</span>
            {onComparePapers && selectedIds.size >= 2 && selectedIds.size <= 6 && (
              <button
                type="button"
                className="ui-btn primary ico"
                onClick={() => {
                  const chosen: CompareRequestPaper[] = matrix.rows
                    .filter(r => selectedIds.has(r.paperId))
                    .map(r => {
                      const z = zoteroByDocId.get(r.paperId)
                      return {
                        id: r.paperId,
                        title: r.title,
                        authors: z?.authors ?? [],
                        year: r.year,
                        venue: z?.publicationTitle ?? '',
                        doi: z?.doi ?? '',
                        url: z?.url ?? '',
                      }
                    })
                  onComparePapers(chosen)
                }} title={t('Compare')} aria-label={t('Compare')}><CompareIcon size={15} /></button>
            )}
            <button type="button" className="ui-btn danger ico" onClick={() => removeRows(selectedIds)} title={t('Remove')} aria-label={t('Remove')}><Glyph name="trash" /></button>
            <button type="button" className="ui-btn ico" onClick={() => setSelectedIds(new Set())} title={t('Clear')} aria-label={t('Clear')}><Glyph name="close" /></button>
          </div>
        ) : availableToAdd.length > 0 ? (
          <div className="matrix-add-inline matrix-pop-wrap">
            <button
              type="button"
              className={`ui-btn${openMenu === 'add-paper' ? ' on' : ''}`}
              onClick={() => setOpenMenu(m => (m === 'add-paper' ? null : 'add-paper'))}
            >
              + {t('Add paper')}
            </button>
            {openMenu === 'add-paper' && (
              <div className="matrix-pop matrix-paper-pop" role="menu">
                <input
                  className="matrix-pop-search"
                  value={addPaperSearch}
                  onChange={e => setAddPaperSearch(e.target.value)}
                  placeholder={t('Search papers to add…')}
                  autoFocus
                  spellCheck={false}
                />
                <div className="matrix-pop-list">
                  {availableToAdd
                    .filter(p => {
                      const q = addPaperSearch.trim().toLowerCase()
                      if (!q) return true
                      const st = zoteroByDocId.get(p.id)?.shortTitle ?? ''
                      return `${st} ${p.title}`.toLowerCase().includes(q)
                    })
                    .slice(0, 30)
                    .map(p => {
                      const st = zoteroByDocId.get(p.id)?.shortTitle
                      return (
                        <button key={p.id} type="button" role="menuitem" onClick={() => addRow(p.id)}>
                          {st && <span className="matrix-short-pill">{st}</span>}
                          <b>{p.title}</b>
                        </button>
                      )
                    })}
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>

      {/* Inline forms: New Matrix, New Column, Edit Column */}
      {creatingMatrix && (
        <form
          className="ws-inline-form"
          onSubmit={e => {
            e.preventDefault()
            createNewMatrix()
          }}
        >
          <input
            value={newMatrixName}
            onChange={e => setNewMatrixName(e.target.value)}
            placeholder={t('New matrix name (e.g. 3DGS Benchmarks)')}
            autoFocus
          />
          <button type="submit" className="primary ico" disabled={!newMatrixName.trim()} title={t('Create')} aria-label={t('Create')}><Glyph name="check" /></button>
          <button type="button" onClick={() => setCreatingMatrix(false)} className="ico" title={t('Cancel')} aria-label={t('Cancel')}><Glyph name="close" /></button>
        </form>
      )}

      {addingCol && (
        <form
          className="ws-inline-form"
          onSubmit={e => {
            e.preventDefault()
            addColumn()
          }}
        >
          <input value={colLabel} onChange={e => setColLabel(e.target.value)} placeholder={t('Column name (e.g. Memory)')} autoFocus />
          <input value={colHint} onChange={e => setColHint(e.target.value)} placeholder={t('AI extraction hint (optional)')} />
          <button type="submit" className="primary ico" disabled={!colLabel.trim()} title={t('Add')} aria-label={t('Add')}><Glyph name="check" /></button>
          <button type="button" onClick={() => setAddingCol(false)} className="ico" title={t('Cancel')} aria-label={t('Cancel')}><Glyph name="close" /></button>
        </form>
      )}

      {editingCol && (
        <form
          className="ws-inline-form"
          onSubmit={e => {
            e.preventDefault()
            saveColumnEdit()
          }}
        >
          <input
            value={editingCol.label}
            onChange={e => setEditingCol({ ...editingCol, label: e.target.value })}
            placeholder={t('Column name')}
            autoFocus
          />
          <input
            value={editingCol.hint}
            onChange={e => setEditingCol({ ...editingCol, hint: e.target.value })}
            placeholder={t('AI extraction hint (optional)')}
          />
          <button type="submit" className="primary ico" disabled={!editingCol.label.trim()} title={t('Save')} aria-label={t('Save')}><Glyph name="check" /></button>
          <button type="button" onClick={() => moveColumn(editingCol.key, -1)} title={t('Move left')}>
            ←
          </button>
          <button type="button" onClick={() => moveColumn(editingCol.key, 1)} title={t('Move right')}>
            →
          </button>
          {matrix.columns.length > 1 && (
            <button type="button" className="danger ico" onClick={() => deleteColumn(editingCol.key)} title={t('Delete')} aria-label={t('Delete')}><Glyph name="trash" /></button>
          )}
          <button type="button" onClick={() => setEditingCol(null)} className="ico" title={t('Cancel')} aria-label={t('Cancel')}><Glyph name="close" /></button>
        </form>
      )}

      {error && <div className="prompt-status err">{error}</div>}
      {notice && <div className="prompt-status ok">{notice}</div>}

      {/* Data Grid (Table) or Spacious Comparison Cards */}
      {viewMode === 'cards' ? (
        <div className="matrix-cards-wrap">
          {visibleRows.length === 0 ? (
            <div className="matrix-empty">
              {matrix.rows.length === 0
                ? t('Add papers from your library to build an AI Literature Matrix.')
                : t('No papers match this filter.')}
            </div>
          ) : (
            <div className="matrix-cards-grid">
              {visibleRows.map(row => {
                const busy = extracting.has(row.paperId)
                const isSel = selectedIds.has(row.paperId)
                return (
                  <article key={row.paperId} className={`matrix-card${isSel ? ' is-selected' : ''}`}>
                    <div className="matrix-card-head">
                      <input
                        type="checkbox"
                        checked={isSel}
                        onChange={() =>
                          setSelectedIds(prev => {
                            const next = new Set(prev)
                            if (next.has(row.paperId)) next.delete(row.paperId)
                            else next.add(row.paperId)
                            return next
                          })
                        }
                        aria-label={row.title}
                      />
                      <div className="matrix-paper-meta">
                        <div className="matrix-paper-badges">
                          {row.shortTitle && <span className="matrix-short-pill">{row.shortTitle}</span>}
                          {row.year && <span className="matrix-year">{row.year}</span>}
                        </div>
                        <button type="button" className="matrix-paper-link" onClick={() => onOpenPaper(row.paperId)} lang="en">
                          {row.title}
                        </button>
                      </div>
                      <div className="matrix-card-tools">
                        <button
                          type="button"
                          className="ann-card-icon-btn"
                          disabled={busy}
                          onClick={() => void extractRow(row.paperId, matrix.columns)}
                          title={t('Extract row with AI')}
                        >
                          {busy ? '…' : '✦'}
                        </button>
                        <button
                          type="button"
                          className="ann-card-icon-btn danger"
                          onClick={() => removeRows(new Set([row.paperId]))}
                          title={t('Remove')}
                        >
                          <CloseIcon size={12} />
                        </button>
                      </div>
                    </div>
                    <dl className="matrix-card-fields">
                      {matrix.columns.map(col => {
                        const cell = row.cells[col.key]
                        const val = cell?.value ?? ''
                        const ev = cell?.evidence ?? ''
                        const url = extractUrl(val)
                        return (
                          <div key={col.key} className="matrix-card-field">
                            <dt>{col.label}</dt>
                            <dd>
                              {busy ? (
                                <span className="matrix-cell-shimmer" />
                              ) : url ? (
                                <button
                                  type="button"
                                  className="matrix-url-chip"
                                  onClick={() => void api.openExternalUrl(url).catch(() => {})}
                                >
                                  <span>{shortUrlLabel(url)}</span>
                                  <ExternalIcon />
                                </button>
                              ) : val && val.trim() !== '—' ? (
                                <span>{val}</span>
                              ) : (
                                <span className="matrix-cell-empty">—</span>
                              )}
                              {ev && (
                                <button
                                  type="button"
                                  className="cite-chip matrix-ev"
                                  onClick={() => onOpenPaper(row.paperId, ev)}
                                >
                                  {ev}
                                </button>
                              )}
                            </dd>
                          </div>
                        )
                      })}
                    </dl>
                    <div className="matrix-card-foot">
                      <div className="matrix-rating-cell">
                        {[1, 2, 3, 4, 5].map(n => (
                          <button
                            key={n}
                            type="button"
                            className={`matrix-star${row.rating >= n ? ' on' : ''}`}
                            onClick={() => setRating(row.paperId, n)}
                            aria-label={`${n} stars`}
                          >
                            ★
                          </button>
                        ))}
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </div>
      ) : (
      <div className="matrix-table-wrap">
        <table
          className="matrix-table"
          style={{ width: `${260 + matrix.columns.length * 224 + 98 + 68}px` }}
        >
          <colgroup>
            <col style={{ width: '260px' }} />
            {matrix.columns.map(col => (
              <col key={col.key} style={{ width: '224px' }} />
            ))}
            <col style={{ width: '98px' }} />
            <col style={{ width: '68px' }} />
          </colgroup>
          <thead>
            <tr>
              <th className="matrix-col-paper matrix-sticky-col">
                <div className="matrix-th-inner">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={() => {
                      if (allVisibleSelected) setSelectedIds(new Set())
                      else setSelectedIds(new Set(visibleRows.map(r => r.paperId)))
                    }}
                    aria-label={t('Select all')}
                  />
                  <button type="button" className="matrix-sort-btn" onClick={() => toggleSort('__paper')}>
                    {t('Paper')}
                    {sort?.key === '__paper' && <span>{sort.dir === 'asc' ? ' ↑' : ' ↓'}</span>}
                  </button>
                  <button type="button" className="matrix-sort-year" onClick={() => toggleSort('__year')} title={t('Sort by year')}>
                    {t('Year')}
                    {sort?.key === '__year' && <span>{sort.dir === 'asc' ? '↑' : '↓'}</span>}
                  </button>
                </div>
              </th>
              {matrix.columns.map(col => (
                <th key={col.key} title={col.hint || undefined}>
                  <div className="matrix-th-inner">
                    <button type="button" className="matrix-sort-btn" onClick={() => toggleSort(col.key)}>
                      {col.label}
                      {sort?.key === col.key && <span>{sort.dir === 'asc' ? ' ↑' : ' ↓'}</span>}
                    </button>
                    <button
                      type="button"
                      className="matrix-col-gear"
                      onClick={() => setEditingCol(col)}
                      title={t('Edit or reorder column')}
                      aria-label={t('Edit or reorder column')}
                    >
                      ⋯
                    </button>
                  </div>
                </th>
              ))}
              <th className="matrix-col-rating">
                <button type="button" className="matrix-sort-btn" onClick={() => toggleSort('__rating')}>
                  {t('Rating')}
                  {sort?.key === '__rating' && <span>{sort.dir === 'asc' ? ' ↑' : ' ↓'}</span>}
                </button>
              </th>
              <th className="matrix-col-act" />
            </tr>
          </thead>
          <tbody>
            {visibleRows.length === 0 ? (
              <tr>
                <td colSpan={matrix.columns.length + 3} className="matrix-empty">
                  {matrix.rows.length === 0
                    ? t('Add papers from your library to build an AI Literature Matrix.')
                    : t('No papers match this filter.')}
                </td>
              </tr>
            ) : (
              visibleRows.map(row => {
                const busy = extracting.has(row.paperId)
                const isSel = selectedIds.has(row.paperId)
                return (
                  <tr key={row.paperId} className={`${isSel ? 'is-selected' : ''}${busy ? ' is-busy' : ''}`}>
                    <td className="matrix-paper-cell matrix-sticky-col">
                      <div className="matrix-paper-row">
                        <input
                          type="checkbox"
                          checked={isSel}
                          onChange={() =>
                            setSelectedIds(prev => {
                              const next = new Set(prev)
                              if (next.has(row.paperId)) next.delete(row.paperId)
                              else next.add(row.paperId)
                              return next
                            })
                          }
                          aria-label={row.title}
                        />
                        <div className="matrix-paper-meta">
                          <div className="matrix-paper-badges">
                            {row.shortTitle && <span className="matrix-short-pill">{row.shortTitle}</span>}
                            {row.year && <span className="matrix-year">{row.year}</span>}
                          </div>
                          <button type="button" className="matrix-paper-link" onClick={() => onOpenPaper(row.paperId)} lang="en">
                            {row.title}
                          </button>
                        </div>
                      </div>
                    </td>
                    {matrix.columns.map(col => {
                      const cell = row.cells[col.key]
                      const val = cell?.value ?? ''
                      const ev = cell?.evidence ?? ''
                      const conf = cell?.confidence ?? ''
                      const isEditing = editingCell?.paperId === row.paperId && editingCell.colKey === col.key
                      const url = !isEditing ? extractUrl(val) : null
                      return (
                        <td
                          key={col.key}
                          className={`matrix-cell${isEditing ? ' editing' : ''}`}
                          onClick={() => {
                            if (!isEditing) setEditingCell({ paperId: row.paperId, colKey: col.key, draft: val })
                          }}
                        >
                          {isEditing ? (
                            <textarea
                              rows={3}
                              autoFocus
                              value={editingCell.draft}
                              onChange={e => setEditingCell({ ...editingCell, draft: e.target.value })}
                              onBlur={() => commitCellEdit(row.paperId, col.key, editingCell.draft)}
                              onKeyDown={e => {
                                if (e.key === 'Escape') {
                                  e.preventDefault()
                                  setEditingCell(null)
                                } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                                  e.preventDefault()
                                  commitCellEdit(row.paperId, col.key, editingCell.draft)
                                }
                              }}
                            />
                          ) : (
                            <div className="matrix-cell-view">
                              {busy ? (
                                <span className="matrix-cell-shimmer" />
                              ) : url ? (
                                <button
                                  type="button"
                                  className="matrix-url-chip"
                                  onClick={e => {
                                    e.stopPropagation()
                                    void api.openExternalUrl(url).catch(() => {})
                                  }}
                                  title={url}
                                >
                                  <span>{shortUrlLabel(url)}</span>
                                  <ExternalIcon />
                                </button>
                              ) : val && val.trim() !== '—' ? (
                                <p className="matrix-cell-text">{val}</p>
                              ) : (
                                <span className="matrix-cell-empty">—</span>
                              )}
                              {(ev || (conf && conf !== 'low' && val && val.trim() !== '—')) && (
                                <div className="matrix-cell-foot">
                                  {ev && (
                                    <button
                                      type="button"
                                      className="cite-chip matrix-ev"
                                      onClick={e => {
                                        e.stopPropagation()
                                        onOpenPaper(row.paperId, ev)
                                      }}
                                      title={t('Jump to source evidence')}
                                    >
                                      {ev}
                                    </button>
                                  )}
                                  {conf && val && val.trim() !== '—' && (
                                    <span
                                      className={`matrix-conf conf-${conf}`}
                                      title={
                                        conf === 'high'
                                          ? t('Explicitly reported in paper')
                                          : conf === 'medium'
                                            ? t('Synthesized across sections')
                                            : t('Not reported / low confidence')
                                      }
                                    />
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                      )
                    })}
                    <td className="matrix-rating-cell">
                      {[1, 2, 3, 4, 5].map(n => (
                        <button
                          key={n}
                          type="button"
                          className={`matrix-star${row.rating >= n ? ' on' : ''}`}
                          onClick={() => setRating(row.paperId, n)}
                          aria-label={`${n} stars`}
                        >
                          ★
                        </button>
                      ))}
                    </td>
                    <td className="matrix-act-cell">
                      <button
                        type="button"
                        className="ann-card-icon-btn"
                        disabled={busy}
                        onClick={() => void extractRow(row.paperId, matrix.columns)}
                        title={t('Extract row with AI')}
                        aria-label={t('Extract row with AI')}
                      >
                        {busy ? '…' : '✦'}
                      </button>
                      <button
                        type="button"
                        className="ann-card-icon-btn danger"
                        onClick={() => removeRows(new Set([row.paperId]))}
                        title={t('Remove')}
                        aria-label={t('Remove')}
                      >
                        <CloseIcon size={12} />
                      </button>
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>
      )}
    </section>
  )
}
