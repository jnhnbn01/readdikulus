import { useId } from 'react'

/**
 * The app icon, drawn for small sizes: the R of Read as a sheet of paper. Its folded stem ends as a bookmark,
 * the hole in it is the spell's star, and its leg is the wand that casts it. Same drawing as `src-tauri/icons/icon-small.svg`.
 */
export function BrandMark({ size = 24 }: { size?: number }) {
  const id = useId()
  return (
    <svg width={size} height={size} viewBox="64 64 896 896" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}tile`} x1=".15" y1="0" x2=".85" y2="1">
          <stop offset="0" stopColor="#5273f6" />
          <stop offset=".5" stopColor="#2b42c2" />
          <stop offset="1" stopColor="#151e66" />
        </linearGradient>
        <linearGradient id={`${id}stem`} gradientUnits="userSpaceOnUse" x1="316" y1="0" x2="452" y2="0">
          <stop offset="0" stopColor="#f4f6ff" />
          <stop offset="1" stopColor="#b9c5f5" />
        </linearGradient>
        <linearGradient id={`${id}page`} gradientUnits="userSpaceOnUse" x1="452" y1="264" x2="720" y2="580">
          <stop offset="0" stopColor="#fff" />
          <stop offset="1" stopColor="#e6ecff" />
        </linearGradient>
        <linearGradient id={`${id}wand`} gradientUnits="userSpaceOnUse" x1="572" y1="628" x2="696" y2="744">
          <stop offset="0" stopColor="#ffe7ab" />
          <stop offset="1" stopColor="#f7b13a" />
        </linearGradient>
      </defs>
      <path d="M512.0 64L632.87 64.00C727.06 64.00 774.16 64.00 824.86 80.03C880.22 100.18 923.82 143.78 943.97 199.14C960.00 249.84 960.00 296.94 960.00 391.13L960.00 632.87C960.00 727.06 960.00 774.16 943.97 824.86C923.82 880.22 880.22 923.82 824.86 943.97C774.16 960.00 727.06 960.00 632.87 960.00L391.13 960.00C296.94 960.00 249.84 960.00 199.14 943.97C143.78 923.82 100.18 880.22 80.03 824.86C64.00 774.16 64.00 727.06 64.00 632.87L64.00 391.13C64.00 296.94 64.00 249.84 80.03 199.14C100.18 143.78 143.78 100.18 199.14 80.03C249.84 64.00 296.94 64.00 391.13 64.00Z" fill={`url(#${id}tile)`} />
      <g transform="translate(512 512) scale(1.42) translate(-523 -518)">
        <path d="M582 306C594.76 377.92 626.08 409.24 698 422C626.08 434.76 594.76 466.08 582 538C569.24 466.08 537.92 434.76 466 422C537.92 409.24 569.24 377.92 582 306Z" fill="#1a2474" />
        <path d="M452 264V764L384.0 710L316 764V290A26 26 0 0 1 342 264Z" fill={`url(#${id}stem)`} />
        <path fillRule="evenodd" d="M451.5 264H562A158 158 0 0 1 562 580H451.5ZM582 306C594.76 377.92 626.08 409.24 698 422C626.08 434.76 594.76 466.08 582 538C569.24 466.08 537.92 434.76 466 422C537.92 409.24 569.24 377.92 582 306Z" fill={`url(#${id}page)`} />
        <path d="M553.6 647.7L670.0 771.8A38 38 0 0 0 722.0 716.2L590.4 608.3A27 27 0 0 0 553.6 647.7Z" fill={`url(#${id}wand)`} />
      </g>
    </svg>
  )
}

/** The app's name, its Read set apart: Riddikulus, the spell, with "rid" turned into "read". */
export function BrandWord() {
  return (
    <span className="brand-word">
      <span className="brand-read">Read</span>dikulus
    </span>
  )
}
