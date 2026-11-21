import { useEffect, useMemo, useState } from 'react'
import { api, type Decor, type GameView, type Music, type RoomView } from '../../api'
import { draftFromView, draftToBody } from './GameTab'
import GamesTab, { itemChanged, type GameItem } from './GamesTab'
import { MuralTab, MusicTab, PlaqueTab, RiddleTab, StyleTab, VisitorsTab, type RiddleDraft } from './tabs'
import './studio.css'

export type StudioTab = 'style' | 'mural' | 'plaque' | 'music' | 'game' | 'riddle' | 'visitors'
export type Wall = 'back' | 'left' | 'right' | 'front'

export const TABS: { id: StudioTab; icon: string; label: string; wall: Wall }[] = [
  { id: 'style', icon: '🏛', label: 'Style', wall: 'back' },
  { id: 'mural', icon: '🖼', label: 'Mural', wall: 'back' },
  { id: 'plaque', icon: '🪧', label: 'Plaque', wall: 'back' },
  { id: 'music', icon: '♫', label: 'Music', wall: 'back' },
  { id: 'game', icon: '🎮', label: 'Games', wall: 'back' },
  { id: 'riddle', icon: '🗝', label: 'Riddle', wall: 'back' },
  { id: 'visitors', icon: '👥', label: 'Visitors', wall: 'right' },
]

