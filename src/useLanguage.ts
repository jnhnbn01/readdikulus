import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { type Lang, type Language, api } from './api'
import { setUiLang } from './i18n'

const LANG_KEY = 'openpaper.lang'

/** The saved target language if still supported, else the first one matching the system language, else Korean. */
function pickLang(langs: Language[], saved: string | null): Lang {
  if (saved && langs.some(l => l.code === saved)) return saved
  const prefs = navigator.languages?.length ? navigator.languages : [navigator.language]
  for (const p of prefs) {
    const hit = langs.find(l => l.code === p.toLowerCase().split('-')[0])
    if (hit) return hit.code
  }
  return 'ko'
}

/** The language papers are translated into, which the interface follows. */
export function useLanguage() {
  const [langs, setLangs] = useState<Language[]>([])
  const [lang, setLang] = useState<Lang>(() => localStorage.getItem(LANG_KEY) ?? 'ko')
  useEffect(() => {
    api
      .languages()
      .then(list => {
        setLangs(list)
        setLang(pickLang(list, localStorage.getItem(LANG_KEY)))
      })
      .catch(() => {})
  }, [])
  // The interface follows the translation language.
  useLayoutEffect(() => void setUiLang(lang), [lang])
  // Read inside `open` after its awaits, so a paper that finishes importing opens in the language picked meanwhile.
  const langRef = useRef(lang)
  langRef.current = lang
  const changeLang = (next: Lang) => {
    localStorage.setItem(LANG_KEY, next)
    setLang(next)
  }
  const langName = langs.find(l => l.code === lang)?.native ?? lang
  // Compact column labels for the dock: the source is English; the translation shows the target code.
  const langCode = (lang.split(/[-_]/)[0] || lang).toUpperCase()

  return { changeLang, lang, langCode, langName, langRef, langs }
}
export type LanguageState = ReturnType<typeof useLanguage>
