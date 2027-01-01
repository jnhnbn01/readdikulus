import { PrintedEquation } from './Shown'
import { Blank } from './Blank'
import { Glyph } from './Glyph'
import { AskLogo } from './BlockCopy'
import { useEffect, useMemo, useRef, useState } from 'react'
import { highlightCode } from './highlightCode'
import { api, type AidSpot, type CodeLink, type CodeMap, type Doc, type Lang, type PaperResource, type RepoFound } from './api'
import { codeMaps, codePanelShown, dropCodeJob, endHunt, findCode, huntRepo, onHuggingFace, openFile, placeOf, repoUrl, showCodeTab, useRepoHunt, useCodeJobs, useCodeView, walkCode, type CodeTab } from './aids'
import { askAboutCode, CodeBrowser, extensionOf, Lines, useLines, useTerms } from './CodeView'
import { Making, Note } from './GuidePanel'
import { ExternalIcon, HuggingFaceIcon, RefreshMiniIcon } from './Icons'
import { t, useT } from './i18n'
import { tex } from './render'

const AROUND = 3
const STEPS: Record<string, string> = {
  download: 'Downloading the repository…',
  pair: 'Finding the method in the code…',
  read: 'Comparing the code with the paper…',
  settings: 'Comparing the settings…',
}
const TABS: { id: CodeTab; label: string }[] = [
  { id: 'links', label: 'Links' },
  { id: 'settings', label: 'Settings compared' },
  { id: 'files', label: 'Browse code' },
]

const HUNT: { id: 'paper' | 'project' | 'web'; label: string }[] = [
  { id: 'paper', label: 'Links in the paper' },
  { id: 'project', label: 'Its project page' },
  { id: 'web', label: 'AI web search' },
]
/** Pages of Hugging Face that aren't repositories. */
const NOT_REPO = /huggingface\.co\/(papers|collections|blog|docs|posts)\//

const RepoIcon = ({ repo }: { repo: string }) =>
  onHuggingFace(repo) ? (
    <HuggingFaceIcon size={15} />
  ) : (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 .7a7.5 7.5 0 0 0-2.4 14.6c.4.1.5-.2.5-.4v-1.3c-2.1.5-2.5-1-2.5-1-.3-.9-.8-1.1-.8-1.1-.7-.5 0-.5 0-.5.8.1 1.2.8 1.2.8.7 1.2 1.8.8 2.2.6.1-.5.3-.8.5-1-1.7-.2-3.4-.8-3.4-3.7 0-.8.3-1.5.8-2-.1-.2-.3-1 .1-2 0 0 .6-.2 2 .8a7 7 0 0 1 3.8 0c1.4-1 2-.8 2-.8.4 1 .2 1.8.1 2 .5.5.8 1.2.8 2 0 2.9-1.8 3.5-3.5 3.7.3.2.5.7.5 1.4v2.1c0 .2.2.5.6.4A7.5 7.5 0 0 0 8 .7Z" />
    </svg>
  )

