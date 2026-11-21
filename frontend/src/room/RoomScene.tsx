import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Decor, RoomView } from '../api'
import PixelArt from './PixelArt'
import Weather from './Weather'
import GameProps from './props/GameProps'

// Square room so it reads well from every direction (CSS px; the stage is scaled to the viewport).
const W = 900 // width  (x)
const D = 900 // depth  (z)
const H = 560 // height (y)
const STAGE_W = 1000
const STAGE_H = 620

type Mode = 'inside' | 'overview'
type Cam = { yaw: number; pitch: number; fov: number }

// yaw → which wall you face (inside) / which wall is nearest the camera (overview)
const WALLS = ['back', 'right', 'front', 'left'] as const
type Wall = (typeof WALLS)[number]
const facing = (yaw: number): Wall => WALLS[(((Math.round(yaw / 90) % 4) + 4) % 4)]
const WALL_YAW: Record<Wall, number> = { back: 0, right: 90, front: 180, left: -90 }
const OPPOSITE: Record<Wall, Wall> = { back: 'front', front: 'back', left: 'right', right: 'left' }
const LABEL: Record<Wall, string> = { left: 'Strata', back: 'Mural', right: 'Visitors', front: 'Way out' }

type Props = {
  room: RoomView
  decor: Decor // live decor (lets the owner preview edits before saving)
  wallColor: string
  canMark: boolean
  onWallPixel: (x: number, y: number) => void
  onVisit: (bx: number, by: number) => void
  onExit: () => void
  entering: boolean
  initialFace?: string | null // 'back' | 'left' | 'right' | 'front' (shareable ?face=)
  initialMode?: string | null // 'overview' (shareable ?view=)
  onPlay?: (gameId: string) => void
  focus?: { wall: string; n: number } | null // turn the camera to a wall (used by the room studio)
}

