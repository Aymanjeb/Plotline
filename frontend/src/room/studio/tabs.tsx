import { useMemo, useState } from 'react'
import type { Decor, Music, RoomView } from '../../api'
import PixelEditor from '../../components/PixelEditor'
import MusicBox from '../MusicBox'
import { resample } from '../PixelArt'

type DecorTab = { room: RoomView; decor: Decor; set: (patch: Partial<Decor>) => void }

const STYLES: Record<string, { icon: string; name: string; about: string }> = {
  gallery: { icon: '🖼', name: 'Gallery', about: 'A spotlight on your mural, clean plaque.' },
  shrine: { icon: '🕯', name: 'Shrine', about: 'Warm light, red plaque, a big candle shelf.' },
  studio: { icon: '🎨', name: 'Studio', about: 'Paint splattered across the floor.' },
  aquarium: { icon: '🐟', name: 'Aquarium', about: 'Underwater light and rising bubbles.' },
  observatory: { icon: '🔭', name: 'Observatory', about: 'A starry ceiling and a night-blue plaque.' },
  terminal: { icon: '⌨', name: 'Terminal', about: 'Green-screen plaque and scanlines.' },
  shop: { icon: '🏪', name: 'Shop', about: 'Striped awning and a neon OPEN sign.' },
}

