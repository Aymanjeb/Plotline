import type { CSSProperties, ReactNode } from 'react'
import type { RoomView } from '../../api'
import './props.css'

/*
 * Physical game objects standing in the room's corners, built from CSS 3D boxes.
 * Coordinates are the room's: origin at the room centre, x right, y down (floor at +H/2), z towards the front.
 * Every prop is turned so its front faces the middle of the room (where the visitor stands), so standing
 * pieces, screens and labels always read correctly from inside.
 */

type Game = RoomView['games'][number]
const SLOTS: [number, number][] = [
  [-330, -320], // back-left
  [330, -320], // back-right
  [-330, 320], // front-left
  [330, 320], // front-right
]

type BoxProps = {
  w: number
  h: number
  d: number
  at?: [number, number, number] // x, height of the box's bottom above the floor, z (prop-local)
  className?: string
  top?: ReactNode
  front?: ReactNode
}

/** A box sitting on (or above) the floor. Bottom face omitted: nobody sees it. */
function Box({ w, h, d, at = [0, 0, 0], className = '', top, front }: BoxProps) {
  const face = (fw: number, fh: number, transform: string, cls: string, children?: ReactNode) => (
    <div className={`bf ${cls}`} style={{ width: fw, height: fh, left: -fw / 2, top: -fh / 2, transform }}>
      {children}
    </div>
  )
  return (
    <div className={`box ${className}`} style={{ transform: `translate3d(${at[0]}px, ${-(at[1] + h / 2)}px, ${at[2]}px)` }}>
      {face(w, h, `translateZ(${d / 2}px)`, 'front', front)}
      {face(w, h, `rotateY(180deg) translateZ(${d / 2}px)`, 'back')}
      {face(d, h, `rotateY(90deg) translateZ(${w / 2}px)`, 'right')}
      {face(d, h, `rotateY(-90deg) translateZ(${w / 2}px)`, 'left')}
      {face(w, d, `rotateX(90deg) translateZ(${h / 2}px)`, 'top', top)}
    </div>
  )
}

/** A flat element standing upright on a horizontal surface, facing the prop's front. */
function Stand({ x, y, children, className = '' }: { x: number; y: number; children: ReactNode; className?: string }) {
  return (
    <span className={`stand ${className}`} style={{ left: x, top: y }}>
      {children}
    </span>
  )
}

/** Pedestal table: base plate, column and a top slab whose upper face hosts `surface`. */
function Table({ size, height, surface, className = '' }: { size: number; height: number; surface: ReactNode; className?: string }) {
  return (
    <>
      <Box w={size * 0.55} h={8} d={size * 0.55} className={`wood dark ${className}`} />
      <Box w={22} h={height - 18} d={22} at={[0, 8, 0]} className={`wood ${className}`} />
      <Box w={size} h={10} d={size} at={[0, height - 10, 0]} className={`wood ${className}`} top={surface} />
    </>
  )
}

const CHESS_PIECES: [number, number, string, boolean][] = [
  // file, rank (0 = far side), glyph, white
  [4, 0, '♚', false], [3, 0, '♛', false], [6, 2, '♞', false], [4, 3, '♟', false], [2, 1, '♟', false], [0, 0, '♜', false],
  [4, 7, '♚', true], [3, 6, '♛', true], [5, 5, '♞', true], [4, 4, '♟', true], [6, 6, '♟', true], [7, 7, '♜', true],
]

function ChessProp() {
  const size = 170
  const inset = 13
  const sq = (size - inset * 2) / 8
  return (
    <Table
      size={size}
      height={150}
      surface={
        <div className="surface">
          <div className="chess-top" style={{ inset }}>
            {Array.from({ length: 64 }, (_, i) => (
              <span key={i} className={(Math.floor(i / 8) + (i % 8)) % 2 ? 'd' : 'l'} />
            ))}
          </div>
          {CHESS_PIECES.map(([f, r, g, w], i) => (
            <Stand key={i} x={inset + f * sq + sq / 2} y={inset + r * sq + sq / 2} className={w ? 'piece w' : 'piece b'}>
              {g}
            </Stand>
          ))}
        </div>
      }
    />
  )
}

function TttProp({ game }: { game: Game }) {
  const marks = game.look.marks ?? { visitor: '❌', bot: '⭕' }
  const layout = ['v', '', 'b', '', 'v', '', 'b', '', '']
  return (
    <Table
      size={130}
      height={140}
      className="light-wood"
      surface={
        <div className="surface ttt-top">
          {layout.map((m, i) => (
            <span key={i}>{m === 'v' ? marks.visitor : m === 'b' ? marks.bot : ''}</span>
          ))}
        </div>
      }
    />
  )
}

