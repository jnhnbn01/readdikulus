import { Glyph, type GlyphName } from './Glyph'
import { useEffect, useRef, useState } from 'react'
import { api, errorText, patchFor, settingsFor, slotOf, type LlmBackup, type LlmConfig, type LlmSettings, type LlmStatus, type ModelOption, type Preset, type Provider, type RoleOrMain } from './api'
import { Logo, type LogoId } from './logos'
import { isMac } from './platform'
import { ChevronDownIcon, ChevronRightIcon } from './Icons'
import { tError, t, tx, useT } from './i18n'

const PROVIDERS: { id: Provider; name: string; sub: string; logo: LogoId }[] = [
  { id: 'claude-code', name: 'Claude CLI', sub: 'Your Claude CLI login', logo: 'claude' },
  { id: 'codex', name: 'Codex CLI', sub: 'Your ChatGPT login in Codex CLI', logo: 'codex' },
  { id: 'antigravity', name: 'Antigravity CLI', sub: 'Your Google login in Antigravity CLI', logo: 'gemini' },
  { id: 'anthropic', name: 'Anthropic API', sub: 'Your Anthropic API key', logo: 'anthropic' },
  { id: 'gemini', name: 'Google Gemini', sub: 'Your Google AI Studio API key', logo: 'gemini' },
  { id: 'openai', name: 'OpenAI-compatible', sub: 'OpenAI, OpenRouter, DeepSeek, Ollama, or any URL', logo: 'openai' },
]

const OPENGATEWAY = 'opengateway'

/** What a model can be picked for. The first is used wherever nothing of its own is picked. */
const ROLES: { id: RoleOrMain; name: string; sub: string; icon: GlyphName }[] = [
  { id: '', name: 'Default', sub: 'Used for everything without a model of its own.', icon: 'cards' },
  { id: 'ask', name: 'Questions', sub: 'The AI chat, notes made from answers, and explanations of selected text.', icon: 'spark' },
  { id: 'translate', name: 'Translation', sub: 'Paper translation and the glossary.', icon: 'translate' },
  { id: 'guide', name: 'Guide and roadmap', sub: 'The reading guide, roadmaps and summaries.', icon: 'guide' },
  { id: 'code', name: 'Code', sub: "Finding a paper's code and linking it to the text.", icon: 'code' },
  { id: 'research', name: 'Research', sub: 'The AI finder, comparisons, surveys and experiment plans.', icon: 'search' },
]

/** Icons only: what the model below is for. A dot marks the ones with a model of their own. */
function RoleTabs({ value, settings, onChange }: { value: RoleOrMain; settings: LlmSettings; onChange: (role: RoleOrMain) => void }) {
  useT()
  return (
    <div className="seg-control role-tabs" role="radiogroup" aria-label={t('What the model is for')}>
      {ROLES.map(r => (
        <button key={r.id || 'main'} type="button" role="radio" aria-checked={value === r.id} className={`icon-seg${value === r.id ? ' on' : ''}`} title={t(r.name)} aria-label={t(r.name)} onClick={() => onChange(r.id)}>
          <Glyph name={r.icon} size={15} />
          {r.id && settings.roles?.[r.id] && <i className="role-own" aria-hidden="true" />}
        </button>
      ))}
    </div>
  )
}

const PRESET_LOGO: Record<string, LogoId> = {
  opengateway: 'opengateway',
  openai: 'openai',
  openrouter: 'openrouter',
  deepseek: 'deepseek',
  gemini: 'gemini',
  ollama: 'ollama',
  custom: 'custom',
}

function logoOf(provider: Provider, preset: string): LogoId {
  if (provider === 'openai') return PRESET_LOGO[preset] ?? 'custom'
  return PROVIDERS.find(p => p.id === provider)?.logo ?? 'custom'
}

/** Logo for a specific active model (infers brand from model id first, then falls back to provider). */
export function modelLogo(m: { provider: Provider; preset: string; model: string } | null | undefined): LogoId {
  if (!m) return 'custom'
  const id = m.model.trim().toLowerCase()
  if (id) {
    if (id.includes('claude') || id === 'sonnet' || id === 'opus' || id === 'haiku') return 'claude'
    if (id.includes('gemini') || id.includes('orchestrator')) return 'gemini'
    if (id.includes('deepseek')) return 'deepseek'
    if (id.includes('codex')) return m.provider === 'codex' ? 'codex' : 'openai'
    if (id.includes('gpt') || /^o[134](-|$|\.)/.test(id)) return m.provider === 'codex' ? 'codex' : 'openai'
    if (id.includes('llama') || id.includes('qwen') || id.includes('mistral')) {
      return m.provider === 'openai' && m.preset === 'ollama' ? 'ollama' : logoOf(m.provider, m.preset)
    }
  }
  return logoOf(m.provider, m.preset)
}

export type EffortLevel = '' | 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

const EFFORT_ORDER: EffortLevel[] = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
const EFFORT_LABELS: Record<EffortLevel, string> = {
  '': 'Default',
  none: 'None',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
}

/** Splits an effort-suffixed model id (e.g. `gemini-4-neon-high`) into base model + effort. */
function splitEffortSuffix(id: string): { base: string; effort: EffortLevel } {
  const m = id.match(/^(.+)-(none|low|medium|high|xhigh|max)$/i)
  if (!m || !m[1] || !m[2]) return { base: id, effort: '' }
  return { base: m[1], effort: m[2].toLowerCase() as EffortLevel }
}

/** Strips trailing `(Low)` / `(High)` / `(XHigh)` etc. from display names when grouping models. */
function stripEffortLabel(name: string): string {
  return name.replace(/\s*\((None|Low|Medium|High|XHigh|Max)\)\s*$/i, '').trim()
}

type GroupedModel = ModelOption & { efforts: EffortLevel[] }

