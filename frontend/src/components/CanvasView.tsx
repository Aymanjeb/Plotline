import { useCallback, useEffect, useRef, useState } from 'react'
import { fmtCountdown, type BlockSummary, type Config, type Notable } from '../api'
import { useNow } from '../state'
import { countryName, flag } from '../countries'

type Props = {
  config: Config
  blocks: Map<string, BlockSummary>
  imageKey: number
  selected: { bx: number; by: number } | null
  onSelect: (bx: number, by: number) => void
  myName: string | null
  notable: Map<string, Notable>
  dive: { bx: number; by: number } | null // when set, zoom into this block, then call onDiveDone
  onDiveDone: () => void
  onEnter: (bx: number, by: number) => void
}

type View = { scale: number; ox: number; oy: number }

// Cyanotype survey palette (keep in sync with styles.css tokens)
const INK = '#14304d'
const PLAN = '#23517d'
const COMMONS = '#2f6f6a'
const COMMONS_HATCH = '#56a596'
const COMMONS_LINE = '#8fe3c4'
const LINE = '190, 220, 255' // survey lines (rgb, alpha applied per use)
const FLAG = '#ff4f9a'
const GOLD = '#f2c14e'
const RARE = '#7fd3ff'
const RULER_W = 34
const RULER_H = 22
const FONT = '"Archivo", system-ui, sans-serif'