export default function RoomScene({ room, decor, wallColor, canMark, onWallPixel, onVisit, onExit, entering, initialFace, initialMode, onPlay, focus }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: STAGE_W, h: STAGE_H })
  const [mode, setMode] = useState<Mode>(initialMode === 'overview' ? 'overview' : 'inside')
  const [switching, setSwitching] = useState(false)
  const [cam, setCam] = useState<Cam>({ yaw: 0, pitch: 0, fov: 340 })
  const [hint, setHint] = useState(true)
  const camRef = useRef(cam)
  camRef.current = cam
  const drag = useRef<{ x: number; y: number; moved: boolean; vx: number; t: number } | null>(null)
  const anim = useRef(0)
  const g = room.genome
  const empty = !room.owner

  useEffect(() => {
    const el = wrapRef.current!
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Reset the camera when moving to another room.
  useEffect(() => {
    cancelAnimationFrame(anim.current)
    const yaw = initialFace && initialFace in WALL_YAW ? WALL_YAW[initialFace as Wall] : 0
    setCam((c) => ({ ...c, yaw, pitch: 0 }))
  }, [room.bx, room.by]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- camera motion
  const tweenTo = useCallback((target: Partial<Cam>, ms = 650) => {
    cancelAnimationFrame(anim.current)
    const from = camRef.current
    // shortest way round
    let toYaw = target.yaw ?? from.yaw
    while (toYaw - from.yaw > 180) toYaw -= 360
    while (toYaw - from.yaw < -180) toYaw += 360
    const to = { yaw: toYaw, pitch: target.pitch ?? from.pitch, fov: target.fov ?? from.fov }
    const start = performance.now()
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / ms)
      const e = 1 - Math.pow(1 - k, 3)
      setCam({
        yaw: from.yaw + (to.yaw - from.yaw) * e,
        pitch: from.pitch + (to.pitch - from.pitch) * e,
        fov: from.fov + (to.fov - from.fov) * e,
      })
      if (k < 1) anim.current = requestAnimationFrame(step)
    }
    anim.current = requestAnimationFrame(step)
  }, [])

  const turn = useCallback((wall: Wall) => tweenTo({ yaw: WALL_YAW[wall], pitch: 0 }), [tweenTo])

  useEffect(() => {
    if (focus && focus.wall in WALL_YAW) {
      setMode('inside')
      turn(focus.wall as Wall)
    }
  }, [focus?.n]) // eslint-disable-line react-hooks/exhaustive-deps

  const coast = (v: number) => {
    cancelAnimationFrame(anim.current)
    const step = () => {
      v *= 0.93
      if (Math.abs(v) < 0.02) return
      setCam((c) => ({ ...c, yaw: c.yaw + v }))
      anim.current = requestAnimationFrame(step)
    }
    anim.current = requestAnimationFrame(step)
  }

  // Keyboard: ←/→ turn 90°, ↑/↓ look up/down, +/- zoom.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('.game-modal')) return // a game owns the keyboard
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      const c = camRef.current
      const snapped = Math.round(c.yaw / 90) * 90
      if (e.key === 'ArrowLeft') tweenTo({ yaw: snapped - 90 })
      else if (e.key === 'ArrowRight') tweenTo({ yaw: snapped + 90 })
      else if (e.key === 'ArrowUp') tweenTo({ pitch: Math.min(35, c.pitch + 15) }, 300)
      else if (e.key === 'ArrowDown') tweenTo({ pitch: Math.max(-35, c.pitch - 15) }, 300)
      else return
      e.preventDefault()
      setHint(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tweenTo])

  // Wheel zoom (non-passive so the page doesn't scroll).
  useEffect(() => {
    const el = wrapRef.current!
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      setCam((c) => ({ ...c, fov: Math.min(900, Math.max(250, c.fov - e.deltaY * 0.5)) }))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const switchMode = () => {
    setSwitching(true)
    setMode((m) => (m === 'inside' ? 'overview' : 'inside'))
    window.setTimeout(() => setSwitching(false), 950)
  }

  // ---------------------------------------------------------------- transforms
  const inside = mode === 'inside'
  const scale = inside ? Math.max(size.w / STAGE_W, size.h / STAGE_H) : Math.min(size.w / STAGE_W, size.h / STAGE_H)
  const perspective = inside ? cam.fov : 1400
  const tilt = g.trait === 'tilted' ? ' rotateZ(1.6deg)' : ''
  const roomTransform = inside
    ? `translateZ(${cam.fov}px) rotateX(${cam.pitch}deg) rotateY(${cam.yaw}deg)${tilt}`
    : `translateZ(-560px) rotateX(${-12 + cam.pitch * 0.4}deg) rotateY(${cam.yaw}deg)${tilt}`
  const nowFacing = facing(cam.yaw)
  const hiddenWall = inside ? null : OPPOSITE[nowFacing] // overview: hide the wall between camera and room

  const weather = [g.weather]
  if (decor.style === 'aquarium') weather.push('bubbles')
  if (g.trait === 'golden' || g.trait === 'heart') weather.push('glitter')
  if (g.trait === 'lantern-lit' && g.weather !== 'fireflies') weather.push('fireflies')

  const vars = { '--hue': g.hue, '--W': `${W}px`, '--H': `${H}px`, '--D': `${D}px` } as CSSProperties

  const wallGrid: (string | null)[] = Array(room.visitor_wall.w * room.visitor_wall.h).fill(null)
  for (const p of room.visitor_wall.pixels) wallGrid[p.y * room.visitor_wall.w + p.x] = p.color
  const owners = new Map(room.visitor_wall.pixels.map((p) => [p.y * room.visitor_wall.w + p.x, p.by]))
  const faceCls = (w: Wall) => `face ${w}${hiddenWall === w ? ' hidden-wall' : ''}`

  return (
    <div
      ref={wrapRef}
      className={`room-viewport mode-${mode} ${switching ? 'switching' : ''} mat-${g.material} light-${g.light} style-${decor.style} rarity-${g.rarity} ${g.trait ? `trait-${g.trait}` : ''} ${empty ? 'empty' : ''} ${entering ? 'entering' : ''} ${drag.current?.moved ? 'dragging' : ''}`}
      style={vars}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        cancelAnimationFrame(anim.current)
        drag.current = { x: e.clientX, y: e.clientY, moved: false, vx: 0, t: performance.now() }
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d) return
        const dx = e.clientX - d.x
        const dy = e.clientY - d.y
        if (!d.moved && Math.abs(dx) + Math.abs(dy) < 5) return
        d.moved = true
        setHint(false)
        const k = inside ? 90 / cam.fov / (scale || 1) : 0.3
        d.vx = -dx * k
        d.x = e.clientX
        d.y = e.clientY
        setCam((c) => ({
          ...c,
          yaw: c.yaw - dx * k,
          pitch: Math.max(inside ? -35 : -25, Math.min(inside ? 35 : 20, c.pitch + dy * k)),
        }))
      }}
      onPointerUp={() => {
        const d = drag.current
        if (d?.moved && Math.abs(d.vx) > 0.15) coast(d.vx)
        // keep `moved` until the click event has been swallowed
        window.setTimeout(() => (drag.current = null), 0)
      }}
      onPointerLeave={() => (drag.current = null)}
      onClickCapture={(e) => {
        if (drag.current?.moved) {
          e.stopPropagation()
          e.preventDefault()
        }
      }}
      onDoubleClick={() => tweenTo({ pitch: 0, fov: 340 })}
    >
      <div
        className="stage"
        style={{ width: STAGE_W, height: STAGE_H, perspective: `${perspective}px`, transform: `translate(-50%, -50%) scale(${scale})` }}
      >
        <div className="room" style={{ width: W, height: H, left: (STAGE_W - W) / 2, top: (STAGE_H - H) / 2, transform: roomTransform }}>
          {/* ------------------------------------------------ back wall: the mural */}
          <div className={faceCls('back')}>
            {g.trait === 'prism' && <div className="prism-edge" />}
            {decor.style === 'shop' && <div className="awning" />}
            {decor.style === 'shop' && !empty && <div className="neon-open">OPEN</div>}
            {decor.style === 'gallery' && <div className="spotlight" />}
            {room.games.length > 0 && onPlay && (
              <div className="play-signs">
                {room.games.map((g) => (
                  <button key={g.id} className="play-sign" onClick={() => onPlay(g.id)} title={`Play “${g.title}”`}>
                    <span className="ps-play">▶</span> {g.title}
                  </button>
                ))}
              </div>
            )}
            {room.riddle && room.riddle.mode === 'secret' && (
              <div className={`riddle-glyph ${room.riddle.solved ? 'solved' : ''}`} title="This room hides a secret chamber">
                {room.riddle.solved ? '🗝' : '?'}
              </div>
            )}
            <div className="back-content float-a">
              <div className="sigil" title="The door: what everyone sees on the canvas">
                <PixelArt colors={room.door} size={10} />
              </div>
              {empty ? (
                <div className="for-sale">
                  <div className="for-sale-title">Empty lot</div>
                  <div>For sale · {room.rebuy_price} cr</div>
                </div>
              ) : (
                <div className="frame">
                  {decor.mural ? (
                    <PixelArt colors={decor.mural} size={room.mural_size} className="mural" />
                  ) : (
                    <div className="mural mural-empty">
                      <PixelArt colors={room.door} size={10} className="mural" />
                    </div>
                  )}
                </div>
              )}
              {!empty && (
                <div className="plaque">
                  <div className="plaque-title">{decor.plaque_title || g.name}</div>
                  {decor.plaque_text && <div className="plaque-text">{decor.plaque_text}</div>}
                  {decor.links.length > 0 && (
                    <div className="plaque-links">
                      {decor.links.map((l, i) => (
                        <a key={i} href={l.url} target="_blank" rel="noreferrer noopener">
                          {l.label}
                        </a>
                      ))}
                    </div>
                  )}
                  <div className="plaque-owner">kept by {room.owner}</div>
                </div>
              )}
            </div>
            {g.trait === 'overgrown' && <div className="vines" />}
          </div>

          {/* ------------------------------------------------ left wall: strata */}
          <div className={faceCls('left')}>
            <div className="wall-title">Strata · {room.rings} {room.rings === 1 ? 'layer' : 'layers'}</div>
            {room.strata.length === 0 ? (
              <div className="wall-empty">No one has lost this block yet.</div>
            ) : (
              <div className="fossils float-b">
                {room.strata.slice(0, 8).map((s) => (
                  <div key={s.layer} className="fossil" title={s.plaque_title || undefined}>
                    <PixelArt colors={s.mural ?? s.pixels} size={s.mural ? room.mural_size : 10} fallback="#ddd" />
                    <div className="fossil-label">
                      <strong>Layer {s.layer}</strong> · {s.owner}
                      <br />
                      {s.bought_for}→{s.sold_for} cr{s.candles ? ` · ${s.candles}🕯` : ''}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {room.strata.length > 8 && <div className="wall-empty">…and {room.strata.length - 8} deeper layers</div>}
            {g.trait === 'overgrown' && <div className="vines" />}
          </div>

          {/* ------------------------------------------------ right wall: visitors */}
          <div className={faceCls('right')}>
            {decor.modules.visitor_wall && !empty && (
              <>
                <div className="wall-title">Visitors' wall</div>
                <div
                  className={`visitor-wall ${canMark ? 'can-mark' : ''}`}
                  style={{ gridTemplateColumns: `repeat(${room.visitor_wall.w}, 1fr)` }}
                >
                  {wallGrid.map((c, i) => (
                    <div
                      key={i}
                      className="vw-cell"
                      style={c ? { background: c } : undefined}
                      title={owners.get(i) ? `left by ${owners.get(i)}` : canMark ? 'Place your pixel here' : undefined}
                      onClick={() => canMark && onWallPixel(i % room.visitor_wall.w, Math.floor(i / room.visitor_wall.w))}
                      onMouseEnter={(e) => canMark && !c && (e.currentTarget.style.background = wallColor)}
                      onMouseLeave={(e) => canMark && !c && (e.currentTarget.style.background = '')}
                    />
                  ))}
                </div>
              </>
            )}
            {decor.modules.candles && !empty && (
              <div className="candle-shelf">
                {Array.from({ length: Math.min(room.candles.count, 24) }, (_, i) => (
                  <div key={i} className="candle" style={{ animationDelay: `${(i * 0.37) % 2}s` }} title={room.candles.names[i]}>
                    <div className="flame" />
                  </div>
                ))}
                {room.candles.count === 0 && <span className="wall-empty">No candles yet.</span>}
                {room.candles.count > 24 && <span className="candle-more">+{room.candles.count - 24}</span>}
              </div>
            )}
          </div>

          {/* ------------------------------------------------ front wall: the way out */}
          <div className={faceCls('front')}>
            <WayOut room={room} onVisit={onVisit} onExit={onExit} />
          </div>

          {/* ------------------------------------------------ floor: growth rings */}
          <div className="face floor">
            <svg className="rings" viewBox="-100 -100 200 200">
              {Array.from({ length: Math.min(room.rings, 30) }, (_, i) => (
                <circle key={i} r={12 + i * Math.min(9, 84 / Math.min(room.rings, 30))} />
              ))}
            </svg>
            {g.trait === 'mirror' && decor.mural && (
              <PixelArt colors={decor.mural} size={room.mural_size} className="reflection" flipY />
            )}
            {decor.style === 'studio' && <div className="splatter" />}
          </div>

          {/* ------------------------------------------------ game props standing in the corners */}
          <GameProps games={room.games} H={H} onPlay={onPlay} />

          {/* ------------------------------------------------ ceiling */}
          <div className="face ceiling">
            <div className="lamp" />
            {(g.trait === 'starfield' || decor.style === 'observatory' || g.trait === 'void') && <div className="stars" />}
            {g.trait === 'aurora' && <div className="aurora" />}
          </div>
        </div>
      </div>

      <div className="light-overlay" />
      {decor.style === 'terminal' && <div className="scanlines" />}
      {decor.style === 'aquarium' && <div className="water" />}
      {g.trait === 'heart' && <div className="heartbeat" />}
      <Weather kinds={weather} hue={g.hue} />
      <div className="vignette" />

      {/* ------------------------------------------------ HUD: compass & controls */}
      <div className="room-hud" onPointerDown={(e) => e.stopPropagation()}>
        <div className="compass">
          {(['left', 'back', 'right', 'front'] as Wall[]).map((w) => {
            const active = inside ? nowFacing === w : hiddenWall === OPPOSITE[w] && nowFacing === w
            return (
              <button key={w} className={active ? 'active' : ''} onClick={() => turn(w)} title={`Face the ${LABEL[w].toLowerCase()} wall`}>
                {LABEL[w]}
              </button>
            )
          })}
          <span className="needle" style={{ transform: `rotate(${cam.yaw - 90}deg)` }} title="Your heading">
            ➤
          </span>
          <button onClick={switchMode} title="Switch between standing inside and looking at the whole room">
            {inside ? '⬚ Overview' : '👁 Step inside'}
          </button>
        </div>
        {hint && <div className="hud-hint">Drag to look around · scroll to zoom · ← → to turn</div>}
      </div>
    </div>
  )
}

/** The wall behind you when you enter: the door back out, the neighbourhood window, and the lineage. */
function WayOut({ room, onVisit, onExit }: { room: RoomView; onVisit: (bx: number, by: number) => void; onExit: () => void }) {
  const R = 3 // 7×7 window
  const cell = 38
  const k = cell / room.block_size // canvas px → window px
  const cells = []
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      const x = room.bx + dx
      const y = room.by + dy
      const inside = x >= 0 && y >= 0 && x < room.grid_size && y < room.grid_size
      const here = dx === 0 && dy === 0
      cells.push(
        <button
          key={`${dx},${dy}`}
          className={`nb-cell${here ? ' here' : ''}`}
          disabled={!inside || here}
          title={here ? 'You are here' : inside ? `Visit (${x}, ${y})` : undefined}
          onClick={() => onVisit(x, y)}
        />,
      )
    }
  }
  const keepers = [...room.strata].reverse()

  return (
    <div className="wayout">
      <div className="wo-col">
        <div className="wall-title">The neighbourhood</div>
        <div className="window-frame">
          <div
            className="nb-window"
            style={{
              width: cell * (2 * R + 1),
              height: cell * (2 * R + 1),
              backgroundSize: `${room.canvas_size * k}px ${room.canvas_size * k}px`,
              backgroundPosition: `${-(room.bx - R) * cell}px ${-(room.by - R) * cell}px`,
            }}
          >
            <div className="nb-grid" style={{ gridTemplateColumns: `repeat(${2 * R + 1}, ${cell}px)` }}>
              {cells}
            </div>
          </div>
          <div className="window-sill" />
        </div>
        <div className="wo-caption">Click a neighbour to step into their room</div>
      </div>

      <div className="wo-col door-col">
        <button className="doorway" onClick={onExit} title="Back to the canvas">
          <div className="door-glass">
            <PixelArt colors={room.door} size={10} />
          </div>
          <div className="door-knob" />
        </button>
        <div className="exit-sign">EXIT · back to the canvas</div>
      </div>

      <div className="wo-col">
        <div className="wall-title">Keepers</div>
        <ol className="keepers">
          {keepers.map((s) => (
            <li key={s.layer}>
              <span className="k-name">{s.owner}</span>
              <span className="k-meta">
                {s.bought_for}→{s.sold_for} cr
              </span>
            </li>
          ))}
          {room.owner ? (
            <li className="current">
              <span className="k-name">{room.owner}</span>
              <span className="k-meta">now · {room.price} cr</span>
            </li>
          ) : (
            <li className="vacant">
              <span className="k-name">— vacant —</span>
            </li>
          )}
        </ol>
      </div>
    </div>
  )
}
