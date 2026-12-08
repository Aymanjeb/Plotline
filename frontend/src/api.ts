export type User = {
  id: number
  username: string
  country: string | null
  credits: number
  signup_rank: number
  claimed_free_block: boolean
  free_claim_eligible: boolean
}

export type Config = {
  public: boolean // real accounts instead of the dev user switcher
  canvas_size: number
  block_size: number
  grid_size: number
  base_price: number
  protection_seconds: number
  free_paint_deadline_seconds: number
  free_block_accounts: number
  dev_topup_amount: number
  free_zone: { x0: number; x1: number; y0: number; y1: number }
  neutral_color: string
  unowned_color: string
}

export type BlockSummary = {
  bx: number
  by: number
  owner: string | null
  country: string | null
  price: number
  rebuy: number
  protected_until: string | null
  free: boolean
  ever_free: boolean
  deadline: string | null
}

export type BlockDetail = {
  bx: number
  by: number
  owner: string | null
  owner_id: number | null
  owner_country: string | null
  current_price: number | null
  price_to_buy: number
  seller_payout: number
  protected_until: string | null
  acquired_free: boolean
  was_ever_free_claimed: boolean
  paint_deadline: string | null
  in_free_zone: boolean
  free_claimable: boolean
  pixels: string[]
  version: number
  genome: Genome
}

export type Notification = {
  id: number
  text: string
  read: boolean
  created_at: string
  block: { bx: number; by: number } | null
}

export type FeedItem = {
  id: number
  bx: number
  by: number
  buyer: string
  seller: string | null
  price: number
  seller_payout: number
  platform_fee: number
  was_free_claim: boolean
  created_at: string
}

export type BlockRef = { bx: number; by: number; price: number; owner: string | null } | null

export type Stats = {
  blocks_total: number
  blocks_owned: number
  transactions: number
  rebuys: number
  free_claims: number
  total_volume: number
  platform_revenue: number
  seller_payouts: number
  users: number
  most_expensive_block: BlockRef
  most_rebought_block: (BlockRef & { rebuys: number }) | null
}

export type PageData = {
  username: string
  user_id: number
  country: string | null
  title: string
  bio: string
  links: { label: string; url: string }[]
  blocks: { bx: number; by: number; price: number }[]
}

export type GuestbookMsg = { id: number; author: string; text: string; created_at: string }

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

let currentUserId: number | null = null
export const setApiUser = (id: number | null) => {
  currentUserId = id
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {}
  if (init.body !== undefined) headers['Content-Type'] = 'application/json'
  if (currentUserId != null) headers['X-User-Id'] = String(currentUserId)
  const res = await fetch(`/api${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  })
  if (!res.ok) {
    let msg = res.statusText
    try {
      const j = await res.json()
      msg = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail)
    } catch {
      /* not json */
    }
    throw new ApiError(res.status, msg)
  }
  return res.json() as Promise<T>
}

export const fmtCountdown = (iso: string | null, now: number): string | null => {
  if (!iso) return null
  const ms = Date.parse(iso) - now
  if (ms <= 0) return null
  const s = Math.floor(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${sec}s` : `${sec}s`
}

export const credits = (n: number) => `${n.toLocaleString()} cr (€${(n / 100).toFixed(2)})`

// ---------------------------------------------------------------- block rooms

export type Rarity = 'common' | 'uncommon' | 'rare' | 'legendary'

export type Genome = {
  name: string
  material: string
  light: string
  weather: string
  hue: number
  sound: { root: string; root_midi: number; mode: string; intervals: number[]; tempo: number }
  rarity: Rarity
  trait: string | null
  trait_description: string | null
}

export type Notable = { bx: number; by: number; name: string; rarity: Rarity; trait: string }

export type Music = {
  root: number // 0..11 (C..B)
  mode: string
  tempo: number
  instrument: string
  beat: string
  swing: number // 0..60 %
  drone: boolean
  pattern: number[] // 16 steps, each a bitmask over 8 scale rows
}

export type Stratum = {
  layer: number
  owner: string
  country: string | null
  pixels: string[] | null
  mural: string[] | null
  plaque_title: string
  style: string | null
  held_since: string
  held_until: string
  bought_for: number
  sold_for: number
  candles: number
  music: Music | null
}

export type Decor = {
  style: string
  plaque_title: string
  plaque_text: string
  links: { label: string; url: string }[]
  mural: string[] | null
  modules: { candles: boolean; visitor_wall: boolean }
  music: Music | null
  customized: boolean
}

export type LeaderRow = { user: string; country: string | null; score: number; display: string; at: string }

export type GameView = {
  id: string
  template: 'maze' | 'guess' | 'chess' | 'rps' | 'ttt' | 'typing'
  title: string
  rev: number
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public: any
  plays: number
  players: number
  leaderboard: LeaderRow[]
  my_best: { score: number; display: string } | null
  is_owner: boolean
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  config: any | null // owner only
}

export type GameResult = {
  finished: true
  score: number | null
  display: string
  record: boolean
  practice: boolean
  answer?: string
  pixels?: string[]
}

export type RiddleView = {
  question: string
  hint: string
  mode: 'secret' | 'gate'
  solvers: number
  solved: boolean
  secret: string | null
  answer: string | null // owner only
}

export type RoomView = {
  bx: number
  by: number
  genome: Genome
  rings: number
  music_unlocked: boolean // legendary rooms only
  music_options: { modes: string[]; instruments: string[]; beats: string[]; steps: number; rows: number }
  owner: string | null
  owner_country: string | null
  is_owner: boolean
  price: number | null
  rebuy_price: number
  protected_until: string | null
  owned_since: string | null
  door: string[]
  decor: Decor
  candles: { count: number; names: string[] }
  visitor_wall: { w: number; h: number; pixels: { x: number; y: number; color: string; by: string }[] }
  mine: { candle: boolean; pixel: { x: number; y: number } | null }
  strata: Stratum[]
  games: { id: string; template: string; title: string; look: { icons?: string[]; marks?: { visitor: string; bot: string } } }[]
  riddle: RiddleView | null
  locked: boolean
  mural_size: number
  grid_size: number
  block_size: number
  canvas_size: number
  styles: string[]
}
