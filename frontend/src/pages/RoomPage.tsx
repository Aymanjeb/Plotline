import { useEffect, useState, type CSSProperties } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, fmtCountdown, type Decor, type RoomView } from '../api'
import { useApp, useNow, useSignInHint } from '../state'
import RoomScene from '../room/RoomScene'
import PixelArt from '../room/PixelArt'
import { roomAudio } from '../room/ambient'
import { useRoomAudio } from '../room/MusicBox'
import GameModal, { TEMPLATE_INFO } from '../room/games/GameModal'
import { RiddleForm, RiddlePanel } from '../room/Riddle'
import RoomStudio, { type StudioTab, type Wall } from '../room/studio/RoomStudio'
import { countryName, flag } from '../countries'
import '../room/room.css'
import '../room/games/games.css'

export default function RoomPage() {
  const params = useParams()
  const bx = Number(params.bx)
  const by = Number(params.by)
  const { me, tick, bump } = useApp()
  const signInHint = useSignInHint()
  const location = useLocation()
  const [search] = useSearchParams()
  const nav = useNavigate()
  const now = useNow()
  const [room, setRoom] = useState<RoomView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState<Decor | null>(null) // the owner's unsaved decor while the studio is open
  const [studio, setStudio] = useState<StudioTab | null>(null)
  const [focus, setFocus] = useState<{ wall: Wall; n: number } | null>(null)
  const [flash, setFlash] = useState<{ ok: boolean; text: string } | null>(null)
  const [wallColor, setWallColor] = useState('#ff3d7f')
  const [entering, setEntering] = useState(true)
  const [playing, setPlaying] = useState<string | null>(null) // id of the game being played
  const dived = Boolean((location.state as { dive?: boolean } | null)?.dive)
  const audio = useRoomAudio()

  useEffect(() => {
    api<RoomView>(`/blocks/${bx}/${by}/room`)
      .then((r) => {
        setRoom(r)
        setError(null)
      })
      .catch((e) => setError(e.message))
  }, [bx, by, tick, me?.id])

  useEffect(() => {
    const t = setTimeout(() => setEntering(false), 1200)
    return () => clearTimeout(t)
  }, [bx, by])

  // Stop sound when leaving the room or switching block.
  useEffect(() => () => roomAudio.stop(), [bx, by])

  // Close editors when the block or the acting user changes.
  useEffect(() => {
    setPlaying(null)
    setStudio(null)
    setDraft(null)
  }, [bx, by, me?.id])

  if (error) return <main className="page">{error}</main>
  if (!room) return <main className="room-page" />

  const g = room.genome
  const prot = fmtCountdown(room.protected_until, now)
  const decor = draft ?? room.decor
  const editing = studio !== null && room.is_owner

  const roomPlaying = audio.playing && audio.source === 'room'
  const toggleSound = () => (roomPlaying ? roomAudio.stop() : roomAudio.start(g, decor.music, 'room'))
  const playLayer = (layer: number, music: RoomView['decor']['music']) =>
    audio.playing && audio.source === `layer-${layer}` ? roomAudio.stop() : roomAudio.start(g, music, `layer-${layer}`)

  const act = async (fn: () => Promise<RoomView>, ok: string) => {
    try {
      setRoom(await fn())
      setFlash({ ok: true, text: ok })
    } catch (e) {
      setFlash({ ok: false, text: (e as Error).message })
    }
  }
  const candle = () => act(() => api<RoomView>(`/blocks/${bx}/${by}/room/candle`, { method: 'POST' }), 'You lit a candle')
  const placePixel = (x: number, y: number) =>
    act(() => api<RoomView>(`/blocks/${bx}/${by}/room/pixel`, { method: 'POST', body: { x, y, color: wallColor } }), 'Your pixel is on the wall')

  const openStudio = (tab: StudioTab) => {
    setDraft({ ...room.decor })
    setStudio(tab)
  }
  const closeStudio = () => {
    setStudio(null)
    setDraft(null)
  }

  const canMark = Boolean(me && room.owner && decor.modules.visitor_wall && !editing && !room.locked)

  // What the owner has set up, shown as shortcuts into the studio.
  const summary: { tab: StudioTab; label: string; value: string | null }[] = [
    { tab: 'style', label: 'Style', value: room.decor.style[0].toUpperCase() + room.decor.style.slice(1) },
    { tab: 'mural', label: 'Mural', value: room.decor.mural ? 'Painted' : null },
    { tab: 'plaque', label: 'Plaque', value: room.decor.plaque_title || (room.decor.plaque_text ? 'Written' : null) },
    { tab: 'music', label: 'Music', value: room.music_unlocked ? (room.decor.music ? 'Composed' : 'Generated') : 'Legendary rooms only' },
    { tab: 'game', label: 'Games', value: room.games.length ? room.games.map((g) => TEMPLATE_INFO[g.template]?.icon ?? '').join(' ') + ` ${room.games.length}` : null },
    { tab: 'riddle', label: 'Riddle', value: room.riddle ? (room.riddle.mode === 'gate' ? 'Locked room' : 'Secret chamber') : null },
  ]

  return (
    <main className="room-page">
      <div className="room-main">
        <RoomScene
          room={room}
          decor={decor}
          wallColor={wallColor}
          canMark={canMark}
          onWallPixel={placePixel}
          onVisit={(x, y) => nav(`/b/${x}/${y}`)}
          onExit={() => nav(`/?block=${bx},${by}`)}
          entering={entering}
          initialFace={search.get('face')}
          initialMode={search.get('view')}
          onPlay={editing ? undefined : (id) => setPlaying(id)}
          focus={focus}
        />
        {room.locked && (
          <div className="locked-door">
            <div className="ld-card">
              <div className="ld-lock" aria-hidden>
                🔒
              </div>
              <h2>{room.owner} locked this room with a riddle</h2>
              {me ? <RiddleForm room={room} onRoom={setRoom} big /> : <p>{signInHint} to answer the riddle.</p>}
            </div>
          </div>
        )}
        {playing && <GameModal bx={bx} by={by} gameId={playing} onClose={() => setPlaying(null)} onChanged={() => api<RoomView>(`/blocks/${bx}/${by}/room`).then(setRoom)} />}
        {dived && entering && (
          <div className="dive-overlay">
            <PixelArt colors={room.door} size={10} />
          </div>
        )}
        <div className="room-topbar">
          <Link className="btn" to={`/?block=${bx},${by}`}>
            ← Canvas
          </Link>
          <button onClick={toggleSound} title="Every block has its own generated ambience">
            {roomPlaying ? '🔊 Sound on' : '🔈 Listen'}
          </button>
          <span style={{ flex: 1 }} />
          {[
            [-1, 0, '←'],
            [0, -1, '↑'],
            [0, 1, '↓'],
            [1, 0, '→'],
          ].map(([dx, dy, label]) => {
            const nx = bx + (dx as number)
            const ny = by + (dy as number)
            if (nx < 0 || ny < 0 || nx > room.grid_size - 1 || ny > room.grid_size - 1) return null
            return (
              <button key={label} title={`Next door: (${nx}, ${ny})`} onClick={() => nav(`/b/${nx}/${ny}`)}>
                {label}
              </button>
            )
          })}
        </div>
      </div>

      <div className={editing ? 'room-side studio-open' : 'room-side'}>
        {editing ? (
          <RoomStudio
            key={`${bx},${by}`}
            room={room}
            decor={decor}
            onDecor={(update: (d: Decor) => Decor) => setDraft((d) => (d ? update(d) : d))}
            initialTab={studio}
            onFocusWall={(wall: Wall) => setFocus((f) => ({ wall, n: (f?.n ?? 0) + 1 }))}
            onClose={closeStudio}
            onSaved={(r: RoomView) => {
              setRoom(r)
              setDraft((d) => (d ? { ...r.decor } : d))
              setFlash({ ok: true, text: 'Room saved' })
              bump()
            }}
          />
        ) : (
          <>
            <section className={`genome-card ${g.rarity}`} style={{ '--hue': g.hue } as CSSProperties}>
              <span className={`rarity-badge ${g.rarity}`}>{g.rarity}</span>
              <h2>{g.name}</h2>
              <div className="coords">
                Block ({bx}, {by})
              </div>
              {g.trait_description && (
                <div className="trait">
                  ✦ {g.trait}: {g.trait_description}
                </div>
              )}
              <dl>
                <dt>Material</dt>
                <dd>{g.material}</dd>
                <dt>Light</dt>
                <dd>{g.light}</dd>
                <dt>Weather</dt>
                <dd>{g.weather}</dd>
                <dt>Song</dt>
                <dd>
                  {decor.music ? (
                    <>
                      ♫ Composed, {decor.music.instrument}
                      {decor.music.beat !== 'none' ? `, ${decor.music.beat}` : ''}, {decor.music.tempo} bpm
                    </>
                  ) : (
                    <>
                      {g.sound.root} {g.sound.mode}, {g.sound.tempo} bpm
                    </>
                  )}
                </dd>
                <dt>Rings</dt>
                <dd>
                  {room.rings} {room.rings === 1 ? 'rebuy' : 'rebuys'} so far
                </dd>
              </dl>
            </section>

            {room.is_owner && (
              <section className="panel owner-card">
                <h3>Your room</h3>
                <div className="owner-summary">
                  {summary.map((s) => (
                    <button key={s.tab} onClick={() => openStudio(s.tab)}>
                      <span className="os-label">{s.label}</span>
                      <span className={s.value ? 'os-value' : 'os-value none'}>{s.value ?? 'Not set'}</span>
                    </button>
                  ))}
                </div>
                <button className="primary wide" onClick={() => openStudio('style')}>
                  Customize room
                </button>
                {flash && <div className={flash.ok ? 'flash ok' : 'flash err'}>{flash.text}</div>}
              </section>
            )}

            {!room.is_owner && (
              <section className="panel">
                {room.owner ? (
                  <>
                    <div>
                      Kept by {room.owner_country && <span title={countryName(room.owner_country)}>{flag(room.owner_country)} </span>}
                      <Link to={`/u/${room.owner}`}>{room.owner}</Link>
                      {room.owned_since && <span className="muted"> since {new Date(room.owned_since).toLocaleDateString()}</span>}
                    </div>
                    <div className="muted">
                      Price {room.price} cr, rebuy {room.rebuy_price} cr {prot ? `(protected for ${prot})` : ''}
                    </div>
                  </>
                ) : (
                  <div>
                    Nobody lives here yet. <Link to={`/?block=${bx},${by}`}>Buy it for {room.rebuy_price} cr</Link> to move in.
                  </div>
                )}
                {flash && <div className={flash.ok ? 'flash ok' : 'flash err'}>{flash.text}</div>}
                {room.owner && me && !room.locked && (
                  <div className="actions">
                    {decor.modules.candles && (
                      <button onClick={candle} disabled={room.mine.candle}>
                        {room.mine.candle ? '🕯 Candle lit' : '🕯 Light a candle'}
                      </button>
                    )}
                    {decor.modules.visitor_wall && (
                      <label className="check" title="Click a cell on the right-hand wall to place it. You get one pixel; placing again moves it.">
                        Your wall pixel <input type="color" value={wallColor} onChange={(e) => setWallColor(e.target.value)} />
                      </label>
                    )}
                  </div>
                )}
                {room.owner && me && decor.modules.visitor_wall && !room.locked && (
                  <div className="muted small">
                    {room.mine.pixel ? 'Click the visitors’ wall to move your pixel.' : 'Click the visitors’ wall (right side) to leave your pixel.'}
                  </div>
                )}
                {!me && room.owner && <div className="muted">{signInHint} to light a candle or leave a pixel.</div>}
              </section>
            )}

            {room.games.length > 0 && !room.locked && (
              <section className="panel game-panel">
                <h3>{room.games.length === 1 ? 'Game' : `${room.games.length} games`} in this room</h3>
                <ul className="game-list">
                  {room.games.map((gm) => (
                    <li key={gm.id}>
                      <span className="gl-icon" aria-hidden>
                        {TEMPLATE_INFO[gm.template]?.icon}
                      </span>
                      <span className="gl-text">
                        <strong>{gm.title}</strong>
                        <small>{TEMPLATE_INFO[gm.template]?.name}</small>
                      </span>
                      <button className="primary" onClick={() => setPlaying(gm.id)}>
                        {room.is_owner ? 'Test' : 'Play'}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {room.riddle && !room.locked && <RiddlePanel room={room} onRoom={setRoom} canAnswer={Boolean(me)} />}

            <section className="panel">
              <h3>Strata</h3>
              {room.strata.length === 0 && <div className="muted">Every time this block is bought from someone, their work stays here as a layer.</div>}
              {room.strata.map((s) => (
                <div key={s.layer} className="stratum-row">
                  <PixelArt colors={s.mural ?? s.pixels} size={s.mural ? room.mural_size : 10} fallback="#ddd" />
                  <div>
                    <strong>Layer {s.layer}</strong> · {s.country && <span title={countryName(s.country)}>{flag(s.country)} </span>}
                    <Link to={`/u/${s.owner}`}>{s.owner}</Link>
                    {s.music && (
                      <button className="link layer-play" onClick={() => playLayer(s.layer, s.music)} title={`Play ${s.owner}'s song`}>
                        {audio.playing && audio.source === `layer-${s.layer}` ? ' ■ stop' : ' ▶ their song'}
                      </button>
                    )}
                    {s.plaque_title && <em> “{s.plaque_title}”</em>}
                    <div className="muted small">
                      {new Date(s.held_since).toLocaleDateString()} → {new Date(s.held_until).toLocaleDateString()}, bought {s.bought_for}, sold {s.sold_for}
                      {s.candles ? `, ${s.candles} candles` : ''}
                    </div>
                  </div>
                </div>
              ))}
            </section>

            {room.candles.count > 0 && (
              <section className="panel">
                <h3>Candles ({room.candles.count})</h3>
                <div className="muted">{room.candles.names.join(', ')}</div>
              </section>
            )}
          </>
        )}
      </div>
    </main>
  )
}
