import { useEffect, useRef, useState } from 'react'
import { api, type GameResult, type GameView } from '../../api'

// Solid glyphs for both sides; colour comes from CSS so white pieces read clearly on any square.
const GLYPH: Record<string, string> = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' }
const FILES = 'abcdefgh'

export const PRESETS: { id: string; name: string; fen: string | null; about: string }[] = [
  { id: 'standard', name: 'Standard game', fen: null, about: 'A normal game from the starting position.' },
  { id: 'backrank', name: 'Mate in one', fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', about: 'One move wins. Can visitors see it?' },
  { id: 'queen', name: 'Queen endgame', fen: '8/8/8/4k3/8/8/8/3QK3 w - - 0 1', about: 'King and queen against a lone king: deliver checkmate.' },
  { id: 'rook', name: 'Rook endgame', fen: '8/8/8/4k3/8/8/8/R3K3 w - - 0 1', about: 'King and rook against a lone king. Harder than it looks.' },
  { id: 'custom', name: 'Custom position', fen: '', about: 'Paste any position in FEN notation.' },
]

export const LEVEL_NAMES = ['', 'Beginner', 'Novice', 'Casual', 'Club', 'Strong club', 'Expert', 'Master', 'Strong master', 'Grandmaster', 'Engine']

/** FEN placement → 64 squares (a8 first), each '' or a piece letter (uppercase = white). */
export function parseFen(fen: string): string[] {
  const rows = fen.split(' ')[0].split('/')
  const out: string[] = []
  for (const row of rows) for (const ch of row) /\d/.test(ch) ? out.push(...Array(Number(ch)).fill('')) : out.push(ch)
  return out
}

const sq = (i: number) => FILES[i % 8] + (8 - Math.floor(i / 8))
const idx = (name: string) => (8 - Number(name[1])) * 8 + FILES.indexOf(name[0])

/** Apply a move locally so the visitor's piece moves instantly (the server's reply is authoritative). */
export function applyMoveLocal(fen: string, uci: string): string {
  const b = parseFen(fen)
  const f = idx(uci.slice(0, 2))
  const t = idx(uci.slice(2, 4))
  const piece = b[f]
  if (!piece) return fen
  const white = piece === piece.toUpperCase()
  // en passant: a pawn moving diagonally onto an empty square captures the pawn beside it
  if (piece.toLowerCase() === 'p' && f % 8 !== t % 8 && !b[t]) b[t + (white ? 8 : -8)] = ''
  // castling: the rook jumps over the king
  if (piece.toLowerCase() === 'k' && Math.abs((t % 8) - (f % 8)) === 2) {
    const rookFrom = t % 8 === 6 ? t + 1 : t - 2
    const rookTo = t % 8 === 6 ? t - 1 : t + 1
    b[rookTo] = b[rookFrom]
    b[rookFrom] = ''
  }
  b[t] = uci.length === 5 ? (white ? uci[4].toUpperCase() : uci[4]) : piece
  b[f] = ''
  const rows = []
  for (let r = 0; r < 8; r++) {
    let row = ''
    let empty = 0
    for (let c = 0; c < 8; c++) {
      const p = b[r * 8 + c]
      if (!p) empty++
      else {
        row += (empty || '') + p
        empty = 0
      }
    }
    rows.push(row + (empty || ''))
  }
  const rest = fen.split(' ').slice(1)
  rest[0] = rest[0] === 'w' ? 'b' : 'w'
  return [rows.join('/'), ...rest].join(' ')
}

type BoardProps = {
  fen: string
  orientation: 'white' | 'black'
  legal?: string[]
  last?: string | null
  animateLast?: boolean // slide the piece of the last move into place (used for the bot's replies)
  check?: boolean
  onMove?: (uci: string) => void
  small?: boolean
}

export function ChessBoard({ fen, orientation, legal = [], last, animateLast, check, onMove, small }: BoardProps) {
  const squares = parseFen(fen)
  const boardRef = useRef<HTMLDivElement>(null)
  const [from, setFrom] = useState<string | null>(null)
  const [drag, setDrag] = useState<{ from: string; piece: string; x: number; y: number; moved: boolean } | null>(null)
  const [hoverSq, setHoverSq] = useState<string | null>(null)
  useEffect(() => {
    setFrom(null)
    setDrag(null)
  }, [fen])
  const turnWhite = fen.split(' ')[1] === 'w'
  const active = drag?.from ?? from
  const targets = new Set(legal.filter((m) => m.startsWith(active ?? '--')).map((m) => m.slice(2, 4)))
  const movable = new Set(legal.map((m) => m.slice(0, 2)))
  const order = Array.from({ length: 64 }, (_, k) => (orientation === 'white' ? k : 63 - k))
  const flip = orientation === 'black'

  const squareAt = (clientX: number, clientY: number): string | null => {
    const r = boardRef.current!.getBoundingClientRect()
    const col = Math.floor(((clientX - r.left) / r.width) * 8)
    const row = Math.floor(((clientY - r.top) / r.height) * 8)
    if (col < 0 || row < 0 || col > 7 || row > 7) return null
    const k = row * 8 + col
    return sq(flip ? 63 - k : k)
  }

  const play = (a: string, b: string) => {
    const promo = legal.find((m) => m.startsWith(a + b) && m.length === 5)
    onMove?.(promo ? a + b + 'q' : a + b) // auto-queen; underpromotion is rare enough to skip
    setFrom(null)
  }

  const onDown = (e: React.PointerEvent) => {
    if (!onMove) return
    const name = squareAt(e.clientX, e.clientY)
    if (!name) return
    if (from && targets.has(name)) return play(from, name) // second click of click-to-move
    if (!movable.has(name)) return setFrom(null)
    e.preventDefault()
    try {
      boardRef.current!.setPointerCapture(e.pointerId) // keep receiving moves outside the board
    } catch {
      /* some pointer sources can't be captured; dragging still works inside the board */
    }
    const r = boardRef.current!.getBoundingClientRect()
    setFrom(name)
    setDrag({ from: name, piece: squares[idx(name)], x: e.clientX - r.left, y: e.clientY - r.top, moved: false })
  }
  const onMoveP = (e: React.PointerEvent) => {
    if (!drag) return
    const r = boardRef.current!.getBoundingClientRect()
    setDrag({ ...drag, x: e.clientX - r.left, y: e.clientY - r.top, moved: true })
    setHoverSq(squareAt(e.clientX, e.clientY))
  }
  const onUp = (e: React.PointerEvent) => {
    if (!drag) return
    const name = squareAt(e.clientX, e.clientY)
    const d = drag
    setDrag(null)
    setHoverSq(null)
    if (name && name !== d.from && legal.some((m) => m.startsWith(d.from + name))) return play(d.from, name)
    // dropped back on its square (a click) or somewhere illegal: keep it selected for click-to-move
  }

  // slide offset for the last move, in square units
  let slide: { to: string; dx: number; dy: number } | null = null
  if (animateLast && last) {
    const a = idx(last.slice(0, 2))
    const b = idx(last.slice(2, 4))
    const s = flip ? -1 : 1
    slide = { to: last.slice(2, 4), dx: s * ((a % 8) - (b % 8)), dy: s * (Math.floor(a / 8) - Math.floor(b / 8)) }
  }

  return (
    <div
      ref={boardRef}
      className={`chess-board ${small ? 'small' : ''} ${drag?.moved ? 'dragging' : ''}`}
      role="grid"
      aria-label="Chess board"
      onPointerDown={onDown}
      onPointerMove={onMoveP}
      onPointerUp={onUp}
      onPointerCancel={() => setDrag(null)}
    >
      {order.map((i) => {
        const name = sq(i)
        const p = squares[i]
        const dark = (Math.floor(i / 8) + (i % 8)) % 2 === 1
        const isKingInCheck = check && p && p.toLowerCase() === 'k' && (p === 'K') === turnWhite
        const lifted = drag?.moved && drag.from === name
        const cls = [
          'csq',
          dark ? 'dark' : 'light',
          active === name ? 'from' : '',
          targets.has(name) ? (p ? 'capture' : 'target') : '',
          hoverSq === name && targets.has(name) ? 'over' : '',
          last && (last.slice(0, 2) === name || last.slice(2, 4) === name) ? 'last' : '',
          isKingInCheck ? 'check' : '',
          onMove && movable.has(name) ? 'can' : '',
        ].join(' ')
        const slideHere = slide && slide.to === name
        return (
          <div key={name} className={cls} role="gridcell" aria-label={`${name}${p ? ' ' + p : ''}`}>
            {p && (
              <span
                key={slideHere ? fen : 'p'}
                className={`pc ${p === p.toUpperCase() ? 'w' : 'b'} ${lifted ? 'lifted' : ''} ${slideHere ? 'slide' : ''}`}
                style={slideHere ? ({ '--dx': slide!.dx, '--dy': slide!.dy } as React.CSSProperties) : undefined}
              >
                {GLYPH[p.toLowerCase()]}
              </span>
            )}
          </div>
        )
      })}
      {drag?.moved && (
        <span className={`pc ghost ${drag.piece === drag.piece.toUpperCase() ? 'w' : 'b'}`} style={{ left: drag.x, top: drag.y }}>
          {GLYPH[drag.piece.toLowerCase()]}
        </span>
      )}
    </div>
  )
}

type Snap = {
  fen: string
  player: 'white' | 'black'
  legal: string[]
  check: boolean
  last: string | null
  status: string | null
  history?: string[]
  bot_move?: string | null
}

export function ChessPlayer({ game, session, onDone }: { game: GameView; session: string; onDone: (r: GameResult) => void }) {
  const [snap, setSnap] = useState<Snap | null>(null)
  const [thinking, setThinking] = useState(false)
  const [animate, setAnimate] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const act = <T,>(action: Record<string, unknown>) => api<T>(`/games/sessions/${session}`, { method: 'POST', body: { action } })

  useEffect(() => {
    act<Snap>({ type: 'state' }).then(setSnap)
  }, [session]) // eslint-disable-line react-hooks/exhaustive-deps

  const move = async (uci: string) => {
    setErr(null)
    setThinking(true)
    // show the visitor's own move immediately while the bot thinks
    setAnimate(false)
    setSnap((s) => (s ? { ...s, fen: applyMoveLocal(s.fen, uci), legal: [], last: uci, check: false } : s))
    try {
      const r = await act<Snap & Partial<GameResult>>({ type: 'move', uci })
      if (r.bot_move) await new Promise((res) => setTimeout(res, 250)) // a beat before the bot replies
      setAnimate(Boolean(r.bot_move))
      setSnap(r)
      if (r.finished) window.setTimeout(() => onDone(r as GameResult), 900)
    } catch (e) {
      setErr((e as Error).message)
      act<Snap>({ type: 'state' }).then(setSnap)
    } finally {
      setThinking(false)
    }
  }

  if (!snap) return <div className="muted">Setting up the board…</div>
  const pub = game.public as { bot_name: string; level: number }
  const history = snap.history ?? []

  return (
    <div className="player chess-player">
      <div className="player-bar">
        <span>
          You play {snap.player} against {pub.bot_name} ({LEVEL_NAMES[pub.level]})
        </span>
        <span className={thinking ? 'thinking' : 'muted'}>{thinking ? `${pub.bot_name} is thinking…` : snap.check ? 'Check' : 'Your move'}</span>
      </div>
      <ChessBoard fen={snap.fen} orientation={snap.player} legal={thinking ? [] : snap.legal} last={snap.last} animateLast={animate} check={snap.check} onMove={move} />
      {history.length > 0 && (
        <ol className="move-list">
          {Array.from({ length: Math.ceil(history.length / 2) }, (_, k) => (
            <li key={k}>
              {history[2 * k]} {history[2 * k + 1] ?? ''}
            </li>
          ))}
        </ol>
      )}
      {err && <div className="flash err">{err}</div>}
      <div className="actions">
        <button onClick={() => act<GameResult>({ type: 'resign' }).then(onDone)}>Resign</button>
      </div>
    </div>
  )
}
