import type { ReactNode } from 'react'

function Svg({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

export const IconFolder = () => (
  <Svg>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </Svg>
)
export const IconFile = () => (
  <Svg>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
  </Svg>
)
export const IconUpload = () => (
  <Svg>
    <path d="M12 16V4" />
    <path d="m7 9 5-5 5 5" />
    <path d="M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2" />
  </Svg>
)
export const IconRefresh = () => (
  <Svg>
    <path d="M20 11a8 8 0 0 0-14.9-3M4 13a8 8 0 0 0 14.9 3" />
    <path d="M5 4v4h4M19 20v-4h-4" />
  </Svg>
)
export const IconChevron = ({ open }: { open: boolean }) => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.4"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform 120ms' }}
    aria-hidden="true"
  >
    <path d="m9 6 6 6-6 6" />
  </svg>
)
export const IconLeft = () => (
  <Svg>
    <path d="m15 6-6 6 6 6" />
  </Svg>
)
export const IconRight = () => (
  <Svg>
    <path d="m9 6 6 6-6 6" />
  </Svg>
)
export const IconSearch = () => (
  <Svg>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m20 20-4.2-4.2" />
  </Svg>
)
export const IconPlus = () => (
  <Svg>
    <path d="M12 5v14M5 12h14" />
  </Svg>
)
export const IconMinus = () => (
  <Svg>
    <path d="M5 12h14" />
  </Svg>
)
export const IconSettings = () => (
  <Svg>
    <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
    <circle cx="16" cy="6" r="2" />
    <circle cx="10" cy="12" r="2" />
    <circle cx="18" cy="18" r="2" />
  </Svg>
)
export const IconSidebar = () => (
  <Svg>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M9 4v16" />
  </Svg>
)
export const IconPanelRight = () => (
  <Svg>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M15 4v16" />
  </Svg>
)
export const IconTranslate = () => (
  <Svg>
    <path d="M4 6h9M8.5 4v2M11 6c-.6 3.5-3 6.5-7 8" />
    <path d="M6 9c1 2.4 3 4.2 5.5 5" />
    <path d="m13 20 4-9 4 9M14.4 17h5.2" />
  </Svg>
)
export const IconSend = () => (
  <Svg>
    <path d="M12 19V5" />
    <path d="m6 11 6-6 6 6" />
  </Svg>
)
export const IconStop = () => (
  <Svg>
    <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none" />
  </Svg>
)
export const IconTrash = () => (
  <Svg>
    <path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13" />
  </Svg>
)
export const IconClose = () => (
  <Svg>
    <path d="M6 6l12 12M18 6 6 18" />
  </Svg>
)
export const IconWidth = () => (
  <Svg>
    <path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4" />
  </Svg>
)
export const IconPen = () => (
  <Svg>
    <path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z" />
    <path d="m14.5 6.5 3 3" />
  </Svg>
)
export const IconHighlighter = () => (
  <Svg>
    <path d="m9 14 6.5-8.5a1.8 1.8 0 0 1 2.6-.3l.7.6a1.8 1.8 0 0 1 .2 2.5L12.5 17z" />
    <path d="m9 14-2 3 2.5 2 3-2" />
    <path d="M4 20h7" />
  </Svg>
)
export const IconEraser = () => (
  <Svg>
    <path d="m7 19-3.3-3.3a1.5 1.5 0 0 1 0-2.1L13 4.3a1.5 1.5 0 0 1 2.1 0l4.6 4.6a1.5 1.5 0 0 1 0 2.1L12 19z" />
    <path d="m8.5 9 6.5 6.5M7 19h13" />
  </Svg>
)
export const IconMic = ({ size }: { size?: number }) => (
  <Svg size={size}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
  </Svg>
)
export const IconUndo = () => (
  <Svg>
    <path d="M8 6 4 10l4 4" />
    <path d="M4 10h10a5 5 0 0 1 0 10h-3" />
  </Svg>
)
export const IconRedo = () => (
  <Svg>
    <path d="m16 6 4 4-4 4" />
    <path d="M20 10H10a5 5 0 0 0 0 10h3" />
  </Svg>
)
