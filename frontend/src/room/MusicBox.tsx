import { useEffect, useRef, useState } from 'react'
import type { Music, RoomView } from '../api'
import { defaultSong, NOTE_NAMES, randomPattern, roomAudio, ROWS, rowMidi, STEPS, type AudioState } from './ambient'

const INSTRUMENT_LABELS: Record<string, string> = {
  piano: '🎹 Piano',
  chiptune: '👾 Chiptune',
  bells: '🔔 Bells',
  synth: '🎛 Synth',
  pluck: '🪕 Pluck',
  organ: '⛪ Organ',
}
const BEAT_LABELS: Record<string, string> = {
  none: 'No beat',
  soft: 'Soft',
  'boom-bap': 'Boom-bap',
  trap: 'Trap',
  'four-on-floor': 'Four-on-floor',
}

export function useRoomAudio(): AudioState {
  const [s, setS] = useState(roomAudio.current)
  useEffect(() => roomAudio.subscribe(setS), [])
  return s
}

type Props = { room: RoomView; song: Music | null; onChange: (update: (prev: Music | null) => Music | null) => void }

/** Owner-only composer, available in legendary rooms. */
export default function MusicBox({ room, song, onChange }: Props) {
  const audio = useRoomAudio()
  const previewing = audio.playing && audio.source === 'preview'
  const painting = useRef<null | boolean>(null) // drag-to-paint: true = turning cells on, false = off

  // Edits are heard immediately while previewing.
  useEffect(() => {
    if (previewing) roomAudio.update(song)
  }, [song, previewing])

  // Stop the preview when the editor closes.
  useEffect(() => () => {
    if (roomAudio.current.source === 'preview') roomAudio.stop()
  }, [])

  if (!room.music_unlocked) {
    return (
      <div className="musicbox locked">
        <div className="mb-lock">🔒 Music box: legendary rooms only</div>
        <div className="muted small">
          Composing your own room song is a perk of the canvas's legendary blocks: the ones that glint gold on the map. This room keeps its own
          generated song ({room.genome.sound.root} {room.genome.sound.mode}), which visitors hear when they press Listen.
        </div>
      </div>
    )
  }

  const set = (patch: Partial<Music>) => onChange((prev) => (prev ? { ...prev, ...patch } : prev))
  const toggleCell = (step: number, row: number, on: boolean) => {
    const bit = 1 << row
    onChange((prev) =>
      prev ? { ...prev, pattern: prev.pattern.map((v, i) => (i === step ? (on ? v | bit : v & ~bit) : v)) } : prev,
    )
  }

  return (
    <div className="musicbox" onMouseUp={() => (painting.current = null)} onMouseLeave={() => (painting.current = null)}>
      <label className="check">
        <input
          type="checkbox"
          checked={song !== null}
          onChange={(e) => {
            const next = e.target.checked ? defaultSong(room.genome) : null
            onChange(() => next)
          }}
        />
        Compose my own room song <span className="muted small">(off = the block's generated song)</span>
      </label>

      {song && (
        <>
          <div className="mb-row">
            <label>
              Key
              <select value={song.root} onChange={(e) => set({ root: Number(e.target.value) })}>
                {NOTE_NAMES.map((n, i) => (
                  <option key={n} value={i}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Mood
              <select value={song.mode} onChange={(e) => set({ mode: e.target.value })}>
                {room.music_options.modes.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={song.drone} onChange={(e) => set({ drone: e.target.checked })} /> Drone
            </label>
          </div>
          <div className="mb-row">
            <label className="grow">
              Tempo {song.tempo} bpm
              <input type="range" min={50} max={180} value={song.tempo} onChange={(e) => set({ tempo: Number(e.target.value) })} />
            </label>
            <label className="grow">
              Swing {song.swing}%
              <input type="range" min={0} max={60} value={song.swing} onChange={(e) => set({ swing: Number(e.target.value) })} />
            </label>
          </div>
          <div className="chip-row">
            {room.music_options.instruments.map((i) => (
              <button key={i} className={song.instrument === i ? 'active' : ''} onClick={() => set({ instrument: i })}>
                {INSTRUMENT_LABELS[i] ?? i}
              </button>
            ))}
          </div>
          <div className="chip-row">
            {room.music_options.beats.map((b) => (
              <button key={b} className={song.beat === b ? 'active' : ''} onClick={() => set({ beat: b })}>
                {BEAT_LABELS[b] ?? b}
              </button>
            ))}
          </div>

          <div className="mb-grid" style={{ gridTemplateColumns: `28px repeat(${STEPS}, 1fr)` }}>
            {Array.from({ length: ROWS }, (_, k) => {
              const row = ROWS - 1 - k // highest note on top
              const midi = rowMidi(song, row)
              return [
                <div key={`l${row}`} className="mb-label">
                  {NOTE_NAMES[midi % 12]}
                </div>,
                ...Array.from({ length: STEPS }, (_, step) => {
                  const on = (song.pattern[step] & (1 << row)) !== 0
                  return (
                    <div
                      key={`${row}-${step}`}
                      className={`mb-cell${on ? ' on' : ''}${step % 4 === 0 ? ' bar' : ''}${previewing && audio.step === step ? ' playhead' : ''}`}
                      style={on ? { background: `hsl(${(row * 40 + room.genome.hue) % 360} 75% 58%)` } : undefined}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        painting.current = !on
                        toggleCell(step, row, !on)
                      }}
                      onMouseEnter={() => painting.current !== null && toggleCell(step, row, painting.current)}
                    />
                  )
                }),
              ]
            })}
          </div>

          <div className="actions">
            {previewing ? (
              <button onClick={() => roomAudio.stop()}>■ Stop</button>
            ) : (
              <button className="primary" onClick={() => roomAudio.start(room.genome, song, 'preview')}>
                ▶ Preview
              </button>
            )}
            <button onClick={() => set({ pattern: randomPattern() })}>🎲 Random melody</button>
            <button onClick={() => set({ pattern: Array(STEPS).fill(0) })}>Clear</button>
          </div>
        </>
      )}
    </div>
  )
}
