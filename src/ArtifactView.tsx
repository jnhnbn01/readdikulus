import { useEffect, useMemo, useRef, useState } from 'react'
import { api, errorText, type Doc, type Lang, type PaperArtifact, type PromptId } from './api'
import { t, useT } from './i18n'
import { PromptFeedbackButton, SendIcon } from './PromptHarness'

const MIN_REAL_FIG_URI_LEN = 3_000
const TRANSPARENT_SVG =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')

/** In-memory cache so switching between Body ↔ Artifact ↔ other tabs is instant and flicker-free. */
const artifactMemCache = new Map<string, PaperArtifact>()

/** In-flight generation tracker so switching tabs mid-generation never drops progress or results. */
const artifactInFlight = new Map<string, { startedAt: number; promise: Promise<PaperArtifact> }>()

/** Exact mirror of Rust `artifact::is_real_figure` so `FIG_k` indices always match 1:1. */
function isRealFigure(images: string[], caption: { sentences: string[] } | null): boolean {
  if (!images.length) return false
  const hasCaption = !!caption && caption.sentences.join(' ').trim().length > 0
  const hasSubstantialImg = images.some(u => u.length >= MIN_REAL_FIG_URI_LEN)
  return hasCaption || hasSubstantialImg
}

/** Builds a clean lookup dictionary (`FIG_1`, `{{FIG_1}}`, `FIG_1_2`, …) for every real paper figure. */
function buildFigureRegistry(doc: Doc): { registry: Record<string, string>; count: number } {
  const registry: Record<string, string> = {}
  let idx = 0
  for (const b of doc.blocks) {
    if (b.kind !== 'figure' || !isRealFigure(b.images, b.caption)) continue
    idx += 1
    const first = b.images[0]!
    registry[`FIG_${idx}`] = first
    registry[`{{FIG_${idx}}}`] = first
    b.images.forEach((uri, subIdx) => {
      registry[`FIG_${idx}_${subIdx + 1}`] = uri
      registry[`{{FIG_${idx}_${subIdx + 1}}}`] = uri
    })
  }
  return { registry, count: idx }
}

/**
 * Wraps the LLM's HTML with:
 * 1. Strict offline CSP (`default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline';`)
 * 2. Light/Dark Readdikulus theme bridge & responsive editorial defaults
 * 3. Safe JSON-serialized `window.RD_FIGS` registry (NEVER injects raw base64 into JS code — zero
 *    syntax errors, zero 10MB duplication!) + MutationObserver resolving `data-fig` & `{{FIG_k}}`
 * 4. Built-in click-to-zoom lightbox on any real paper figure
 */
