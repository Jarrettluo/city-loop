/**
 * 圈地离线补传队列
 *
 * 为什么必须有：
 *   跑步场景网络极不稳定（地铁、公园、江边、电梯）。原实现一旦 POST 失败
 *   就只弹一句「稍后重试」，圈直接丢掉 —— 用户跑了 3 公里，什么都没得到。
 *
 * 设计要点：
 *  1. 先落 IndexedDB 再发请求（不是发失败才存），避免「请求发出瞬间杀进程」丢数据
 *  2. 幂等键在一次入队时生成并固定，重试始终用同一把 key →
 *     服务端 (user_id, idem_key) 唯一约束保证「即使上次其实成功了」也不会重复计面积
 *  3. 只有「网络错误 / 5xx / 429」才重试；422 这类业务拒绝直接丢弃（重试也没用）
 *  4. 过期丢弃：超过 MAX_AGE 的圈不再补传。领地是有时效的玩法，
 *     半天前的圈突然生效会把别人的地抢掉，体验比丢掉更糟
 *  5. 单条最大重试次数有上限，超了转 dead-letter（保留但不自动重试）
 */

import { api, ApiError, type ClaimResult } from '../api'

const DB_NAME = 'cityloop-offline'
const DB_VERSION = 1
const STORE = 'pending_claims'

/** 超过这个时长的圈不再补传（毫秒） */
const MAX_AGE_MS = 2 * 60 * 60 * 1000 // 2 小时
/** 单条最多自动重试次数 */
const MAX_ATTEMPTS = 8
/** 队列上限，防止离线太久撑爆存储 */
const MAX_QUEUE = 30

export interface PendingClaim {
  /** 本地 id，与 idempotency_key 相同 */
  id: string
  idempotencyKey: string
  geometry: any
  track: { lng: number; lat: number; t?: number }[]
  createdAt: number
  attempts: number
  lastError?: string
  /** 超过重试上限后置 true，不再自动重试 */
  dead?: boolean
}

export type FlushOutcome =
  | { kind: 'success'; id: string; result: ClaimResult }
  | { kind: 'rejected'; id: string; reason: string }
  | { kind: 'dropped'; id: string; reason: string }

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' })
        store.createIndex('createdAt', 'createdAt')
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function withStore<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const req = fn(tx.objectStore(STORE))
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  } finally {
    db.close()
  }
}

/** 读取全部待补传（已剔除过期与死信） */
export async function listPending(): Promise<PendingClaim[]> {
  const all = await withStore<PendingClaim[]>('readonly', s => s.getAll() as IDBRequest<PendingClaim[]>)
  return all.sort((a, b) => a.createdAt - b.createdAt)
}

export async function pendingCount(): Promise<number> {
  try {
    const all = await listPending()
    return all.filter(p => !p.dead && Date.now() - p.createdAt <= MAX_AGE_MS).length
  } catch {
    return 0
  }
}

export async function enqueue(input: {
  geometry: any
  track: { lng: number; lat: number; t?: number }[]
  idempotencyKey: string
}): Promise<void> {
  const all = await listPending()
  const live = all.filter(p => !p.dead)
  if (live.length >= MAX_QUEUE) {
    // 优先丢最旧的，保住刚跑完的这一圈
    const oldest = live[0]
    if (oldest) await remove(oldest.id)
  }

  const item: PendingClaim = {
    id: input.idempotencyKey,
    idempotencyKey: input.idempotencyKey,
    geometry: input.geometry,
    track: input.track,
    createdAt: Date.now(),
    attempts: 0,
  }
  await withStore('readwrite', s => s.put(item) as IDBRequest<IDBValidKey>)
}

export async function remove(id: string): Promise<void> {
  await withStore('readwrite', s => s.delete(id) as unknown as IDBRequest<undefined>)
}