export default function CanvasView({ config, blocks, imageKey, selected, onSelect, myName, notable, dive, onDiveDone, onEnter }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const planRef = useRef<HTMLCanvasElement | null>(null)
  const [imgLoaded, setImgLoaded] = useState(0)
  const [planVersion, setPlanVersion] = useState(0)
  const [fontsReady, setFontsReady] = useState(0)
  const [showFlags, setShowFlags] = useState<boolean>(() => {
    try {
      return localStorage.getItem('pc.flags') !== 'off'
    } catch {
      return true
    }
  })
  const [view, setView] = useState<View | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 }) // 0 until measured
  const [hover, setHover] = useState<{ bx: number; by: number; x: number; y: number } | null>(null)
  const drag = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(null)
  const now = useNow()
  const glint = useNow(120) // re-draw so the rare-block markers pulse
  const N = config.canvas_size
  const B = config.block_size
  const G = config.grid_size

  useEffect(() => {
    document.fonts?.ready.then(() => setFontsReady((n) => n + 1))
  }, [])

  // Track container size.
  useEffect(() => {
    const el = wrapRef.current!
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Fit to view (leaving room for the rulers) once we know the size.
  useEffect(() => {
    if (!view && size.w > 0 && size.h > 0) {
      // margins: 24px around the sheet, plus room under it for the zoom buttons
      const aw = size.w - RULER_W - 48
      const ah = size.h - RULER_H - 24 - 62
      const scale = Math.max(0.1, Math.min(aw, ah) / N)
      setView({ scale, ox: RULER_W + (size.w - RULER_W - N * scale) / 2, oy: RULER_H + 24 })
    }
  }, [size, view, N])

  // Reload the canvas image when something changed (304s make this cheap).
  useEffect(() => {
    const img = new Image()
    img.onload = () => {
      imgRef.current = img
      setImgLoaded((n) => n + 1)
    }
    img.src = `/api/canvas.png?k=${imageKey}`
  }, [imageKey])

  // Compose the map sheet once per change: owned blocks show their paint, open blocks are drawn as
  // blueprint plots, the free zone's still-claimable blocks as hatched commons.
  useEffect(() => {
    const img = imgRef.current
    if (!img) return
    const off = planRef.current ?? document.createElement('canvas')
    off.width = N
    off.height = N
    const ctx = off.getContext('2d')!
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(img, 0, 0, N, N)
    const fz = config.free_zone
    for (let by = 0; by < G; by++) {
      for (let bx = 0; bx < G; bx++) {
        const b = blocks.get(`${bx},${by}`)
        if (b?.owner) continue
        const commons = bx >= fz.x0 && bx <= fz.x1 && by >= fz.y0 && by <= fz.y1 && !b?.ever_free
        const x = bx * B
        const y = by * B
        ctx.fillStyle = commons ? COMMONS : PLAN
        ctx.fillRect(x, y, B, B)
        if (commons) {
          // one diagonal per block → a continuous pixel hatch across the zone
          ctx.fillStyle = COMMONS_HATCH
          for (let i = 1; i < B; i++) ctx.fillRect(x + i, y + B - i, 1, 1)
        }
      }
    }
    planRef.current = off
    setPlanVersion((v) => v + 1)
  }, [imgLoaded, blocks, N, B, G, config.free_zone])

  // "Fall through the door": zoom smoothly until the block fills the screen, then hand off to the room.
  useEffect(() => {
    if (!dive || !view) return
    const from = view
    const scale = (Math.max(size.w, size.h) * 1.25) / B
    const cx = (dive.bx + 0.5) * B
    const cy = (dive.by + 0.5) * B
    const start = performance.now()
    const dur = 850
    let raf = 0
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / dur)
      const e = k * k * k // ease-in: accelerate into the block
      const sc = Math.exp(Math.log(from.scale) + (Math.log(scale) - Math.log(from.scale)) * e)
      const px = (size.w / 2 - from.ox) / from.scale + (cx - (size.w / 2 - from.ox) / from.scale) * e
      const py = (size.h / 2 - from.oy) / from.scale + (cy - (size.h / 2 - from.oy) / from.scale) * e
      setView({ scale: sc, ox: size.w / 2 - px * sc, oy: size.h / 2 - py * sc })
      if (k < 1) raf = requestAnimationFrame(step)
      else onDiveDone()
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [dive]) // eslint-disable-line react-hooks/exhaustive-deps

  const draw = useCallback(() => {
    const c = canvasRef.current
    if (!c || !view || size.w === 0) return
    const dpr = window.devicePixelRatio || 1
    c.width = size.w * dpr
    c.height = size.h * dpr
    const ctx = c.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const { scale, ox, oy } = view
    const bs = B * scale
    const mapW = N * scale

    // Drafting-table ground with a faint printed grid.
    ctx.fillStyle = INK
    ctx.fillRect(0, 0, size.w, size.h)
    ctx.strokeStyle = 'rgba(255,255,255,0.035)'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let x = ((ox % 24) + 24) % 24; x < size.w; x += 24) {
      ctx.moveTo(Math.round(x) + 0.5, 0)
      ctx.lineTo(Math.round(x) + 0.5, size.h)
    }
    for (let y = ((oy % 24) + 24) % 24; y < size.h; y += 24) {
      ctx.moveTo(0, Math.round(y) + 0.5)
      ctx.lineTo(size.w, Math.round(y) + 0.5)
    }
    ctx.stroke()

    // The sheet: soft shadow, map, double hairline border.
    ctx.save()
    ctx.shadowColor = 'rgba(0, 8, 20, 0.55)'
    ctx.shadowBlur = 40
    ctx.shadowOffsetY = 10
    ctx.fillStyle = PLAN
    ctx.fillRect(ox, oy, mapW, mapW)
    ctx.restore()
    ctx.imageSmoothingEnabled = false
    if (planRef.current) ctx.drawImage(planRef.current, ox, oy, mapW, mapW)
    ctx.strokeStyle = `rgba(${LINE}, 0.7)`
    ctx.strokeRect(ox - 0.5, oy - 0.5, mapW + 1, mapW + 1)
    ctx.strokeStyle = `rgba(${LINE}, 0.25)`
    ctx.strokeRect(ox - 7.5, oy - 7.5, mapW + 15, mapW + 15)

    // Survey lines: every block when close, every 10 blocks (a district) always.
    const lines = (every: number, alpha: number) => {
      ctx.strokeStyle = `rgba(${LINE}, ${alpha})`
      ctx.beginPath()
      for (let i = every; i < G; i += every) {
        const p = Math.round(ox + i * bs) + 0.5
        const q = Math.round(oy + i * bs) + 0.5
        ctx.moveTo(p, oy)
        ctx.lineTo(p, oy + mapW)
        ctx.moveTo(ox, q)
        ctx.lineTo(ox + mapW, q)
      }
      ctx.stroke()
    }
    if (bs >= 4) lines(1, Math.min(0.16, 0.05 + (bs - 4) / 80))
    if (bs * 10 >= 24) lines(10, 0.28)

    // Commons outline + label.
    const fz = config.free_zone
    const fx = ox + fz.x0 * bs
    const fy = oy + fz.y0 * bs
    const fw = (fz.x1 - fz.x0 + 1) * bs
    const fh = (fz.y1 - fz.y0 + 1) * bs
    ctx.strokeStyle = COMMONS_LINE
    ctx.lineWidth = 1.5
    ctx.setLineDash([7, 5])
    ctx.strokeRect(fx, fy, fw, fh)
    ctx.setLineDash([])
    if (fw > 260) {
      const label = `Commons: the first ${config.free_block_accounts} accounts can claim one block here for free`
      ctx.font = `600 12px ${FONT}`
      const tw = ctx.measureText(label).width
      ctx.fillStyle = 'rgba(20, 48, 77, 0.88)'
      ctx.fillRect(fx + 8, fy + 8, tw + 14, 20)
      ctx.fillStyle = COMMONS_LINE
      ctx.fillText(label, fx + 15, fy + 22)
    }

    // My blocks
    if (myName) {
      ctx.strokeStyle = 'rgba(255,255,255,0.95)'
      ctx.lineWidth = bs >= 6 ? 1.5 : 1
      for (const b of blocks.values()) {
        if (b.owner === myName) ctx.strokeRect(ox + b.bx * bs + 0.75, oy + b.by * bs + 0.75, bs - 1.5, bs - 1.5)
      }
    }

    // Owners' country flags, once blocks are big enough to carry one.
    if (showFlags && bs >= 16) {
      const flagPx = Math.min(bs * 0.4, 22)
      ctx.font = `${flagPx}px "Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji", sans-serif`
      ctx.textBaseline = 'top'
      ctx.textAlign = 'left'
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)'
      ctx.shadowBlur = 3
      for (const b of blocks.values()) {
        if (!b.owner || !b.country) continue
        const x = ox + b.bx * bs + 2
        const y = oy + b.by * bs + 2
        if (x < -bs || y < -bs || x > size.w || y > size.h) continue
        ctx.fillText(flag(b.country), x, y)
      }
      ctx.shadowBlur = 0
      ctx.textBaseline = 'alphabetic'
    }

    // Rare & legendary blocks glint (fixed by coordinates → treasure hunt)
    const t = performance.now() / 1000
    for (const n of notable.values()) {
      const cx = ox + (n.bx + 0.5) * bs
      const cy = oy + (n.by + 0.5) * bs
      if (cx < -bs || cy < -bs || cx > size.w + bs || cy > size.h + bs) continue
      const legendary = n.rarity === 'legendary'
      const r = Math.max(2.2, Math.min(bs * 0.34, 10)) * (legendary ? 1.25 : 1)
      ctx.globalAlpha = 0.55 + 0.45 * Math.sin(t * 2 + n.bx * 0.7 + n.by)
      ctx.fillStyle = legendary ? GOLD : RARE
      ctx.beginPath()
      ctx.moveTo(cx, cy - r)
      ctx.quadraticCurveTo(cx, cy, cx + r, cy)
      ctx.quadraticCurveTo(cx, cy, cx, cy + r)
      ctx.quadraticCurveTo(cx, cy, cx - r, cy)
      ctx.quadraticCurveTo(cx, cy, cx, cy - r)
      ctx.fill()
      ctx.globalAlpha = 1
    }

    // Hover: plotter crosshair running to the rulers, block outline.
    if (hover) {
      const hx = ox + hover.bx * bs
      const hy = oy + hover.by * bs
      ctx.strokeStyle = 'rgba(255, 79, 154, 0.45)'
      ctx.lineWidth = 1
      ctx.setLineDash([3, 4])
      ctx.beginPath()
      ctx.moveTo(hx + bs / 2, RULER_H)
      ctx.lineTo(hx + bs / 2, hy)
      ctx.moveTo(RULER_W, hy + bs / 2)
      ctx.lineTo(hx, hy + bs / 2)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 2
      ctx.strokeRect(hx, hy, bs, bs)
    }

    // Selected: survey-stake corner brackets.
    if (selected) {
      const pad = bs < 8 ? 6 : 3
      const x0 = ox + selected.bx * bs - pad
      const y0 = oy + selected.by * bs - pad
      const s = bs + pad * 2
      const arm = Math.max(7, Math.min(s * 0.38, 18))
      ctx.strokeStyle = FLAG
      ctx.lineWidth = 2.5
      ctx.lineCap = 'square'
      ctx.beginPath()
      for (const [cx, cy, dx, dy] of [
        [x0, y0, 1, 1],
        [x0 + s, y0, -1, 1],
        [x0, y0 + s, 1, -1],
        [x0 + s, y0 + s, -1, -1],
      ]) {
        ctx.moveTo(cx + dx * arm, cy)
        ctx.lineTo(cx, cy)
        ctx.lineTo(cx, cy + dy * arm)
      }
      ctx.stroke()
      ctx.lineCap = 'butt'
    }

    drawRulers(ctx, { size, ox, oy, bs, G, hover, selected })
  }, [view, size, planVersion, hover, selected, blocks, myName, config, N, B, G, notable, glint, fontsReady, showFlags])

  useEffect(draw, [draw])

  const toBlock = (clientX: number, clientY: number) => {
    const r = canvasRef.current!.getBoundingClientRect()
    const x = clientX - r.left
    const y = clientY - r.top
    if (!view || x < RULER_W || y < RULER_H) return { x, y, bx: -1, by: -1 }
    const bx = Math.floor((x - view.ox) / view.scale / B)
    const by = Math.floor((y - view.oy) / view.scale / B)
    if (bx < 0 || by < 0 || bx >= G || by >= G) return { x, y, bx: -1, by: -1 }
    return { x, y, bx, by }
  }

  // Wheel zoom (non-passive so we can preventDefault)
  useEffect(() => {
    const c = canvasRef.current!
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = c.getBoundingClientRect()
      const mx = e.clientX - r.left
      const my = e.clientY - r.top
      setView((v) => (v ? zoomAt(v, mx, my, Math.exp(-e.deltaY * 0.0015)) : v))
    }
    c.addEventListener('wheel', onWheel, { passive: false })
    return () => c.removeEventListener('wheel', onWheel)
  }, [])

  const info = hover && hover.bx >= 0 ? describe(hover.bx, hover.by) : null

  function describe(bx: number, by: number) {
    const n = notable.get(`${bx},${by}`)
    const b = blocks.get(`${bx},${by}`)
    const fz = config.free_zone
    const inFree = bx >= fz.x0 && bx <= fz.x1 && by >= fz.y0 && by <= fz.y1
    const special = n ? { cls: n.rarity, text: `${n.rarity === 'legendary' ? 'Legendary' : 'Rare'} room: ${n.name}` } : null
    if (!b || !b.owner) {
      return {
        owner: null,
        country: null,
        special,
        rows: [
          ['Price', `${config.base_price} cr`],
          inFree ? ['Commons', b?.ever_free ? 'Already claimed once, paid only' : 'Claimable for free'] : null,
        ],
      }
    }
    const prot = fmtCountdown(b.protected_until, now)
    const dl = fmtCountdown(b.deadline, now)
    return {
      owner: b.owner,
      country: b.country,
      special,
      rows: [
        ['Price', `${b.price} cr`],
        ['Rebuy', prot ? `${b.rebuy} cr in ${prot}` : `${b.rebuy} cr`],
        b.free && dl ? ['Free block', `paint within ${dl}`] : null,
      ],
    }
  }

  // Keep the tooltip inside the viewport.
  const tipLeft = hover ? Math.min(hover.x + 16, size.w - 250) : 0
  const tipTop = hover ? Math.min(hover.y + 16, size.h - 140) : 0

  return (
    <div className="canvas-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        aria-label="Plotline map. Click a block to select it, double-click to enter its room."
        style={{ width: size.w, height: size.h, cursor: drag.current?.moved ? 'grabbing' : 'crosshair' }}
        onMouseDown={(e) => {
          if (!view) return
          drag.current = { x: e.clientX, y: e.clientY, ox: view.ox, oy: view.oy, moved: false }
        }}
        onMouseMove={(e) => {
          const d = drag.current
          if (d) {
            const dx = e.clientX - d.x
            const dy = e.clientY - d.y
            if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true
            if (d.moved) setView((v) => (v ? { ...v, ox: d.ox + dx, oy: d.oy + dy } : v))
          }
          const p = toBlock(e.clientX, e.clientY)
          setHover(p && p.bx >= 0 ? p : null)
        }}
        onMouseUp={(e) => {
          const d = drag.current
          drag.current = null
          if (d && !d.moved) {
            const p = toBlock(e.clientX, e.clientY)
            if (p && p.bx >= 0) onSelect(p.bx, p.by)
          }
        }}
        onMouseLeave={() => {
          drag.current = null
          setHover(null)
        }}
        onDoubleClick={(e) => {
          const p = toBlock(e.clientX, e.clientY)
          if (p && p.bx >= 0) onEnter(p.bx, p.by)
        }}
      />
      <div className="zoom-controls">
        <button onClick={() => setView((v) => v && zoomAt(v, size.w / 2, size.h / 2, 1.5))} aria-label="Zoom in">
          +
        </button>
        <button onClick={() => setView((v) => v && zoomAt(v, size.w / 2, size.h / 2, 1 / 1.5))} aria-label="Zoom out">
          −
        </button>
        <button onClick={() => setView(null)}>Fit</button>
        <button
          className={showFlags ? 'on' : ''}
          aria-pressed={showFlags}
          title="Show owners' country flags on blocks when zoomed in"
          onClick={() =>
            setShowFlags((v) => {
              try {
                localStorage.setItem('pc.flags', v ? 'off' : 'on')
              } catch {
                /* storage unavailable */
              }
              return !v
            })
          }
        >
          Flags
        </button>
      </div>
      {hover && info && (
        <div className="tooltip" style={{ left: tipLeft, top: tipTop }}>
          <div className="tip-head">
            <span className="tip-coord">
              {hover.bx}, {hover.by}
            </span>
            <span className={info.owner ? 'tip-owner' : 'tip-owner open'}>
              {info.country && <span title={countryName(info.country)}>{flag(info.country)} </span>}
              {info.owner ?? 'Open block'}
            </span>
          </div>
          {info.special && <div className={`tip-special ${info.special.cls}`}>{info.special.text}</div>}
          <dl>
            {info.rows.filter((r): r is string[] => r !== null).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <div className="tip-hint">Double-click to step inside</div>
        </div>
      )}
    </div>
  )
}

