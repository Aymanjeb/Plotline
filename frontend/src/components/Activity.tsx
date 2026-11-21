import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, credits, type FeedItem, type Stats } from '../api'
import { useApp } from '../state'

export function Feed({ limit = 50 }: { limit?: number }) {
  const { tick } = useApp()
  const [items, setItems] = useState<FeedItem[]>([])
  const nav = useNavigate()
  useEffect(() => {
    api<FeedItem[]>('/feed').then(setItems).catch(() => {})
  }, [tick])
  return (
    <ul className="feed">
      {items.length === 0 && <li className="muted">No transactions yet.</li>}
      {items.slice(0, limit).map((t) => (
        <li key={t.id}>
          <button className="link" onClick={() => nav(`/?block=${t.bx},${t.by}`)}>
            ({t.bx},{t.by})
          </button>{' '}
          <Link to={`/u/${t.buyer}`}>{t.buyer}</Link>{' '}
          {t.was_free_claim ? (
            <>claimed for free</>
          ) : t.seller ? (
            <>
              rebought from <Link to={`/u/${t.seller}`}>{t.seller}</Link> for {t.price}
              <span className="muted"> (seller +{t.seller_payout}, platform +{t.platform_fee})</span>
            </>
          ) : (
            <>bought for {t.price}</>
          )}
          <div className="muted small">{new Date(t.created_at).toLocaleTimeString()}</div>
        </li>
      ))}
    </ul>
  )
}

export function StatsView() {
  const { tick } = useApp()
  const [s, setS] = useState<Stats | null>(null)
  useEffect(() => {
    api<Stats>('/stats').then(setS).catch(() => {})
  }, [tick])
  if (!s) return <div>Loading…</div>
  const blk = (b: Stats['most_expensive_block']) =>
    b ? (
      <Link to={`/?block=${b.bx},${b.by}`}>
        ({b.bx},{b.by}) {b.owner ? `— ${b.owner}` : ''} @ {b.price} cr
      </Link>
    ) : (
      '—'
    )
  return (
    <dl className="kv stats">
      <dt>Users</dt>
      <dd>{s.users}</dd>
      <dt>Blocks owned</dt>
      <dd>
        {s.blocks_owned.toLocaleString()} / {s.blocks_total.toLocaleString()} (
        {((100 * s.blocks_owned) / s.blocks_total).toFixed(1)}%)
      </dd>
      <dt>Transactions</dt>
      <dd>
        {s.transactions} ({s.rebuys} rebuys, {s.free_claims} free claims)
      </dd>
      <dt>Total volume</dt>
      <dd>{credits(s.total_volume)}</dd>
      <dt>Platform revenue</dt>
      <dd>
        <strong>{credits(s.platform_revenue)}</strong>
      </dd>
      <dt>Paid to sellers</dt>
      <dd>{credits(s.seller_payouts)}</dd>
      <dt>Most expensive</dt>
      <dd>{blk(s.most_expensive_block)}</dd>
      <dt>Most rebought</dt>
      <dd>
        {s.most_rebought_block ? (
          <>
            {blk(s.most_rebought_block)} × {s.most_rebought_block.rebuys}
          </>
        ) : (
          '—'
        )}
      </dd>
    </dl>
  )
}
