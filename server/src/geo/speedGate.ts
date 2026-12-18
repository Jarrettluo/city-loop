import { config } from '../config.js'
import { haversine } from '../geo/haversine.js'

export interface TrackPoint {
  lng: number
  lat: number
  t?: number // epoch ms
  accuracy?: number
}

const SPEED_WINDOW_MS = 10_000
/** 单段超过此倍数的速度视为 GPS 跳点（不是人跑出来的），先剔除再判 */
const JUMP_FACTOR = 3
/** 窗口内至少要有这么多段才足以判定 */
const MIN_SAMPLES = 3

export interface SpeedGateResult {
  ok: boolean
  maxKmh: number
  avgKmh: number
  /** 剔除的 GPS 跳点段数 */
  jumps: number
  reason?: string
}

/**
 * 服务端反作弊速度闸（确定性版本，权威判定）。
 *
 * 与早期版本的区别（重要）：
 *  - 早期只在 maxKmh > limit*2.5 时拒绝 → 20km/h 的限速实际放到 50km/h，
 *    开车刷地完全拦不住。现在按 10 秒滑动窗口判定「持续性超速」。
 *  - 单段巨大跳变先当 GPS 噪点剔除（共享单车进隧道、高楼反射都常见），
 *    不因为一个坏点就冤枉真人；但跳点占比过高仍判可疑。
 *  - track 缺 t 时无法判定 → 直接判失败。缺时间戳的轨迹意味着无法反作弊，
 *    宁可拒绝也不能默认放行。
 */
export function checkSpeedGate(points: TrackPoint[]): SpeedGateResult {
  const limit = config.claim.maxSpeedKmh

  const timed = points.filter(p => p.t != null && Number.isFinite(p.t))
  if (timed.length < 2) {
    return { ok: false, maxKmh: 0, avgKmh: 0, jumps: 0, reason: 'track_missing_timestamps' }
  }

  type Seg = { kmh: number; dt: number; dist: number }
  const segs: Seg[] = []
  let maxKmh = 0
  let jumps = 0

  for (let i = 1; i < timed.length; i++) {
    const a = timed[i - 1]
    const b = timed[i]
    const dt = (b.t! - a.t!) / 1000
    if (dt <= 0) continue
    const dist = haversine(a.lng, a.lat, b.lng, b.lat)
    const kmh = (dist / dt) * 3.6
    if (kmh > limit * JUMP_FACTOR) {
      jumps++
      continue // 剔除跳点，不让它污染平均速度与距离
    }
    segs.push({ kmh, dt, dist })
    if (kmh > maxKmh) maxKmh = kmh
  }

  if (segs.length === 0) {
    // 全部段都被判为跳点：GPS 噪点是孤立的一两段，全程都"快得不真实"
    // 只能是真超速（开车/骑行），必须报超速而不是含糊的 no_valid_segments，
    // 否则线上排查会被这条错误原因带偏。
    if (jumps > 0) {
      return { ok: false, maxKmh, avgKmh: 0, jumps, reason: 'sustained_speed_exceeded' }
    }
    return { ok: false, maxKmh, avgKmh: 0, jumps, reason: 'no_valid_segments' }
  }

  // 跳点占比过高：轨迹本身不可信
  const totalRaw = segs.length + jumps
  if (jumps >= 3 && jumps / totalRaw > 0.2) {
    return { ok: false, maxKmh, avgKmh: 0, jumps, reason: 'too_many_gps_jumps' }
  }

  const totalDist = segs.reduce((s, x) => s + x.dist, 0)
  const totalTime = segs.reduce((s, x) => s + x.dt, 0)
  const avgKmh = totalTime > 0 ? (totalDist / totalTime) * 3.6 : 0

  // ① 整段平均超速 → 直接拒绝（最能代表"是不是跑出来的"）
  if (avgKmh > limit) {
    return { ok: false, maxKmh, avgKmh, jumps, reason: 'avg_speed_exceeded' }
  }

  // ② 任意 10 秒窗口平均超速 → 拒绝（防"跑一段开一段"）
  for (let i = 0; i < segs.length; i++) {
    let dist = 0
    let time = 0
    for (let j = i; j < segs.length; j++) {
      dist += segs[j].dist
      time += segs[j].dt
      if (time >= SPEED_WINDOW_MS / 1000) break
    }
    if (time < SPEED_WINDOW_MS / 1000) break // 尾部窗口不足 10 秒，不再判
    const windowKmh = (dist / time) * 3.6
    if (windowKmh > limit && segs.length - i >= MIN_SAMPLES) {
      return { ok: false, maxKmh, avgKmh, jumps, reason: 'sustained_speed_exceeded' }
    }
  }

  return { ok: true, maxKmh, avgKmh, jumps }
}

/**
 * 几何与轨迹的一致性校验：圈出来的周长不可能远大于跑过的距离。
 *
 * GPS 抖动只能让周长略微虚高（简化容差内），但伪造/拼接的几何
 * （例如直接 POST 一个巨大的多边形）会立刻露馅。
 */
export function checkGeometryMatchesTrack(
  perimeterM: number,
  points: TrackPoint[],
): { ok: boolean; trackLengthM: number; reason?: string } {
  const timed = points.filter(p => p.t != null)
  if (timed.length < 2) return { ok: true, trackLengthM: 0 }

  let len = 0
  for (let i = 1; i < timed.length; i++) {
    len += haversine(timed[i - 1].lng, timed[i - 1].lat, timed[i].lng, timed[i].lat)
  }

  // 允许 30% 余量：道格拉斯-普克简化、闭环吸附、尾巴点截断都会让
  // perimeter 略小于 trackLength，不允许反过来大幅超出。
  if (perimeterM > len * 1.3 + 50) {
    return { ok: false, trackLengthM: len, reason: 'geometry_exceeds_track' }
  }
  return { ok: true, trackLengthM: len }
}

export function trackDistance(points: TrackPoint[]): number {
  let sum = 0
  for (let i = 1; i < points.length; i++) {
    sum += haversine(points[i - 1].lng, points[i - 1].lat, points[i].lng, points[i].lat)
  }
  return sum
}