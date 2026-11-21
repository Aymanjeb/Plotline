import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type GameResult, type GameView } from '../../api'

type PlayerProps = {
  game: GameView
  session: string
  onDone: (r: GameResult) => void
}

const act = <T,>(session: string, action: Record<string, unknown>) =>
  api<T>(`/games/sessions/${session}`, { method: 'POST', body: { action } })

function useTimer() {
  const start = useRef(performance.now())
  const [ms, setMs] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setMs(performance.now() - start.current), 100)
    return () => clearInterval(t)
  }, [])
  return ms
}

// ---------------------------------------------------------------- maze

export function MazePlayer({ game, session, onDone }: PlayerProps) {
  const { size, cells } = game.public as { size: number; cells: string }
  const [pos, setPos] = useState(cells.indexOf('S'))
  const moves = useRef('')
  const done = useRef(false)
  const [err, setErr] = useState<string | null>(null)
  const ms = useTimer()

  const step = useCallback(
    (m: 'U' | 'D' | 'L' | 'R') => {
      if (done.current) return
      setPos((p) => {
        const x = p % size
        const y = Math.floor(p / size)
        const nx = x + (m === 'L' ? -1 : m === 'R' ? 1 : 0)
        const ny = y + (m === 'U' ? -1 : m === 'D' ? 1 : 0)
        if (nx < 0 || ny < 0 || nx >= size || ny >= size || cells[ny * size + nx] === '#') return p
        moves.current += m
        const np = ny * size + nx
        if (cells[np] === 'E') {
          done.current = true
          act<GameResult>(session, { type: 'finish', moves: moves.current })
            .then(onDone)
            .catch((e) => setErr(e.message))
        }
        return np
      })
    },
    [size, cells, session, onDone],
  )

  useEffect(() => {
    const keys: Record<string, 'U' | 'D' | 'L' | 'R'> = {
      ArrowUp: 'U', ArrowDown: 'D', ArrowLeft: 'L', ArrowRight: 'R', w: 'U', s: 'D', a: 'L', d: 'R',
    }
    const onKey = (e: KeyboardEvent) => {
      const m = keys[e.key]
      if (!m) return
      e.preventDefault()
      e.stopImmediatePropagation() // the room behind the modal also listens for arrow keys
      step(m)
    }
    window.addEventListener('keydown', onKey, true) // capture: the room uses arrow keys to turn
    return () => window.removeEventListener('keydown', onKey, true)
  }, [step])

  return (
    <div className="player maze-player">
      <div className="player-bar">
        <span>{(ms / 1000).toFixed(1)} s</span>
        <span className="muted">Arrow keys or WASD</span>
      </div>
      <div className="maze-grid" style={{ gridTemplateColumns: `repeat(${size}, 1fr)` }}>
        {Array.from(cells).map((c, i) => (
          <div key={i} className={`mz ${c === '#' ? 'wall' : ''} ${c === 'E' ? 'exit' : ''} ${c === 'S' ? 'start' : ''}`}>
            {i === pos && <span className="runner" />}
          </div>
        ))}
      </div>
      <div className="dpad">
        <button onClick={() => step('U')} aria-label="Up">▲</button>
        <div>
          <button onClick={() => step('L')} aria-label="Left">◀</button>
          <button onClick={() => step('D')} aria-label="Down">▼</button>
          <button onClick={() => step('R')} aria-label="Right">▶</button>
        </div>
      </div>
      {err && <div className="flash err">{err}</div>}
    </div>
  )
}

// ---------------------------------------------------------------- guess my drawing

export function GuessPlayer({ game, session, onDone }: PlayerProps) {
  const { size, tile, hint, mask } = game.public as { size: number; tile: number; hint: string; mask: string }
  const per = size / tile
  const [tiles, setTiles] = useState<Record<number, string[]>>({})
  const [points, setPoints] = useState(100)
  const [guess, setGuess] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const reveal = async (t: number) => {
    if (tiles[t] || busy) return
    setBusy(true)
    try {
      const r = await act<{ tile: number; colors: string[]; points: number }>(session, { type: 'reveal', tile: t })
      setTiles((m) => ({ ...m, [t]: r.colors }))
      setPoints(r.points)
    } finally {
      setBusy(false)
    }
  }

  const submit = async () => {
    if (!guess.trim()) return
    const r = await act<GameResult | { correct: false; points: number; guesses_left: number }>(session, { type: 'guess', text: guess })
    if ('finished' in r) return onDone(r)
    setPoints(r.points)
    setMsg(`Not it. ${r.guesses_left} guesses left.`)
    setGuess('')
  }

  return (
    <div className="player guess-player">
      <div className="player-bar">
        <span>{points} pts if you guess now</span>
        <span className="muted">Each tile costs 5, each wrong guess 8</span>
      </div>
      <div className="guess-board" style={{ gridTemplateColumns: `repeat(${per}, 1fr)` }}>
        {Array.from({ length: per * per }, (_, t) =>
          tiles[t] ? (
            <div key={t} className="g-tile open" style={{ gridTemplateColumns: `repeat(${tile}, 1fr)` }}>
              {tiles[t].map((c, i) => (
                <div key={i} style={{ background: c }} />
              ))}
            </div>
          ) : (
            <button key={t} className="g-tile" onClick={() => reveal(t)} aria-label={`Uncover tile ${t + 1}`} />
          ),
        )}
      </div>
      <div className="g-mask" aria-label="Answer length">
        {mask}
      </div>
      {hint && <div className="muted">Hint: {hint}</div>}
      <form
        className="g-form"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <input value={guess} onChange={(e) => setGuess(e.target.value)} placeholder="Your guess" autoFocus />
        <button className="primary" type="submit">
          Guess
        </button>
        <button type="button" onClick={() => act<GameResult>(session, { type: 'give_up' }).then(onDone)}>
          Give up
        </button>
      </form>
      {msg && <div className="flash err">{msg}</div>}
    </div>
  )
}
