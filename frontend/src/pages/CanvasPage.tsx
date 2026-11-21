import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api, type BlockSummary, type Notable } from '../api'
import { useApp } from '../state'
import CanvasView from '../components/CanvasView'
import BlockPanel from '../components/BlockPanel'
import { Feed, StatsView } from '../components/Activity'

function fmtDuration(sec: number): string {
  if (sec >= 3600) return `${Math.round(sec / 3600)} h`
  if (sec >= 60) return `${Math.round(sec / 60)} min`
  return `${sec} s`
}

export default function CanvasPage() {
  const { config, me, tick, bump, sim } = useApp()
  const [summaries, setSummaries] = useState<BlockSummary[]>([])
  const [params, setParams] = useSearchParams()
  const [notableList, setNotableList] = useState<Notable[]>([])
  const [dive, setDive] = useState<{ bx: number; by: number } | null>(null)
  const nav = useNavigate()

  useEffect(() => {
    api<Notable[]>('/genome/notable').then(setNotableList).catch(() => {})
  }, [])
  const notable = useMemo(() => new Map(notableList.map((n) => [`${n.bx},${n.by}`, n])), [notableList])
  const enter = (bx: number, by: number) => setDive({ bx, by })

  const selected = useMemo(() => {
    const m = params.get('block')?.match(/^(\d+),(\d+)$/)
    return m ? { bx: Number(m[1]), by: Number(m[2]) } : null
  }, [params])

  useEffect(() => {
    api<BlockSummary[]>('/blocks').then(setSummaries).catch(() => {})
  }, [tick])

  const blocks = useMemo(() => new Map(summaries.map((b) => [`${b.bx},${b.by}`, b])), [summaries])

  if (!config) return <main className="loading">Connecting to backend…</main>

  return (
    <main className="canvas-page">
      {sim?.available && (
        <div className={`sim-banner ${sim.running ? 'running' : 'done'}`} role="status">
          <div className="sim-head">
            <span className="sim-dot" aria-hidden />
            <strong>{sim.running ? 'Simulation running' : 'Simulation finished'}</strong>
            <span className="sim-round">
              round {sim.round ?? 0} of {sim.rounds ?? '?'} · {sim.bots} bots
            </span>
          </div>
          <div className="sim-bar" aria-hidden>
            <div style={{ width: `${(100 * (sim.round ?? 0)) / (sim.rounds || 1)}%` }} />
          </div>
          <dl className="sim-stats">
            <div>
              <dt>Blocks owned</dt>
              <dd>{(sim.owned ?? 0).toLocaleString()}</dd>
            </div>
            <div>
              <dt>Trades</dt>
              <dd>{(sim.trades ?? 0).toLocaleString()}</dd>
            </div>
            <div>
              <dt>Rebuys</dt>
              <dd>{(sim.rebuys ?? 0).toLocaleString()}</dd>
            </div>
            <div>
              <dt>Platform revenue</dt>
              <dd>€{((sim.revenue ?? 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</dd>
            </div>
          </dl>
        </div>
      )}
      <CanvasView
        config={config}
        blocks={blocks}
        imageKey={tick}
        selected={selected}
        myName={me?.username ?? null}
        onSelect={(bx, by) => setParams({ block: `${bx},${by}` })}
        notable={notable}
        dive={dive}
        onEnter={enter}
        onDiveDone={() => dive && nav(`/b/${dive.bx}/${dive.by}`, { state: { dive: true } })}
      />
      <div className="side">
        {selected ? (
          <BlockPanel bx={selected.bx} by={selected.by} onClose={() => setParams({})} onChanged={bump} onEnter={() => enter(selected.bx, selected.by)} />
        ) : (
          <aside className="panel map-key">
            <h3>Map key</h3>
            <ul className="key">
              <li>
                <span className="sw sw-open" />
                <span>Open block, {config.base_price} cr</span>
              </li>
              <li>
                <span className="sw sw-built" />
                <span>Owned block, shown with its painting</span>
              </li>
              {me && (
                <li>
                  <span className="sw sw-mine" />
                  <span>Your blocks</span>
                </li>
              )}
              <li>
                <span className="sw sw-commons" />
                <span>Commons: one free block for each of the first {config.free_block_accounts} accounts</span>
              </li>
              <li>
                <span className="sw sw-rare">✦</span>
                <span>Rare room</span>
              </li>
              <li>
                <span className="sw sw-legendary">✦</span>
                <span>Legendary room ({notableList.filter((n) => n.rarity === 'legendary').length} on the map)</span>
              </li>
            </ul>
            <p className="key-rules">
              Rebuying costs 10% more than the last price. The seller gets their price back plus half the difference. After any
              purchase a block is protected for {fmtDuration(config.protection_seconds)}.
            </p>
            <p className="key-hint">Scroll to zoom, drag to pan, click to select. Double-click any block to step inside its room.</p>
          </aside>
        )}
        <section className="panel">
          <h3>Stats</h3>
          <StatsView />
        </section>
        <section className="panel">
          <h3>Recent activity</h3>
          <Feed limit={15} />
        </section>
      </div>
    </main>
  )
}