function defaultEffortsFor(provider: Provider, modelId: string): EffortLevel[] {
  const lower = modelId.toLowerCase()
  if (provider === 'claude-code') return ['low', 'medium', 'high', 'xhigh', 'max']
  if (provider === 'codex') return ['low', 'medium', 'high', 'xhigh']
  if (provider === 'antigravity') {
    if (lower === 'gemini-4-neon' || lower === 'gemini-4-hydrogen' || lower === 'gemini-helium') return ['low', 'medium', 'high', 'xhigh']
    if (lower === 'gemini-4-carbon' || lower === 'claude-sonnet-5-5' || lower === 'claude-opus-5-5') return ['low', 'medium', 'high']
    if (!lower) return ['low', 'medium', 'high', 'xhigh']
    return ['low', 'medium', 'high']
  }
  if (provider === 'gemini') {
    if (lower.startsWith('gemini-2.5-pro')) return ['low', 'medium', 'high', 'xhigh']
    if (lower.startsWith('gemini-2.5-')) return ['none', 'low', 'medium', 'high']
    return []
  }
  if (provider === 'anthropic') {
    if (/(sonnet|opus|haiku)-[5-9]/.test(lower)) return ['low', 'medium', 'high', 'xhigh', 'max']
    if (lower.includes('sonnet') || lower.includes('opus')) return ['none', 'low', 'medium', 'high', 'max']
    return []
  }
  if (provider === 'openai') {
    if (lower.includes('o1') || lower.includes('o3') || lower.includes('o4') || lower.includes('gpt-5') || lower.includes('codex')) {
      return ['low', 'medium', 'high', 'xhigh']
    }
    return []
  }
  return []
}

/** `want` if the model takes it, else the nearest level below, else its lowest; empty when it takes none. */
function nearestEffort(want: EffortLevel, allowed: EffortLevel[]): EffortLevel {
  if (!want || allowed.includes(want)) return want
  const at = EFFORT_ORDER.indexOf(want)
  return allowed.filter(e => EFFORT_ORDER.indexOf(e) < at).pop() ?? allowed[0] ?? ''
}

/** The levels to show: also the one in use, when a model list still loading doesn't have it. */
const withCurrent = (efforts: EffortLevel[], current: EffortLevel): EffortLevel[] =>
  !current || efforts.includes(current) ? efforts : EFFORT_ORDER.filter(e => e === current || efforts.includes(e))

/**
 * Deduplicates `Model × Effort` variants (such as `gemini-4-neon-low/medium/high/xhigh`) into
 * clean base model choices with their supported effort levels attached.
 */
function groupModels(provider: Provider, known: ModelOption[], listed: ModelOption[]): GroupedModel[] {
  const byBase = new Map<string, GroupedModel>()
  const order: string[] = []
  const collapseSuffix = provider === 'antigravity'

  const ingest = (m: ModelOption, fromKnown: boolean) => {
    const { base, effort } = collapseSuffix && m.id ? splitEffortSuffix(m.id) : { base: m.id, effort: '' as EffortLevel }
    const cleanName = m.name ? (collapseSuffix ? stripEffortLabel(m.name) : m.name) : undefined
    let entry = byBase.get(base)
    if (!entry) {
      entry = {
        id: base,
        name: cleanName,
        note: m.note,
        efforts: [],
      }
      byBase.set(base, entry)
      order.push(base)
    } else {
      if (!entry.name && cleanName) entry.name = cleanName
      if (!entry.note && m.note) entry.note = m.note
      if (fromKnown && cleanName) entry.name = cleanName
    }
    for (const e of [effort, ...((m.efforts ?? []) as EffortLevel[])]) {
      if (e && !entry.efforts.includes(e)) entry.efforts.push(e)
    }
  }

  for (const m of known) ingest(m, true)
  for (const m of listed) ingest(m, false)

  return order.map(id => {
    const entry = byBase.get(id)!
    // Antigravity lists a model once per level, so one listed without any takes none.
    const none = collapseSuffix && !!id && listed.some(m => m.id === id)
    const efforts = entry.efforts.length || none
      ? EFFORT_ORDER.filter(e => entry.efforts.includes(e))
      : defaultEffortsFor(provider, entry.id)
    return { ...entry, efforts }
  })
}

function effortLabel(effort: string): string {
  const key = effort.toLowerCase() as EffortLevel
  return key in EFFORT_LABELS ? t(EFFORT_LABELS[key]) : effort
}

/** Key and model slot, as in Rust: `claude-code`, `codex`, `antigravity`, `anthropic`, `gemini`, or `openai:<preset>`. */
function slotKey(provider: Provider, preset: string): string {
  return provider === 'openai' ? `openai:${preset}` : provider
}

