import { useEffect, useState } from 'react'
import { api, type GameResult, type GameView } from '../../api'

type Move = { name: string; icon: string }
type Throw = { you: number; bot: number; outcome: 'win' | 'loss' | 'tie'; streak: number } & Partial<GameResult>

const VERDICT = { win: 'You win', loss: 'Bot wins', tie: 'Tie' }

export function RpsPlayer({ game, session, onDone }: { game: GameView; session: string; onDone: (r: GameResult) => void }) {
  const pub = game.public as { moves: Move[]; taunt: string }
  const [last, setLast] = useState<Throw | null>(null)
  const [history, setHistory] = useState<Throw[]>([])
  const [busy, setBusy] = useState(false)
  const [shake, setShake] = useState(0)
  const best = game.my_best?.display

  const play = async (move: number) => {
    setBusy(true)
    setShake((n) => n + 1)
    try {
      // a short "rock… paper… scissors…" beat before the reveal
      const [r] = await Promise.all([
        api<Throw>(`/games/sessions/${session}`, { method: 'POST', body: { action: { type: 'throw', move } } }),
        new Promise((res) => setTimeout(res, 500)),
      ])
      setLast(r)
      setHistory((h) => [...h, r])
      if (r.finished) window.setTimeout(() => onDone(r as GameResult), 1200)
    } finally {
      setBusy(false)
    }
  }

  // keyboard: 1 / 2 / 3
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const i = ['1', '2', '3'].indexOf(e.key)
      if (i >= 0 && !busy && !last?.finished) play(i)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <div className="player rps-player">
      {pub.taunt && <div className="rps-taunt">“{pub.taunt}”</div>}
      <div className="rps-streak" aria-live="polite">
        <span className="num">{last?.streak ?? 0}</span>
        <span>win streak{best ? ` · your best: ${best.replace('Streak of ', '')}` : ''}</span>
      </div>

      <div className="rps-arena">
        <div className="rps-hand">
          <span key={`y${shake}`} className={`big ${busy ? 'shake' : ''}`}>
            {!busy && last ? pub.moves[last.you].icon : '✊'}
          </span>
          <small>{!busy && last ? pub.moves[last.you].name : 'You'}</small>
        </div>
        <div className={`rps-verdict ${!busy && last ? last.outcome : ''}`}>{!busy && last ? VERDICT[last.outcome] : 'vs'}</div>
        <div className="rps-hand">
          <span key={`b${shake}`} className={`big ${busy ? 'shake' : ''}`}>
            {!busy && last ? pub.moves[last.bot].icon : '✊'}
          </span>
          <small>{!busy && last ? pub.moves[last.bot].name : 'Bot'}</small>
        </div>
      </div>

      <div className="rps-picks">
        {pub.moves.map((m, i) => (
          <button key={i} disabled={busy || Boolean(last?.finished)} onClick={() => play(i)}>
            <span className="big">{m.icon}</span>
            {m.name}
            <kbd>{i + 1}</kbd>
          </button>
        ))}
      </div>

      {history.length > 0 && (
        <div className="rps-history" aria-label="Rounds so far">
          {history.slice(-14).map((h, i) => (
            <span key={i} className={h.outcome}>
              {pub.moves[h.you].icon}
              {pub.moves[h.bot].icon}
            </span>
          ))}
        </div>
      )}
      <p className="muted small" style={{ textAlign: 'center' }}>
        Keep winning. Ties don't count, and your run ends at the first loss.
      </p>
    </div>
  )
}

// ---------------------------------------------------------------- tic-tac-toe

type TttState = { board: string; wins: number; draws: number }
type TttMove = { cell: number; bot_cell: number | null; board: string; result: 'win' | 'loss' | 'draw' | null; next_board?: string; wins?: number; draws?: number } & Partial<GameResult>

const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]]
const winningLine = (b: string) => LINES.find(([a, c, d]) => b[a] !== ' ' && b[a] === b[c] && b[a] === b[d]) ?? null

export function TttPlayer({ game, session, onDone }: { game: GameView; session: string; onDone: (r: GameResult) => void }) {
  const pub = game.public as { difficulty: string; marks: { visitor: string; bot: string } }
  const [st, setSt] = useState<TttState | null>(null)
  const [board, setBoard] = useState('         ')
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const act = <T,>(action: Record<string, unknown>) => api<T>(`/games/sessions/${session}`, { method: 'POST', body: { action } })

  useEffect(() => {
    act<TttState>({ type: 'state' }).then((s) => {
      setSt(s)
      setBoard(s.board)
    })
  }, [session]) // eslint-disable-line react-hooks/exhaustive-deps

  const play = async (cell: number) => {
    if (busy || board[cell] !== ' ' || banner) return
    setBusy(true)
    setBoard((b) => b.slice(0, cell) + 'V' + b.slice(cell + 1)) // instant feedback
    try {
      const r = await act<TttMove>({ type: 'move', cell })
      await new Promise((res) => setTimeout(res, 280)) // the bot "thinks"
      setBoard(r.board)
      if (r.result) {
        setBanner(r.result === 'win' ? 'You win this one' : r.result === 'draw' ? 'Draw' : 'The bot wins')
        if (r.finished) return window.setTimeout(() => onDone(r as GameResult), 1300)
        window.setTimeout(() => {
          setBanner(null)
          setBoard(r.next_board ?? '         ')
          setSt({ board: r.next_board ?? '', wins: r.wins ?? 0, draws: r.draws ?? 0 })
        }, 1100)
      }
    } finally {
      setBusy(false)
    }
  }

  if (!st) return <div className="muted">Setting up…</div>
  const line = winningLine(board)
  const mark = (c: string) => (c === 'V' ? pub.marks.visitor : c === 'B' ? pub.marks.bot : '')

  return (
    <div className="player ttt-player">
      <div className="player-bar">
        <span>
          {st.wins} {st.wins === 1 ? 'win' : 'wins'} · {st.draws} {st.draws === 1 ? 'draw' : 'draws'}
        </span>
        <span className="muted">
          You {pub.marks.visitor} vs bot {pub.marks.bot} ({pub.difficulty})
        </span>
      </div>
      <div className="ttt-board" role="grid" aria-label="Tic-tac-toe board">
        {Array.from(board).map((c, i) => (
          <button
            key={i}
            className={`ttt-cell ${c !== ' ' ? 'filled' : ''} ${line?.includes(i) ? 'line' : ''}`}
            onClick={() => play(i)}
            disabled={c !== ' ' || busy || Boolean(banner)}
            aria-label={c === ' ' ? `Empty square ${i + 1}` : `${c === 'V' ? 'Your' : "Bot's"} mark`}
          >
            <span className={c === 'V' ? 'm v' : 'm b'}>{mark(c)}</span>
          </button>
        ))}
        {banner && <div className="ttt-banner">{banner}</div>}
      </div>
      <p className="muted small" style={{ textAlign: 'center' }}>
        A win scores 3, a draw 1. Your run lasts until the bot beats you.
      </p>
    </div>
  )
}
