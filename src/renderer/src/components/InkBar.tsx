import type { InkTool } from '../lib/inkController'
import { IconEraser, IconHighlighter, IconPen, IconRedo, IconTrash, IconUndo } from './Icons'

/** The user's handwriting tools: the pen and the highlighter each keep their own colour and width. */
export interface InkPrefs {
  kind: InkTool['kind']
  pen: { color: string; size: number }
  highlighter: { color: string; size: number }
}

export const DEFAULT_INK_PREFS: InkPrefs = {
  kind: 'pen',
  pen: { color: '#1f1f1f', size: 1.8 },
  highlighter: { color: '#ffe14d', size: 12 }
}

const PALETTE = {
  pen: { colors: ['#1f1f1f', '#d92b2b', '#1e5fd8', '#1a8f4c', '#8a3fd1'], sizes: [1.1, 1.8, 3] },
  highlighter: { colors: ['#ffe14d', '#8ef08a', '#ff9ecf', '#8fd3ff'], sizes: [8, 12, 18] }
}

/** The tool the viewer should draw with, derived from the preferences. */
export function activeTool(prefs: InkPrefs): InkTool {
  const source = prefs.kind === 'highlighter' ? prefs.highlighter : prefs.pen
  return { kind: prefs.kind, color: source.color, size: source.size }
}

interface Props {
  prefs: InkPrefs
  canUndo: boolean
  canRedo: boolean
  onChange(prefs: InkPrefs): void
  onUndo(): void
  onRedo(): void
  onClearPage(): void
  onDone(): void
}

export function InkBar({ prefs, canUndo, canRedo, onChange, onUndo, onRedo, onClearPage, onDone }: Props) {
  const drawing = prefs.kind === 'eraser' ? null : prefs.kind
  const current = drawing ? prefs[drawing] : null
  const palette = drawing ? PALETTE[drawing] : null
  const tools: { kind: InkTool['kind']; label: string; icon: React.ReactNode }[] = [
    { kind: 'pen', label: '笔', icon: <IconPen /> },
    { kind: 'highlighter', label: '荧光笔', icon: <IconHighlighter /> },
    { kind: 'eraser', label: '橡皮（擦掉整笔）', icon: <IconEraser /> }
  ]

  return (
    <div className="ink-bar" role="toolbar" aria-label="手写工具">
      {tools.map((tool) => (
        <button
          key={tool.kind}
          className={`icon-btn${prefs.kind === tool.kind ? ' on' : ''}`}
          title={tool.label}
          aria-pressed={prefs.kind === tool.kind}
          onClick={() => onChange({ ...prefs, kind: tool.kind })}
        >
          {tool.icon}
        </button>
      ))}

      {drawing && current && palette && (
        <>
          <span className="ink-sep" />
          {palette.colors.map((color) => (
            <button
              key={color}
              className={`ink-color${current.color === color ? ' on' : ''}`}
              style={{ background: color }}
              title="颜色"
              aria-pressed={current.color === color}
              onClick={() => onChange({ ...prefs, [drawing]: { ...current, color } })}
            />
          ))}
          <span className="ink-sep" />
          {palette.sizes.map((size, index) => (
            <button
              key={size}
              className={`ink-size${current.size === size ? ' on' : ''}`}
              title={['细', '中', '粗'][index]}
              aria-pressed={current.size === size}
              onClick={() => onChange({ ...prefs, [drawing]: { ...current, size } })}
            >
              <span style={{ width: 5 + index * 4, height: 5 + index * 4 }} />
            </button>
          ))}
        </>
      )}

      <span className="ink-sep" />
      <button className="icon-btn" onClick={onUndo} disabled={!canUndo} title="撤销（Ctrl+Z）">
        <IconUndo />
      </button>
      <button className="icon-btn" onClick={onRedo} disabled={!canRedo} title="重做（Ctrl+Y）">
        <IconRedo />
      </button>
      <button className="icon-btn" onClick={onClearPage} title="清除当前页的手写（可撤销）">
        <IconTrash />
      </button>
      <span className="ink-sep" />
      <button className="btn small" onClick={onDone} title="退出手写，回到选择文字（Esc）">
        完成
      </button>
    </div>
  )
}
