import { useRef, useState } from 'react'
import type { GameView, RoomView } from '../../api'
import PixelEditor from '../../components/PixelEditor'
import { resample } from '../PixelArt'
import { TEMPLATE_INFO } from '../games/GameModal'
import { ChessBoard, LEVEL_NAMES, parseFen, PRESETS } from '../games/chess'

const N = 15
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'

export type GameDraft = {
  template: string
  title: string
  cells: string
  pixels: string[]
  answer: string
  hint: string
  botName: string
  level: number
  preset: string
  fen: string
  moves: { name: string; icon: string }[]
  taunt: string
  difficulty: string
  starts: string
  marks: { visitor: string; bot: string }
  length: string
}

const RPS_THEMES: { name: string; moves: { name: string; icon: string }[] }[] = [
  { name: 'Classic', moves: [{ name: 'Rock', icon: '🪨' }, { name: 'Paper', icon: '📄' }, { name: 'Scissors', icon: '✂️' }] },
  { name: 'Elements', moves: [{ name: 'Fire', icon: '🔥' }, { name: 'Water', icon: '💧' }, { name: 'Grass', icon: '🌿' }] },
  { name: 'Animals', moves: [{ name: 'Mouse', icon: '🐭' }, { name: 'Elephant', icon: '🐘' }, { name: 'Cat', icon: '🐱' }] },
]
const TTT_MARKS = [
  { visitor: '❌', bot: '⭕' },
  { visitor: '🐱', bot: '🐶' },
  { visitor: '☀️', bot: '🌙' },
]

/** Random perfect maze (depth-first carving) on the 15×15 grid. */
export function generateMaze(): string {
  const g = Array(N * N).fill('#')
  const stack: [number, number][] = [[1, 1]]
  g[N + 1] = '.'
  while (stack.length) {
    const [x, y] = stack[stack.length - 1]
    const dirs = [[2, 0], [-2, 0], [0, 2], [0, -2]]
      .map(([dx, dy]) => [x + dx, y + dy, dx, dy])
      .filter(([nx, ny]) => nx > 0 && ny > 0 && nx < N - 1 && ny < N - 1 && g[ny * N + nx] === '#')
    if (!dirs.length) {
      stack.pop()
      continue
    }
    const [nx, ny, dx, dy] = dirs[Math.floor(Math.random() * dirs.length)]
    g[(y + dy / 2) * N + x + dx / 2] = '.'
    g[ny * N + nx] = '.'
    stack.push([nx, ny])
  }
  g[N + 1] = 'S'
  g[(N - 2) * N + N - 2] = 'E'
  return g.join('')
}

export function newGameDraft(template: string, room: RoomView, keepTitle = ''): GameDraft {
  return {
    template,
    title: keepTitle,
    cells: generateMaze(),
    pixels: resample(room.door, 10, 16),
    answer: '',
    hint: '',
    botName: `${room.owner ?? 'My'}'s Bot`.slice(0, 24),
    level: 3,
    preset: 'standard',
    fen: '',
    moves: RPS_THEMES[0].moves,
    taunt: '',
    difficulty: 'medium',
    starts: 'alternate',
    marks: TTT_MARKS[0],
    length: 'medium',
  }
}

export function draftFromView(v: GameView, room: RoomView): GameDraft {
  const d = newGameDraft(v.template, room, v.title)
  const c = v.config ?? {}
  if (v.template === 'maze') d.cells = c.cells
  if (v.template === 'guess') Object.assign(d, { pixels: c.pixels, answer: c.answer, hint: c.hint })
  if (v.template === 'rps') Object.assign(d, { moves: c.moves, taunt: c.taunt })
  if (v.template === 'ttt') Object.assign(d, { difficulty: c.difficulty, starts: c.starts, marks: c.marks })
  if (v.template === 'typing') d.length = c.length
  if (v.template === 'chess') {
    const preset = c.fen === START_FEN ? 'standard' : (PRESETS.find((p) => p.fen === c.fen)?.id ?? 'custom')
    Object.assign(d, { botName: c.bot_name, level: c.level, preset, fen: preset === 'custom' ? c.fen : '' })
  }
  return d
}

export function draftToBody(d: GameDraft) {
  const config =
    d.template === 'maze'
      ? { cells: d.cells }
      : d.template === 'guess'
        ? { pixels: d.pixels, answer: d.answer, hint: d.hint }
        : d.template === 'rps'
            ? { moves: d.moves, taunt: d.taunt }
            : d.template === 'ttt'
              ? { difficulty: d.difficulty, starts: d.starts, marks: d.marks }
              : d.template === 'typing'
                ? { length: d.length }
              : {
              bot_name: d.botName,
              level: d.level,
              fen: d.preset === 'custom' ? d.fen : (PRESETS.find((p) => p.id === d.preset)?.fen ?? null),
            }
  return { template: d.template, title: d.title, config }
}

type Props = {
  room: RoomView
  draft: GameDraft | null
  onDraft: (update: (d: GameDraft | null) => GameDraft | null) => void
}

