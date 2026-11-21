import { useEffect, useRef, useState } from 'react'
import { api, type GameResult, type GameView } from '../../api'

/**
 * Speed typing: the server hands out a freshly shuffled paragraph. The current letter is highlighted;
 * a wrong key turns it red and the cursor stays put until the right key is pressed, so the finished
 * text is always exact and mistakes simply cost time.
 */
export function TypingPlayer({ session, onDone, onAbort }: { game: GameView; session: string; onDone: (r: GameResult) => void; onAbort?: (message: string) => void }) {
  const [passage, setPassage] = useState<string | null>(null)
  const [pos, setPos] = useState(0)
  const [wrong, setWrong] = useState(false)
  const [mistakes, setMistakes] = useState(0)
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [now, setNow] = useState(performance.now())
  const [err, setErr] = useState<string | null>(null)
  const [focused, setFocused] = useState(true)
  const inputRef = useRef<HTMLInputElement>(null)
  const textRef = useRef<HTMLDivElement>(null)
  const done = useRef(false)
  const act = <T,>(action: Record<string, unknown>) => api<T>(`/games/sessions/${session}`, { method: 'POST', body: { action } })

  useEffect(() => {
    act<{ passage: string }>({ type: 'state' }).then((r) => setPassage(r.passage))
  }, [session]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!startedAt || done.current) return
    const t = setInterval(() => setNow(performance.now()), 100)
    return () => clearInterval(t)
  }, [startedAt])

  // keep the cursor in view in long paragraphs
  useEffect(() => {
    textRef.current?.querySelector('.cur')?.scrollIntoView({ block: 'nearest' })
  }, [pos])

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!passage || done.current) return
    if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return // ignore Shift, arrows, shortcuts…
    e.preventDefault()
    if (startedAt === null) {
      setStartedAt(performance.now())
      act({ type: 'begin' }) // the server's clock is the one that counts
    }
    if (e.key === passage[pos]) {
      const next = pos + 1
      setPos(next)
      setWrong(false)
      if (next === passage.length) {
        done.current = true
        setNow(performance.now())
        act<GameResult>({ type: 'finish', typed: passage, mistakes })
          .then(onDone)
          .catch((x) => (onAbort ? onAbort((x as Error).message) : setErr((x as Error).message)))
      }
    } else if (!wrong) {
      setWrong(true)
      setMistakes((m) => m + 1)
    } else {
      setMistakes((m) => m + 1)
    }
  }

  if (!passage) return <div className="muted">Picking a paragraph…</div>

  const secs = startedAt ? (now - startedAt) / 1000 : 0
  const cps = secs > 0.5 ? pos / secs : 0
  const accuracy = pos + mistakes > 0 ? Math.round((100 * pos) / (pos + mistakes)) : 100

  return (
    <div className="player typing-player">
      <div className="typing-stats" aria-live="off">
        <div>
          <span className="num">{cps.toFixed(2)}</span>chars/s
        </div>
        <div>
          <span className="num">{accuracy}%</span>accuracy
        </div>
        <div>
          <span className="num">{secs.toFixed(1)}</span>seconds
        </div>
      </div>
      <div className="typing-progress" aria-hidden>
        <div style={{ width: `${(100 * pos) / passage.length}%` }} />
      </div>
      <div
        ref={textRef}
        className={`typing-text ${focused ? '' : 'blurred'}`}
        onClick={() => inputRef.current?.focus()}
        aria-label="Paragraph to type"
      >
        <span className="done">{passage.slice(0, pos)}</span>
        {pos < passage.length && <span className={`cur ${wrong ? 'wrong' : ''}`}>{passage[pos] === ' ' ? ' ' : passage[pos]}</span>}
        <span className="rest">{passage.slice(pos + 1)}</span>
        {!focused && <div className="typing-focus">Click here to keep typing</div>}
      </div>
      <input
        ref={inputRef}
        className="typing-input"
        autoFocus
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        aria-label="Type the paragraph here"
        value=""
        onChange={() => {}}
        onKeyDown={onKey}
        onPaste={(e) => e.preventDefault()}
        onDrop={(e) => e.preventDefault()}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
      {err && <div className="flash err">{err}</div>}
      <p className="muted small" style={{ textAlign: 'center' }}>
        {startedAt ? 'A wrong key turns the letter red. Type the right one to move on.' : 'The clock starts at your first key.'}
      </p>
    </div>
  )
}