type Props = {
  room: RoomView
  decor: Decor
  onDecor: (update: (d: Decor) => Decor) => void
  initialTab: StudioTab
  onFocusWall: (wall: Wall) => void
  onClose: () => void
  onSaved: (room: RoomView) => void
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** The owner's editor: one panel, one Save, live preview in the room. */
export default function RoomStudio({ room, decor, onDecor, initialTab, onFocusWall, onClose, onSaved }: Props) {
  const [tab, setTab] = useState<StudioTab>(initialTab)
  const initialDecor = room.decor
  const initialRiddle: RiddleDraft | null = room.riddle
    ? { question: room.riddle.question, answer: room.riddle.answer ?? '', hint: room.riddle.hint, secret: room.riddle.secret ?? '', mode: room.riddle.mode }
    : null
  const [riddle, setRiddle] = useState<RiddleDraft | null>(initialRiddle)
  const [riddleBase] = useState(initialRiddle)
  const [gameItems, setGameItems] = useState<GameItem[]>([])
  const [editingGame, setEditingGame] = useState<string | null>(null)
  const [gamesLoaded, setGamesLoaded] = useState(room.games.length === 0)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<Partial<Record<StudioTab, string>>>({})
  const [confirmClose, setConfirmClose] = useState(false)

  // Load each game's full config (answers etc.) so the owner can edit it.
  useEffect(() => {
    if (!room.games.length) return
    Promise.all(room.games.map((g) => api<GameView>(`/blocks/${room.bx}/${room.by}/games/${g.id}`))).then((views) => {
      setGameItems(
        views.map((v) => {
          const d = draftFromView(v, room) // build once: drafts include random defaults (e.g. a generated maze)
          return { key: v.id, id: v.id, draft: d, base: d }
        }),
      )
      setGamesLoaded(true)
    })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    onFocusWall(TABS.find((t) => t.id === tab)!.wall)
  }, [tab]) // eslint-disable-line react-hooks/exhaustive-deps

  const dirty: Record<StudioTab, boolean> = useMemo(
    () => ({
      style: decor.style !== initialDecor.style,
      mural: !same(decor.mural, initialDecor.mural),
      plaque: !same([decor.plaque_title, decor.plaque_text, decor.links], [initialDecor.plaque_title, initialDecor.plaque_text, initialDecor.links]),
      music: !same(decor.music, initialDecor.music),
      visitors: !same(decor.modules, initialDecor.modules),
      game: gamesLoaded && gameItems.some(itemChanged),
      riddle: !same(riddle, riddleBase),
    }),
    [decor, initialDecor, gameItems, gamesLoaded, riddle, riddleBase],
  )
  const changes = Object.values(dirty).filter(Boolean).length
  const decorDirty = dirty.style || dirty.mural || dirty.plaque || dirty.music || dirty.visitors

  const set = (patch: Partial<Decor>) => onDecor((d) => ({ ...d, ...patch }))
  const onMusic = (u: (m: Music | null) => Music | null) => onDecor((d) => ({ ...d, music: u(d.music) }))

  const save = async () => {
    setSaving(true)
    const errs: Partial<Record<StudioTab, string>> = {}
    if (decorDirty) {
      try {
        await api(`/blocks/${room.bx}/${room.by}/room`, {
          method: 'PUT',
          body: {
            style: decor.style,
            plaque_title: decor.plaque_title,
            plaque_text: decor.plaque_text,
            links: decor.links.filter((l) => l.url.trim() && l.url.trim() !== 'https://'),
            mural: decor.mural,
            modules: decor.modules,
            music: decor.music,
          },
        })
      } catch (e) {
        const msg = (e as Error).message
        const where: StudioTab = /link/.test(msg) ? 'plaque' : /music/.test(msg) ? 'music' : /mural/.test(msg) ? 'mural' : 'style'
        errs[where] = msg
      }
    }
    if (dirty.game) {
      // deletions first, so a full room can swap a game for a new one in one save
      const ordered = [...gameItems].sort((a, b) => Number(b.draft === null) - Number(a.draft === null))
      for (const g of ordered.filter(itemChanged)) {
        const base = `/blocks/${room.bx}/${room.by}/games`
        try {
          if (g.draft === null) await api(`${base}/${g.id}`, { method: 'DELETE' })
          else if (g.id === null) {
            const v = await api<GameView>(base, { method: 'POST', body: draftToBody(g.draft) })
            setGameItems((list) => list.map((x) => (x.key === g.key ? { ...x, id: v.id, base: g.draft } : x)))
          } else {
            await api(`${base}/${g.id}`, { method: 'PUT', body: draftToBody(g.draft) })
            setGameItems((list) => list.map((x) => (x.key === g.key ? { ...x, base: g.draft } : x)))
          }
        } catch (e) {
          errs.game = `${g.draft?.title || g.base?.title || 'A game'}: ${(e as Error).message}`
          setEditingGame(g.key)
          break
        }
      }
    }
    if (dirty.riddle) {
      try {
        if (riddle) await api(`/blocks/${room.bx}/${room.by}/riddle`, { method: 'PUT', body: riddle })
        else await api(`/blocks/${room.bx}/${room.by}/riddle`, { method: 'DELETE' })
      } catch (e) {
        errs.riddle = (e as Error).message
      }
    }
    setSaving(false)
    setErrors(errs)
    const fresh = await api<RoomView>(`/blocks/${room.bx}/${room.by}/room`)
    if (Object.keys(errs).length) {
      setTab(Object.keys(errs)[0] as StudioTab)
      onSaved(fresh) // keep whatever did save
      return
    }
    onSaved(fresh)
    onClose()
  }

  const close = () => (changes && !confirmClose ? setConfirmClose(true) : onClose())

  return (
    <section className="studio" aria-label="Customize your room">
      <header className="studio-head">
        <div>
          <h2>Customize room</h2>
          <small>Changes preview live. Nothing is public until you save.</small>
        </div>
        <button className="icon-btn" onClick={close} aria-label="Close the editor">
          ✕
        </button>
      </header>

      <nav className="studio-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
            <span className="t-icon" aria-hidden>
              {t.icon}
            </span>
            <span className="t-label">{t.label}</span>
            {errors[t.id] ? <span className="t-dot err" aria-label="has an error" /> : dirty[t.id] && <span className="t-dot" aria-label="changed" />}
          </button>
        ))}
      </nav>

      <div className="studio-body" role="tabpanel">
        {errors[tab] && <div className="flash err">{errors[tab]}</div>}
        {tab === 'style' && <StyleTab room={room} decor={decor} set={set} />}
        {tab === 'mural' && <MuralTab room={room} decor={decor} set={set} />}
        {tab === 'plaque' && <PlaqueTab room={room} decor={decor} set={set} />}
        {tab === 'music' && <MusicTab room={room} decor={decor} set={set} onMusic={onMusic} />}
        {tab === 'visitors' && <VisitorsTab room={room} decor={decor} set={set} />}
        {tab === 'game' &&
          (gamesLoaded ? (
            <GamesTab room={room} items={gameItems} setItems={setGameItems} editing={editingGame} setEditing={setEditingGame} />
          ) : (
            <div className="tab-body muted">Loading your games…</div>
          ))}
        {tab === 'riddle' && <RiddleTab draft={riddle} onDraft={(u) => setRiddle(u)} />}
      </div>

      <footer className="studio-foot">
        {confirmClose ? (
          <>
            <span>Discard {changes} unsaved {changes === 1 ? 'change' : 'changes'}?</span>
            <button onClick={() => setConfirmClose(false)}>Keep editing</button>
            <button className="danger" onClick={onClose}>
              Discard
            </button>
          </>
        ) : (
          <>
            <span className={changes ? 'pending' : 'muted'}>{changes ? `${changes} unsaved ${changes === 1 ? 'section' : 'sections'}` : 'No changes yet'}</span>
            <button onClick={close}>{changes ? 'Discard' : 'Close'}</button>
            <button className="primary" disabled={!changes || saving} onClick={save}>
              {saving ? 'Saving…' : 'Save changes'}
            </button>
          </>
        )}
      </footer>
    </section>
  )
}