export function StyleTab({ room, decor, set }: DecorTab) {
  return (
    <div className="tab-body">
      <p className="tab-intro">
        Your style sits on top of what this block was born with: {room.genome.material} walls, {room.genome.light} light, {room.genome.weather}.
      </p>
      <div className="choice-cards two">
        {room.styles.map((s) => (
          <button key={s} className={decor.style === s ? 'choice active' : 'choice'} onClick={() => set({ style: s })}>
            <span className="choice-icon">{STYLES[s]?.icon}</span>
            <span className="choice-name">{STYLES[s]?.name ?? s}</span>
            <span className="choice-about">{STYLES[s]?.about}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

export function MuralTab({ room, decor, set }: DecorTab) {
  const n = room.mural_size
  const [base, setBase] = useState<string[]>(() => decor.mural ?? resample(room.door, 10, n))
  const blank = useMemo(() => Array(n * n).fill('#ffffff'), [n])
  return (
    <div className="tab-body">
      <p className="tab-intro">The big {n}×{n} painting on your back wall. Your 10×10 door stays what everyone sees on the canvas.</p>
      <div className="seg">
        <button onClick={() => setBase(resample(room.door, 10, n))}>Start from my door</button>
        <button onClick={() => setBase(blank)}>Blank canvas</button>
        {decor.mural && <button onClick={() => set({ mural: null })}>No mural</button>}
      </div>
      <PixelEditor size={n} initial={base} neutral="#ffffff" large onChange={(px) => set({ mural: px })} />
      {!decor.mural && <small className="muted">Without a mural, the frame shows your door painting enlarged.</small>}
    </div>
  )
}

export function PlaqueTab({ room, decor, set }: DecorTab) {
  const links = decor.links
  const setLink = (i: number, patch: Partial<{ label: string; url: string }>) =>
    set({ links: links.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  return (
    <div className="tab-body">
      <label className="field">
        <span>Title</span>
        <input maxLength={80} value={decor.plaque_title} placeholder={room.genome.name} onChange={(e) => set({ plaque_title: e.target.value })} />
      </label>
      <label className="field">
        <span>
          Text <small className="count">{decor.plaque_text.length}/600</small>
        </span>
        <textarea rows={4} maxLength={600} value={decor.plaque_text} onChange={(e) => set({ plaque_text: e.target.value })} placeholder="Say who you are, or what this room is about." />
      </label>
      <div className="field">
        <span>Links on the plaque</span>
        {links.map((l, i) => (
          <div key={i} className="link-row">
            <input value={l.label} maxLength={60} placeholder="Label" aria-label={`Link ${i + 1} label`} onChange={(e) => setLink(i, { label: e.target.value })} />
            <input value={l.url} placeholder="https://…" aria-label={`Link ${i + 1} address`} onChange={(e) => setLink(i, { url: e.target.value })} />
            <button className="icon-btn" onClick={() => set({ links: links.filter((_, j) => j !== i) })} aria-label={`Remove link ${i + 1}`}>
              ✕
            </button>
          </div>
        ))}
        {links.length < 5 && (
          <button className="add-row" onClick={() => set({ links: [...links, { label: '', url: 'https://' }] })}>
            + Add a link
          </button>
        )}
      </div>
    </div>
  )
}

export function MusicTab({ room, decor, onMusic }: DecorTab & { onMusic: (u: (m: Music | null) => Music | null) => void }) {
  return (
    <div className="tab-body">
      <MusicBox room={room} song={decor.music} onChange={onMusic} />
    </div>
  )
}

function Switch({ on, onChange, title, about }: { on: boolean; onChange: (v: boolean) => void; title: string; about: string }) {
  return (
    <label className="switch-row">
      <span>
        <strong>{title}</strong>
        <small>{about}</small>
      </span>
      <input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch" aria-hidden />
    </label>
  )
}

export function VisitorsTab({ decor, set }: DecorTab) {
  const m = decor.modules
  return (
    <div className="tab-body">
      <p className="tab-intro">What visitors can leave behind on your right-hand wall.</p>
      <Switch on={m.candles} onChange={(v) => set({ modules: { ...m, candles: v } })} title="Candles" about="Each visitor can light one candle while you own the block." />
      <Switch on={m.visitor_wall} onChange={(v) => set({ modules: { ...m, visitor_wall: v } })} title="Pixel wall" about="Each visitor can place one pixel on a 24×12 wall." />
    </div>
  )
}

export type RiddleDraft = { question: string; answer: string; hint: string; secret: string; mode: 'secret' | 'gate' }

export function RiddleTab({ draft, onDraft }: { draft: RiddleDraft | null; onDraft: (u: (d: RiddleDraft | null) => RiddleDraft | null) => void }) {
  const set = (patch: Partial<RiddleDraft>) => onDraft((d) => (d ? { ...d, ...patch } : d))
  if (!draft) {
    return (
      <div className="tab-body">
        <p className="tab-intro">Ask visitors a riddle. Solving it can open a secret message, or the whole room.</p>
        <button className="primary wide" onClick={() => onDraft(() => ({ question: '', answer: '', hint: '', secret: '', mode: 'secret' }))}>
          Add a riddle
        </button>
      </div>
    )
  }
  return (
    <div className="tab-body">
      <div className="choice-cards two">
        <button className={draft.mode === 'secret' ? 'choice active' : 'choice'} onClick={() => set({ mode: 'secret' })}>
          <span className="choice-icon">🗝</span>
          <span className="choice-name">Secret chamber</span>
          <span className="choice-about">The room stays open. Solvers unlock a hidden message.</span>
        </button>
        <button className={draft.mode === 'gate' ? 'choice active' : 'choice'} onClick={() => set({ mode: 'gate' })}>
          <span className="choice-icon">🔒</span>
          <span className="choice-name">Locked room</span>
          <span className="choice-about">Visitors see only the riddle until they solve it.</span>
        </button>
      </div>
      <label className="field">
        <span>Riddle</span>
        <textarea rows={3} maxLength={300} value={draft.question} onChange={(e) => set({ question: e.target.value })} placeholder="What has keys but opens no locks?" />
      </label>
      <label className="field">
        <span>Answer</span>
        <input maxLength={60} value={draft.answer} onChange={(e) => set({ answer: e.target.value })} placeholder="a piano" />
        <small>Capitals, accents and a leading “a” or “the” don't matter.</small>
      </label>
      <label className="field">
        <span>Hint (optional)</span>
        <input maxLength={120} value={draft.hint} onChange={(e) => set({ hint: e.target.value })} />
      </label>
      <label className="field">
        <span>{draft.mode === 'secret' ? 'Secret message' : 'Message for solvers (optional)'}</span>
        <textarea rows={3} maxLength={600} value={draft.secret} onChange={(e) => set({ secret: e.target.value })} placeholder="The next clue is in block (12, 40)…" />
      </label>
      <button className="danger-link" onClick={() => onDraft(() => null)}>
        Remove the riddle
      </button>
    </div>
  )
}
