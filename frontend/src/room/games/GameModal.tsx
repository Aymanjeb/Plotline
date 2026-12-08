import { useEffect, useState } from 'react'
import { api, type GameResult, type GameView } from '../../api'
import { useApp, useSignInHint } from '../../state'
import { GuessPlayer, MazePlayer } from './players'
import { ChessPlayer } from './chess'
import { RpsPlayer, TttPlayer } from './rps'
import { TypingPlayer } from './typing'
import PixelArt from '../PixelArt'
import { countryName, flag } from '../../countries'

export const TEMPLATE_INFO: Record<string, { name: string; icon: string; pitch: string }> = {
  maze: { name: 'Maze', icon: '🧭', pitch: 'Draw a maze. Visitors race to the exit.' },
  guess: { name: 'Guess my drawing', icon: '🖼', pitch: 'Paint a picture. Visitors uncover tiles and guess what it is.' },
  rps: { name: 'Rock, paper, scissors', icon: '✊', pitch: 'Visitors play a random bot. The longest winning streak tops the board.' },
  typing: { name: 'Speed typing', icon: '⌨', pitch: 'Visitors type a fresh random paragraph. Fastest characters per second wins.' },
  ttt: { name: 'Tic-tac-toe', icon: '⭕', pitch: 'Pick how smart the bot is. Visitors play until it beats them.' },
  chess: { name: 'Chess vs bot', icon: '♟', pitch: 'Name your bot and pick its strength or a puzzle position. Visitors try to beat it.' },
}

export function Leaderboard({ game }: { game: GameView }) {
  if (game.leaderboard.length === 0) return <p className="muted">No scores yet. The first finisher holds the record.</p>
  return (
    <ol className="leaderboard">
      {game.leaderboard.map((r, i) => (
        <li key={r.user} className={i === 0 ? 'top' : ''}>
          <span className="lb-user">
            {r.country && <span title={countryName(r.country)}>{flag(r.country)} </span>}
            {r.user}
          </span>
          <span className="lb-score">{r.display}</span>
        </li>
      ))}
    </ol>
  )
}

type Props = { bx: number; by: number; gameId: string; onClose: () => void; onChanged: () => void }

export default function GameModal({ bx, by, gameId, onClose, onChanged }: Props) {
  const { me } = useApp()
  const signInHint = useSignInHint()
  const [game, setGame] = useState<GameView | null>(null)
  const [session, setSession] = useState<string | null>(null)
  const [result, setResult] = useState<GameResult | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const load = () => api<GameView>(`/blocks/${bx}/${by}/games/${gameId}`).then(setGame).catch((e) => setErr(e.message))
  useEffect(() => {
    load()
  }, [bx, by, gameId, me?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const start = async () => {
    setErr(null)
    setResult(null)
    try {
      const r = await api<{ session: string }>(`/blocks/${bx}/${by}/games/${gameId}/start`, { method: 'POST' })
      setSession(r.session)
    } catch (e) {
      setErr((e as Error).message)
    }
  }

  // a run the server refused (e.g. impossibly fast): back to the lobby with the reason
  const abort = (message: string) => {
    setSession(null)
    setResult(null)
    setErr(`That run didn't count: ${message}.`)
  }

  const finish = (r: GameResult) => {
    setSession(null)
    setResult(r)
    load()
    onChanged()
  }

  const info = game ? TEMPLATE_INFO[game.template] : null
  const Player = { maze: MazePlayer, guess: GuessPlayer, chess: ChessPlayer, rps: RpsPlayer, ttt: TttPlayer, typing: TypingPlayer }[game?.template ?? 'maze']

  return (
    <div className="game-backdrop" onClick={onClose}>
      <div className="game-modal" role="dialog" aria-modal="true" aria-label={game?.title ?? 'Room game'} onClick={(e) => e.stopPropagation()}>
        <div className="gm-head">
          <div>
            <div className="gm-kind">
              {info?.icon} {info?.name}
            </div>
            <h2>{game?.title ?? 'Loading…'}</h2>
          </div>
          <button className="link gm-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        {err && <div className="flash err">{err}</div>}

        {game && session && <Player game={game} session={session} onDone={finish} onAbort={abort} />}

        {game && !session && (
          <div className="gm-lobby">
            {result && (
              <div className={`gm-result ${result.record ? 'record' : ''}`}>
                {result.pixels && <PixelArt colors={result.pixels} size={16} className="gm-picture" />}
                <div>
                  {result.answer && (
                    <div>
                      It was <strong>{result.answer}</strong>.
                    </div>
                  )}
                  <div className="gm-score">{result.display}</div>
                  {result.practice && <div className="muted">Practice run: owners don't appear on their own leaderboard.</div>}
                  {result.record && <div className="gm-record">New record for this room</div>}
                </div>
              </div>
            )}
            <div className="gm-stats">
              {game.plays} {game.plays === 1 ? 'play' : 'plays'} by {game.players} {game.players === 1 ? 'visitor' : 'visitors'}
              {game.my_best && <> · your best: {game.my_best.display}</>}
            </div>
            <h3>Leaderboard</h3>
            <Leaderboard game={game} />
            <div className="actions">
              {me ? (
                <button className="primary" onClick={start}>
                  {result ? 'Play again' : game.is_owner ? 'Test your game' : 'Start'}
                </button>
              ) : (
                <span className="muted">{signInHint} to play.</span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