export default function GameTab({ room, draft, onDraft }: Props) {
  const [tool, setTool] = useState<'#' | '.' | 'S' | 'E'>('#')
  const [picking, setPicking] = useState(false)
  const painting = useRef(false)
  const set = (patch: Partial<GameDraft>) => onDraft((d) => (d ? { ...d, ...patch } : d))

  if (!draft || picking) {
    return (
      <div className="tab-body">
        <p className="tab-intro">Give visitors something to play. Every room keeps its own leaderboard, and whoever loses the top spot gets a nudge to win it back.</p>
        <div className="choice-cards">
          {Object.entries(TEMPLATE_INFO).map(([k, t]) => (
            <button
              key={k}
              className={draft?.template === k ? 'choice active' : 'choice'}
              onClick={() => {
                setPicking(false)
                onDraft((d) => (d?.template === k ? d : newGameDraft(k, room)))
              }}
            >
              <span className="choice-icon">{t.icon}</span>
              <span className="choice-name">{t.name}</span>
              <span className="choice-about">{t.pitch}</span>
            </button>
          ))}
        </div>
        {picking && (
          <button className="link" onClick={() => setPicking(false)}>
            Keep the current game
          </button>
        )}
      </div>
    )
  }

  const info = TEMPLATE_INFO[draft.template]
  const paintCell = (i: number) =>
    set({
      cells: ((c) => {
        const base = tool === 'S' || tool === 'E' ? c.replace(tool, '.') : c
        return base.slice(0, i) + tool + base.slice(i + 1)
      })(draft.cells),
    })

  const chessFen = draft.preset === 'custom' ? draft.fen : (PRESETS.find((p) => p.id === draft.preset)?.fen ?? START_FEN)
  const previewFen = chessFen && parseFen(chessFen).length === 64 ? chessFen : null

  return (
    <div className="tab-body">
      <div className="current-choice">
        <span className="choice-icon">{info.icon}</span>
        <span className="choice-name">{info.name}</span>
        <button className="link" onClick={() => setPicking(true)}>
          Change game
        </button>
      </div>

      <label className="field">
        <span>Title on the sign</span>
        <input maxLength={60} value={draft.title} onChange={(e) => set({ title: e.target.value })} placeholder={draft.template === 'chess' ? `Beat ${draft.botName}` : info.name} />
      </label>

      {draft.template === 'maze' && (
        <>
          <div className="field">
            <span>Draw your maze</span>
            <div className="seg">
              {(
                [
                  ['#', 'Wall'],
                  ['.', 'Path'],
                  ['S', 'Start'],
                  ['E', 'Exit'],
                ] as const
              ).map(([t, l]) => (
                <button key={t} className={tool === t ? 'on' : ''} onClick={() => setTool(t)}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <div
            className="maze-grid editing"
            style={{ gridTemplateColumns: `repeat(${N}, 1fr)` }}
            onMouseUp={() => (painting.current = false)}
            onMouseLeave={() => (painting.current = false)}
          >
            {Array.from(draft.cells).map((c, i) => (
              <div
                key={i}
                className={`mz ${c === '#' ? 'wall' : ''} ${c === 'E' ? 'exit' : ''} ${c === 'S' ? 'start' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault()
                  painting.current = true
                  paintCell(i)
                }}
                onMouseEnter={() => painting.current && (tool === '#' || tool === '.') && paintCell(i)}
              />
            ))}
          </div>
          <button onClick={() => set({ cells: generateMaze() })}>Generate a new maze</button>
        </>
      )}

      {draft.template === 'guess' && (
        <>
          <div className="field">
            <span>Paint the picture visitors will uncover</span>
            <PixelEditor size={16} initial={draft.pixels} neutral="#ffffff" onChange={(px) => set({ pixels: px })} />
          </div>
          <label className="field">
            <span>Answer</span>
            <input maxLength={40} value={draft.answer} onChange={(e) => set({ answer: e.target.value })} placeholder="lighthouse" />
            <small>Visitors only see the number of letters until they guess it.</small>
          </label>
          <label className="field">
            <span>Hint (optional)</span>
            <input maxLength={80} value={draft.hint} onChange={(e) => set({ hint: e.target.value })} />
          </label>
        </>
      )}

      {draft.template === 'rps' && (
        <>
          <div className="field">
            <span>The three moves</span>
            <div className="seg">
              {RPS_THEMES.map((t) => (
                <button key={t.name} className={JSON.stringify(t.moves) === JSON.stringify(draft.moves) ? 'on' : ''} onClick={() => set({ moves: t.moves })}>
                  {t.moves.map((m) => m.icon).join(' ')} {t.name}
                </button>
              ))}
            </div>
            {draft.moves.map((m, i) => (
              <div key={i} className="move-row">
                <input value={m.icon} maxLength={8} aria-label={`Move ${i + 1} icon`} onChange={(e) => set({ moves: draft.moves.map((x, j) => (j === i ? { ...x, icon: e.target.value } : x)) })} />
                <input value={m.name} maxLength={16} aria-label={`Move ${i + 1} name`} onChange={(e) => set({ moves: draft.moves.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                <small>beats {draft.moves[(i + 2) % 3].name || '…'}</small>
              </div>
            ))}
          </div>
          <label className="field">
            <span>Taunt (optional)</span>
            <input maxLength={120} value={draft.taunt} onChange={(e) => set({ taunt: e.target.value })} placeholder="Nobody has beaten me five times in a row." />
          </label>
          <small>The bot throws at random. The leaderboard ranks the longest winning streak.</small>
        </>
      )}

      {draft.template === 'ttt' && (
        <>
          <div className="field">
            <span>Bot difficulty</span>
            <div className="seg">
              {[
                ['easy', 'Easy'],
                ['medium', 'Medium'],
                ['hard', 'Unbeatable'],
              ].map(([k, l]) => (
                <button key={k} className={draft.difficulty === k ? 'on' : ''} onClick={() => set({ difficulty: k })}>
                  {l}
                </button>
              ))}
            </div>
            <small>
              {draft.difficulty === 'easy'
                ? 'Plays anywhere at random.'
                : draft.difficulty === 'medium'
                  ? 'Takes a win or blocks yours when it can, otherwise random.'
                  : 'Perfect play: visitors can only draw, so the board ranks the longest unbeaten run.'}
            </small>
          </div>
          <div className="field">
            <span>Who starts</span>
            <div className="seg">
              {[
                ['visitor', 'Visitor'],
                ['bot', 'Bot'],
                ['alternate', 'Take turns'],
              ].map(([k, l]) => (
                <button key={k} className={draft.starts === k ? 'on' : ''} onClick={() => set({ starts: k })}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <span>Marks</span>
            <div className="seg">
              {TTT_MARKS.map((m) => (
                <button key={m.visitor} className={draft.marks.visitor === m.visitor && draft.marks.bot === m.bot ? 'on' : ''} onClick={() => set({ marks: m })}>
                  {m.visitor} vs {m.bot}
                </button>
              ))}
            </div>
            <div className="move-row">
              <input value={draft.marks.visitor} maxLength={8} aria-label="Visitor's mark" onChange={(e) => set({ marks: { ...draft.marks, visitor: e.target.value } })} />
              <input value={draft.marks.bot} maxLength={8} aria-label="Bot's mark" onChange={(e) => set({ marks: { ...draft.marks, bot: e.target.value } })} />
              <small>visitor / bot</small>
            </div>
          </div>
        </>
      )}

      {draft.template === 'typing' && (
        <div className="field">
          <span>Paragraph length</span>
          <div className="seg">
            {[
              ['short', 'Short (~160)'],
              ['medium', 'Medium (~320)'],
              ['long', 'Long (~520)'],
            ].map(([k, l]) => (
              <button key={k} className={draft.length === k ? 'on' : ''} onClick={() => set({ length: k })}>
                {l}
              </button>
            ))}
          </div>
          <small>Every run gets a fresh paragraph shuffled from dozens of sentences, so nobody can memorise it.</small>
        </div>
      )}

      {draft.template === 'chess' && (
        <>
          <label className="field">
            <span>Bot name</span>
            <input maxLength={24} value={draft.botName} onChange={(e) => set({ botName: e.target.value })} />
          </label>
          <label className="field">
            <span>
              Strength: <strong>{LEVEL_NAMES[draft.level]}</strong> ({draft.level}/10)
            </span>
            <input type="range" min={1} max={10} value={draft.level} onChange={(e) => set({ level: Number(e.target.value) })} />
            <small>Levels 1–5 sometimes blunder on purpose, so beginners can win. Level 10 is full Stockfish.</small>
          </label>
          <div className="field">
            <span>Starting position</span>
            <div className="preset-list">
              {PRESETS.map((p) => (
                <label key={p.id} className={draft.preset === p.id ? 'preset on' : 'preset'}>
                  <input type="radio" checked={draft.preset === p.id} onChange={() => set({ preset: p.id })} />
                  <span>
                    <strong>{p.name}</strong>
                    <small>{p.about}</small>
                  </span>
                </label>
              ))}
            </div>
          </div>
          {draft.preset === 'custom' && (
            <label className="field">
              <span>Position (FEN)</span>
              <textarea rows={2} value={draft.fen} onChange={(e) => set({ fen: e.target.value })} placeholder="6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1" />
              <small>The side to move is the side visitors play.</small>
            </label>
          )}
          <div className="field">
            <span>Preview</span>
            {previewFen ? <ChessBoard fen={previewFen} orientation={previewFen.split(' ')[1] === 'b' ? 'black' : 'white'} small /> : <small>Paste a position to preview it.</small>}
          </div>
        </>
      )}

      <button className="danger-link" onClick={() => onDraft(() => null)}>
        Remove this game
      </button>
    </div>
  )
}