/** Models offered before any list loads, by slot. The first one is the default when none is picked. */
const KNOWN: Record<string, ModelOption[]> = {
  // Claude CLI's aliases follow its newest model of each family; names show the current one.
  'claude-code': [
    { id: 'sonnet', name: 'Claude Sonnet 5.6', note: 'Balanced. Good for most papers' },
    { id: 'opus', name: 'Claude Opus 5.6', note: 'Most capable. Slower and uses more of your plan' },
    { id: 'haiku', name: 'Claude Haiku 5.5', note: 'Fastest and lightest on your plan' },
  ],
  codex: [
    { id: '', name: 'Codex default', note: 'The model Codex CLI picks for your login' },
    { id: 'gpt-5.4', name: 'GPT-5.4', note: 'Frontier general reasoning model' },
    { id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex', note: 'Fast and accurate Codex flagship' },
    { id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex', note: 'Balanced Codex model' },
    { id: 'o3', name: 'o3', note: 'Deep reasoning for dense math and proofs' },
    { id: 'o4-mini', name: 'o4-mini', note: 'Fast and lightweight reasoning' },
  ],
  antigravity: [
    { id: '', name: 'Antigravity default', note: 'The model Antigravity CLI picks for your login' },
    { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', note: 'Fast and efficient for paper translation' },
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon', note: 'Frontier reasoning for dense math and proofs' },
    { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', note: 'Long-horizon frontier model' },
    { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', note: 'Claude Sonnet via Antigravity CLI' },
    { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', note: 'Claude Opus via Antigravity CLI' },
  ],
  anthropic: [
    { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6', note: 'Balanced. Good for most papers' },
    { id: 'claude-opus-5-6', name: 'Claude Opus 5.6', note: 'Most capable. Costs more per paper' },
    { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', note: 'Fastest and cheapest' },
  ],
  gemini: [
    { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', note: 'Fast and balanced for most papers' },
    { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', note: 'Most capable for dense math and reasoning' },
    { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash-Lite', note: 'Fastest and lowest cost' },
    { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash', note: 'Previous fast generation' },
  ],
  'openai:opengateway': [
    { id: 'anthropic/claude-sonnet-5-5', name: 'Claude Sonnet 5.5', note: 'Balanced. Good for most papers' },
    { id: 'openai/gpt-5.5', name: 'GPT-5.5', note: 'OpenAI. Costs more per paper' },
    { id: 'google/gemini-3.5-flash', name: 'Gemini 3.5 Flash', note: 'Fast and lower cost' },
    { id: 'deepseek/deepseek-v4.1-flash-ultrafast', name: 'DeepSeek V4.1 Flash Ultrafast', note: 'Fastest and cheapest' },
  ],
}

/** The model in effect: the saved one, or the default for backends that have one. */
function effectiveModel(slot: string, saved: string): string {
  return saved || (slot === 'codex' || slot === 'antigravity' ? '' : KNOWN[slot]?.[0]?.id ?? '')
}

/** Normalizes a saved (model, effort) pair, splitting legacy suffixed Antigravity ids cleanly. */
function resolveModelAndEffort(provider: Provider, savedModel: string, savedEffort: string): { baseModel: string; effort: EffortLevel } {
  if (provider === 'antigravity' && savedModel) {
    const split = splitEffortSuffix(savedModel)
    if (split.effort) {
      return { baseModel: split.base, effort: (savedEffort || split.effort) as EffortLevel }
    }
  }
  return { baseModel: savedModel, effort: (savedEffort || '') as EffortLevel }
}

/** Short name of a model for the header, sidebar and dialog. */
function modelName(m: { provider: Provider; preset: string; model: string; effort?: string }): string {
  const { baseModel } = resolveModelAndEffort(m.provider, m.model, m.effort ?? '')
  const known = KNOWN[slotKey(m.provider, m.preset)]?.find(k => k.id === baseModel)
  if (known?.name) return t(known.name)
  if (baseModel) return baseModel
  if (m.provider === 'codex') return t('Codex default')
  if (m.provider === 'antigravity') return t('Antigravity default')
  return t('No model picked')
}

/** Compact reasoning-effort pill picker shared by QuickModelMenu and ModelDialog. */
function EffortPills({
  efforts,
  value,
  compact,
  onChange,
}: {
  efforts: EffortLevel[]
  value: EffortLevel
  compact?: boolean
  onChange: (effort: EffortLevel) => void
}) {
  useT()
  if (efforts.length === 0) return null
  const choices: EffortLevel[] = ['', ...efforts]
  return (
    <div className={`effort-pills${compact ? ' compact' : ''}`} role="radiogroup" aria-label={t('Reasoning effort')}>
      {choices.map(level => {
        const on = value === level
        return (
          <button
            key={level || 'default'}
            type="button"
            role="radio"
            aria-checked={on}
            className={`effort-pill${on ? ' on' : ''}`}
            onClick={() => onChange(level)}
          >
            {effortLabel(level)}
          </button>
        )
      })}
    </div>
  )
}

/** Compact header dropdown for 1-click model & reasoning effort switching, for each kind of work. */
export function QuickModelMenu({
  status,
  role: active,
  onOpenSettings,
  onChanged,
}: {
  status: LlmStatus | null
  /** What the AI on screen does: the menu opens on its model. */
  role: RoleOrMain
  onOpenSettings: () => void
  onChanged: () => void
}) {
  useT()
  const [open, setOpen] = useState(false)
  const [role, setRole] = useState<RoleOrMain>(active)
  const [config, setConfig] = useState<LlmConfig | null>(null)
  const [listed, setListed] = useState<{ slot: string; models: ModelOption[] }>({ slot: '', models: [] })
  const [loading, setLoading] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  // The settings with every pick so far, saved or not, so a quick second pick builds on the first.
  const latest = useRef<LlmSettings | null>(null)
  const queue = useRef<Promise<unknown>>(Promise.resolve())

  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  useEffect(() => setRole(active), [active, open])

  const show = (cfg: LlmConfig) => {
    latest.current = cfg.settings
    setConfig(cfg)
  }
  useEffect(() => {
    if (!open) return
    let live = true
    void queue.current
      .then(() => api.llmSettings())
      .then(cfg => live && show(cfg))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [open])

  const s = config && settingsFor(config.settings, role)
  const slot = s ? slotOf(s) : ''
  useEffect(() => {
    if (!open || !slot || slot === 'claude-code') return setLoading(false)
    let live = true
    setLoading(true)
    api
      .llmModels(role)
      .then(models => live && setListed({ slot, models }))
      .catch(() => {})
      .finally(() => live && setLoading(false))
    return () => {
      live = false
    }
    // Roles on the same backend have the same list.
  }, [open, slot])

  const shown = status?.backup ?? status
  const now = shown ? resolveModelAndEffort(shown.provider, shown.model, shown.effort ?? '').effort : ''
  const warn = status?.problem && !status.backup

  const picked = s ? resolveModelAndEffort(s.provider, effectiveModel(slot, s.models[slot] ?? ''), s.efforts?.[slot] ?? '') : null
  const options = s ? groupModels(s.provider, KNOWN[slot] ?? [], listed.slot === slot ? listed.models : []) : []
  if (s && picked?.baseModel && !options.some(o => o.id === picked.baseModel)) {
    options.unshift({ id: picked.baseModel, efforts: defaultEffortsFor(s.provider, picked.baseModel) })
  }
  const efforts = picked ? withCurrent(options.find(o => o.id === picked.baseModel)?.efforts ?? [], picked.effort) : []

  const save = (next: LlmSettings) => {
    latest.current = next
    setConfig(c => c && { ...c, settings: next })
    queue.current = queue.current
      .then(() => api.llmSetSettings(next))
      .catch(() => api.llmSettings())
      .then(cfg => {
        if (latest.current === next) show(cfg)
        onChanged()
      })
      .catch(() => {})
  }
  const pick = (model: string, effort: EffortLevel) => {
    const base = latest.current
    if (!base) return
    const mine = settingsFor(base, role)
    const at = slotOf(mine)
    save(patchFor(base, role, { models: { ...mine.models, [at]: model.trim() }, efforts: { ...mine.efforts, [at]: effort } }))
  }

  const own = !!role && !!config?.settings.roles?.[role]
  return (
    <div className="quick-model" ref={box}>
      <button
        className={`bar-link quick-model-btn${warn ? ' warn' : ''}`}
        onClick={() => setOpen(o => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('Switch model')}
      >
        {shown && <Logo id={modelLogo(shown)} size={13} />}
        <span className="quick-model-label">{shown ? modelName(shown) : t('Model')}</span>
        {now && <span className="quick-effort-badge">{effortLabel(now)}</span>}
        <ChevronDownIcon size={12} className="caret" />
      </button>
      {open && config && s && picked && (
        <div className="quick-model-menu" role="menu" data-tauri-drag-region="false">
          <RoleTabs value={role} settings={config.settings} onChange={setRole} />
          <div className="quick-model-head">
            <span>{t(ROLES.find(r => r.id === role)!.name)} · {backendName(slot, config.presets)}</span>
            {loading ? (
              <small>{t('Loading…')}</small>
            ) : own ? (
              <button type="button" className="link" onClick={() => latest.current && role && save(withoutRole(latest.current, role))}>{t('Use the default')}</button>
            ) : (
              role && <small>{t('Same as the default')}</small>
            )}
          </div>
          <div className="quick-model-list">
            {options.map(m => {
              const on = m.id === picked.baseModel
              return (
                <button key={m.id || 'default'} role="menuitemradio" aria-checked={on} className={on ? 'on' : ''} onClick={() => pick(m.id, nearestEffort(picked.effort, m.efforts))}>
                  <Logo id={modelLogo({ provider: s.provider, preset: s.preset, model: m.id })} size={13} />
                  <span className="qm-name">{m.name ? t(m.name) : m.id}</span>
                  {on && <span className="qm-chk" aria-hidden="true">✓</span>}
                </button>
              )
            })}
            {!loading && options.length === 0 && (
              <div className="qm-empty">{t('No models available yet')}</div>
            )}
          </div>
          {efforts.length > 0 && (
            <div className="qm-effort">
              <span className="qm-effort-label">{t('Reasoning effort')}</span>
              <EffortPills efforts={efforts} value={picked.effort} compact onChange={level => pick(picked.baseModel, level)} />
            </div>
          )}
          <button
            className="quick-model-more"
            role="menuitem"
            onClick={() => {
              setOpen(false)
              onOpenSettings()
            }}
          >
            {t('Model settings…')}
          </button>
        </div>
      )}
    </div>
  )
}

/** `s` with `role` back on the main choice. */
function withoutRole(s: LlmSettings, role: Exclude<RoleOrMain, ''>): LlmSettings {
  const roles = { ...s.roles }
  delete roles[role]
  return { ...s, roles }
}

function backendName(slot: string, presets: Preset[]): string {
  return t(PROVIDERS.find(p => p.id !== 'openai' && p.id === slot)?.name ?? presets.find(p => `openai:${p.id}` === slot)?.name ?? slot)
}

/** One line for the notice above the reader when the chosen backend can't run. */
export function ProblemNotice({ status, onOpen }: { status: LlmStatus; onOpen: () => void }) {
  useT()
  const shell = isMac ? 'Terminal' : 'PowerShell'
  const open = (
    <button className="notice-link" onClick={onOpen}>
      {t('Model settings')}
    </button>
  )
  const { provider, problem, label } = status
  let text: React.ReactNode = null
  if (provider === 'claude-code' && problem === 'missing') {
    text = isMac
      ? tx("Claude CLI isn't installed, so translation and AI search are off. In Terminal, run {install}, then {login}. Or pick another model in {open}.", {
          install: <code>curl -fsSL https://claude.ai/install.sh | bash</code>,
          login: <code>claude auth login</code>,
          open,
        })
      : tx("Claude CLI isn't installed, so translation and AI search are off. In PowerShell, run {install}, then {login}. Or pick another model in {open}.", {
          install: <code>irm https://claude.ai/install.ps1 | iex</code>,
          login: <code>claude auth login</code>,
          open,
        })
  } else if (provider === 'claude-code' && problem === 'logged-out') {
    text = tx("Claude CLI isn't logged in. Run {login} in {shell}. The app checks again when you come back to this window.", { login: <code>claude auth login</code>, shell })
  } else if (provider === 'codex' && problem === 'missing') {
    text = tx("Codex CLI isn't installed, so translation and AI search are off. Install the Codex CLI or the ChatGPT app, or pick another model in {open}.", { open })
  } else if (provider === 'codex' && problem === 'logged-out') {
    text = tx("Codex CLI isn't logged in. Run {login} in {shell}. The app checks again when you come back to this window.", { login: <code>codex login</code>, shell })
  } else if (provider === 'antigravity' && problem === 'missing') {
    text = tx("Antigravity CLI isn't installed, so translation and AI search are off. Install {install}, or pick another model in {open}.", {
      install: <code>agy</code>,
      open,
    })
  } else if (provider === 'antigravity' && problem === 'logged-out') {
    text = tx("Antigravity CLI isn't logged in. Run {login} in {shell}. The app checks again when you come back to this window.", { login: <code>agy login</code>, shell })
  } else if (problem === 'no-key') {
    text = tx('{label} needs an API key. Add it in {open}.', { label, open })
  } else if (problem === 'no-model') {
    text = tx('Pick a {label} model in {open}.', { label, open })
  } else if (problem === 'bad-url') {
    text = tx('Add the API address in {open}. It must start with https://.', { open })
  }
  return text ? <div className="notice claude-notice" role="status">{text}</div> : null
}

type Test = { state: 'idle' } | { state: 'running' } | { state: 'ok'; text: string } | { state: 'error'; text: string }

/** Custom frosted dropdown for picking the AI agent / provider (CLI or API, including OpenGateway). */
function AgentDropdown({
  provider,
  gateway,
  onPick,
}: {
  provider: Provider
  gateway: boolean
  onPick: (next: { provider: Provider; preset?: string }) => void
}) {
  useT()
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  type AgentEntry = {
    key: string
    group: 'cli' | 'api'
    logo: LogoId
    name: string
    sub: string
    badge?: string
    active: boolean
    select: () => void
  }

  const entries: AgentEntry[] = [
    ...PROVIDERS.map(p => ({
      key: p.id,
      group: (p.id === 'claude-code' || p.id === 'codex' || p.id === 'antigravity' ? 'cli' : 'api') as 'cli' | 'api',
      logo: p.logo,
      name: t(p.name),
      sub: t(p.sub),
      active: provider === p.id && !gateway,
      select: () => {
        if (p.id === 'openai' && gateway) onPick({ provider: 'openai', preset: 'openai' })
        else if (provider !== p.id || gateway) onPick({ provider: p.id })
      },
    })),
    {
      key: 'opengateway',
      group: 'api',
      logo: 'opengateway',
      name: 'OpenGateway',
      sub: t('One key for Claude, GPT, Gemini and more'),
      badge: 'opengateway.ai',
      active: gateway,
      select: () => {
        if (!gateway) onPick({ provider: 'openai', preset: OPENGATEWAY })
      },
    },
  ]

  const current = entries.find(e => e.active) ?? entries[0]!
  const cliEntries = entries.filter(e => e.group === 'cli')
  const apiEntries = entries.filter(e => e.group === 'api')

  return (
    <div className="field agent-dd" ref={wrap}>
      <span className="field-label" id="llm-agent-label">{t('Agent')}</span>
      <button
        type="button"
        className={`agent-dd-btn${open ? ' open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby="llm-agent-label"
        onClick={() => setOpen(o => !o)}
      >
        <span className="agent-dd-lead">
          <Logo id={current.logo} size={18} />
          <span className="agent-dd-texts">
            <b>{current.name}</b>
            <span className="agent-dd-sub">{current.sub}</span>
          </span>
        </span>
        <span className="agent-dd-trail">
          <span className="agent-dd-tag">{current.badge ?? (current.group === 'cli' ? 'CLI' : 'API')}</span>
          <svg className="agent-dd-chev" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4.5 6.2 8 9.8l3.5-3.6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </button>
      {open && (
        <div className="agent-dd-menu" role="listbox" aria-labelledby="llm-agent-label">
          <div className="agent-dd-group">{t('CLI Agents')}</div>
          {cliEntries.map(item => (
            <button
              key={item.key}
              type="button"
              role="option"
              aria-selected={item.active}
              className={`agent-dd-item${item.active ? ' on' : ''}`}
              onClick={() => {
                item.select()
                setOpen(false)
              }}
            >
              <Logo id={item.logo} size={18} />
              <span className="agent-dd-item-text">
                <b>{item.name}</b>
                <span>{item.sub}</span>
              </span>
              {item.active && (
                <svg className="model-check" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
          ))}
          <div className="agent-dd-group">{t('API Providers')}</div>
          {apiEntries.map(item => (
            <button
              key={item.key}
              type="button"
              role="option"
              aria-selected={item.active}
              className={`agent-dd-item${item.active ? ' on' : ''}`}
              onClick={() => {
                item.select()
                setOpen(false)
              }}
            >
              <Logo id={item.logo} size={18} />
              <span className="agent-dd-item-text">
                <b>
                  {item.name}
                  {item.badge && <span className="agent-dd-badge">{item.badge}</span>}
                </b>
                <span>{item.sub}</span>
              </span>
              {item.active && (
                <svg className="model-check" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Custom dropdown for OpenAI-compatible services (OpenAI, OpenRouter, DeepSeek, Ollama, Custom…). */
function PresetDropdown({
  presets,
  value,
  onPick,
}: {
  presets: Preset[]
  value: string
  onPick: (id: string) => void
}) {
  useT()
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const shown = presets.filter(p => p.id !== OPENGATEWAY)
  const current = shown.find(p => p.id === value) ?? shown[0]
  if (!current) return null

  return (
    <div className="field agent-dd" ref={wrap}>
      <span className="field-label" id="llm-preset">{t('Service')}</span>
      <button
        type="button"
        className={`agent-dd-btn compact${open ? ' open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby="llm-preset"
        onClick={() => setOpen(o => !o)}
      >
        <span className="agent-dd-lead">
          <Logo id={PRESET_LOGO[current.id] ?? 'custom'} size={16} />
          <b>{t(current.name)}</b>
        </span>
        <svg className="agent-dd-chev" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4.5 6.2 8 9.8l3.5-3.6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="agent-dd-menu" role="listbox" aria-labelledby="llm-preset">
          {shown.map(p => {
            const on = p.id === value
            return (
              <button
                key={p.id}
                type="button"
                role="option"
                aria-selected={on}
                className={`agent-dd-item compact${on ? ' on' : ''}`}
                onClick={() => {
                  if (!on) onPick(p.id)
                  setOpen(false)
                }}
              >
                <Logo id={PRESET_LOGO[p.id] ?? 'custom'} size={16} />
                <span className="agent-dd-item-text">
                  <b>{t(p.name)}</b>
                </span>
                {on && (
                  <svg className="model-check" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** Model settings: which backend, its key and model, and a test call. Every change saves at once. */
export function ModelDialog({ onClose, onChanged, embedded }: { onClose: () => void; onChanged: () => void; embedded?: boolean }) {
  useT()
  const [config, setConfig] = useState<LlmConfig | null>(null)
  const [status, setStatus] = useState<LlmStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [key, setKey] = useState('')
  const [role, setRole] = useState<RoleOrMain>('')
  const roleNow = useRef(role)
  roleNow.current = role
  const [baseUrl, setBaseUrl] = useState('')
  const [listed, setListed] = useState<ModelOption[]>([])
  const [listing, setListing] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [test, setTest] = useState<Test>({ state: 'idle' })
  const box = useRef<HTMLDivElement>(null)
  // The latest settings, including saves still in flight, so two quick changes (a field blur and
  // a click) never overwrite each other. Saves run one after another.
  const latest = useRef<LlmSettings | null>(null)
  const queue = useRef<Promise<unknown>>(Promise.resolve())

  const refresh = () => {
    const of = roleNow.current
    void api.llmStatus(of).then(st => roleNow.current === of && setStatus(st)).catch(() => {})
    onChanged()
  }
  const apply = (next: LlmConfig) => {
    latest.current = next.settings
    setConfig(next)
    setBaseUrl(next.settings.baseUrl)
    setTest({ state: 'idle' })
    refresh()
  }
  useEffect(() => {
    api.llmSettings().then(apply).catch(e => setError(errorText(e)))
    // Load once when the dialog opens.
  }, [])

  const pickRole = (next: RoleOrMain) => {
    roleNow.current = next
    setRole(next)
    setStatus(null)
    setKey('')
    setError(null)
    setTest({ state: 'idle' })
    void api.llmStatus(next).then(st => roleNow.current === next && setStatus(st)).catch(() => {})
  }

  // Escape closes only this dialog: listen first (capture) and stop it there, so the assistant
  // panel and the selection bubble underneath stay open.
  const closeRef = useRef<() => void>(() => {})
  useEffect(() => {
    if (embedded) return
    const key = (e: KeyboardEvent) => {
      // Escape in the model name field only closes that field.
      if (e.key === 'Escape' && !e.isComposing && !(e.target as Element | null)?.closest?.('.model-other')) {
        e.preventDefault()
        e.stopPropagation()
        closeRef.current()
      }
    }
    window.addEventListener('keydown', key, true)
    box.current?.focus()
    return () => window.removeEventListener('keydown', key, true)
  }, [embedded])

  const s = config ? settingsFor(config.settings, role) : undefined
  const slot = s ? slotOf(s) : ''
  const { baseModel: model, effort } = s ? resolveModelAndEffort(s.provider, s.models[slot] ?? '', s.efforts?.[slot] ?? '') : { baseModel: '', effort: '' as EffortLevel }
  /** The role has nothing of its own: it shows a switch, not the pickers. */
  const follows = !!role && !config?.settings.roles?.[role]
  const preset = config?.presets.find(p => p.id === s?.preset)
  // OpenGateway is an OpenAI-compatible service, but the dialog offers it as its own choice.
  const gateway = s?.provider === 'openai' && s.preset === OPENGATEWAY
  const isApi = s?.provider === 'anthropic' || s?.provider === 'gemini' || s?.provider === 'openai'
  const needsKey = s?.provider === 'anthropic' || s?.provider === 'gemini' || (s?.provider === 'openai' && (preset?.needsKey ?? true))
  const hint = config?.keyHints[slot]
  // Every service that takes a key has a page to create one, except a custom address.
  const keyPage = s?.provider === 'anthropic' || s?.provider === 'gemini' || (s?.provider === 'openai' && s.preset !== 'custom')

  // The model list: Codex reads its cache, Antigravity runs `agy models`, APIs query their endpoints.
  const canList =
    !!s &&
    (s.provider === 'codex' ||
      s.provider === 'antigravity' ||
      (isApi && (!needsKey || !!hint) && !(s.provider === 'openai' && s.preset === 'custom' && !s.baseUrl)))
  const listKey = s ? `${s.provider}|${s.preset}|${s.baseUrl}|${hint ?? ''}|${reload}` : ''
  useEffect(() => {
    setListed([])
    setListError(null)
    setListing(false)
    if (!canList || follows) return
    let live = true
    setListing(true)
    api
      .llmModels(role)
      .then(list => live && setListed(list))
      .catch(e => live && setListError(errorText(e)))
      .finally(() => live && setListing(false))
    return () => {
      live = false
    }
  }, [listKey, canList, follows])

  const store = (next: LlmSettings) => {
    latest.current = next
    setConfig(c => c && { ...c, settings: next })
    setError(null)
    queue.current = queue.current
      .then(() => api.llmSetSettings(next))
      // An answer to an earlier save must not undo a later pick.
      .then(cfg => latest.current === next && apply(cfg))
      .catch(e => {
        setError(errorText(e))
        return api.llmSettings().then(apply)
      })
      .catch(() => {})
  }
  const save = (patch: Partial<LlmSettings>) => latest.current && store(patchFor(latest.current, role, patch))
  const saveModelAndEffort = (nextModel: string, nextEffort: EffortLevel) => {
    if (!latest.current) return
    const base = settingsFor(latest.current, role)
    const at = slotOf(base)
    const cleanModel = nextModel.trim()
    const models = { ...base.models }
    const efforts = { ...(base.efforts ?? {}) }
    if (cleanModel) models[at] = cleanModel
    else delete models[at]
    if (nextEffort) efforts[at] = nextEffort
    else delete efforts[at]
    if ((base.models[at] ?? '') === cleanModel && (base.efforts?.[at] ?? '') === nextEffort) return
    save({ models, efforts })
  }
  const saveBaseUrl = (value: string) => {
    if (latest.current && value.trim() !== latest.current.baseUrl) save({ baseUrl: value.trim() })
  }
  // The typed fields save on blur, which doesn't happen when the dialog closes; save them first.
  const close = () => {
    if (latest.current?.provider === 'openai' && latest.current.preset === 'custom') saveBaseUrl(baseUrl)
    onClose()
  }
  closeRef.current = close
  const saveKey = (value: string) => {
    setError(null)
    queue.current = queue.current
      .then(() => api.llmSetKey(value, role))
      .then(next => {
        setKey('')
        apply(next)
      })
      .catch(e => setError(errorText(e)))
  }
  const runTest = () => {
    setTest({ state: 'running' })
    api
      .llmTest(role)
      .then(r => setTest({ state: 'ok', text: t('Works. Replied in {s} s', { s: (r.ms / 1000).toFixed(1) }) }))
      .catch(e => setTest({ state: 'error', text: errorText(e) }))
  }

  const body = (
    <>
      {!embedded && (
        <div className="modal-head">
          <h2 id="model-title">{t('Model')}</h2>
          <button className="modal-close" onClick={close} aria-label={t('Close')}>
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
          </button>
        </div>
      )}
      {embedded && <h3 className="settings-pane-title">{t('Model')}</h3>}
        <p className="modal-sub">{t('What runs translation, summaries, questions and the AI finder.')}</p>
        {config && (
          <div className="role-pick">
            <RoleTabs value={role} settings={config.settings} onChange={pickRole} />
            <span>
              <b>{t(ROLES.find(r => r.id === role)!.name)}</b>
              <span>{t(ROLES.find(r => r.id === role)!.sub)}</span>
            </span>
          </div>
        )}
        {status && <NowUsing status={status} />}
        {config && role && (
          <div className="settings-row role-follow">
            <div className="settings-row-info">
              <b>{t('Same as the default')}</b>
              <span>{t('Turn off to pick a model and reasoning effort just for this.')}</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={follows}
              className={`ui-switch${follows ? ' on' : ''}`}
              onClick={() => latest.current && store(follows ? patchFor(latest.current, role, {}) : withoutRole(latest.current, role))}
              aria-label={t('Same as the default')}
            >
              <span className="ui-switch-thumb" />
            </button>
          </div>
        )}
        {config && s && !follows && (
          <>
            <AgentDropdown
              provider={s.provider}
              gateway={gateway}
              onPick={patch => save(patch)}
            />

            {s.provider === 'openai' && !gateway && (
              <PresetDropdown
                presets={config.presets}
                value={s.preset}
                onPick={id => save({ preset: id })}
              />
            )}
            {s.provider === 'openai' && s.preset === 'custom' && (
              <div className="field">
                <label htmlFor="llm-base">{t('API address')}</label>
                <input
                  id="llm-base"
                  value={baseUrl}
                  placeholder="https://example.com/v1"
                  spellCheck={false}
                  onChange={e => setBaseUrl(e.target.value)}
                  onBlur={() => saveBaseUrl(baseUrl)}
                  onKeyDown={e => e.key === 'Enter' && !e.nativeEvent.isComposing && (e.target as HTMLInputElement).blur()}
                />
              </div>
            )}

            {isApi && needsKey && (
              <div className="field">
                <div className="field-head">
                  <label htmlFor="llm-key">{t('API key')}</label>
                  {!hint && keyPage && (
                    <button className="link" onClick={() => void api.llmOpenKeyPage(role).catch(e => setError(errorText(e)))}>
                      {gateway ? t('Get a key at opengateway.ai') : t('Get a key')}
                    </button>
                  )}
                </div>
                {hint ? (
                  <div className="key-saved">
                    <span>{tx('Saved key ending in {hint}', { hint: <code>{hint}</code> })}</span>
                    <button className="link ico" onClick={() => saveKey('')} title={t('Remove')} aria-label={t('Remove')}><Glyph name="trash" /></button>
                  </div>
                ) : (
                  <form
                    className="key-row"
                    onSubmit={e => {
                      e.preventDefault()
                      if (key.trim()) saveKey(key)
                    }}
                  >
                    <input id="llm-key" type="password" value={key} placeholder={t('Paste your API key')} autoComplete="off" spellCheck={false} onChange={e => setKey(e.target.value)} />
                    <button type="submit" disabled={!key.trim()} className="ico" title={t('Save')} aria-label={t('Save')}><Glyph name="check" /></button>
                  </form>
                )}
              </div>
            )}

            <ModelPicker
              key={`${role}|${slot}`}
              provider={s.provider}
              preset={s.preset}
              known={KNOWN[slot] ?? []}
              value={effectiveModel(slot, model)}
              effort={effort}
              listed={listed}
              listing={listing}
              listError={listError}
              waiting={isApi && !canList ? (needsKey && !hint ? t('Add your API key to see the models') : t('Add the API address to see the models')) : null}
              onReload={(isApi || s.provider === 'antigravity' || s.provider === 'codex') && canList ? () => setReload(n => n + 1) : null}
              onPick={saveModelAndEffort}
              onEffort={nextEffort => saveModelAndEffort(model, nextEffort)}
            />

            {isApi && <p className="modal-note">{t('API calls are billed to your API account. Translating a long paper takes dozens of calls.')}</p>}

            {!role && (
              <BackupPicker
                settings={s}
                presets={config.presets}
                hints={config.keyHints}
                label={status?.label ?? t('The model')}
                onChange={backups => save({ backups })}
              />
            )}

            <div className="test-row">
              <button className="primary" onClick={runTest} disabled={test.state === 'running' || !!status?.problem}>
                {test.state === 'running' ? t('Testing…') : t('Test')}
              </button>
              <span className={`test-result ${test.state}`} aria-live="polite">
                {test.state === 'ok' || test.state === 'error' ? test.text : status?.problem ? <ProblemLine status={status} /> : t('Ready')}
              </span>
            </div>
          </>
        )}
        {error && <div className="modal-error" role="alert">{error}</div>}
    </>
  )
  if (embedded) return <div className="settings-pane-body">{body}</div>
  return (
    <div className="modal-back" onMouseDown={e => e.target === e.currentTarget && close()}>
      <div className="modal model-dialog" role="dialog" aria-modal="true" aria-labelledby="model-title" ref={box} tabIndex={-1}>
        {body}
      </div>
    </div>
  )
}

/** The backend answering calls: the chosen one, or the backup that took over and why. */
function NowUsing({ status }: { status: LlmStatus }) {
  useT()
  const b: LlmBackup | null = status.backup
  const shown = b ?? status
  const { effort } = resolveModelAndEffort(shown.provider, shown.model, shown.effort ?? '')
  return (
    <div className={`now-using${status.problem && !b ? ' warn' : ''}${b ? ' on-backup' : ''}`} aria-live="polite">
      <Logo id={modelLogo(shown)} size={20} />
      <span>
        <small>{t('Now using')}</small>
        <b>{t(shown.label)}</b>
        <span className="sep" aria-hidden="true">·</span>
        <span className="now-model">{modelName(shown)}</span>
        {effort && (
          <>
            <span className="sep" aria-hidden="true">·</span>
            <span className="now-effort">{effortLabel(effort)}</span>
          </>
        )}
        {b && <span className="backup-tag">{t('Backup')}</span>}
        {b && (
          <span className="now-why">
            {t('{reason}. {label} is tried again within 20 minutes.', { reason: tError(b.reason), label: t(status.label) })}
          </span>
        )}
      </span>
    </div>
  )
}

type Candidate = { slot: string; name: string; logo: LogoId }

/**
 * Backups, in order: when the chosen backend hits a usage limit or can't run, the next one
 * answers instead. Lists every backend with a login or a saved key, except the chosen one.
 */
function BackupPicker({
  settings: s,
  presets,
  hints,
  label,
  onChange,
}: {
  settings: LlmSettings
  presets: Preset[]
  hints: Record<string, string>
  label: string
  onChange: (backups: string[]) => void
}) {
  useT()
  const [open, setOpen] = useState(false)
  const chosen = slotOf(s)
  const known = (slot: string) => s.backups.includes(slot) || slot in hints || !!s.models[slot]
  const candidates: Candidate[] = [
    ...PROVIDERS.filter(p => p.id !== 'openai').map(p => ({ slot: p.id as string, name: p.name, logo: p.logo })),
    { slot: `openai:${OPENGATEWAY}`, name: 'OpenGateway', logo: 'opengateway' as LogoId },
    ...presets
      .filter(p => p.id !== OPENGATEWAY && known(`openai:${p.id}`))
      .map(p => ({ slot: `openai:${p.id}`, name: p.name, logo: PRESET_LOGO[p.id] ?? ('custom' as LogoId) })),
  ].filter(c => c.slot !== chosen)

  // What a backup still needs before it can answer, as in Rust's `backend`.
  const missing = (slot: string): string | null => {
    if (slot === 'claude-code' || slot === 'codex' || slot === 'antigravity') return null
    const preset = presets.find(p => `openai:${p.id}` === slot)
    const needsKey = slot === 'anthropic' || slot === 'gemini' || (preset?.needsKey ?? false)
    if (needsKey && !(slot in hints)) return t('Needs an API key')
    if (slot === 'openai:custom' && !s.baseUrl) return t('Needs the API address')
    if (slot.startsWith('openai:') && !s.models[slot] && !preset?.model) return t('Needs a model')
    return null
  }
  const toggle = (slot: string) => onChange(s.backups.includes(slot) ? s.backups.filter(b => b !== slot) : [...s.backups, slot])

  const names = s.backups.map(slot => candidates.find(c => c.slot === slot)?.name).filter(Boolean)
  return (
    <div className={`field backups${open ? ' open' : ''}`}>
      <button className="backup-toggle" aria-expanded={open} aria-controls="llm-backups" onClick={() => setOpen(o => !o)}>
        <ChevronRightIcon size={13} className="chev" />
        <span className="field-label">{t('Backups')}</span>
        <span className="backup-summary">{names.length ? names.join(', ') : t('Off')}</span>
      </button>
      {open && (
      <>
      <p className="field-hint top">{t("When {label} hits a usage limit or can't run, the first backup that works takes over.", { label })}</p>
      <div className="backup-list" role="group" id="llm-backups">
        {candidates.map(c => {
          const at = s.backups.indexOf(c.slot)
          const on = at >= 0
          const need = missing(c.slot)
          const viaApi = c.slot.startsWith('openai:')
          const model = modelName({
            provider: viaApi ? 'openai' : (c.slot as Provider),
            preset: viaApi ? c.slot.slice('openai:'.length) : '',
            model: effectiveModel(c.slot, s.models[c.slot] ?? ''),
          })
          return (
            <button key={c.slot} role="checkbox" aria-checked={on} className={on ? 'on' : ''} disabled={!on && !!need} onClick={() => toggle(c.slot)}>
              <span className="backup-order" aria-hidden="true">{on ? at + 1 : ''}</span>
              <Logo id={c.logo} size={16} />
              <span className="backup-name">
                <b>{c.name}</b>
                <span>{need ?? model}</span>
              </span>
            </button>
          )
        })}
      </div>
      </>
      )}
    </div>
  )
}

const FILTER_FROM = 8

/** The models to pick from as a deduplicated base-model list, paired with a separate Reasoning Effort picker. */
function ModelPicker({
  provider,
  preset,
  known,
  value,
  effort,
  listed,
  listing,
  listError,
  waiting,
  onReload,
  onPick,
  onEffort,
}: {
  provider: Provider
  preset: string
  known: ModelOption[]
  value: string
  effort: EffortLevel
  listed: ModelOption[]
  listing: boolean
  listError: string | null
  waiting: string | null
  onReload: (() => void) | null
  onPick: (id: string, effort: EffortLevel) => void
  onEffort: (effort: EffortLevel) => void
}) {
  useT()
  const [filter, setFilter] = useState('')
  const [typing, setTyping] = useState(false)
  const [typed, setTyped] = useState('')

  const options = groupModels(provider, known, listed)
  // A name typed earlier that no list has stays visible and picked.
  if (value && !options.some(o => o.id === value)) {
    options.unshift({ id: value, note: t('Typed name'), efforts: defaultEffortsFor(provider, value) })
  }
  const q = filter.trim().toLowerCase()
  const shown = q ? options.filter(m => m.id.toLowerCase().includes(q) || m.name?.toLowerCase().includes(q) || (m.name && t(m.name).toLowerCase().includes(q))) : options

  const activeOption = options.find(o => o.id === value)
  const availableEfforts = withCurrent(activeOption?.efforts ?? defaultEffortsFor(provider, value), effort)

  const pickBase = (id: string) => {
    const opt = options.find(o => o.id === id)
    const allowed = opt?.efforts ?? defaultEffortsFor(provider, id)
    onPick(id, nearestEffort(effort, allowed))
  }

  const commit = () => {
    const name = typed.trim()
    setTyping(false)
    if (name) {
      const resolved = resolveModelAndEffort(provider, name, effort)
      onPick(resolved.baseModel, resolved.effort)
    }
  }

  return (
    <>
      <div className="field">
        <div className="field-head">
          <span className="field-label" id="llm-model">{t('Model')}</span>
          {listing ? <span className="field-aside">{t('Loading models…')}</span> : onReload ? <button className="link ico" onClick={onReload} title={t('Refresh list')} aria-label={t('Refresh list')}><Glyph name="refresh" /></button> : null}
        </div>
        {options.length > FILTER_FROM && (
          <input className="model-filter" value={filter} placeholder={t('Filter {n} models', { n: options.length })} spellCheck={false} onChange={e => setFilter(e.target.value)} aria-label={t('Filter models')} />
        )}
        <div className="model-list" role="radiogroup" aria-labelledby="llm-model">
          {shown.map(m => {
            const on = !typing && m.id === value
            return (
              <button key={m.id || 'default'} role="radio" aria-checked={on} className={on ? 'on' : ''} onClick={() => !on && pickBase(m.id)}>
                <span className="model-main">
                  <Logo id={modelLogo({ provider, preset, model: m.id })} size={15} />
                  <b>{m.name ? t(m.name) : m.id}</b>
                  {m.name && m.id && <code>{m.id}</code>}
                </span>
                {m.note && <span className="model-note">{t(m.note)}</span>}
                {on && (
                  <svg className="model-check" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                )}
              </button>
            )
          })}
          {q && !shown.length && <div className="model-empty">{t('No model matches “{q}”', { q: filter.trim() })}</div>}
          {typing ? (
            <form
              className="model-other key-row"
              onSubmit={e => {
                e.preventDefault()
                commit()
              }}
            >
              <input
                autoFocus
                value={typed}
                placeholder={t('Model name')}
                spellCheck={false}
                onChange={e => setTyped(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setTyping(false)
                  }
                }}
                aria-label={t('Model name')}
              />
              <button type="submit" disabled={!typed.trim()}>{t('Use')}</button>
            </form>
          ) : (
            <button className="model-add" onClick={() => {
              setTyped(filter.trim())
              setTyping(true)
            }}>
              {t('Other model…')}
            </button>
          )}
        </div>
        {waiting && <p className="field-hint">{waiting}</p>}
        {listError && <p className="field-hint error">{listError}</p>}
      </div>
      {availableEfforts.length > 0 && (
        <div className="field effort-field">
          <div className="field-head">
            <span className="field-label">{t('Reasoning effort')}</span>
            <span className="field-aside">{effort ? effortLabel(effort) : t('Default')}</span>
          </div>
          <EffortPills efforts={availableEfforts} value={effort} onChange={onEffort} />
        </div>
      )}
    </>
  )
}

function ProblemLine({ status }: { status: LlmStatus }) {
  useT()
  switch (status.problem) {
    case 'missing':
      return <>{t("{label} isn't installed", { label: status.label })}</>
    case 'logged-out':
      return <>{t("{label} isn't logged in", { label: status.label })}</>
    case 'no-key':
      return <>{t('Add an API key')}</>
    case 'no-model':
      return <>{t('Pick a model')}</>
    case 'bad-url':
      return <>{t('Add the API address (https://)')}</>
    default:
      return null
  }
}
