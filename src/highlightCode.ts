import { esc } from './render'

const WORDS: Record<string, string> = {
  python: 'def class return if elif else for in while import from as with try except raise pass break continue lambda yield async await None True False and or not is self assert del global',
  rust: 'fn let mut pub struct enum impl trait match if else for in while loop return use mod const static async await Ok Err Some None self Self where',
  other:
    'function const let var return if else for of in while class import export from async await new true false null undefined type interface algorithm input output end do then struct template inline static void float int double bool auto func public private switch case break continue',
}
const FAMILY: Record<string, string> = { py: 'python', ipynb: 'python', python: 'python', rs: 'rust', rust: 'rust' }
const HASH = new Set(['py', 'ipynb', 'python', 'yaml', 'yml', 'toml', 'sh', 'bash', 'jl', 'algorithm'])

/** `names` are marked too, to be followed to where they are defined. Colours comments, strings, numbers and keywords. One pass, so nothing inside a comment is coloured again. */
export function highlightCode(code: string, lang: string, names?: ReadonlySet<string>): string {
  const l = lang.toLowerCase()
  if (!l || l === 'text' || l === 'plain') return esc(code)
  const words = new Set(WORDS[FAMILY[l] ?? 'other']!.split(' '))
  const comment = HASH.has(l) ? '#[^\\n]*' : '//[^\\n]*|/\\*[\\s\\S]*?\\*/'
  const re = new RegExp(`(${comment})|("""[\\s\\S]*?"""|'''[\\s\\S]*?'''|"(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*')|(\\b\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?\\b)|([A-Za-z_]\\w*)`, 'gi')
  let out = ''
  let at = 0
  for (const m of code.matchAll(re)) {
    const cls = m[1] ? 'cmt' : m[2] ? 'str' : m[3] ? 'num' : words.has(m[4]!) ? 'kw' : names?.has(m[4]!) ? 'def' : null
    if (!cls) continue
    out += `${esc(code.slice(at, m.index))}<span class="rm-tok-${cls}">${esc(m[0])}</span>`
    at = m.index + m[0].length
  }
  return out + esc(code.slice(at))
}
