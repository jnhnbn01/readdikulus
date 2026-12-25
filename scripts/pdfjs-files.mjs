import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../node_modules/pdfjs-dist')
const dirs = ['cmaps', 'standard_fonts', 'wasm', 'iccs']

/** Vite plugin: serves the files pdf.js loads while it runs (character maps, fonts, image decoders) under `/pdfjs/`. */
export function pdfjsFiles() {
  return {
    name: 'pdfjs-files',
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const [, dir, name] = (req.url ?? '').split('?')[0].split('/')
        const file = dir && name && dirs.includes(dir) && !name.includes('..') ? join(root, dir, name) : ''
        if (!file || !existsSync(file)) return next()
        if (name.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm')
        createReadStream(file).pipe(res)
      })
    },
    generateBundle() {
      for (const dir of dirs)
        for (const name of readdirSync(join(root, dir)))
          this.emitFile({ type: 'asset', fileName: `pdfjs/${dir}/${name}`, source: readFileSync(join(root, dir, name)) })
    },
  }
}
