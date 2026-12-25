/** Shared crisp vector UI icons sized consistently across the IDE chrome. */

export function ChevronDownIcon({ size = 12, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6.2 8 10.2 12 6.2" />
    </svg>
  )
}

export function ChevronRightIcon({ size = 13, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6.2 4 10.2 8 6.2 12" />
    </svg>
  )
}

export function PlusIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M8 3.2v9.6M3.2 8h9.6" />
    </svg>
  )
}

export function CloseIcon({ size = 13, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8" />
    </svg>
  )
}

export function RefreshMiniIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M13 8a5 5 0 1 1-1.35-3.4" />
      <path d="M13.2 2.6v2.7h-2.7" />
    </svg>
  )
}

/** Crisp 8-tooth precision gear icon for Settings. */
export function GearIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </svg>
  )
}

/** 8-ray sun icon used for the rail Light/Dark theme switcher. */
export function ThemeToggleSunIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="2.6" />
      <path d="M8 1.7v1.5M8 12.8v1.5M1.7 8h1.5M12.8 8h1.5M3.55 3.55l1.05 1.05M11.4 11.4l1.05 1.05M12.45 3.55l-1.05 1.05M4.6 11.4l-1.05 1.05" />
    </svg>
  )
}

/** 4-grid icon for "All sources" filter in Hot Papers dock. */
export function AllSourcesIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2.2" y="2.2" width="4.6" height="4.6" rx="1.2" />
      <rect x="9.2" y="2.2" width="4.6" height="4.6" rx="1.2" />
      <rect x="2.2" y="9.2" width="4.6" height="4.6" rx="1.2" />
      <rect x="9.2" y="9.2" width="4.6" height="4.6" rx="1.2" />
    </svg>
  )
}

/** Stylized crossed-X ribbon emblem for alphaXiv / arXiv. */
export function AlphaXivIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3 2.5 8 7.7 13 2.5" stroke="#c81e51" strokeWidth="2.05" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 13.5 8 8.3 13 13.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" opacity=".82" />
      <path d="M4.5 3.8 11.5 12.2" stroke="#c81e51" strokeWidth="1.95" strokeLinecap="round" />
    </svg>
  )
}

/** Hugging Face smiling face with hugging hands icon. */
export function HuggingFaceIcon({ size = 15, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="11.2" r="8.2" fill="#FFD21E" stroke="#D99B00" strokeWidth="1.2" />
      <circle cx="9.2" cy="9.6" r="1.15" fill="#2B2318" />
      <circle cx="14.8" cy="9.6" r="1.15" fill="#2B2318" />
      <circle cx="7.1" cy="11.4" r="1.1" fill="#FF9D5C" opacity=".85" />
      <circle cx="16.9" cy="11.4" r="1.1" fill="#FF9D5C" opacity=".85" />
      <path d="M9.1 12.6c.75 1.55 2.05 2.2 2.9 2.2s2.15-.65 2.9-2.2" stroke="#2B2318" strokeWidth="1.5" strokeLinecap="round" />
      <path
        d="M5.2 14.4c-1.2.4-2.1 1.5-1.9 2.9.2 1.5 1.5 2.4 3.1 2.4 1.4 0 2.5-.6 3.1-1.5"
        fill="#FFD21E"
        stroke="#D99B00"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M18.8 14.4c1.2.4 2.1 1.5 1.9 2.9-.2 1.5-1.5 2.4-3.1 2.4-1.4 0-2.5-.6-3.1-1.5"
        fill="#FFD21E"
        stroke="#D99B00"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function FlameMiniIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
    </svg>
  )
}

export function ClockMiniIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" />
      <path d="M8 4.8v3.4l2.2 1.4" />
    </svg>
  )
}

export function NewChatIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8.5 2.5H4A1.5 1.5 0 0 0 2.5 4v8A1.5 1.5 0 0 0 4 13.5h8a1.5 1.5 0 0 0 1.5-1.5V7.5" />
      <path d="M11.8 2.2 13.8 4.2 8.2 9.8 6 10l.2-2.2 5.6-5.6Z" />
    </svg>
  )
}

export function CheckIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M3.5 8.5l3 3 6-7" />
    </svg>
  )
}

export function ExternalIcon({ size = 12, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M5.5 4.5h6v6M11.5 4.5l-7 7" />
    </svg>
  )
}

export function MoreIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.2" />
      <circle cx="8" cy="8" r="1.2" />
      <circle cx="12.5" cy="8" r="1.2" />
    </svg>
  )
}

export function LibraryIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M3 3v10M6.2 3v10M9.2 3.4l3.4 9.4" />
    </svg>
  )
}

/** Translation: a Han character beside a Latin letter. */
export function TranslateIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M3 5.5h11M8.5 3v2.5M5 9.5c1.2 2.6 3.6 4.7 6.5 5.8M12 5.5c-.9 4.4-3.9 7.9-8.5 9.8" />
      <path d="m12.5 21 4.25-10L21 21M14 17.6h5.5" />
    </svg>
  )
}

/** Comparing two papers: a pair of scales. */
export function CompareIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M12 4v16M8 20h8M5 7h14" />
      <path d="M5 7 2.5 13.5a2.6 2.6 0 0 0 5 0zM19 7l-2.5 6.5a2.6 2.6 0 0 0 5 0z" />
    </svg>
  )
}
