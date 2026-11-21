import type { Genome, Music } from '../api'

const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12)

export const MODES: Record<string, number[]> = {
  'major pentatonic': [0, 2, 4, 7, 9],
  'minor pentatonic': [0, 3, 5, 7, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
}
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
export const STEPS = 16
export const ROWS = 8

/** MIDI note for a music-box row (0 = lowest) in a given key/mode. */
export function rowMidi(song: Pick<Music, 'root' | 'mode'>, row: number): number {
  const iv = MODES[song.mode] ?? MODES['minor pentatonic']
  const base = 57 + song.root - (song.root > 6 ? 12 : 0)
  return base + iv[row % iv.length] + 12 * Math.floor(row / iv.length)
}

// Drum patterns over 16 steps. Values are velocities (0..1).
const BEATS: Record<string, Partial<Record<'kick' | 'snare' | 'clap' | 'hat' | 'open', number[]>>> = {
  soft: { kick: [1, 0, 0, 0, 0, 0, 0, 0, 0.7, 0, 0, 0, 0, 0, 0, 0], hat: [0, 0, 0.3, 0, 0, 0, 0.3, 0, 0, 0, 0.3, 0, 0, 0, 0.3, 0] },
  'boom-bap': {
    kick: [1, 0, 0, 0, 0, 0, 0, 0.7, 0, 0, 0.9, 0, 0, 0, 0, 0],
    snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
    hat: [0.6, 0, 0.4, 0, 0.6, 0, 0.4, 0, 0.6, 0, 0.4, 0, 0.6, 0, 0.4, 0.3],
  },
  trap: {
    kick: [1, 0, 0, 0, 0, 0, 0.8, 0, 0, 0, 0.9, 0, 0, 0, 0, 0],
    clap: [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    hat: [0.5, 0.3, 0.5, 0.3, 0.5, 0.3, 0.5, 0.3, 0.5, 0.3, 0.5, 0.3, 0.5, 0.6, 0.5, 0.6], // last steps roll (see below)
  },
  'four-on-floor': {
    kick: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
    clap: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
    open: [0, 0, 0.5, 0, 0, 0, 0.5, 0, 0, 0, 0.5, 0, 0, 0, 0.5, 0],
  },
}

export type AudioState = { playing: boolean; step: number; source: string | null }

/**
 * One shared player for rooms. Two kinds of song:
 *  - generative (song = null): drone + sparse random melody, all from the block's genome
 *  - music box (song = Music): a 16-step pattern with instrument + optional beat, editable live
 */
class RoomAudio {
  private ctx: AudioContext | null = null
  private master: GainNode | null = null
  private echo: DelayNode | null = null
  private drumBus: GainNode | null = null
  private noise: AudioBuffer | null = null
  private timers: number[] = []
  private nodes: AudioScheduledSourceNode[] = []
  private padNodes: AudioScheduledSourceNode[] = []
  private padKey = ''
  private genome: Genome | null = null
  private song: Music | null = null
  private nextTime = 0
  private stepIdx = 0
  private state: AudioState = { playing: false, step: -1, source: null }
  private listeners = new Set<(s: AudioState) => void>()

  get current() {
    return this.state
  }

  subscribe(cb: (s: AudioState) => void) {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }

  private emit(patch: Partial<AudioState>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((l) => l(this.state))
  }

  /** `source` is a label so the UI knows which button is playing (e.g. "room", "preview", "layer-3"). */
  start(g: Genome, song: Music | null, source: string) {
    this.stop(true)
    const ctx = new AudioContext()
    this.ctx = ctx
    this.genome = g
    this.song = song

    const master = ctx.createGain()
    master.gain.value = 0
    master.gain.linearRampToValueAtTime(song ? 0.32 : 0.22, ctx.currentTime + (song ? 0.3 : 2.5))
    master.connect(ctx.destination)
    this.master = master

    const delay = ctx.createDelay(2)
    delay.delayTime.value = song ? (60 / song.tempo) * 0.75 : 60 / g.sound.tempo
    const fb = ctx.createGain()
    fb.gain.value = g.trait === 'echoing' || g.trait === 'void' ? 0.55 : 0.3
    const wet = ctx.createGain()
    wet.gain.value = song ? 0.25 : 0.5
    delay.connect(fb).connect(delay)
    delay.connect(wet).connect(master)
    this.echo = delay

    const drums = ctx.createGain()
    drums.gain.value = 0.9
    drums.connect(master)
    this.drumBus = drums

    const len = ctx.sampleRate
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate)
    const d = this.noise.getChannelData(0)
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1

    this.weather(g)

    if (song) {
      if (song.drone) this.buildPad(song.root + 48, MODES[song.mode] ?? MODES['minor pentatonic'], g)
      this.nextTime = ctx.currentTime + 0.08
      this.stepIdx = 0
      this.timers.push(window.setInterval(() => this.schedule(), 25))
    } else {
      this.buildPad(g.sound.root_midi, g.sound.intervals, g)
      this.generative(g)
    }
    this.emit({ playing: true, step: -1, source })
  }

  /** Live edits from the music box while it plays. */
  update(song: Music | null) {
    if (!this.ctx || !this.genome) return
    if (!song || !this.song) {
      if (song !== this.song) this.start(this.genome, song, this.state.source ?? 'room')
      return
    }
    const key = song.drone ? `${song.root}|${song.mode}` : ''
    this.song = song
    if (key !== this.padKey) {
      this.stopPad()
      if (song.drone) this.buildPad(song.root + 48, MODES[song.mode] ?? MODES['minor pentatonic'], this.genome)
    }
    if (this.echo) this.echo.delayTime.value = (60 / song.tempo) * 0.75
  }

  stop(silent = false) {
    const ctx = this.ctx
    if (!ctx) return
    this.timers.forEach(clearInterval)
    this.timers = []
    this.master?.gain.cancelScheduledValues(ctx.currentTime)
    this.master?.gain.setTargetAtTime(0, ctx.currentTime, 0.08)
    const nodes = [...this.nodes, ...this.padNodes]
    this.nodes = []
    this.padNodes = []
    this.padKey = ''
    this.ctx = null
    this.song = null
    window.setTimeout(() => {
      nodes.forEach((n) => {
        try {
          n.stop()
        } catch {
          /* already stopped */
        }
      })
      ctx.close()
    }, 400)
    if (!silent) this.emit({ playing: false, step: -1, source: null })
  }

  // ---------------------------------------------------------------- building blocks
  private buildPad(rootMidi: number, iv: number[], g: Genome) {
    const ctx = this.ctx!
    const filter = ctx.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.value = g.material === 'neon' ? 1800 : 800
    filter.connect(this.master!)
    for (const [i, semis] of [0, 7, 12 + iv[2 % iv.length]].entries()) {
      const o = ctx.createOscillator()
      o.type = i === 0 ? 'sine' : 'triangle'
      o.frequency.value = hz(rootMidi - 12 + semis)
      o.detune.value = (i - 1) * 6
      const gn = ctx.createGain()
      gn.gain.value = i === 0 ? 0.08 : 0.03
      const lfo = ctx.createOscillator()
      lfo.frequency.value = 0.05 + i * 0.03
      const lfoGain = ctx.createGain()
      lfoGain.gain.value = 0.02
      lfo.connect(lfoGain).connect(gn.gain)
      o.connect(gn).connect(filter)
      o.start()
      lfo.start()
      this.padNodes.push(o, lfo)
    }
    this.padKey = this.song ? `${this.song.root}|${this.song.mode}` : 'genome'
  }

  private stopPad() {
    const t = this.ctx?.currentTime ?? 0
    this.padNodes.forEach((n) => {
      try {
        n.stop(t + 0.05)
      } catch {
        /* noop */
      }
    })
    this.padNodes = []
    this.padKey = ''
  }

  private weather(g: Genome) {
    if (!['rain', 'fog', 'snow'].includes(g.weather)) return
    const ctx = this.ctx!
    const src = ctx.createBufferSource()
    src.buffer = this.noise
    src.loop = true
    const f = ctx.createBiquadFilter()
    f.type = g.weather === 'rain' ? 'bandpass' : 'lowpass'
    f.frequency.value = g.weather === 'rain' ? 1400 : 400
    const gn = ctx.createGain()
    gn.gain.value = g.weather === 'rain' ? 0.04 : 0.015
    src.connect(f).connect(gn).connect(this.master!)
    src.start()
    this.nodes.push(src)
  }

  /** The genome's own song: sparse plucks in the block's mode, plus the Heart's heartbeat. */
  private generative(g: Genome) {
    const ctx = this.ctx!
    const beat = (60 / g.sound.tempo) * 1000
    this.timers.push(
      window.setInterval(() => {
        if (!this.ctx || Math.random() > 0.55) return
        const deg = g.sound.intervals[Math.floor(Math.random() * g.sound.intervals.length)]
        const midi = g.sound.root_midi + 12 + deg + (Math.random() < 0.25 ? 12 : 0)
        this.note(g.trait === 'prism' || g.trait === 'golden' ? 'bells' : 'piano', hz(midi), ctx.currentTime, 0.5, 0.8)
      }, beat * 2),
    )
    if (g.trait === 'heart') {
      this.timers.push(
        window.setInterval(() => {
          const t = ctx.currentTime
          this.kick(t, 0.5)
          this.kick(t + 0.28, 0.35)
        }, 1100),
      )
    }
  }

  // ---------------------------------------------------------------- sequencer
  private schedule() {
    const ctx = this.ctx
    const song = this.song
    if (!ctx || !song) return
    const stepDur = 60 / song.tempo / 4
    while (this.nextTime < ctx.currentTime + 0.12) {
      const i = this.stepIdx
      const t = this.nextTime + (i % 2 === 1 ? stepDur * (song.swing / 100) * 0.66 : 0)
      this.playStep(song, i, t, stepDur)
      const delayMs = Math.max(0, (t - ctx.currentTime) * 1000)
      window.setTimeout(() => this.ctx && this.emit({ step: i }), delayMs)
      this.nextTime += stepDur
      this.stepIdx = (i + 1) % STEPS
    }
  }

  private playStep(song: Music, i: number, t: number, stepDur: number) {
    const bits = song.pattern[i] ?? 0
    const notes: number[] = []
    for (let r = 0; r < ROWS; r++) if (bits & (1 << r)) notes.push(rowMidi(song, r))
    const vel = 1 / Math.sqrt(Math.max(1, notes.length))
    for (const m of notes) this.note(song.instrument, hz(m), t, stepDur, vel)

    const beat = BEATS[song.beat]
    if (!beat) return
    const v = (k: keyof (typeof BEATS)['soft']) => beat[k]?.[i] ?? 0
    if (v('kick')) this.kick(t, v('kick'))
    if (v('snare')) this.snare(t, v('snare'))
    if (v('clap')) this.clap(t, v('clap'))
    if (v('hat')) {
      this.hat(t, v('hat'), false)
      if (song.beat === 'trap' && i >= 13 && i % 2 === 1) this.hat(t + stepDur / 2, v('hat') * 0.8, false) // hi-hat roll
    }
    if (v('open')) this.hat(t, v('open'), true)
  }

  // ---------------------------------------------------------------- instruments
  private note(inst: string, f: number, t: number, stepDur: number, vel: number) {
    const ctx = this.ctx!
    const out = ctx.createGain()
    out.connect(this.master!)
    out.connect(this.echo!)
    const env = out.gain
    const osc = (type: OscillatorType, freq: number, gain: number, dest: AudioNode = out) => {
      const o = ctx.createOscillator()
      o.type = type
      o.frequency.value = freq
      const g = ctx.createGain()
      g.gain.value = gain
      o.connect(g).connect(dest)
      return o
    }
    let oscs: OscillatorNode[] = []
    let end = t + 1

    switch (inst) {
      case 'chiptune': {
        env.setValueAtTime(0.0001, t)
        env.linearRampToValueAtTime(0.09 * vel, t + 0.005)
        env.setValueAtTime(0.09 * vel, t + stepDur * 0.85)
        env.exponentialRampToValueAtTime(0.0001, t + stepDur * 0.95)
        oscs = [osc('square', f, 0.6)]
        end = t + stepDur
        break
      }
      case 'bells': {
        env.setValueAtTime(0.0001, t)
        env.exponentialRampToValueAtTime(0.16 * vel, t + 0.005)
        env.exponentialRampToValueAtTime(0.0001, t + 2.4)
        oscs = [osc('sine', f, 1), osc('sine', f * 2.76, 0.35), osc('sine', f * 5.4, 0.12)]
        end = t + 2.5
        break
      }
      case 'synth': {
        const lp = ctx.createBiquadFilter()
        lp.type = 'lowpass'
        lp.frequency.setValueAtTime(2600, t)
        lp.frequency.exponentialRampToValueAtTime(450, t + 0.3)
        lp.connect(out)
        env.setValueAtTime(0.0001, t)
        env.linearRampToValueAtTime(0.12 * vel, t + 0.01)
        env.exponentialRampToValueAtTime(0.0001, t + 0.55)
        const a = osc('sawtooth', f, 0.5, lp)
        a.detune.value = -7
        const b = osc('sawtooth', f, 0.5, lp)
        b.detune.value = 7
        oscs = [a, b]
        end = t + 0.6
        break
      }
      case 'pluck': {
        const hp = ctx.createBiquadFilter()
        hp.type = 'highpass'
        hp.frequency.value = 220
        hp.connect(out)
        env.setValueAtTime(0.0001, t)
        env.linearRampToValueAtTime(0.16 * vel, t + 0.003)
        env.exponentialRampToValueAtTime(0.0001, t + 0.35)
        oscs = [osc('triangle', f, 1, hp), osc('sine', f * 2, 0.25, hp)]
        end = t + 0.4
        break
      }
      case 'organ': {
        const len = stepDur * 1.8
        env.setValueAtTime(0.0001, t)
        env.linearRampToValueAtTime(0.08 * vel, t + 0.02)
        env.setValueAtTime(0.08 * vel, t + len)
        env.linearRampToValueAtTime(0.0001, t + len + 0.1)
        oscs = [osc('sine', f, 1), osc('sine', f * 2, 0.5), osc('sine', f * 3, 0.25)]
        end = t + len + 0.15
        break
      }
      default: {
        // piano-ish
        const lp = ctx.createBiquadFilter()
        lp.type = 'lowpass'
        lp.frequency.value = 3200
        lp.connect(out)
        env.setValueAtTime(0.0001, t)
        env.exponentialRampToValueAtTime(0.14 * vel, t + 0.005)
        env.exponentialRampToValueAtTime(0.0001, t + 1.5)
        oscs = [osc('triangle', f, 1, lp), osc('sine', f * 2, 0.3, lp)]
        end = t + 1.6
      }
    }
    oscs.forEach((o) => {
      o.start(t)
      o.stop(end)
    })
  }

  // ---------------------------------------------------------------- drums
  private noiseHit(t: number, type: BiquadFilterType, freq: number, gain: number, decay: number) {
    const ctx = this.ctx!
    const src = ctx.createBufferSource()
    src.buffer = this.noise
    const f = ctx.createBiquadFilter()
    f.type = type
    f.frequency.value = freq
    const g = ctx.createGain()
    g.gain.setValueAtTime(gain, t)
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay)
    src.connect(f).connect(g).connect(this.drumBus!)
    src.start(t, Math.random() * 0.5)
    src.stop(t + decay + 0.02)
  }

  private kick(t: number, v: number) {
    const ctx = this.ctx!
    const o = ctx.createOscillator()
    o.frequency.setValueAtTime(150, t)
    o.frequency.exponentialRampToValueAtTime(42, t + 0.12)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(0.9 * v, t + 0.004)
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45)
    o.connect(g).connect(this.drumBus ?? this.master!)
    o.start(t)
    o.stop(t + 0.5)
  }

  private snare(t: number, v: number) {
    this.noiseHit(t, 'highpass', 1000, 0.35 * v, 0.18)
    const ctx = this.ctx!
    const o = ctx.createOscillator()
    o.type = 'triangle'
    o.frequency.value = 190
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.25 * v, t)
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.1)
    o.connect(g).connect(this.drumBus!)
    o.start(t)
    o.stop(t + 0.12)
  }

  private clap(t: number, v: number) {
    for (let k = 0; k < 3; k++) this.noiseHit(t + k * 0.011, 'bandpass', 1500, 0.3 * v, k === 2 ? 0.16 : 0.02)
  }

  private hat(t: number, v: number, open: boolean) {
    this.noiseHit(t, 'highpass', 7500, 0.13 * v, open ? 0.25 : 0.045)
  }
}

export const roomAudio = new RoomAudio()

/** Starting song for a music box: the room's genome key/mode/tempo and a gentle arpeggio. */
export function defaultSong(g: Genome): Music {
  return {
    root: (g.sound.root_midi - 48 + 12) % 12,
    mode: g.sound.mode,
    tempo: g.sound.tempo,
    instrument: 'piano',
    beat: 'none',
    swing: 0,
    drone: true,
    pattern: [1, 0, 4, 0, 16, 0, 4, 0, 2, 0, 8, 0, 32, 0, 8, 0],
  }
}

/** A melodic random walk that stays in the scale. */
export function randomPattern(): number[] {
  let r = 2
  return Array.from({ length: STEPS }, (_, i) => {
    if (i > 0 && Math.random() > 0.55) return 0
    r = Math.min(ROWS - 1, Math.max(0, r + [-2, -1, 0, 1, 2][Math.floor(Math.random() * 5)]))
    let bits = 1 << r
    if (Math.random() < 0.15 && r + 2 < ROWS) bits |= 1 << (r + 2)
    return bits
  })
}
