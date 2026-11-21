import type { RoomView } from '../../api'
import { TEMPLATE_INFO } from '../games/GameModal'
import GameTab, { type GameDraft } from './GameTab'

export const MAX_GAMES = 4

/** One game in the studio: `id` is null until saved; `draft` null means "remove on save". */
export type GameItem = { key: string; id: string | null; draft: GameDraft | null; base: GameDraft | null }

export const itemChanged = (g: GameItem) =>
  g.id === null ? g.draft !== null : g.draft === null || JSON.stringify(g.draft) !== JSON.stringify(g.base)

type Props = {
  room: RoomView
  items: GameItem[]
  setItems: (update: (items: GameItem[]) => GameItem[]) => void
  editing: string | null
  setEditing: (key: string | null) => void
}

export default function GamesTab({ room, items, setItems, editing, setEditing }: Props) {
  const current = items.find((g) => g.key === editing)
  const live = items.filter((g) => g.draft !== null || g.id !== null)
  const active = items.filter((g) => g.draft !== null)

  if (current) {
    return (
      <div className="tab-body">
        <button className="back-link" onClick={() => setEditing(null)}>
          ← All games ({active.length}/{MAX_GAMES})
        </button>
        <GameTab
          room={room}
          draft={current.draft}
          onDraft={(update) => {
            const next = update(current.draft)
            if (next === null) {
              // removing: unsaved games simply disappear; saved ones are deleted on save
              setItems((list) => (current.id === null ? list.filter((g) => g.key !== current.key) : list.map((g) => (g.key === current.key ? { ...g, draft: null } : g))))
              setEditing(null)
            } else setItems((list) => list.map((g) => (g.key === current.key ? { ...g, draft: next } : g)))
          }}
        />
      </div>
    )
  }

  return (
    <div className="tab-body">
      <p className="tab-intro">
        Up to {MAX_GAMES} games, each with its own glowing sign on your back wall and its own leaderboard. Editing a game starts a fresh leaderboard for
        that game only.
      </p>
      {live.length === 0 && <p className="muted">No games yet.</p>}
      <div className="games-list">
        {live.map((g) => {
          const d = g.draft ?? g.base
          const info = d ? TEMPLATE_INFO[d.template] : null
          const removed = g.draft === null
          const tag = removed ? 'Will be removed' : g.id === null ? 'New' : itemChanged(g) ? 'Changed' : null
          return (
            <div key={g.key} className={`games-item ${removed ? 'removed' : ''}`}>
              <span className="gi-icon" aria-hidden>
                {info?.icon}
              </span>
              <span className="gi-text">
                <span className="gi-title">{d?.title || info?.name}</span>
                <span className="gi-meta">
                  {info?.name}
                  {tag && <span className="gi-tag"> · {tag}</span>}
                </span>
              </span>
              {removed ? (
                <button onClick={() => setItems((list) => list.map((x) => (x.key === g.key ? { ...x, draft: x.base } : x)))}>Undo</button>
              ) : (
                <button onClick={() => setEditing(g.key)}>Edit</button>
              )}
            </div>
          )
        })}
      </div>
      {active.length < MAX_GAMES && (
        <button
          className="add-row"
          onClick={() => {
            const key = `new-${Date.now()}`
            setItems((list) => [...list, { key, id: null, draft: null, base: null }])
            setEditing(key)
          }}
        >
          + Add a game
        </button>
      )}
    </div>
  )
}