function hydrateArtifactHtml(
  rawHtml: string,
  figRegistry: Record<string, string>,
  theme: 'light' | 'dark'
): string {
  // Rewrite HTML <img src="{{FIG_k}}"> into data-fig="FIG_k" outside <script> so base64 is stored ONLY once!
  let html = rawHtml.replace(
    /<img\b([^>]*?)\bsrc=(["'])\s*(?:\{\{)?(FIG_\d+(?:_\d+)?)(?:\}\})?\s*\2([^>]*?)>/gi,
    (_m, before: string, _q: string, key: string, after: string) =>
      `<img${before} data-fig="${key.toUpperCase()}" src="${TRANSPARENT_SVG}"${after}>`
  )

  const cspMeta =
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: blob:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\';">'
  const themeBridge = `<style data-readdikulus-bridge>
*,*::before,*::after{box-sizing:border-box;}
:root{--bg:#ffffff;--surface:#f7f7f9;--surface-2:#eeeef2;--fg:#18181b;--muted:#52525b;--border:rgba(24,24,27,0.11);--accent:#1a66ff;--accent-soft:rgba(26,102,255,0.11);--good:#10b981;--warn:#f59e0b;color-scheme:light;}
html[data-theme="dark"]{--bg:#161618;--surface:#1f1f24;--surface-2:#28282f;--fg:#ececf0;--muted:#a1a1aa;--border:rgba(255,255,255,0.12);--accent:#5b9aff;--accent-soft:rgba(91,154,255,0.16);--good:#34d399;--warn:#fbbf24;color-scheme:dark;}
html,body{background:var(--bg);color:var(--fg);margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Apple SD Gothic Neo","Pretendard",sans-serif;line-height:1.6;-webkit-font-smoothing:antialiased;overflow-x:hidden;}
img{max-width:100%;height:auto;max-height:500px;object-fit:contain;border-radius:10px;cursor:zoom-in;}
html[data-theme="dark"] img{background:#fff;padding:8px;}
svg{max-width:100%;height:auto;display:block;}
@keyframes flow{to{stroke-dashoffset:-24;}}
#rd-zoom-bg{position:fixed;inset:0;background:rgba(0,0,0,0.8);display:none;align-items:center;justify-content:center;padding:24px;z-index:9999;cursor:zoom-out;}
#rd-zoom-bg.open{display:flex;}
#rd-zoom-bg img{max-width:94vw;max-height:90vh;background:#fff;padding:10px;border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,0.45);cursor:zoom-out;}
</style>`

  // Escape `<` inside JSON script tag so `</script>` can never break out.
  const safeJson = JSON.stringify(figRegistry).replace(/</g, '\\u003c')
  const headRegistry = `<script id="rd-figs-data" type="application/json">${safeJson}</script><script data-readdikulus-figs>(function(){try{var el=document.getElementById('rd-figs-data');window.RD_FIGS=el?JSON.parse(el.textContent||'{}'):{};}catch(_){window.RD_FIGS={};}})();</script>`

  const bodyBridge = `<div id="rd-zoom-bg"><img alt="" /></div><script data-readdikulus-runtime>(function(){try{
var F=window.RD_FIGS||{};
function resolveKey(raw){if(!raw)return null;var k=String(raw).trim().replace(/^\\{\\{|\\}\\}$/g,'').toUpperCase();return F[k]||F['{{'+k+'}}']||null;}
function hydrateImg(img){if(!img||img.tagName!=='IMG')return;var df=img.getAttribute('data-fig');if(df){var u=resolveKey(df);if(u&&img.src!==u)img.src=u;return;}var s=img.getAttribute('src')||'';if(s.indexOf('FIG_')!==-1){var m=s.match(/FIG_\\d+(?:_\\d+)?/i);if(m){var u2=resolveKey(m[0]);if(u2&&img.src!==u2)img.src=u2;}}}
function scan(root){if(!root)return;if(root.tagName==='IMG')hydrateImg(root);if(root.querySelectorAll){var list=root.querySelectorAll('img');for(var i=0;i<list.length;i++)hydrateImg(list[i]);}}
scan(document);
document.addEventListener('DOMContentLoaded',function(){scan(document);});
new MutationObserver(function(muts){for(var i=0;i<muts.length;i++){var m=muts[i];if(m.type==='attributes')hydrateImg(m.target);else if(m.addedNodes){for(var j=0;j<m.addedNodes.length;j++)scan(m.addedNodes[j]);}}}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['data-fig','src']});
var bg=document.getElementById('rd-zoom-bg');
if(bg){var zi=bg.querySelector('img');document.addEventListener('click',function(e){var t=e.target;if(t&&t.tagName==='IMG'&&!bg.contains(t)&&t.src&&t.src.indexOf('data:image/')===0&&t.src.indexOf('svg+xml')===-1){zi.src=t.src;bg.classList.add('open');}});bg.addEventListener('click',function(){bg.classList.remove('open');});document.addEventListener('keydown',function(e){if(e.key==='Escape')bg.classList.remove('open');});}
}catch(_){}})();</script>`

  if (/<html\b[^>]*>/i.test(html)) {
    html = html.replace(/<html\b([^>]*)>/i, (_m, attrs: string) => {
      const cleaned = attrs.replace(/\sdata-theme=["'][^"']*["']/i, '')
      return `<html${cleaned} data-theme="${theme}">`
    })
  } else {
    html = `<!DOCTYPE html><html data-theme="${theme}"><head><meta charset="utf-8" /></head><body>${html}</body></html>`
  }

  if (/<head\b[^>]*>/i.test(html)) {
    html = html.replace(/<head\b[^>]*>/i, m => `${m}\n${cspMeta}\n${themeBridge}\n${headRegistry}`)
  } else {
    html = html.replace(
      /<html\b[^>]*>/i,
      m => `${m}<head><meta charset="utf-8" />${cspMeta}${themeBridge}${headRegistry}</head>`
    )
  }
  if (/<\/body>/i.test(html)) {
    html = html.replace(/<\/body>/i, m => `${bodyBridge}\n${m}`)
  } else {
    html += bodyBridge
  }
  return html
}

export function ArtifactView({
  doc,
  lang,
  onOpenPromptSettings,
}: {
  doc: Doc
  lang: Lang
  onOpenPromptSettings?: (id: PromptId) => void
}) {
  useT()
  const cacheKey = `${doc.id}:${lang}`
  const [liveDoc, setLiveDoc] = useState<Doc>(doc)
  useEffect(() => setLiveDoc(doc), [doc])

  // If figure images were previously cleared from cache, restore them silently so artifacts have real figures.
  useEffect(() => {
    const missingFigs = doc.blocks.some(b => b.kind === 'figure' && b.images.length === 0)
    if (!missingFigs) return
    let alive = true
    api
      .storageRestoreImages(doc.id)
      .then(restored => {
        if (alive && restored) setLiveDoc(restored)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [doc])

  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
  )
  useEffect(() => {
    const sync = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
    sync()
    const obs = new MutationObserver(sync)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => obs.disconnect()
  }, [])

  const [artifact, setArtifact] = useState<PaperArtifact | null>(() => artifactMemCache.get(cacheKey) ?? null)
  const [loading, setLoading] = useState(() => !artifactMemCache.has(cacheKey))
  const [generating, setGenerating] = useState(() => artifactInFlight.has(cacheKey))
  const [elapsedSec, setElapsedSec] = useState(0)
  const [instruction, setInstruction] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const { registry: figRegistry, count: figCount } = useMemo(() => buildFigureRegistry(liveDoc), [liveDoc])

  const flash = (msg: string) => {
    setNotice(msg)
    window.setTimeout(() => setNotice(cur => (cur === msg ? null : cur)), 2200)
  }

  // Re-attach to any in-flight generation for this paper and load saved artifact from disk.
  useEffect(() => {
    let alive = true
    const cached = artifactMemCache.get(cacheKey) ?? null
    setArtifact(cached)
    setLoading(!cached)
    setErr(null)

    const running = artifactInFlight.get(cacheKey)
    if (running) {
      setGenerating(true)
      setElapsedSec(Math.max(0, Math.floor((Date.now() - running.startedAt) / 1000)))
      running.promise
        .then(next => {
          if (alive) setArtifact(next)
        })
        .catch(e => {
          if (alive) setErr(errorText(e))
        })
        .finally(() => {
          if (alive) setGenerating(false)
        })
    } else {
      setGenerating(false)
    }

    api
      .artifactLoad(doc.id, lang)
      .then(saved => {
        if (!alive) return
        if (saved) {
          artifactMemCache.set(cacheKey, saved)
          setArtifact(saved)
        } else if (!artifactInFlight.has(cacheKey)) {
          artifactMemCache.delete(cacheKey)
          setArtifact(null)
        }
      })
      .catch(e => {
        if (alive) setErr(errorText(e))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [doc.id, lang, cacheKey])

  // Live elapsed-time ticker while generating so users always see active progress.
  useEffect(() => {
    if (!generating) {
      setElapsedSec(0)
      return
    }
    const started = artifactInFlight.get(cacheKey)?.startedAt ?? Date.now()
    setElapsedSec(Math.max(0, Math.floor((Date.now() - started) / 1000)))
    const timer = window.setInterval(() => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - started) / 1000)))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [generating, cacheKey])

  const hydratedHtml = useMemo(
    () => (artifact?.html ? hydrateArtifactHtml(artifact.html, figRegistry, theme) : null),
    [artifact?.html, figRegistry, theme]
  )

  const runGenerate = async (opts?: { prompt?: string; fresh?: boolean }) => {
    if (artifactInFlight.has(cacheKey)) return
    setGenerating(true)
    setErr(null)
    const startedAt = Date.now()
    const promise = api
      .artifactGenerate(doc.id, lang, {
        instruction: opts?.prompt ?? '',
        theme,
        fresh: !!opts?.fresh,
      })
      .then(next => {
        artifactMemCache.set(cacheKey, next)
        return next
      })
      .finally(() => {
        artifactInFlight.delete(cacheKey)
      })
    artifactInFlight.set(cacheKey, { startedAt, promise })
    try {
      const next = await promise
      setArtifact(next)
      setInstruction('')
      flash(opts?.prompt && !opts?.fresh ? t('Artifact updated') : t('Artifact generated'))
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setGenerating(false)
    }
  }

  const handleUndo = async () => {
    if (generating || !artifact?.prevHtml) return
    setGenerating(true)
    setErr(null)
    try {
      const prev = await api.artifactUndo(doc.id, lang)
      if (prev) {
        artifactMemCache.set(cacheKey, prev)
        setArtifact(prev)
        flash(t('Reverted to previous version'))
      }
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setGenerating(false)
    }
  }

  const handleExport = async () => {
    if (!hydratedHtml) return
    const slug = (doc.title || doc.id).replace(/[^\w-]+/g, '_').slice(0, 60)
    try {
      const ok = await api.saveTextFile(`${slug}_artifact.html`, hydratedHtml, 'html')
      if (ok) flash(t('Saved standalone HTML'))
    } catch (e) {
      setErr(errorText(e))
    }
  }

  const presets = [
    {
      label: t('Interactive figure reconstruction'),
      prompt: '',
    },
    {
      label: t('Architecture simulation focus'),
      prompt: t('Rebuild the paper’s core architecture figure into a rich animated step-by-step SVG simulation with live module toggles and tensor/equation inspection.'),
    },
    {
      label: t('Interactive result & ablation charts'),
      prompt: t('Transform the paper’s key result figures and ablation tables into live interactive SVG charts with dataset switchers, hover readouts, and trade-off sliders.'),
    },
  ]

  const reviseChips = [
    t('Add animated step-by-step flow to Figure 1'),
    t('Add interactive ablation bar chart'),
    t('Add parameter slider to test trade-offs'),
  ]

  return (
    <section className="artifact-view">
      <header className="artifact-head">
        <div className="artifact-head-left">
          <span className="artifact-title">{t('Interactive Artifact')}</span>
          <span className="artifact-pill">
            {figCount > 0 ? t('{n} paper figures linked', { n: figCount }) : t('SVG diagram mode')}
          </span>
          {notice && <span className="artifact-notice">{notice}</span>}
        </div>
        <div className="artifact-head-actions">
          {artifact && (
            <>
              {artifact.prevHtml && (
                <button type="button" className="ui-btn" disabled={generating} onClick={() => void handleUndo()}>
                  {t('Undo')}
                </button>
              )}
              <button
                type="button"
                className="ui-btn"
                disabled={generating}
                onClick={() => void runGenerate({ fresh: true })}
              >
                {generating ? `${t('Generating…')} (${elapsedSec}s)` : t('Regenerate')}
              </button>
              <button type="button" className="ui-btn" disabled={!hydratedHtml} onClick={() => void handleExport()}>
                {t('Export .html')}
              </button>
            </>
          )}
          <PromptFeedbackButton promptId="artifact" lang={lang} onOpenSettings={onOpenPromptSettings} />
        </div>
      </header>

      {err && (
        <div className="error artifact-err">
          <span>{err}</span>
          <button
            type="button"
            className="ui-btn"
            style={{ marginLeft: 10 }}
            disabled={generating}
            onClick={() => void runGenerate({ fresh: !artifact })}
          >
            {t('Retry')}
          </button>
        </div>
      )}

      <div className="artifact-stage">
        {loading ? (
          <div className="artifact-empty muted">{t('Loading…')}</div>
        ) : !artifact ? (
          <div className="artifact-empty">
            <div className="artifact-empty-card">
              <div className="artifact-empty-kicker">{t('Interactive Paper Explainer')}</div>
              <h2>{doc.title}</h2>
              <p>
                {t(
                  'Transform this paper’s key figures into live animated diagrams, manipulable architecture simulations, and interactive result charts.'
                )}
              </p>
              <div className="artifact-presets">
                {presets.map(p => (
                  <button
                    key={p.label}
                    type="button"
                    className={p.prompt === '' ? 'ui-btn primary' : 'ui-btn'}
                    disabled={generating}
                    onClick={() => void runGenerate({ prompt: p.prompt, fresh: true })}
                  >
                    {generating && p.prompt === ''
                      ? `${t('Generating interactive artifact…')} (${elapsedSec}s)`
                      : `✦ ${p.label}`}
                  </button>
                ))}
              </div>
              {generating && (
                <div className="artifact-gen-note">
                  {t('You can switch back to reading while it builds — it will stay saved automatically.')}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className={`artifact-frame-wrap${generating ? ' is-busy' : ''}`}>
            {hydratedHtml && (
              <iframe
                key={`${artifact.docId}-${artifact.updatedAt}-${theme}`}
                className="artifact-frame"
                sandbox="allow-scripts"
                srcDoc={hydratedHtml}
                title={doc.title}
              />
            )}
            {generating && (
              <div className="artifact-busy-overlay" role="status">
                <span>{t('Refining interactive artifact…')} ({elapsedSec}s)</span>
              </div>
            )}
          </div>
        )}
      </div>

      {artifact && (
        <footer className="artifact-revise-bar">
          <div className="artifact-quick-chips">
            {reviseChips.map(chip => (
              <button
                key={chip}
                type="button"
                className="artifact-chip"
                disabled={generating}
                onClick={() => void runGenerate({ prompt: chip, fresh: false })}
              >
                {chip}
              </button>
            ))}
          </div>
          <form
            className="asst-input artifact-composer"
            onSubmit={e => {
              e.preventDefault()
              if (instruction.trim()) void runGenerate({ prompt: instruction.trim(), fresh: false })
            }}
          >
            <textarea
              ref={inputRef}
              rows={1}
              value={instruction}
              disabled={generating}
              onChange={e => setInstruction(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  if (instruction.trim()) void runGenerate({ prompt: instruction.trim(), fresh: false })
                }
              }}
              placeholder={t('Ask AI to refine this visual artifact (e.g. add an intuition slider for Eq. 3)…')}
              aria-label={t('Refine artifact')}
              spellCheck={false}
            />
            <button
              type="submit"
              className={generating ? 'spinning' : undefined}
              disabled={generating || !instruction.trim()}
              aria-label={t('Send')}
              title={t('Send')}
            >
              {generating ? <span className="prompt-spin-dot" aria-hidden="true" /> : <SendIcon />}
            </button>
          </form>
        </footer>
      )}
    </section>
  )
}