/** Looking for the repository: where it is looked for now, and then what was found, to be confirmed. */
function Hunt({ docId, lang, onUse }: { docId: string; lang: Lang; onUse: (repo: string) => void }) {
  const hunt = useRepoHunt(docId)
  if (!hunt) return null
  if (hunt.request) {
    const now = HUNT.findIndex(h => h.id === hunt.step)
    return (
      <div className="pn-card cl-hunt" role="status">
        <ol>
          {HUNT.map((h, i) => (
            <li key={h.id} className={i < now ? 'done' : i === now ? 'now' : ''}>
              {i < now ? <Glyph name="check" size={12} /> : i === now ? <span className="working-spin" aria-hidden="true" /> : <i />}
              {t(h.label)}
            </li>
          ))}
        </ol>
        <button type="button" className="tr-easy ico" onClick={() => endHunt(docId)} title={t('Stop')} aria-label={t('Stop')}><Glyph name="stop" /></button>
      </div>
    )
  }
  const web = hunt.found?.step === 'web'
  const list = hunt.found?.list ?? []
  const one = (c: RepoFound) => (
    <li key={c.repo}>
      <div className="cl-found-name">
        <RepoIcon repo={c.repo} />
        <b>{c.repo.replace('huggingface.co/', '')}</b>
        <button type="button" className="ann-card-icon-btn" onClick={() => void api.openExternalUrl(c.url).catch(() => {})} title={t('Open in the browser')} aria-label={t('Open in the browser')}>
          <ExternalIcon size={12} />
        </button>
      </div>
      {c.about && <p>{c.about}</p>}
      <div className="cl-found-foot">
        {c.named && <span className="ok">{t('Its README names this paper')}</span>}
        {!c.code && <span>{t('Only weights or data')}</span>}
        {c.code && (
          <button type="button" className="ui-btn primary" onClick={() => onUse(c.repo)}>
            {t('Yes, link it')}
          </button>
        )}
      </div>
    </li>
  )
  return (
    <div className="pn-card cl-found">
      <h3>{hunt.error ? t('The search didn’t finish') : list.length ? t('Is this the code of this paper?') : t('No repository was found')}</h3>
      {hunt.error && <p className="gd-error">{hunt.error}</p>}
      {list.length > 0 && <p>{web ? t('The AI found this on the web. Have a look before you link it.') : t('The paper leads here, but it isn’t certain which one is its code.')}</p>}
      {!list.length && !hunt.error && <p>{t('The authors may not have published it. If you know the address, enter it below.')}</p>}
      {list.length > 0 && <ul>{list.map(one)}</ul>}
      <div className="cl-found-more">
        {(!web || !!hunt.error) && (
          <button type="button" className="tr-easy" onClick={() => void huntRepo(docId, lang, !hunt.error || hunt.step === 'web')}>
            {hunt.error ? t('Try again') : t('None of these, search the web')}
          </button>
        )}
        <button type="button" className="tr-easy" onClick={() => endHunt(docId)}>
          {t('Close')}
        </button>
      </div>
    </div>
  )
}

/** A passage in the paper's own words, for when it has no name yet. */
function Passage({ doc, at }: { doc: Doc; at: AidSpot }) {
  const block = at.key.startsWith('b:') ? doc.blocks[Number(at.key.slice(2))] : undefined
  if (block?.kind === 'equation') return <span className="cl-tex" dangerouslySetInnerHTML={{ __html: tex(block.tex.join(' ').replace(/\\(?:tag|label)\{[^}]*\}/g, ''), false) }} />
  return <Note text={at.text.replace(/⟦M(\d+)⟧/g, (_, n: string) => `$${doc.math[Number(n)] ?? ''}$`)} />
}

