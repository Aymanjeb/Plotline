import { useEffect, useState } from 'react'
import { Link, NavLink, useNavigate } from 'react-router-dom'
import { api, credits, type Notification, type User } from '../api'
import { useApp } from '../state'
import { flag } from '../countries'

export default function Header() {
  const { users, me, setMeId, refreshUsers, tick, bump, config } = useApp()
  const [newName, setNewName] = useState('')
  const [password, setPassword] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [notes, setNotes] = useState<Notification[]>([])
  const [open, setOpen] = useState(false)
  const nav = useNavigate()

  useEffect(() => {
    if (!me) return setNotes([])
    api<Notification[]>(`/users/${me.id}/notifications`).then(setNotes).catch(() => {})
  }, [me?.id, tick]) // eslint-disable-line react-hooks/exhaustive-deps

  const unread = notes.filter((n) => !n.read).length

  const create = async () => {
    setErr(null)
    try {
      const u = await api<User>('/users', { method: 'POST', body: { username: newName } })
      await refreshUsers()
      setMeId(u.id)
      setNewName('')
    } catch (e) {
      setErr((e as Error).message)
    }
  }

  const authenticate = async (action: 'login' | 'signup') => {
    setErr(null)
    try {
      await api<User>(`/auth/${action}`, { method: 'POST', body: { username: newName, password } })
      setNewName('')
      setPassword('')
      await refreshUsers()
    } catch (e) {
      setErr((e as Error).message)
    }
  }

  const logout = async () => {
    setErr(null)
    try {
      await api('/auth/logout', { method: 'POST' })
      setOpen(false)
      await refreshUsers()
    } catch (e) {
      setErr((e as Error).message)
    }
  }

  const topup = async () => {
    if (!me) return
    await api(`/users/${me.id}/topup`, { method: 'POST', body: {} })
    bump()
  }

  const toggleBell = async () => {
    setOpen(!open)
    if (!open && me && unread) {
      await api(`/users/${me.id}/notifications/read`, { method: 'POST' })
      bump()
    }
  }

  return (
    <header className="header">
      <Link to="/" className="brand">
        <span className="brand-mark" aria-hidden />
        Plotline
      </Link>
      <nav>
        <NavLink to="/" end>
          Canvas
        </NavLink>
        <NavLink to="/activity">Activity & stats</NavLink>
        {me && <NavLink to={`/u/${me.username}`}>My page</NavLink>}
      </nav>
      <div className="spacer" />
      {config && !config.public && (
        <div className="dev-switcher" title="Dev-only user switcher (no real auth)">
          <span className="tag">Dev</span>
          <select value={me?.id ?? ''} onChange={(e) => setMeId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">— pick user —</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                #{u.signup_rank} {u.username} {flag(u.country)}
              </option>
            ))}
          </select>
          <input
            placeholder="new username"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && newName && create()}
          />
          <button onClick={create} disabled={!newName}>
            Create
          </button>
          {err && <span className="error">{err}</span>}
        </div>
      )}
      {config?.public && !me && (
        <form
          className="auth-form"
          onSubmit={(e) => {
            e.preventDefault()
            authenticate('login')
          }}
        >
          <input
            placeholder="username"
            aria-label="Username"
            autoComplete="username"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <input
            type="password"
            placeholder="password"
            aria-label="Password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button disabled={!newName || !password}>Log in</button>
          <button type="button" onClick={() => authenticate('signup')} disabled={!newName || !password}>
            Sign up
          </button>
          {err && <span className="error">{err}</span>}
        </form>
      )}
      {config?.public && me && (
        <div className="auth-form">
          <span>{me.username}</span>
          <button onClick={logout}>Log out</button>
          {err && <span className="error">{err}</span>}
        </div>
      )}
      {me && (
        <>
          <div className="balance">
            {credits(me.credits)}
            {!config?.public && (
              <button onClick={topup} title="Dev top-up">
                +{config?.dev_topup_amount ?? ''}
              </button>
            )}
          </div>
          <div className="bell">
            <button onClick={toggleBell}>🔔{unread > 0 && <span className="badge">{unread}</span>}</button>
            {open && (
              <div className="dropdown">
                {notes.length === 0 && <div className="muted">No notifications</div>}
                {notes.map((n) => (
                  <div key={n.id} className={n.read ? 'note' : 'note unread'}>
                    <div>{n.text}</div>
                    <div className="note-meta">
                      {new Date(n.created_at).toLocaleString()}
                      {n.block && (
                        <button
                          className="link"
                          onClick={() => {
                            setOpen(false)
                            const inRoom = /record|riddle/.test(n.text)
                            nav(inRoom ? `/b/${n.block!.bx}/${n.block!.by}` : `/?block=${n.block!.bx},${n.block!.by}`)
                          }}
                        >
                          {/beat your record/.test(n.text) ? 'Win it back' : /record|riddle/.test(n.text) ? 'Open room' : /was bought/.test(n.text) ? 'Buy it back' : 'Show on map'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </header>
  )
}
