import { useRef } from 'react'

/** A draggable divider. `onDrag` receives the horizontal movement in pixels. */
export function Splitter({ onDrag }: { onDrag: (deltaX: number) => void }) {
  const lastX = useRef<number | null>(null)
  return (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      onPointerDown={(e) => {
        lastX.current = e.clientX
        e.currentTarget.setPointerCapture(e.pointerId)
        document.body.classList.add('resizing')
      }}
      onPointerMove={(e) => {
        if (lastX.current === null) return
        onDrag(e.clientX - lastX.current)
        lastX.current = e.clientX
      }}
      onPointerUp={(e) => {
        lastX.current = null
        e.currentTarget.releasePointerCapture(e.pointerId)
        document.body.classList.remove('resizing')
      }}
    />
  )
}