/** The first lines of a link's code, enough to see that they are the same thing. */
function FirstLines({ file, path, from, to }: { file: string; path: string; from: number; to: number }) {
  const lines = useMemo(() => {
    const own = file.split('\n').slice(from - 1, Math.min(to, from + 11)).map((text, i) => ({ n: from + i, text }))
    const said = own.filter(l => l.text.trim() && !/^\s*(#|\/\/|@|"""|''')/.test(l.text)).slice(0, 3)
    const indent = Math.min(...said.map(l => l.text.length - l.text.trimStart().length))
    return said.map(l => ({ n: l.n, html: highlightCode(l.text.slice(indent), extensionOf(path)) }))
  }, [file, path, from, to])
  if (!lines.length) return null
  return (
    <span className="cl-first" aria-hidden="true">
      {lines.map(l => <span key={l.n}><i>{l.n}</i><span dangerouslySetInnerHTML={{ __html: l.html }} /></span>)}
    </span>
  )
}

/** A link that is open: what the lines do, the paper's symbols in them, and how they depart from it. */
function LinkBody({ doc, lang, map, link }: { doc: Doc; lang: Lang; map: CodeMap; link: CodeLink }) {
  const file = map.files[link.path] ?? ''
  const lines = useLines(file, link.path)
  const [more, setMore] = useState(0)
  const [strong, setStrong] = useState<string | null>(null)
  const [stepwise, setStepwise] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const job = useCodeJobs(doc.id, lang, 'walk').find(j => j.key === link.at.key)
  const terms = link.terms ?? []
  const walk = link.walk ?? []
  const explained = stepwise && walk.length > 0
  useTerms(box, terms.map(x => x.code), strong, `${more}|${explained}`)
  const from = Math.max(1, link.from - AROUND - more)
  const to = Math.min(lines.length, link.to + AROUND + more)
  const inLink = (n: number) => n >= link.from && n <= link.to
  return (
    <div className="cl-body">
      {link.note && (
        <p>
          <Note text={link.note} />
        </p>
      )}
      {terms.length > 0 && (
        <ul className="cl-terms">
          {terms.map(x => (
            <li key={x.sym} onMouseEnter={() => setStrong(x.code)} onMouseLeave={() => setStrong(null)}>
              <span dangerouslySetInnerHTML={{ __html: tex(x.sym, false) }} />
              <code>{x.code}</code>
            </li>
          ))}
        </ul>
      )}
      {link.differs && (
        <p className={`cl-diff${link.major ? ' major' : ''}`}>
          <Note text={link.differs} />
        </p>
      )}
      <div className="cl-code" ref={box}>
        {explained ? (
          <ol className="cl-walk">
            {walk.map(s => (
              <li key={s.from}>
                <p>
                  <Note text={s.text} />
                </p>
                <pre>
                  <Lines lines={lines} from={s.from} to={s.to} on={() => true} />
                </pre>
              </li>
            ))}
          </ol>
        ) : (
          <>
            <pre>
              <Lines lines={lines} from={from} to={to} on={inLink} />
            </pre>
            {(from > 1 || to < lines.length) && (
              <button type="button" className="notice-link" onClick={() => setMore(m => m + 20)}>
                {t('Show more lines')}
              </button>
            )}
          </>
        )}
      </div>
      {job?.request && <Making text={t('Explaining the code…')} onStop={() => dropCodeJob(doc.id, lang, job)} />}
      {job?.error && <p className="gd-error">{job.error}</p>}
      <div className="cl-actions">
        {!job?.request && (
          <button
            type="button"
            className={`tr-easy${explained ? ' on' : ''}`}
            aria-pressed={explained}
            onClick={() => {
              setStepwise(!explained)
              if (!walk.length) walkCode(doc.id, lang, link.at.key)
            }}
          >
            {t('Step by step')}
          </button>
        )}
        <button type="button" className="tr-easy ico" onClick={() => openFile(doc.id, { path: link.path, from: link.from, to: link.to })} title={t('See the whole file')} aria-label={t('See the whole file')}><Glyph name="file" /></button>
        <button type="button" className="tr-easy ico" onClick={() => askAboutCode(link.path, link.from, link.to, file.split('\n').slice(link.from - 1, link.to).join('\n'))} title={t('Ask')} aria-label={t('Ask')}><AskLogo /></button>
      </div>
    </div>
  )
}

/** The paper's repository, linked passage by passage, with its settings compared and its files to walk around in. */
export function CodePanel({ doc, lang, resources, onJump }: { doc: Doc; lang: Lang; resources: PaperResource[]; onJump: (target: string) => void }) {
  useT()
  const { data: map, loaded, making, step, error, at } = codeMaps.use(doc.id, lang)
  const { tab } = useCodeView(doc.id)
  const finding = useCodeJobs(doc.id, lang, 'find')
  useEffect(() => codePanelShown(doc.id), [doc.id])
  const hunt = useRepoHunt(doc.id)
  const repos = resources.filter(r => r.kind === 'github' || (r.kind === 'huggingface' && !NOT_REPO.test(r.url))).map(r => (r.kind === 'github' ? r.label : r.url.replace(/^https?:\/\/(www\.)?/, '')))
  const [typed, setTyped] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const [onlyDiffers, setOnlyDiffers] = useState(false)
  const list = useRef<HTMLOListElement>(null)
  const address = typed ?? map?.repo ?? repos[0] ?? ''
  const source = map && `${map.repo}@${map.commit}`
  useEffect(() => {
    setTyped(null)
    setAsking(false)
    setOnlyDiffers(false)
  }, [doc.id, source])
  useEffect(() => {
    if (at !== null && tab === 'links') list.current?.querySelector(`[data-n="${at}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [at, tab])
  const make = (repo: string) => {
    endHunt(doc.id)
    void codeMaps.make(doc.id, lang, repo)
  }
  const wait = making && <Making text={t(STEPS[step] ?? STEPS.download!)} onStop={() => codeMaps.stop(doc.id, lang)} />
  const form = (
    <div className="cl-start">
      <Hunt docId={doc.id} lang={lang} onUse={make} />
      {!hunt && (
        <button type="button" className="ui-btn primary cl-auto" onClick={() => void huntRepo(doc.id, lang)}>
          <Glyph name="search" size={14} />
          {t('Find the code automatically')}
        </button>
      )}
      <form
        className="cl-form"
        onSubmit={e => {
          e.preventDefault()
          if (address.trim()) make(address.trim())
        }}
      >
        <label htmlFor="cl-address">{t('Or enter its address')}</label>
        <div className="cl-address">
          <input id="cl-address" value={address} onChange={e => setTyped(e.target.value)} placeholder="github.com/… · huggingface.co/…" spellCheck={false} autoCapitalize="off" autoCorrect="off" />
          <button type="submit" className="ui-btn" disabled={!address.trim()}>
            {t('Link the code')}
          </button>
        </div>
        {repos.length > 1 && (
          <div className="cl-repos">
            {repos.slice(0, 5).map(r => (
              <button key={r} type="button" className={`tr-easy${r === address ? ' on' : ''}`} onClick={() => setTyped(r)}>
                {r.replace('huggingface.co/', 'HF · ')}
              </button>
            ))}
          </div>
        )}
      </form>
    </div>
  )

  if (!map) {
    if (!loaded && !making) return <div className="gd-panel" />
    return (
      <div className="gd-panel">
        {wait || (
          <Blank icon="code" title={t('See the paper’s equations in its code')}>
            {error && <p className="gd-error">{error}</p>}
            {form}
          </Blank>
        )}
      </div>
    )
  }

  const differing = map.links.filter(l => l.differs)
  const off = map.settings.filter(s => !s.same).length
  // Made before there were settings: everything else still works.
  const early = !map.settings.length && !map.flow.length
  const shown = map.links.map((link, n) => ({ link, n })).filter(({ link }) => !onlyDiffers || link.differs)
  if (onlyDiffers) shown.sort((a, b) => Number(!!b.link.major) - Number(!!a.link.major))
  const count: Record<CodeTab, number> = { links: 0, settings: off, files: 0 }
  return (
    <div className={`gd-panel cl-panel${tab === 'files' ? ' wide' : ''}`}>
      <div className="cl-head">
        <button type="button" className="cl-repo" onClick={() => void api.openExternalUrl(repoUrl(map)).catch(() => {})} title={t('Open in the browser')}>
          <RepoIcon repo={map.repo} />
          <span>{map.repo.replace('huggingface.co/', '')}</span>
          {map.commit && <small>{map.commit.slice(0, 7)}</small>}
        </button>
        <button type="button" className={`ann-card-icon-btn${asking ? ' on' : ''}`} disabled={!!making} aria-expanded={asking} onClick={() => setAsking(o => !o)} title={t('Link again or use another repository')} aria-label={t('Link again or use another repository')}>
          <RefreshMiniIcon size={13} />
        </button>
      </div>
      {wait}
      {error && <p className="gd-error">{error}</p>}
      {(asking || hunt) && !making && form}
      <div className="side-switch cl-tabs" role="tablist" aria-label={t('Paper and code')}>
        {TABS.map(x => (
          <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} className={tab === x.id ? 'on' : ''} onClick={() => showCodeTab(doc.id, x.id)}>
            <span>{t(x.label)}</span>
            {count[x.id] > 0 && <small title={t('{n} differ from the paper', { n: count[x.id] })}>{count[x.id]}</small>}
          </button>
        ))}
      </div>

      {tab === 'files' ? (
        <CodeBrowser docId={doc.id} lang={lang} map={map} onJump={onJump} />
      ) : tab === 'settings' ? (
        map.settings.length ? (
          <>
          {map.settings.some(s => CJK.test(s.name)) && (
            <div className="cl-old">
              <span>{t('These names were translated by an earlier version. Link the code again to have them in English.')}</span>
              <button type="button" className="tr-easy" disabled={!!making} onClick={() => make(map.repo)}>
                {t('Link the code again')}
              </button>
            </div>
          )}
          <div className="pn-card cl-settings">
            <div className="cl-settings-head">
              <span>{t('Setting')}</span>
              <span>{t('Paper')}</span>
              <span>{t('Code')}</span>
            </div>
            {map.settings.map(s => (
              <div key={`${s.path}:${s.line}:${s.name}`} className={s.same ? '' : 'off'}>
                <span>
                  <Value text={s.name} />
                </span>
                {s.at ? (
                  <button type="button" onClick={() => onJump(placeOf(s.at!.key))} title={t('Show it in the paper')}>
                    <Value text={s.paper} />
                  </button>
                ) : (
                  <span>
                    <Value text={s.paper} />
                  </span>
                )}
                <button type="button" onClick={() => openFile(doc.id, { path: s.path, from: s.line, to: s.line })} title={`${s.path}:${s.line}`}>
                  <code>{s.code}</code>
                </button>
                {s.note && (
                  <p>
                    <Note text={mended(s.note)} />
                  </p>
                )}
              </div>
            ))}
          </div>
          </>
        ) : (
          <div className="gd-empty">
            <p>{early ? t('These links were made by an earlier version. Link the code again to compare the settings too.') : t('No setting was found in both the paper and the code.')}</p>
            {early && !making && (
              <button type="button" className="ui-btn primary" onClick={() => make(map.repo)}>
                {t('Link the code again')}
              </button>
            )}
          </div>
        )
      ) : (
        <>
          {finding.map(j => (
            <div key={j.key} className="cl-finding">
              {j.request ? (
                <Making text={t('Looking for this passage in the code…')} onStop={() => dropCodeJob(doc.id, lang, j)} />
              ) : (
                <div className="gd-making">
                  <span className="gd-error">{j.error}</span>
                  <button type="button" className="tr-easy ico" onClick={() => dropCodeJob(doc.id, lang, j)} title={t('Close')} aria-label={t('Close')}><Glyph name="close" /></button>
                </div>
              )}
            </div>
          ))}
          {differing.length > 0 && (
            <button type="button" className={`tr-easy cl-differs${onlyDiffers ? ' on' : ''}`} aria-pressed={onlyDiffers} onClick={() => setOnlyDiffers(o => !o)}>
              {t('Differs from the paper ({n})', { n: differing.length })}
            </button>
          )}
          <ol className="pn-card cl-links" ref={list}>
            {shown.map(({ link: l, n }) => {
              const on = at === n
              return (
                <li key={l.at.key} data-n={n} className={on ? 'on' : ''}>
                  <button
                    type="button"
                    className="cl-link"
                    aria-expanded={on}
                    onClick={() => {
                      codeMaps.patch(doc.id, lang, { at: on ? null : n })
                      if (!on) onJump(placeOf(l.at.key))
                    }}
                  >
                    <PrintedEquation doc={doc} at={l.at.key} />
                    <b>
                      <Note text={l.what} />
                      {l.differs && <em className={l.major ? 'major' : ''}>{l.major ? t('Major difference') : t('Differs')}</em>}
                    </b>
                    <code>
                      {l.path.split('/').pop()}:{l.from} · {l.name}
                    </code>
                    {!on && <FirstLines file={map.files[l.path] ?? ''} path={l.path} from={l.from} to={l.to} />}
                  </button>
                  {on && <LinkBody doc={doc} lang={lang} map={map} link={l} />}
                </li>
              )
            })}
          </ol>
          {!onlyDiffers && map.missing.length > 0 && (
            <section className="cl-missing">
              <h3>{t('Not found in the code')}</h3>
              <ul className="pn-card">
                {map.missing.map(m => (
                  <li key={m.key}>
                    <button type="button" onClick={() => onJump(placeOf(m.key))} title={t('Show it in the paper')}>
                      <Passage doc={doc} at={m} />
                    </button>
                    <button type="button" className="tr-easy" disabled={finding.some(j => j.key === m.key && j.request)} onClick={() => findCode(doc.id, lang, m.key)}>
                      {t('Look closer')}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  )
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/

/**
 * Text with `$…$` in it, whole again: maps of earlier versions lost a sign at one end, and a backslash
 * wherever `\t`, `\r`, `\f` or `\b` began a command.
 */
function mended(text: string): string {
  const s = text.replace(/\t/g, '\\t').replace(/\r/g, '\\r').replace(/\f/g, '\\f').replace(/[\b]/g, '\\b')
  const signs = s.replace(/`[^`]*`/g, '').split('$')
  if (signs.length % 2) return s
  return signs.length === 2 && /[\\^_{}]/.test(signs[0]!) ? `$${s}` : `${s}$`
}

/** A value as the paper writes it: words, math between `$` signs, or TeX without them. */
function Value({ text }: { text: string }) {
  const s = mended(text)
  if (s.includes('$')) return <Note text={s} />
  // `batch_size` is a name, `10^{-4}` and `\alpha` are math.
  if (!/\\[a-zA-Z]|\^|_\{|\{,\}/.test(s)) return <>{s.replace(/\\([%#&_])/g, '$1')}</>
  const html = tex(s, false)
  return html.includes('katex-error') ? <>{text}</> : <span dangerouslySetInnerHTML={{ __html: html }} />
}
