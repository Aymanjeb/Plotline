import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, fmtCountdown, type BlockDetail } from '../api'
import { useApp, useNow } from '../state'
import { countryName, flag } from '../countries'
import PixelEditor from './PixelEditor'

type Props = { bx: number; by: number; onClose: () => void; onChanged: () => void; onEnter: () => void }

export default function BlockPanel({ bx, by, onClose, onChanged, onEnter }: Props) {
  const { me, config, tick } = useApp()
  const [block, setBlock] = useState<BlockDetail | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const now = useNow()

  useEffect(() => {
    setMsg(null)
  }, [bx, by])

  useEffect(() => {
    api<BlockDetail>(`/blocks/${bx}/${by}`).then(setBlock).catch((e) => setMsg({ ok: false, text: e.message }))
  }, [bx, by, tick])

  if (!block || !config) return <aside className="panel">Loading…</aside>

  const mine = me != null && block.owner_id === me.id
  const prot = fmtCountdown(block.protected_until, now)
  const deadline = fmtCountdown(block.paint_deadline, now)
  const canAfford = me != null && me.credits >= block.price_to_buy
  const canFree = me != null && block.free_claimable && me.free_claim_eligible

  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true)
    setMsg(null)
    try {
      await fn()
      setMsg({ ok: true, text: label })
      onChanged()
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
      onChanged()
    } finally {
      setBusy(false)
    }
  }

  const buy = () =>
    act(block.owner ? `Rebought for ${block.price_to_buy} credits` : `Bought for ${block.price_to_buy} credits`, () =>
      api(`/blocks/${bx}/${by}/buy`, { method: 'POST', body: { expected_version: block.version } }),
    )
  const claim = () => act('Free block claimed — paint it before the deadline!', () => api(`/blocks/${bx}/${by}/claim-free`, { method: 'POST' }))
  const save = (pixels: string[]) =>
    act('Saved', async () => setBlock(await api<BlockDetail>(`/blocks/${bx}/${by}/pixels`, { method: 'PUT', body: { pixels } })))

  return (
    <aside className="panel">
      <div className="panel-head">
        <h3>
          Block ({bx}, {by})
        </h3>
        <button className="link" onClick={onClose}>
          ✕
        </button>
      </div>

      <div className="genome-line">
        <span className={`rarity-badge ${block.genome.rarity}`}>{block.genome.rarity}</span> <strong>{block.genome.name}</strong>
        {block.genome.trait && <div className="muted small">✦ {block.genome.trait_description}</div>}
      </div>
      <button className="enter-btn" onClick={onEnter}>
        Enter the room
      </button>

      <dl className="kv">
        <dt>Owner</dt>
        <dd>
          {block.owner ? (
            <>
              {block.owner_country && <span title={countryName(block.owner_country)}>{flag(block.owner_country)} </span>}
              <Link to={`/u/${block.owner}`}>{block.owner}</Link>
            </>
          ) : (
            <em>unowned</em>
          )}
        </dd>
        {block.owner && (
          <>
            <dt>Current price</dt>
            <dd>{block.current_price} cr</dd>
          </>
        )}
        <dt>{block.owner ? 'Rebuy price' : 'Price'}</dt>
        <dd>{block.price_to_buy} cr</dd>
        {block.owner && (
          <>
            <dt>Seller would get</dt>
            <dd>
              {block.seller_payout} cr {block.acquired_free && <span className="muted">(free block: half the premium only)</span>}
            </dd>
            <dt>Protection</dt>
            <dd>{prot ? `🛡 ${prot} left` : 'none — can be rebought'}</dd>
          </>
        )}
        {block.acquired_free && deadline && (
          <>
            <dt>Paint deadline</dt>
            <dd className="warn">{deadline} left (reverts if unpainted)</dd>
          </>
        )}
        {block.in_free_zone && (
          <>
            <dt>Free zone</dt>
            <dd>{block.was_ever_free_claimed ? 'already claimed once — paid only' : 'yes'}</dd>
          </>
        )}
      </dl>

      {!me && <p className="muted">{config.public ? 'Log in or sign up' : 'Pick or create a user in the header'} to act.</p>}

      {me && !mine && (
        <div className="actions">
          {!block.owner && (
            <button className="primary" disabled={busy || !canAfford} onClick={buy}>
              Buy for {block.price_to_buy} cr
            </button>
          )}
          {block.owner && (
            <button className="primary" disabled={busy || !canAfford || !!prot} onClick={buy}>
              Rebuy for {block.price_to_buy} cr
            </button>
          )}
          {block.free_claimable && (
            <button disabled={busy || !canFree} onClick={claim} title={me.free_claim_eligible ? '' : 'Not eligible'}>
              Claim free (0 cr)
            </button>
          )}
          {!canAfford && <div className="muted">You have {me.credits} cr{config.public ? '.' : ' — use the dev top-up.'}</div>}
          {block.free_claimable && !me.free_claim_eligible && (
            <div className="muted">
              {me.claimed_free_block
                ? 'You already used your free block.'
                : `Free blocks are for the first ${config.free_block_accounts} accounts.`}
            </div>
          )}
        </div>
      )}

      {msg && <div className={msg.ok ? 'flash ok' : 'flash err'}>{msg.text}</div>}

      {mine && (
        <>
          <h4>Paint your block</h4>
          <PixelEditor size={config.block_size} initial={block.pixels} neutral={config.neutral_color} saving={busy} onSave={save} />
        </>
      )}
      {!mine && block.owner && (
        <div className="preview">
          <div className="pe-grid small" style={{ gridTemplateColumns: `repeat(${config.block_size}, 1fr)` }}>
            {block.pixels.map((c, i) => (
              <div key={i} className="pe-cell" style={{ background: c }} />
            ))}
          </div>
        </div>
      )}
    </aside>
  )
}
