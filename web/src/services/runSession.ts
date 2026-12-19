/**
 * 跑步会话持久化
 *
 * 为什么需要：
 *   跑步页现在是独立路由（/runmap/run），用户可能：
 *     - 手滑下拉刷新
 *     - 微信/浏览器把后台页面回收后再点回来
 *     - 手机内存紧张时系统杀进程
 *   如果没有持久化，这些情况下正在跑的这一趟就凭空消失了。
 *
 * 存什么：只存「恢复跑步所必需的最小集合」。
 *   - runId（服务端会话 id，继续 ping / finish 要用）
 *   - startedAt（恢复计时）
 *   - 轨迹分段（画路线 + 结算）
 *   - 距离/圈数/断点次数（UI 展示）
 *
 * 不存什么：
 *   - 定位权限状态、Wake Lock 句柄（系统态，不能跨会话恢复）
 *   - 圈地预览等瞬时 UI 状态
 *
 * 存储选型：localStorage 而非 IndexedDB。
 *   单次跑步 1 小时 ≈ 3600 点 ≈ 150KB，远低于 5MB 限制；
 *   而 localStorage 是同步 API，在 beforeunload 里也能写完
 *   （IndexedDB 是异步的，页面关闭时可能写不进去）。
 */

export interface PersistedPoint {
  lng: number
  lat: number
  t: number
}

export interface PersistedRun {
  /** 版本号：结构变化时丢弃旧数据，避免解析出诡异状态 */
  v: 1
  runId: string | null
  /** ready = 已进页面还没点开跑；running = 正在记录 */
  phase: 'ready' | 'running'
  startedAt: number
  distance: number
  claimCount: number
  gapCount: number
  /** 轨迹分段（定位中断处已断开，不跨断点连线） */
  segments: PersistedPoint[][]
  savedAt: number
}

const KEY = 'cl_run_session_v1'

/** 超过这个时长就不恢复了（跑步页开着过夜，恢复出来是垃圾数据） */
const MAX_AGE_MS = 12 * 60 * 60 * 1000

export function saveRunSession(s: PersistedRun): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...s, v: 1, savedAt: Date.now() }))
  } catch {
    // 配额满 / 隐私模式：静默失败，不影响跑步本身
  }
}

export function loadRunSession(): PersistedRun | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const s = JSON.parse(raw) as PersistedRun
    if (s?.v !== 1) return null
    if (typeof s.startedAt !== 'number' || !Number.isFinite(s.startedAt)) return null
    if (Date.now() - (s.savedAt ?? 0) > MAX_AGE_MS) {
      localStorage.removeItem(KEY)
      return null
    }
    if (!Array.isArray(s.segments)) s.segments = []
    return s
  } catch {
    return null
  }
}

export function clearRunSession(): void {
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* ignore */
  }
}