function zoomAt(v: View, mx: number, my: number, factor: number): View {
  const scale = Math.min(60, Math.max(0.2, v.scale * factor))
  const k = scale / v.scale
  return { scale, ox: mx - (mx - v.ox) * k, oy: my - (my - v.oy) * k }
}

/** Coordinate rulers pinned to the top and left edges, with the hovered/selected block marked. */
function drawRulers(
  ctx: CanvasRenderingContext2D,
  o: {
    size: { w: number; h: number }
    ox: number
    oy: number
    bs: number
    G: number
    hover: { bx: number; by: number } | null
    selected: { bx: number; by: number } | null
  },
) {
  const { size, ox, oy, bs, G, hover, selected } = o
  const steps = [1, 2, 5, 10, 20, 25, 50]
  const tick = steps.find((s) => s * bs >= 6) ?? 50
  const label = steps.find((s) => s * bs >= 30 && s % tick === 0) ?? 50

  ctx.fillStyle = 'rgba(16, 38, 62, 0.94)'
  ctx.fillRect(0, 0, size.w, RULER_H)
  ctx.fillRect(0, 0, RULER_W, size.h)
  ctx.strokeStyle = `rgba(${LINE}, 0.25)`
  ctx.beginPath()
  ctx.moveTo(0, RULER_H - 0.5)
  ctx.lineTo(size.w, RULER_H - 0.5)
  ctx.moveTo(RULER_W - 0.5, 0)
  ctx.lineTo(RULER_W - 0.5, size.h)
  ctx.stroke()

  const mark = (axis: 'x' | 'y', i: number, color: string) => {
    ctx.fillStyle = color
    if (axis === 'x') ctx.fillRect(ox + i * bs, 0, Math.max(bs, 2), RULER_H - 1)
    else ctx.fillRect(0, oy + i * bs, RULER_W - 1, Math.max(bs, 2))
  }
  if (selected) {
    mark('x', selected.bx, 'rgba(255, 79, 154, 0.35)')
    mark('y', selected.by, 'rgba(255, 79, 154, 0.35)')
  }
  if (hover) {
    mark('x', hover.bx, 'rgba(255, 79, 154, 0.75)')
    mark('y', hover.by, 'rgba(255, 79, 154, 0.75)')
  }

  ctx.strokeStyle = `rgba(${LINE}, 0.55)`
  ctx.fillStyle = `rgba(${LINE}, 0.85)`
  ctx.font = `500 10px ${FONT}`
  ctx.textBaseline = 'middle'
  ctx.beginPath()
  const i0 = Math.max(0, Math.floor((RULER_W - ox) / bs))
  const i1 = Math.min(G, Math.ceil((size.w - ox) / bs))
  for (let i = Math.ceil(i0 / tick) * tick; i <= i1; i += tick) {
    const x = Math.round(ox + i * bs) + 0.5
    if (x < RULER_W) continue
    const major = i % label === 0
    ctx.moveTo(x, RULER_H - (major ? 9 : 5))
    ctx.lineTo(x, RULER_H)
    if (major && i < G) {
      ctx.textAlign = 'left'
      ctx.fillText(String(i), x + 3, RULER_H / 2 - 1)
    }
  }
  const j0 = Math.max(0, Math.floor((RULER_H - oy) / bs))
  const j1 = Math.min(G, Math.ceil((size.h - oy) / bs))
  for (let j = Math.ceil(j0 / tick) * tick; j <= j1; j += tick) {
    const y = Math.round(oy + j * bs) + 0.5
    if (y < RULER_H) continue
    const major = j % label === 0
    ctx.moveTo(RULER_W - (major ? 9 : 5), y)
    ctx.lineTo(RULER_W, y)
    if (major && j < G) {
      ctx.textAlign = 'right'
      ctx.fillText(String(j), RULER_W - 11, y + 7)
    }
  }
  ctx.stroke()

  // Hovered coordinates in the corner box.
  ctx.fillStyle = 'rgba(16, 38, 62, 1)'
  ctx.fillRect(0, 0, RULER_W, RULER_H)
  if (hover) {
    ctx.fillStyle = '#ffffff'
    ctx.font = `700 10px ${FONT}`
    ctx.textAlign = 'center'
    ctx.fillText(`${hover.bx},${hover.by}`, RULER_W / 2, RULER_H / 2)
  }
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
}