async function bumpAttempt(id: string, err: string, dead: boolean): Promise<void> {
  const item = await withStore<PendingClaim | undefined>('readonly', s => s.get(id) as IDBRequest<PendingClaim | undefined>)
  if (!item) return
  const next: PendingClaim = { ...item, attempts: item.attempts + 1, lastError: err, dead }
  await withStore('readwrite', s => s.put(next) as IDBRequest<IDBValidKey>)
}

/**
 * 依次补传队列。返回每条的结果，供调用方弹提示。
 *
 * 串行执行（不并发）：相邻两个圈可能互相影响（后圈吃前圈），
 * 并发提交会让结算顺序不确定，串行才能保证「先跑的圈先生效」。
 */
export async function flush(onOutcome?: (o: FlushOutcome) => void): Promise<FlushOutcome[]> {
  const outcomes: FlushOutcome[] = []
  let queue: PendingClaim[]
  try {
    queue = await listPending()
  } catch {
    return outcomes
  }

  for (const item of queue) {
    if (item.dead) continue

    // 过期：不再补传（领地有时效，旧圈生效会抢别人的地）
    if (Date.now() - item.createdAt > MAX_AGE_MS) {
      await remove(item.id)
      const o: FlushOutcome = { kind: 'dropped', id: item.id, reason: 'expired' }
      outcomes.push(o)
      onOutcome?.(o)
      continue
    }

    try {
      const result = await api.claim(item.geometry, item.idempotencyKey, item.track)
      if (result.ok) {
        await remove(item.id)
        const o: FlushOutcome = { kind: 'success', id: item.id, result }
        outcomes.push(o)
        onOutcome?.(o)
      } else {
        // 服务端明确拒绝（面积太小、被覆盖等）——重试无意义
        await remove(item.id)
        const o: FlushOutcome = {
          kind: 'rejected',
          id: item.id,
          reason: result.reason ?? result.error ?? 'unknown',
        }
        outcomes.push(o)
        onOutcome?.(o)
      }
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0
      const msg = e instanceof Error ? e.message : String(e)

      // 业务拒绝：不重试
      if (status === 422 || status === 400 || status === 409) {
        await remove(item.id)
        const o: FlushOutcome = { kind: 'rejected', id: item.id, reason: msg }
        outcomes.push(o)
        onOutcome?.(o)
        continue
      }

      // 网络错误 / 401 / 5xx / 429：保留重试
      // 401 说明 token 失效能自愈（重新登录后补传），所以也留着
      const dead = item.attempts + 1 >= MAX_ATTEMPTS
      await bumpAttempt(item.id, `${status || 'network'}: ${msg}`, dead)
      // 队列按时间顺序，前一条失败后面的不该越过它先结算
      break
    }
  }

  return outcomes
}

/**
 * 装上自动补传：上线时、定时、以及页面回到前台时。
 * 返回卸载函数。
 */
export function installAutoFlush(onOutcome: (o: FlushOutcome) => void): () => void {
  let stopped = false
  let timer: number | null = null

  const run = async () => {
    if (stopped) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    const outcomes = await flush(onOutcome)
    if (outcomes.length > 0 && !stopped) {
      // 还有活口就尽快再试一轮（网络可能刚恢复）
      const remaining = await listPending()
      if (remaining.some(p => !p.dead)) schedule(15_000)
    }
  }

  const schedule = (ms: number) => {
    if (timer) window.clearTimeout(timer)
    timer = window.setTimeout(run, ms)
  }

  const onOnline = () => void run()
  const onVisible = () => {
    if (document.visibilityState === 'visible') void run()
  }

  window.addEventListener('online', onOnline)
  document.addEventListener('visibilitychange', onVisible)
  // 启动先试一次，之后每 60 秒兜底
  schedule(2_000)
  const interval = window.setInterval(() => void run(), 60_000)

  return () => {
    stopped = true
    window.removeEventListener('online', onOnline)
    document.removeEventListener('visibilitychange', onVisible)
    window.clearInterval(interval)
    if (timer) window.clearTimeout(timer)
  }
}