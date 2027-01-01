import type { ReactNode } from 'react'

/** The drawing on a button whose meaning needs no word. The button itself carries the name. `b` is the body of a thing: it fills
 * when the button is the one that is on (styles/icons.css). */
const DRAWN = {
  check: <path d="M3.2 8.6 6.6 12 12.9 4.6" />,
  close: <path d="m4 4 8 8M12 4l-8 8" />,
  plus: <path d="M8 3.2v9.6M3.2 8h9.6" />,
  trash: <path d="M2.8 4.4h10.4M6.2 4.2V2.8h3.6v1.4M4.2 4.4l.6 8.8h6.4l.6-8.8M6.8 7v3.6M9.2 7v3.6" />,
  pencil: <path d="M10.6 2.8 13.2 5.4 5.6 13H3v-2.6zM9 4.4 11.6 7" />,
  copy: <><rect x="5.6" y="5.6" width="7.8" height="7.8" rx="1.6" /><path d="M10.4 5.6V4.2a1.6 1.6 0 0 0-1.6-1.6H4.2a1.6 1.6 0 0 0-1.6 1.6v4.6a1.6 1.6 0 0 0 1.6 1.6h1.4" /></>,
  download: <path d="M8 2.6v7.6M4.9 7.2 8 10.3l3.1-3.1M3 13.2h10" />,
  save: <path d="M3 3.8a.9.9 0 0 1 .9-.9h6.6L13 5.4v6.8a.9.9 0 0 1-.9.9H3.9a.9.9 0 0 1-.9-.9zM5.4 2.9v3h4.4v-3M5.2 13.1V9.3h5.6v3.8" />,
  refresh: <path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.8M13.3 2.6v2.7h-2.7" />,
  undo: <path d="M5.6 3.4 2.8 6.2 5.6 9M3 6.2h6.4a3.6 3.6 0 0 1 0 7.2H6.2" />,
  stop: <rect x="4.2" y="4.2" width="7.6" height="7.6" rx="1.6" fill="currentColor" />,
  eye: <><path d="M1.8 8S4 3.9 8 3.9 14.2 8 14.2 8 12 12.1 8 12.1 1.8 8 1.8 8Z" /><circle cx="8" cy="8" r="1.9" /></>,
  columns: <><rect x="2.4" y="3" width="11.2" height="10" rx="1.8" /><path d="M8 3v10" /></>,
  sidebar: <><rect x="2.4" y="3" width="11.2" height="10" rx="1.8" /><path d="M10 3v10" /></>,
  sidebarLeft: <><rect x="2.4" y="3" width="11.2" height="10" rx="1.8" /><path d="M6 3v10" /></>,
  table: <><rect x="2.4" y="3" width="11.2" height="10" rx="1.6" /><path d="M2.4 6.4h11.2M2.4 9.7h11.2M6.4 6.4V13" /></>,
  cards: <><rect x="2.6" y="2.6" width="4.4" height="4.4" rx="1.1" /><rect x="9" y="2.6" width="4.4" height="4.4" rx="1.1" /><rect x="2.6" y="9" width="4.4" height="4.4" rx="1.1" /><rect x="9" y="9" width="4.4" height="4.4" rx="1.1" /></>,
  marker: <><path className="b" d="M9.7 2.9a1 1 0 0 1 1.4 0l2 2a1 1 0 0 1 0 1.4l-5.2 5.1H4.7V8z" /><path d="M2.8 13.6h10.4" /></>,
  underline: <path d="M4.6 2.8v4.4a3.4 3.4 0 0 0 6.8 0V2.8M3.8 13.4h8.4" />,
  textSize: <><path d="M1.6 12.6 5.300 3.400h.800l3.700 9.200M2.900 9.400h5.600M10.400 12.600l2-5h.600l2 5M11.100 10.900h3.200" /></>,
  textBox: <><rect x="2.4" y="2.8" width="11.2" height="10.4" rx="1.6" /><path d="M5.4 6.4V5.6h5.2v.8M8 5.6v4.9M7 10.5h2" /></>,
  areaBox: <path d="M2.6 5V4a1.4 1.4 0 0 1 1.4-1.4h1M11 2.6h1A1.4 1.4 0 0 1 13.4 4v1M13.4 11v1a1.4 1.4 0 0 1-1.4 1.4h-1M5 13.4H4A1.4 1.4 0 0 1 2.6 12v-1M7.2 2.6h1.6M7.2 13.4h1.6M2.6 7.2v1.6M13.4 7.2v1.6" />,
  more: <path d="M3.6 8h.01M8 8h.01M12.4 8h.01" strokeWidth="2.2" />,
  onePage: <rect x="4.2" y="2.4" width="7.6" height="11.2" rx="1.4" />,
  pageOnly: <><rect x="5" y="3" width="6" height="10" rx="1.2" /><path d="M2.9 6.4 1.4 8l1.500 1.600M13.100 6.400 14.600 8l-1.500 1.600" /></>,
  pagesBelow: <><path d="M4.400 1.600v2.200a1.200 1.200 0 0 0 1.200 1.200h4.800a1.200 1.200 0 0 0 1.200-1.200V1.600M4.400 14.400v-5.200a1.200 1.200 0 0 1 1.200-1.200h4.800a1.200 1.200 0 0 1 1.200 1.200v5.200" /></>,
  rising: <path d="M2.4 11.4 6 7.6l2.6 2.4 5-5.4M10.2 4.6h3.4V8" />,
  tag: <><path d="M2.8 7.4V3.7a.9.9 0 0 1 .9-.9h3.7l5.9 5.9a1 1 0 0 1 0 1.4l-3.2 3.2a1 1 0 0 1-1.4 0z" /><circle cx="5.6" cy="5.6" r=".5" /></>,
  folder: <path d="M2.2 12V4.4a1 1 0 0 1 1-1h3l1.4 1.5h5.2a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1Z" />,
  quote: <path d="M6.6 4.2C4.6 4.8 3.2 6.4 3.2 8.8v2.6h3.6V8H5M12.8 4.2c-2 .6-3.4 2.2-3.4 4.6v2.6H13V8h-1.8" />,
  link: <path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.1-2.1a2.6 2.6 0 1 0-3.7-3.7l-.9.9M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.4 8.9a2.6 2.6 0 1 0 3.7 3.7l.9-.9" />,
  selectAll: <><rect x="2.6" y="2.6" width="10.8" height="10.8" rx="2.4" /><path d="M5.3 8.3 7.3 10.2 10.8 6" /></>,
  wand: <path d="m3 13 7-7M9 5l2 2M11.8 2.2v2.6M10.5 3.5h2.6M5 2.8v2M4 3.8h2M12.4 9.4v2M11.4 10.4h2" />,
  back: <path d="M9.8 3.4 5.2 8l4.6 4.6" />,
  library: <><rect className="b" x="2.3" y="2.8" width="3.3" height="10.4" rx="1" /><rect className="b" x="5.6" y="2.8" width="3.3" height="10.4" rx="1" /><rect className="b" x="10" y="3" width="3.2" height="10.2" rx="1" transform="rotate(-13 11.6 8.1)" /></>,
  outline: <path d="M2.8 4h.01M5.6 4h7.6M5.2 8h.01M8 8h5.2M5.2 12h.01M8 12h5.2" />,
  info: <><circle className="b" cx="8" cy="8" r="5.8" /><path d="M8 7.4v3.4M8 5.1h.01" /></>,
  noteAdd: <path d="M12.6 7V5.6l-3-3H4.4a1 1 0 0 0-1 1v8.8a1 1 0 0 0 1 1h3M9.4 2.8v3h3M11.4 9.2v4.6M9.1 11.5h4.6" />,
  file: <path d="M4 2.6h5l3 3v7.8H4zM9 2.6v3h3M6 8.4h4M6 10.8h4" />,
  fit: <path d="M2.8 6V2.8H6M10 2.8h3.2V6M13.2 10v3.2H10M6 13.2H2.8V10" />,
  shuffle: <path d="M2.6 4.6h2.2c3 0 3.4 6.8 6.4 6.8h2M11.4 9.4l2 2-2 2M2.6 11.4h2.2c1 0 1.7-.7 2.2-1.6M9 6.2c.5-.9 1.2-1.6 2.2-1.6h2M11.4 2.6l2 2-2 2" />,
  roadmap: <><circle cx="4" cy="4" r="1.5" /><circle cx="12" cy="12" r="1.5" /><path d="M5.5 4h4.8a2 2 0 0 1 0 4H5.7a2 2 0 0 0 0 4h4.8" /></>,
  newChat: <path d="M8 2.8H4.2A1.4 1.4 0 0 0 2.8 4.2v7.6a1.4 1.4 0 0 0 1.4 1.4h7.6a1.4 1.4 0 0 0 1.4-1.4V8M12 2.6 13.4 4 8.4 9l-2 .6.6-2z" />,
  open: <path d="M9.4 2.8h3.8v3.8M13 3 7.6 8.4M11.4 9.4v2.8a1 1 0 0 1-1 1H3.8a1 1 0 0 1-1-1V5.6a1 1 0 0 1 1-1h2.8" />,
  shrink: <path d="M6 2.8V6H2.8M10 2.8V6h3.2M13.2 10H10v3.2M2.8 10H6v3.2" />,
  imageOff: <><path d="M5.2 3h6.6A1.4 1.4 0 0 1 13.2 4.4v6.4M12.4 13H4.2a1.4 1.4 0 0 1-1.4-1.4V4.4c0-.3.1-.6.3-.9M2.8 10.8l3-2.8 4.9 4.9M2.2 2.2l11.6 11.6" /><circle cx="10.2" cy="6" r=".6" /></>,
  translateOff: <path d="M5.4 4H9M2.4 4h.8M5.8 2.6V4M7.9 4c-.3 1.2-.8 2.2-1.5 3M4 4.6c.6 1.8 1.7 3.2 3.2 4M2.6 9.2c1.1-.4 2-1 2.8-1.8M10.4 7.2l2.8 6M8 13.2l1.2-2.6M2.2 2.2l11.6 11.6" />,
  code: <path d="M5.4 4.4 1.8 8l3.6 3.6M10.6 4.4 14.2 8l-3.6 3.6" />,
  translate: <path d="M2 4h6.6M5.3 2.5V4M7.6 4c-.5 2.5-2.5 4.6-5.2 5.6M3.5 4c.6 2 2 3.8 4.1 4.8M8 13.5l3-6.9 3 6.9M9.1 11.2h3.8" />,
  guide: <path d="M2.6 3.4h10.8M2.6 6.7h10.8M2.6 10h5.6M2.6 13.2h3.4M10.2 11.7l1.5 1.5 2.4-3" />,
  // Lines of text, one of them highlighted, and the spark of the AI that did it.
  autoMarker: (
    <>
      <rect x="1" y="7.2" width="13.8" height="4.4" rx="1.3" fill="#ffcb1f" stroke="none" />
      <path d="M3 9.4h9.2" stroke="#3a2c00" />
      <path d="M1.9 4.6h4.3M1.9 14.2h7.4" />
      <path d="M11.6.1c.58 2.300 1.300 3.020 3.600 3.600-2.300.58-3.020 1.300-3.600 3.600-.58-2.300-1.300-3.020-3.600-3.600 2.300-.58 3.020-1.300 3.600-3.600Z" fill="currentColor" stroke="none" />
    </>
  ),
  distill: <><path className="b" d="M8 2.2c2.7 3.1 4.2 5.3 4.2 7.4a4.2 4.2 0 0 1-8.4 0c0-2.1 1.5-4.3 4.2-7.4Z" /><path d="M6 9.8a2 2 0 0 0 2 2" /></>,
  mindmap: <><rect className="b" x="5.3" y="6" width="5.4" height="4" rx="2" /><path d="M5.3 8C3.5 8 4.6 4 2.9 4M5.3 8c-1.8 0-.7 4-2.4 4M10.7 8c1.8 0 .7-4 2.4-4M10.7 8c1.8 0 .7 4 2.4 4" /><path d="M2.3 4h.01M2.3 12h.01M13.7 4h.01M13.7 12h.01" strokeWidth="2.3" /></>,
  lock: <><rect x="3.400" y="7" width="9.200" height="6.400" rx="1.600" /><path d="M5.400 7V5.200a2.600 2.600 0 0 1 5.200 0V7" /></>,
  bulb: <path d="M6.200 11.200c0-1.300-2-2.100-2-4.600a3.800 3.800 0 0 1 7.600 0c0 2.500-2 3.300-2 4.600zM6.700 13.600h2.600" />,
  spark: <path className="b" d="M8 2.2c.5 3.4 2.4 5.3 5.8 5.8-3.4.5-5.3 2.4-5.8 5.8-.5-3.4-2.4-5.3-5.8-5.8 3.4-.5 5.3-2.4 5.8-5.8Z" />,
  search: <><circle cx="7" cy="7" r="4.4" /><path d="m10.4 10.4 3 3" /></>,
  target: <><circle cx="8" cy="8" r="4.2" /><path d="M8 1.9v2.7M8 11.4v2.7M1.9 8h2.7M11.4 8h2.7" /></>,
  pin: <path d="M6 2.6h4l-.5 4.2 2 2.2h-7l2-2.2zM8 9v4.6" />,
  cutOut: <><path d="M2.4 5.6V4.2a1.8 1.8 0 0 1 1.8-1.8h1.4M10.4 2.4h1.4a1.8 1.8 0 0 1 1.8 1.8v1.4M2.4 10.4v1.4a1.8 1.8 0 0 0 1.8 1.8h1.4" /><rect x="7.4" y="8" width="6.2" height="5.6" rx="1.3" fill="currentColor" stroke="none" /></>,
  float: <><rect className="b" x="2" y="3" width="12" height="10" rx="2" /><rect x="7.4" y="7.7" width="4.6" height="3.3" rx=".9" fill="currentColor" stroke="none" /></>,
  window: <><rect x="2.4" y="3" width="11.2" height="10" rx="1.8" /><path d="M2.4 6h11.2M4.6 4.55h.01M6.4 4.55h.01" /></>,
  anchorView: <><rect x="2.2" y="3" width="11.6" height="10" rx="1.8" /><path d="M3.9 3H8v10H3.9A1.7 1.7 0 0 1 2.2 11.3V4.7A1.7 1.7 0 0 1 3.9 3z" fill="currentColor" fillOpacity=".85" /><path d="M9.7 6.7 10.9 5.5l1.2 1.2M9.7 9.3l1.2 1.2 1.2-1.2" /></>,
  marginNote: <><rect x="5.2" y="2.6" width="5.6" height="10.8" rx="1.1" /><path d="M7 5.4h2M7 7.6h2" /><path d="M2 5.6h1.4M2 7.8h1.4M12.6 8.4H14M12.6 10.6H14" strokeWidth="1.8" /></>,
  globe: <><circle cx="8" cy="8" r="5.8" /><path d="M2.2 8h11.6M8 2.2c3.2 3.6 3.2 8 0 11.6-3.2-3.6-3.2-8 0-11.6Z" /></>,
  note: <><path className="b" d="M3 4.2a1.4 1.4 0 0 1 1.4-1.4h7.2A1.4 1.4 0 0 1 13 4.2v5.4l-3.5 3.6H4.4A1.4 1.4 0 0 1 3 11.8z" /><path d="M13 9.6h-2.1a1.4 1.4 0 0 0-1.4 1.4v2.2M5.6 5.9h4.8M5.6 8.3h2.4" /></>,
  context: <><path d="M1.9 4h4M1.9 8h2.6M1.9 12h4" /><rect className="b" x="8" y="4" width="6.2" height="8" rx="1.5" /><path d="m8.6 10.7 1.7-2 1.5 1.5.8-.7 1.2 1.2" /><path d="M11.9 6.5h.01" strokeWidth="1.9" /></>,
  graph: <><circle className="b" cx="8" cy="3.9" r="1.9" /><circle className="b" cx="3.8" cy="11.7" r="1.9" /><circle className="b" cx="12.2" cy="11.7" r="1.9" /><path d="M7.1 5.6 4.7 10M8.9 5.6l2.4 4.4M5.7 11.7h4.6" /></>,
  survey: <><circle className="b" cx="7" cy="7" r="4.7" /><path d="m10.5 10.5 3.1 3.1" /><path d="M7 4.4c.26 1.7.9 2.34 2.6 2.6-1.7.26-2.34.9-2.6 2.6-.26-1.7-.9-2.34-2.6-2.6 1.7-.26 2.34-.9 2.6-2.6Z" fill="currentColor" stroke="none" /></>,
  feed: <><path className="b" d="M2.3 4A1.2 1.2 0 0 1 3.5 2.8h6.8A1.2 1.2 0 0 1 11.5 4v9.2H4a1.7 1.7 0 0 1-1.7-1.7z" /><path d="M11.5 6.3h1.2a1 1 0 0 1 1 1v4.8a1.1 1.1 0 0 1-2.2 0M4.8 5.7H9M4.8 8.2H9M4.8 10.6h2.3" /></>,
  podium: <path className="b" d="M6 13V4.1a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v5.1h2.6a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3.4a1 1 0 0 1-1-1V7.7a1 1 0 0 1 1-1H6M10 9.2V13" />,
  addFile: <><path className="b" d="M9 2.4H4.6a1.2 1.2 0 0 0-1.2 1.2v8.8a1.2 1.2 0 0 0 1.2 1.2h6.8a1.2 1.2 0 0 0 1.2-1.2V6z" /><path d="M9 2.4V5a1 1 0 0 0 1 1h2.6M8 8.1v3.4M6.3 9.8h3.4" /></>,
} satisfies Record<string, ReactNode>
export type GlyphName = keyof typeof DRAWN

export function Glyph({ name, size = 15, busy = false }: { name: GlyphName; size?: number; busy?: boolean }) {
  if (busy) return <span className="working-spin" aria-hidden="true" />
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {DRAWN[name]}
    </svg>
  )
}
