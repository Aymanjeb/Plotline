import { useState } from 'react'
import { api, type RiddleView, type RoomView } from '../api'
import { useSignInHint } from '../state'

type SolveResponse = { correct: boolean; already: boolean; tries_left: number | null; room: RoomView }

/** Visitor side: answer the riddle. Used in the side panel and on the locked door. */
export function RiddleForm({ room, onRoom, big }: { room: RoomView; onRoom: (r: RoomView) => void; big?: boolean }) {
  const r = room.riddle!
  const [answer, setAnswer] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (!answer.trim()) return
    setBusy(true)
    try {
      const res = await api<SolveResponse>(`/blocks/${room.bx}/${room.by}/riddle/solve`, { method: 'POST', body: { answer } })
      if (res.correct) {
        setMsg({ ok: true, text: r.mode === 'gate' ? 'Correct. The door opens.' : 'Correct. The secret chamber is open.' })
        onRoom(res.room)
      } else {
        setMsg({ ok: false, text: `Not quite. ${res.tries_left} ${res.tries_left === 1 ? 'try' : 'tries'} left before a 10-minute pause.` })
      }
      setAnswer('')
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={big ? 'riddle-form big' : 'riddle-form'}>
      <blockquote className="riddle-q">{r.question}</blockquote>
      {r.hint && <div className="muted small">Hint: {r.hint}</div>}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <input value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Your answer" aria-label="Your answer" />
        <button className="primary" disabled={busy || !answer.trim()}>
          Answer
        </button>
      </form>
      {msg && <div className={msg.ok ? 'flash ok' : 'flash err'}>{msg.text}</div>}
      <div className="muted small">
        {r.solvers === 0 ? 'Nobody has solved it yet.' : `Solved by ${r.solvers} ${r.solvers === 1 ? 'visitor' : 'visitors'}.`}
      </div>
    </div>
  )
}

/** Side-panel section for visitors and the owner. */
export function RiddlePanel({ room, onRoom, canAnswer }: { room: RoomView; onRoom: (r: RoomView) => void; canAnswer: boolean }) {
  const r = room.riddle as RiddleView
  const signInHint = useSignInHint()
  if (room.is_owner) {
    return (
      <section className="panel riddle-panel">
        <h3>{r.mode === 'gate' ? 'Riddle at the door' : 'Riddle'}</h3>
        <blockquote className="riddle-q">{r.question}</blockquote>
        <div className="small">
          Answer: <strong>{r.answer}</strong> · solved by {r.solvers}
        </div>
      </section>
    )
  }
  return (
    <section className="panel riddle-panel">
      <h3>{r.mode === 'gate' ? 'Riddle at the door' : 'A riddle hides something here'}</h3>
      {r.solved ? (
        r.secret ? (
          <div className="secret-chamber">
            <div className="sc-label">Secret chamber</div>
            <p>{r.secret}</p>
          </div>
        ) : (
          <p className="muted">You solved it.</p>
        )
      ) : canAnswer ? (
        <RiddleForm room={room} onRoom={onRoom} />
      ) : (
        <>
          <blockquote className="riddle-q">{r.question}</blockquote>
          <p className="muted">{signInHint} to answer.</p>
        </>
      )}
    </section>
  )
}
