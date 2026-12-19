const BASE = import.meta.env.VITE_API_BASE ?? '/runmap'

export interface User {
  id: string
  username: string
  nickname: string
  color: string
  avatar_url?: string | null
  total_area_m2?: number
}

export interface Territory {
  user_id: string
  area_m2: number
  first_claimed_at?: string | null
  updated_at: string
  geometry: any
  user: User | null
}

export interface ClaimResult {
  ok: boolean
  area_claimed_m2?: number
  area_gained_m2?: number
  total_area_m2?: number
  perimeter_m?: number
  stolen?: { user_id: string; area_m2: number }[]
  geometry?: any
  reason?: string
  error?: string
}

let token = localStorage.getItem('cl_token') ?? ''

export function setToken(t: string) {
  token = t
  localStorage.setItem('cl_token', t)
}
export function getToken() {
  return token
}
export function clearToken() {
  token = ''
  localStorage.removeItem('cl_token')
}

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  // 只有真的带 body 时才声明 Content-Type；
  // 否则 Fastify 会报 FST_ERR_CTP_EMPTY_JSON_BODY（400）
  const headers: Record<string, string> = {}
  if (init.body !== undefined && init.body !== null) {
    headers['Content-Type'] = 'application/json'
  }
  if (token) headers.Authorization = `Bearer ${token}`

  const res = await fetch(`${BASE}/api${path}`, { ...init, headers })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new ApiError(data?.error ?? `http_${res.status}`, res.status, data)
  }
  return data as T
}

export class ApiError extends Error {
  status: number
  payload: any
  constructor(message: string, status: number, payload: any) {
    super(message)
    this.status = status
    this.payload = payload
  }
}

export const api = {
  register: (username: string, password: string, nickname: string) =>
    req<{ ok: boolean; token: string; user: User }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password, nickname }),
    }),

  login: (username: string, password: string) =>
    req<{ ok: boolean; token: string; user: User }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  me: () => req<{ ok: boolean; user: User }>('/auth/me'),

  territories: (bbox: { minLng: number; minLat: number; maxLng: number; maxLat: number }) =>
    req<{ ok: boolean; territories: Territory[] }>(
      `/territories?minLng=${bbox.minLng}&minLat=${bbox.minLat}&maxLng=${bbox.maxLng}&maxLat=${bbox.maxLat}`,
    ),

  userTerritory: (userId: string) =>
    req<{
      ok: boolean
      user: User
      territory: { area_m2: number; first_claimed_at: string; updated_at: string; geometry: any } | null
      claims: {
        id: number
        area_m2: number
        gained_m2: number
        perimeter_m: number
        geometry: any
        created_at: string
      }[]
    }>(`/territories/${userId}`),

  leaderboard: (limit = 20) =>
    req<{ ok: boolean; leaderboard: { rank: number; area_m2: number; user: User }[] }>(
      `/leaderboard?limit=${limit}`,
    ),

  events: (limit = 30) => req<{ ok: boolean; events: any[] }>(`/events?limit=${limit}`),

  claim: (geometry: any, idempotency_key: string, track?: { lng: number; lat: number; t?: number }[]) =>
    req<ClaimResult>('/claims', {
      method: 'POST',
      body: JSON.stringify({ geometry, idempotency_key, track }),
    }),

  startRun: () => req<{ ok: boolean; run_id: string }>('/runs/start', { method: 'POST' }),

  ping: (runId: string, point: { lng: number; lat: number; t?: number }) =>
    req<{ ok: boolean }>(`/runs/${runId}/ping`, {
      method: 'POST',
      body: JSON.stringify({ point }),
    }),

  /**
   * 结束跑步。传多段轨迹（segments）：定位中断后必须断开，
   * 拼成单条会把断点连成直线，存下根本没跑过的路径。
   */
  finishRun: (
    runId: string,
    segments: { lng: number; lat: number; t?: number }[][],
    duration_s: number,
  ) =>
    req<{ ok: boolean; distance_m: number; point_count: number; segments: number }>(
      `/runs/${runId}/finish`,
      {
        method: 'POST',
        body: JSON.stringify({ segments, duration_s }),
      },
    ),

  runs: (limit = 20, withTrack = false) =>
    req<{ ok: boolean; runs: any[] }>(
      `/runs?limit=${limit}${withTrack ? '&with_track=1' : ''}`,
    ),

  /** 单次跑步详情（含轨迹，供轨迹回放） */
  runDetail: (runId: string) =>
    req<{ ok: boolean; run: any }>(`/runs/${runId}`),

  // ── 排行榜 ──
  ranking: (scope: 'city' | 'friends' | 'clan', limit = 50) =>
    req<{ ok: boolean; scope: string; ranking?: any[]; clans?: any[]; me: any }>(
      `/ranking?scope=${scope}&limit=${limit}`,
    ),

  // ── 跑团 ──
  clans: () => req<{ ok: boolean; clans: any[] }>('/clans'),
  myClan: () => req<{ ok: boolean; clan: any }>('/clans/mine'),
  createClan: (name: string, emoji?: string, intro?: string) =>
    req<{ ok: boolean; clan: any }>('/clans', {
      method: 'POST',
      body: JSON.stringify({ name, emoji, intro }),
    }),
  joinClan: (clanId: string) =>
    req<{ ok: boolean }>(`/clans/${clanId}/join`, { method: 'POST' }),
  leaveClan: () => req<{ ok: boolean }>('/clans/leave', { method: 'POST' }),
  clanTerritory: (clanId: string) =>
    req<{
      ok: boolean
      clan: any
      member_count: number
      area_m2: number
      geometry: any
      members: { user_id: string; nickname: string; color: string; area_m2: number }[]
    }>(`/clans/${clanId}/territory`),

  // ── 好友 ──
  friends: () => req<{ ok: boolean; friends: any[] }>('/friends'),
  follow: (userId: string) => req<{ ok: boolean }>(`/friends/${userId}`, { method: 'POST' }),
  unfollow: (userId: string) => req<{ ok: boolean }>(`/friends/${userId}`, { method: 'DELETE' }),
  searchUsers: (q: string) =>
    req<{ ok: boolean; users: any[] }>(`/users/search?q=${encodeURIComponent(q)}`),

  // ── 隐私区 ──
  privacyZones: () =>
    req<{ ok: boolean; zones: { id: string; radius_m: number; created_at: string; geometry: any }[] }>(
      '/privacy-zones',
    ),
  addPrivacyZone: (lng: number, lat: number, radius_m: number) =>
    req<{ ok: boolean; zone: any; trimmed: number }>('/privacy-zones', {
      method: 'POST',
      body: JSON.stringify({ lng, lat, radius_m }),
    }),
  deletePrivacyZone: (id: string) =>
    req<{ ok: boolean }>(`/privacy-zones/${id}`, { method: 'DELETE' }),
}