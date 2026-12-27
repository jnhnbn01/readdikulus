import type { PaperView } from './useTabs'

export function PdfIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.5 1.75H4.25a1.5 1.5 0 0 0-1.5 1.5v9.5a1.5 1.5 0 0 0 1.5 1.5h7.5a1.5 1.5 0 0 0 1.5-1.5V5.5Z" />
      <path d="M9.5 1.75V5.5h3.75" />
      <path d="M5.5 9.25h5M5.5 11.5h3.25" strokeLinecap="round" />
    </svg>
  )
}

export function SearchIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
      <circle cx="7" cy="7" r="4.75" />
      <path d="m10.5 10.5 3.75 3.75" />
    </svg>
  )
}

/** Parallel bilingual text columns (Original + Translation side by side inside one paper). */
export function BilingualIcon({ width = 16, height = 13 }: { width?: number; height?: number }) {
  return (
    <svg width={width} height={height} viewBox="0 0 16 13" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" aria-hidden="true">
      <path d="M1.5 3h4.5M1.5 6.5h4.5M1.5 10h3.1" />
      <path d="M8 1.5v10" strokeOpacity="0.45" strokeWidth="1.15" />
      <path d="M10 3h4.5M10 6.5h4.5M10 10h3.1" />
    </svg>
  )
}

/** Dual-paper split workspace icon: two separate window panes side by side. */
export function SplitPaneIcon() {
  return (
    <svg width="16" height="14" viewBox="0 0 17 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="1.2" y="1.8" width="6.2" height="10.4" rx="1.6" />
      <rect x="9.6" y="1.8" width="6.2" height="10.4" rx="1.6" />
      <path d="M1.5 4.8h5.6M9.9 4.8h5.6" strokeWidth="1.1" strokeOpacity="0.7" />
    </svg>
  )
}

export function RightSidebarIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
      <path d="M10 2.75v10.5" />
    </svg>
  )
}

export function RefreshIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13.2 8a5.2 5.2 0 1 1-1.35-3.5" />
      <path d="M13.5 2.5v2.7h-2.7" />
    </svg>
  )
}

/** Iconic Cornell arXiv crossed-chi ribbon emblem. */
export function ArxivIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.1 2.4 8 7.55 12.9 2.4" stroke="#b31b1b" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.1 13.6 8 8.45 12.9 13.6" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" opacity=".78" />
      <path d="M4.6 3.9 11.4 12.1" stroke="#b31b1b" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  )
}

export function BibtexIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="1.5 1.5 13 13" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5.2 3.2c-1.2 0-1.7.65-1.7 1.7v1.8c0 .7-.45 1.3-1.2 1.3.75 0 1.2.6 1.2 1.3v1.8c0 1.05.5 1.7 1.7 1.7" />
      <path d="M10.8 3.2c1.2 0 1.7.65 1.7 1.7v1.8c0 .7.45 1.3 1.2 1.3-.75 0-1.2.6-1.2 1.3v1.8c0 1.05-.5 1.7-1.7 1.7" />
      <path d="M6.4 6.7h3.2M6.4 9.5h2.4" />
    </svg>
  )
}

// Compact glyphs for the reader dock's PDF | Body | Roadmap switch.
export function PaperViewIcon({ view }: { view: PaperView }) {
  const common = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
  if (view === 'reader')
    return (
      <svg {...common}>
        <path d="M3 3.5h10M3 6.5h10M3 9.5h10M3 12.5h6" />
      </svg>
    )
  if (view === 'roadmap')
    return (
      <svg {...common}>
        <circle cx="4" cy="3.8" r="1.6" />
        <circle cx="12" cy="12.2" r="1.6" />
        <path d="M5.6 3.8H10a2.2 2.2 0 0 1 0 4.4H6a2.2 2.2 0 0 0 0 4.4h4.4" />
      </svg>
    )
  return (
    <svg {...common}>
      <path d="M4 1.8h5.2L12.5 5v9.2H4z" />
      <path d="M9 1.8V5.2h3.5" />
      <path d="M6 9.5h4.5M6 11.8h3" />
    </svg>
  )
}
