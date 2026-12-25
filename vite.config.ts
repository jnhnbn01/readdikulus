import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import pkg from './package.json'
import { pdfjsFiles } from './scripts/pdfjs-files.mjs'

export default defineConfig({
  plugins: [react(), pdfjsFiles()],
  clearScreen: false,
  define: { __APP_VERSION__: JSON.stringify(pkg.version.replace('+', '.')) },
  server: { host: '127.0.0.1', port: 1430, strictPort: true },
  build: {
    target: 'safari15',
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) return 'vendor-react'
          if (id.includes('node_modules/katex')) return 'vendor-katex'
          if (id.includes('node_modules/@tauri-apps')) return 'vendor-tauri'
        },
      },
    },
  },
})
