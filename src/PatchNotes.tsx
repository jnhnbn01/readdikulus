import { useEffect, useRef, useState } from 'react'
import { t, uiLang, useT } from './i18n'
import { DETACHED } from './appWindow'
import { inline } from './render'
import { installUpdate, useUpdate } from './update'

const SEEN_KEY = 'openpaper.seenVersion'
const SHOW_FOR = 9000
const NO_MATH: string[] = []
/** The rest is in the changelog. */
const SHOWN = 6
/** Written in a language the reader did not choose: only its name says something. */
const foreign = (item: string) => uiLang() !== 'en' && t(item) === item
/** An item in a glance: its name, and the first sentence on it unless that is in a language the reader did not choose. */
function brief(item: string, foreign: boolean): string {
  const [, name, rest] = /^(\*\*.+?\*\*):?\s*([\s\S]*)$/.exec(item) ?? []
  if (!name) return item
  const first = rest && !foreign ? (/^.+?[.!?。](?=\s|$)/.exec(rest)?.[0] ?? rest) : ''
  return first ? `${name}\n${first}` : name
}

export type Notes = { version: string; items: string[] }

function parts(v: string): number[] {
  return v.split(/[-+]/)[0]!.split('.').map(n => Number(n) || 0)
}

/** True when version `a` is newer than `b`. */
export function newer(a: string, b: string): boolean {
  const x = parts(a)
  const y = parts(b)
  for (let i = 0; i < 4; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d > 0
  }
  return false
}

/** `## 1.2.3` sections of CHANGELOG.md with their `- ` items, newest first as written. */
export function parseChangelog(text: string): Notes[] {
  const out: Notes[] = []
  let inVersion = false
  for (const line of text.split('\n')) {
    const head = /^##\s+v?(\d+(?:\.\d+){2,3})\s*$/.exec(line)
    if (head) {
      out.push({ version: head[1]!, items: [] })
      inVersion = true
      continue
    }
    if (/^##\s+/.test(line)) {
      inVersion = false
      continue
    }
    if (!inVersion) continue
    const item = /^[-*]\s+(.+)$/.exec(line)
    const last = out[out.length - 1]
    if (item && last) last.items.push(item[1]!.trim())
  }
  return out
}

/** Items of every version after `seen` up to `current`, newest first. */
export function notesSince(text: string, seen: string, current: string): string[] {
  return parseChangelog(text)
    .filter(n => newer(n.version, seen) && !newer(n.version, current))
    .flatMap(n => n.items)
}

/**
 * What changed since the version this computer last ran, once. Nothing on a first install.
 * Someone updating from a version older than this feature has no seen version yet; any other
 * saved setting of the app shows they are not new, so they get this version's notes.
 */
async function takeNotes(): Promise<Notes | null> {
  const current = __APP_VERSION__
  let seen: string | null = null
  let known = false
  try {
    seen = localStorage.getItem(SEEN_KEY)
    for (let i = 0; i < localStorage.length && !known; i++) known = !!localStorage.key(i)?.startsWith('openpaper.')
    localStorage.setItem(SEEN_KEY, current)
  } catch {
    return null
  }
  if (seen === current || (!seen && !known)) return null
  const { default: changelog } = await import('../CHANGELOG.md?raw')
  const items = seen ? notesSince(changelog, seen, current) : parseChangelog(changelog).find(n => n.version === current)?.items ?? []
  return items.length ? { version: current, items } : null
}

// Read once per launch, when the app loads and before it saves any setting of its own. The read
// also records this version as seen.
const pending = takeNotes().catch(() => null)

/** "Updated to vX" card in the corner after an update. Closes by itself, or with the X. */
export function PatchNotes() {
  useT()
  const [notes, setNotes] = useState<Notes | null>(null)
  const [paused, setPaused] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const timer = useRef(0)
  useEffect(() => void pending.then(setNotes), [])

  const close = () => {
    setLeaving(true)
    window.setTimeout(() => setNotes(null), 220)
  }

  useEffect(() => {
    if (!notes || paused || leaving) return
    timer.current = window.setTimeout(close, SHOW_FOR)
    return () => window.clearTimeout(timer.current)
  }, [notes, paused, leaving])

  if (!notes) return <UpdateCard />
  return (
    <div
      className={`patch-notes${leaving ? ' leaving' : ''}${paused ? ' paused' : ''}`}
      role="status"
      aria-live="polite"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="patch-head">
        <b>{t('Updated to v{version}', { version: notes.version })}</b>
        <button className="modal-close" onClick={close} aria-label={t('Close')}>
          <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
        </button>
      </div>
      <ul>
        {notes.items.filter(item => !foreign(item) || !/^\*\*Fixed/.test(item)).slice(0, SHOWN).map((item, i) => (
          <li key={i} dangerouslySetInnerHTML={{ __html: inline(brief(t(item), foreign(item)), NO_MATH) }} />
        ))}
      </ul>
      {/* Restarts with each pause, so the bar always shows a full countdown. */}
      {!paused && !leaving && <span className="patch-timer" style={{ animationDuration: `${SHOW_FOR}ms` }} aria-hidden="true" />}
    </div>
  )
}

const LATER_KEY = 'readdikulus.updateLater'

/** A newer version is out: said in the corner of the main window until it is installed or put off. Once put off, the
 * button at the top goes on showing it, and the card is back with the version after that. */
function UpdateCard() {
  useT()
  const update = useUpdate()
  const [later, setLater] = useState(() => {
    try {
      return localStorage.getItem(LATER_KEY)
    } catch {
      return null
    }
  })
  const { phase, version } = update
  if (DETACHED || !version || version === later || (phase !== 'available' && phase !== 'installing')) return null
  const putOff = () => {
    setLater(version)
    try {
      localStorage.setItem(LATER_KEY, version)
    } catch {
      /* for this launch only */
    }
  }
  return (
    <div className="patch-notes update-card" role="status" aria-live="polite">
      <div className="patch-head">
        <b>{t('Version {version} is out', { version: `v${version}` })}</b>
      </div>
      <p>{t('The app closes and opens again as the new version.')}</p>
      {update.error && <p className="settings-msg err">{update.error}</p>}
      {phase === 'installing' ? (
        <div className="update-progress" role="progressbar" aria-label={t('Updating…')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={update.percent}>
          <span className="tr-dock-bar">
            <span style={{ width: `${update.percent}%` }} />
          </span>
          <small>{update.percent}%</small>
        </div>
      ) : (
        <div className="update-card-actions">
          <button type="button" className="ui-btn" onClick={putOff}>{t('Not now')}</button>
          <button type="button" className="ui-btn primary" onClick={() => void installUpdate()}>{t('Update and restart')}</button>
        </div>
      )}
    </div>
  )
}