function RpsProp({ game }: { game: Game }) {
  const icons = game.look.icons?.length === 3 ? game.look.icons : ['🪨', '📄', '✂️']
  return (
    <>
      <Box w={70} h={10} d={70} className="stone dark" />
      <Box w={54} h={120} d={54} at={[0, 10, 0]} className="stone" />
      <Box
        w={110}
        h={10}
        d={70}
        at={[0, 130, 0]}
        className="stone"
        top={
          <div className="surface">
            {icons.map((ic, i) => (
              <Stand key={i} x={20 + i * 35} y={40} className="hand">
                {ic}
              </Stand>
            ))}
          </div>
        }
      />
    </>
  )
}

function MazeProp({ game }: { game: Game }) {
  return (
    <Box
      w={110}
      h={250}
      d={80}
      className="cabinet"
      front={
        <div className="cab-front">
          <div className="cab-marquee">{game.title.slice(0, 18)}</div>
          <div className="cab-screen" />
          <div className="cab-controls">
            <span className="stick" />
            <span className="btn-a" />
            <span className="btn-b" />
          </div>
        </div>
      }
    />
  )
}

function GuessProp() {
  return (
    <>
      <Box w={8} h={190} d={8} at={[-42, 0, -10]} className="wood leg-l" />
      <Box w={8} h={190} d={8} at={[42, 0, -10]} className="wood leg-r" />
      <Box w={8} h={170} d={8} at={[0, 0, -48]} className="wood leg-back" />
      <Box w={120} h={8} d={20} at={[0, 70, 0]} className="wood" />
      <div className="easel-canvas" style={{ transform: 'translate3d(-60px, -200px, 6px) rotateX(-8deg)' }}>
        {Array.from({ length: 16 }, (_, i) => (
          <span key={i} className={i === 5 || i === 6 ? 'open' : ''}>
            {i === 5 || i === 6 ? '' : '?'}
          </span>
        ))}
      </div>
    </>
  )
}

function TypingProp() {
  return (
    <>
      <Table size={150} height={130} surface={<div className="surface desk-top" />} />
      {/* the typewriter: body, carriage, and a sheet of paper standing in it */}
      <Box w={92} h={26} d={64} at={[0, 130, 6]} className="typewriter" top={<div className="surface tw-keys" />} />
      <Box w={104} h={14} d={18} at={[0, 156, -18]} className="typewriter carriage" />
      <div className="tw-paper" style={{ transform: 'translate3d(-36px, -232px, -18px) rotateX(-6deg)' }}>
        <span>The quick</span>
        <span>brown fox</span>
        <span>jumps…</span>
      </div>
    </>
  )
}

const PROPS: Record<string, (p: { game: Game }) => JSX.Element> = {
  typing: () => <TypingProp />,
  chess: () => <ChessProp />,
  ttt: TttProp,
  rps: RpsProp,
  maze: MazeProp,
  guess: () => <GuessProp />,
}

// height (above the floor) of each title's top edge: clear of the tallest part of the prop
const LABEL_HEIGHT: Record<string, number> = { chess: 225, ttt: 205, rps: 225, maze: 320, guess: 275, typing: 275 }

export default function GameProps({ games, H, onPlay }: { games: Game[]; H: number; onPlay?: (id: string) => void }) {
  return (
    <>
      {games.slice(0, SLOTS.length).map((g, i) => {
        const [x, z] = SLOTS[i]
        const facing = (Math.atan2(-x, -z) * 180) / Math.PI // turn the prop's front towards the room centre
        const Prop = PROPS[g.template]
        if (!Prop) return null
        return (
          <div
            key={g.id}
            className={`prop prop-${g.template} ${onPlay ? 'playable' : ''}`}
            style={{ transform: `translate3d(${x}px, ${H / 2}px, ${z}px) rotateY(${facing}deg)` } as CSSProperties}
            onClick={() => onPlay?.(g.id)}
            title={onPlay ? `Play “${g.title}”` : undefined}
          >
            <div className="prop-shadow" />
            <Prop game={g} />
            <div className="prop-label" style={{ transform: `translate3d(-50%, ${-LABEL_HEIGHT[g.template]}px, 0)` }}>
              <span className="pl-play">▶</span> {g.title}
            </div>
          </div>
        )
      })}
    </>
  )
}
