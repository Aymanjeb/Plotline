import { useEffect, useRef, useState } from 'react'

type Props = {
  size: number
  initial: string[]
  neutral: string
  saving?: boolean
  onSave?: (pixels: string[]) => void
  onChange?: (pixels: string[]) => void // embedded mode: report every edit, no Save button
  large?: boolean
}

const PALETTE = ['#000000', '#ffffff', '#e53935', '#fb8c00', '#fdd835', '#43a047', '#1e88e5', '#8e24aa', '#6d4c41', '#9e9e9e']

export default function PixelEditor({ size, initial, neutral, saving, onSave, onChange, large }: Props) {
  const [pixels, setPixels] = useState<string[]>(initial)
  const [color, setColor] = useState('#e53935')
  const painting = useRef(false)

  // Reset only when the saved content actually changes (polling hands us new arrays every few seconds).
  const initialKey = initial.join(',')
  useEffect(() => setPixels(initial), [initialKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const mounted = useRef(false)
  useEffect(() => {
    if (mounted.current) onChange?.(pixels)
    mounted.current = true
  }, [pixels]) // eslint-disable-line react-hooks/exhaustive-deps

  const paint = (i: number) => setPixels((p) => (p[i] === color ? p : p.map((c, j) => (j === i ? color : c))))
  const dirty = pixels.some((p, i) => p !== initial[i])

  return (
    <div className="pixel-editor" onMouseUp={() => (painting.current = false)} onMouseLeave={() => (painting.current = false)}>
      <div className={large ? 'pe-grid large' : 'pe-grid'} style={{ gridTemplateColumns: `repeat(${size}, 1fr)` }}>
        {pixels.map((c, i) => (
          <div
            key={i}
            className="pe-cell"
            style={{ background: c }}
            onMouseDown={(e) => {
              e.preventDefault()
              painting.current = true
              paint(i)
            }}
            onMouseEnter={() => painting.current && paint(i)}
          />
        ))}
      </div>
      <div className="pe-tools">
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
        {PALETTE.map((c) => (
          <button
            key={c}
            className={c === color ? 'swatch active' : 'swatch'}
            style={{ background: c }}
            onClick={() => setColor(c)}
            title={c}
          />
        ))}
      </div>
      <div className="pe-actions">
        <button onClick={() => setPixels(Array(size * size).fill(color))}>Fill</button>
        <button onClick={() => setPixels(Array(size * size).fill(neutral))}>Clear</button>
        <button onClick={() => setPixels(initial)} disabled={!dirty}>
          Revert
        </button>
        {onSave && (
          <button className="primary" onClick={() => onSave(pixels)} disabled={!dirty || saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        )}
      </div>
    </div>
  )
}
