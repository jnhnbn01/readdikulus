import { Component, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import 'katex/dist/katex.min.css'
import './styles/tokens.css'
import './style.css'
import './styles/controls.css'
import './styles/shell.css'
import './styles/library.css'
import './styles/pages.css'
import './styles/feeds.css'
import './styles/reader.css'
import './styles/dock.css'
import './styles/pdf.css'
import './styles/colors.css'
import './styles/aids.css'
import './styles/distill.css'
import './styles/mindmap.css'
import './styles/icons.css'
import './styles/surfaces.css'
import './styles/paper.css'
import './styles/peek.css'
import './styles/frame.css'
import './styles/windows.css'
import './styles/polish.css'
import './styles/ink.css'
import './styles/popups.css'
import './styles/type.css'
import { NOTE_WINDOW, PIECE_WINDOW } from './appWindow'
import { applyReaderLight, applyTheme, initialReaderLight, initialTheme } from './theme'
import { applyAppearance } from './appearance'
import { isMac } from './platform'
import { showTitles } from './tips'
import { followWidth } from './widths'
import { selectByDragging } from './dragSelect'
import { dragWindowByFrame } from './dragWindow'
import { setUiLang } from './i18n'

class RootErrorBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state: { error: string | null } = { error: null }
  static getDerivedStateFromError(err: unknown) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div
        style={{
          height: '100vh',
          display: 'grid',
          placeItems: 'center',
          padding: 24,
          background: 'var(--bg)',
          color: 'var(--text)',
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}
      >
        <div style={{ maxWidth: 420, textAlign: 'center', display: 'grid', gap: 12 }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>Readdikulus encountered a rendering error</h2>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)', wordBreak: 'break-word' }}>
            {this.state.error}
          </p>
          <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: '7px 14px',
                borderRadius: 8,
                border: '1px solid var(--line)',
                background: 'var(--ink)',
                color: 'var(--on-ink)',
                cursor: 'pointer',
              }}
            >
              Reload
            </button>
          </div>
        </div>
      </div>
    )
  }
}

// Before the first paint, so a dark-mode reader never sees a white flash.
applyTheme(initialTheme())
applyReaderLight(initialReaderLight())
applyAppearance()
followWidth()
showTitles()
dragWindowByFrame()
selectByDragging()
// macOS draws the window buttons over the app; styles/shell.css leaves room for them only there.
document.documentElement.classList.toggle('mac', isMac)
// A small window loads what it shows, not the whole app.
const page: Promise<ReactNode> = NOTE_WINDOW
  ? import('./NoteWindow').then(m => <m.NoteWindow />)
  : PIECE_WINDOW
    ? import('./PieceWindow').then(m => <m.PieceWindow opened={PIECE_WINDOW!} />)
    : import('./App').then(m => <m.App />)
// The letters of equations, before a paper asks for them: coming while it is on screen, they have all of it laid out once more.
if (!NOTE_WINDOW && !PIECE_WINDOW) window.setTimeout(() => void Promise.all(['KaTeX_Main', 'bold 1em KaTeX_Main', 'italic 1em KaTeX_Math', 'KaTeX_AMS', 'KaTeX_Size1', 'KaTeX_Size2', 'KaTeX_Size3', 'KaTeX_Size4'].map(f => document.fonts.load(f.includes(' ') ? f : `1em ${f}`))).catch(() => {}), 1500)
// The interface follows the translation language picked in the sidebar (Korean by default).
void Promise.all([page, setUiLang(localStorage.getItem('openpaper.lang') ?? 'ko')]).then(([page]) =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <RootErrorBoundary>
        {page}
      </RootErrorBoundary>
    </StrictMode>
  )
)
