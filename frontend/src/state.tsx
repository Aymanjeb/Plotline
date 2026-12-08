import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, ApiError, setApiUser, type Config, type User } from './api'

export type SimStatus = {
  available: boolean
  running: boolean
  round?: number
  rounds?: number
  owned?: number
  trades?: number
  rebuys?: number
  revenue?: number
  bots?: number
}

type AppState = {
  sim: SimStatus | null
  config: Config | null
  users: User[] // public mode: only the logged-in user, if any
  me:User | null
  setMeId: (id: number | null) => void
  refreshUsers: () => Promise<void>
  tick: number // bumps after any mutation so views refetch
  bump: () => void
}

const Ctx = createContext<AppState | null>(null)

const readStoredId = (): number | null => {
  try {
    const v = localStorage.getItem('pc.userId')
    return v ? Number(v) : null
  } catch {
    return null
  }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<Config | null>(null)
  const [users, setUsers] = useState<User[]>([])
  const [meId, setMeIdState] = useState<number | null>(readStoredId)
  const [tick, setTick] = useState(0)
  const [sim, setSim] = useState<SimStatus | null>(null)

  const isPublic = config?.public // undefined until the config has loaded
  setApiUser(isPublic ? null : meId)

  const setMeId = useCallback((id: number | null) => {
    setMeIdState(id)
    setApiUser(id)
    try {
      if (id == null) localStorage.removeItem('pc.userId')
      else localStorage.setItem('pc.userId', String(id))
    } catch {
      /* storage unavailable */
    }
  }, [])

  const refreshUsers = useCallback(async () => {
    if (isPublic === undefined) return
    if (!isPublic) return setUsers(await api<User[]>('/users'))
    try {
      setUsers([await api<User>('/auth/me')])
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setUsers([]) // logged out; keep the user on network errors
    }
  }, [isPublic])

  const bump = useCallback(() => setTick((t) => t + 1), [])

  useEffect(() => {
    api<Config>('/config').then(setConfig)
  }, [])

  // Poll so that actions taken as another user (or by other tabs, or a live simulation) show up.
  // While a simulation is running, refresh every second instead of every four.
  const simRunning = Boolean(sim?.running)
  useEffect(() => {
    refreshUsers()
    const t = setInterval(() => setTick((x) => x + 1), simRunning ? 1000 : 4000)
    return () => clearInterval(t)
  }, [refreshUsers, simRunning])

  useEffect(() => {
    api<SimStatus>('/sim/status').then(setSim).catch(() => setSim(null))
  }, [tick])

  useEffect(() => {
    refreshUsers()
  }, [tick, refreshUsers])

  const me = useMemo(() => users.find((u) => isPublic || u.id === meId) ?? null, [users, meId, isPublic])

  return (
    <Ctx.Provider value={{ sim, config, users, me, setMeId, refreshUsers, tick, bump }}>{children}</Ctx.Provider>
  )
}

export function useApp(): AppState {
  const v = useContext(Ctx)
  if (!v) throw new Error('useApp outside provider')
  return v
}

/** How a visitor gets an identity, to start sentences like "… to play." */
export function useSignInHint(): string {
  return useApp().config?.public ? 'Log in or sign up' : 'Pick a user in the header'
}

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}
