import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, type GuestbookMsg, type PageData } from '../api'
import { useApp } from '../state'
import { COUNTRIES, countryName, flag } from '../countries'

export default function UserPage() {
  const { username = '' } = useParams()
  const { me, config, tick, bump } = useApp()
  const [page, setPage] = useState<PageData | null>(null)
  const [guestbook, setGuestbook] = useState<GuestbookMsg[]>([])
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState({ title: '', bio: '', links: '' })
  const [msg, setMsg] = useState('')
  const [inlineErr, setInlineErr] = useState<string | null>(null)

  useEffect(() => {
    setError(null)
    api<PageData>(`/pages/${username}`).then(setPage).catch((e) => setError(e.message))
    api<GuestbookMsg[]>(`/pages/${username}/guestbook`).then(setGuestbook).catch(() => {})
  }, [username, tick])

  if (error) return <main className="page">{error}</main>
  if (!page) return <main className="page">Loading…</main>

  const isMine = me?.id === page.user_id

  const startEdit = () => {
    setDraft({
      title: page.title,
      bio: page.bio,
      links: page.links.map((l) => `${l.label} | ${l.url}`).join('\n'),
    })
    setEditing(true)
  }

  const save = async () => {
    const links = draft.links
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [a, b] = l.includes('|') ? l.split('|').map((s) => s.trim()) : ['', l]
        return { label: a, url: b }
      })
    try {
      setPage(await api<PageData>(`/pages/${username}`, { method: 'PUT', body: { ...draft, links } }))
      setEditing(false)
      setInlineErr(null)
    } catch (e) {
      setInlineErr((e as Error).message)
    }
  }

  const post = async () => {
    try {
      await api(`/pages/${username}/guestbook`, { method: 'POST', body: { text: msg } })
      setMsg('')
      setInlineErr(null)
      bump()
    } catch (e) {
      setInlineErr((e as Error).message)
    }
  }

  return (
    <main className="page two-col">
      <section className="panel">
        {editing ? (
          <div className="form">
            <label>
              Title
              <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            </label>
            <label>
              Bio
              <textarea rows={5} value={draft.bio} onChange={(e) => setDraft({ ...draft, bio: e.target.value })} />
            </label>
            <label>
              Links (one per line: <code>label | https://url</code>)
              <textarea rows={4} value={draft.links} onChange={(e) => setDraft({ ...draft, links: e.target.value })} />
            </label>
            <div className="actions">
              <button className="primary" onClick={save}>
                Save
              </button>
              <button onClick={() => setEditing(false)}>Cancel</button>
            </div>
          </div>
        ) : (
          <>
            <h2>{page.title || page.username}</h2>
            <div className="muted">
              @{page.username}
              {page.country && (
                <span className="country-tag" title={countryName(page.country)}>
                  {' '}
                  {flag(page.country)} {countryName(page.country)}
                </span>
              )}
            </div>
            {isMine && (
              <label className="country-pick">
                <span>Your country (shown as a flag next to your name and on your blocks)</span>
                <select
                  value={page.country ?? ''}
                  onChange={async (e) => {
                    try {
                      await api(`/users/${page.user_id}/country`, { method: 'PUT', body: { country: e.target.value || null } })
                      setPage({ ...page, country: e.target.value || null })
                      setInlineErr(null)
                      bump()
                    } catch (x) {
                      setInlineErr((x as Error).message)
                    }
                  }}
                >
                  <option value="">Prefer not to say</option>
                  {COUNTRIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {flag(c.code)} {c.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <p className="bio">{page.bio || <em className="muted">No bio yet.</em>}</p>
            {page.links.length > 0 && (
              <ul>
                {page.links.map((l, i) => (
                  <li key={i}>
                    <a href={l.url} target="_blank" rel="noreferrer noopener">
                      {l.label}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            {isMine && <button onClick={startEdit}>Edit page</button>}
          </>
        )}
        {inlineErr && <div className="flash err">{inlineErr}</div>}
        <h3>Blocks ({page.blocks.length})</h3>
        <div className="block-list">
          {page.blocks.map((b) => (
            <Link key={`${b.bx},${b.by}`} to={`/?block=${b.bx},${b.by}`}>
              ({b.bx},{b.by}) {b.price}cr
            </Link>
          ))}
          {page.blocks.length === 0 && <span className="muted">None yet.</span>}
        </div>
      </section>
      <section className="panel">
        <h3>Guestbook</h3>
        {me ? (
          <div className="form">
            <textarea rows={3} placeholder={`Write as ${me.username}…`} value={msg} onChange={(e) => setMsg(e.target.value)} />
            <button className="primary" disabled={!msg.trim()} onClick={post}>
              Sign guestbook
            </button>
          </div>
        ) : (
          <p className="muted">{config?.public ? 'Log in or sign up' : 'Pick a user'} to sign the guestbook.</p>
        )}
        <ul className="feed">
          {guestbook.map((m) => (
            <li key={m.id}>
              <Link to={`/u/${m.author}`}>{m.author}</Link>: {m.text}
              <div className="muted small">{new Date(m.created_at).toLocaleString()}</div>
            </li>
          ))}
          {guestbook.length === 0 && <li className="muted">No messages yet.</li>}
        </ul>
      </section>
    </main>
  )
}
