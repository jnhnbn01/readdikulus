import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

// One bracket left open swallows every rule after it, in this file and in those after it, and the build only warns.
test('no style sheet leaves a bracket open', () => {
  const files = ['src/style.css', ...readdirSync('src/styles').filter(f => f.endsWith('.css')).map(f => `src/styles/${f}`)]
  for (const file of files) {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, s => s.replace(/[^\n]/g, ' '))
    const open = []
    css.split('\n').forEach((line, i) => {
      for (const c of line) {
        if ('([{'.includes(c)) open.push([c, i + 1])
        else if (')]}'.includes(c)) assert.equal(open.pop()?.[0], { ')': '(', ']': '[', '}': '{' }[c], `${file}:${i + 1}`)
      }
    })
    assert.deepEqual(open, [], file)
  }
})
