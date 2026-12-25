import { Glyph } from './Glyph'
import { AskLogo } from './BlockCopy'
import { useEffect, useRef, useState } from 'react'
import { api, type AidSpot, type CodeLink, type CodeMap, type Doc, type Lang, type PaperResource } from './api'
import { codeMaps, codePanelShown, dropCodeJob, findCode, openFile, placeOf, showCodeTab, useCodeJobs, useCodeView, walkCode, type CodeTab } from './aids'
import { askAboutCode, CodeBrowser, Lines, useLines, useTerms } from './CodeView'
import { Making, Note } from './GuidePanel'
import { RefreshMiniIcon } from './Icons'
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

/** A passage in the paper's own words, for when it has no name yet. */
function Passage({ doc, at }: { doc: Doc; at: AidSpot }) {
  const block = at.key.startsWith('b:') ? doc.blocks[Number(at.key.slice(2))] : undefined
  if (block?.kind === 'equation') return <span className="cl-tex" dangerouslySetInnerHTML={{ __html: tex(block.tex.join(' ').replace(/\\(?:tag|label)\{[^}]*\}/g, ''), false) }} />
  return <Note text={at.text.replace(/⟦M(\d+)⟧/g, (_, n: string) => `$${doc.math[Number(n)] ?? ''}$`)} />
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
  const repos = resources.filter(r => r.kind === 'github').map(r => r.label)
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
  const make = (repo: string) => void codeMaps.make(doc.id, lang, repo)
  const wait = making && <Making text={t(STEPS[step] ?? STEPS.download!)} onStop={() => codeMaps.stop(doc.id, lang)} />
  const form = (
    <form
      className="cl-form"
      onSubmit={e => {
        e.preventDefault()
        if (address.trim()) make(address.trim())
      }}
    >
      <input value={address} onChange={e => setTyped(e.target.value)} placeholder="github.com/owner/name" aria-label={t('GitHub repository')} spellCheck={false} autoCapitalize="off" autoCorrect="off" />
      {repos.length > 1 && (
        <div className="cl-repos">
          {repos.slice(0, 5).map(r => (
            <button key={r} type="button" className={`tr-easy${r === address ? ' on' : ''}`} onClick={() => setTyped(r)}>
              {r}
            </button>
          ))}
        </div>
      )}
      <button type="submit" className="ui-btn primary" disabled={!address.trim()}>
        {t('Link the code')}
      </button>
    </form>
  )

  if (!map) {
    if (!loaded && !making) return <div className="gd-panel" />
    return (
      <div className="gd-panel">
        {wait || (
          <div className="gd-empty">
            <h3>{t('See the paper’s equations in its code')}</h3>
            <p>{t('The AI reads the GitHub repository, links each equation and step of the method to the lines that carry it out, compares the settings, and points out where the code differs from the paper. The code is only read, never run.')}</p>
            {error && <p className="gd-error">{error}</p>}
            {form}
          </div>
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
      <div className="gd-bar">
        <button type="button" className="cl-repo" onClick={() => void api.openExternalUrl(`https://github.com/${map.repo}/tree/${map.commit || 'HEAD'}`).catch(() => {})} title={t('Open on GitHub')}>
          <span>{map.repo}</span>
          {map.commit && <small>{map.commit.slice(0, 7)}</small>}
        </button>
        <button type="button" className="ann-card-icon-btn" disabled={!!making} aria-expanded={asking} onClick={() => setAsking(o => !o)} title={t('Link again or use another repository')} aria-label={t('Link again or use another repository')}>
          <RefreshMiniIcon size={13} />
        </button>
      </div>
      {wait}
      {error && <p className="gd-error">{error}</p>}
      {asking && !making && form}
      <div className="cl-tabs" role="tablist" aria-label={t('Paper and code')}>
        {TABS.map(x => (
          <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} className={tab === x.id ? 'on' : ''} onClick={() => showCodeTab(doc.id, x.id)}>
            {t(x.label)}
            {count[x.id] > 0 && <small title={t('{n} differ from the paper', { n: count[x.id] })}>{count[x.id]}</small>}
          </button>
        ))}
      </div>

      {tab === 'files' ? (
        <CodeBrowser docId={doc.id} lang={lang} map={map} onJump={onJump} />
      ) : tab === 'settings' ? (
        map.settings.length ? (
          <div className="cl-settings">
            <div className="cl-settings-head">
              <span />
              <span>{t('Paper')}</span>
              <span>{t('Code')}</span>
            </div>
            {map.settings.map(s => (
              <div key={`${s.path}:${s.line}:${s.name}`} className={s.same ? '' : 'off'}>
                <span>
                  <Note text={s.name} />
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
                    <Note text={s.note} />
                  </p>
                )}
              </div>
            ))}
          </div>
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
          <ol className="cl-links" ref={list}>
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
                    <b>
                      <Note text={l.what} />
                      {l.differs && <em className={l.major ? 'major' : ''}>{l.major ? t('Major difference') : t('Differs')}</em>}
                    </b>
                    <code>
                      {l.path.split('/').pop()}:{l.from} · {l.name}
                    </code>
                  </button>
                  {on && <LinkBody doc={doc} lang={lang} map={map} link={l} />}
                </li>
              )
            })}
          </ol>
          {!onlyDiffers && map.missing.length > 0 && (
            <section className="cl-missing">
              <h3>{t('Not found in the code')}</h3>
              <ul>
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

/** A value as the paper writes it, which may be TeX. */
const Value = ({ text }: { text: string }) => (/[\\^_{}]/.test(text) ? <span dangerouslySetInnerHTML={{ __html: tex(text, false) }} /> : <>{text}</>)
