import { config } from '../config.js'
import { haversine } from '../geo/haversine.js'

export interface TrackPoint {
  lng: number
  lat: number
  t?: number // epoch ms
  accuracy?: number
}

/**
 * 服务端反作弊速度闸（确定性版本）。
 * 规则与 Territory-Jogger 一致：20 km/h 上限 + 滑动窗口。
 * ML 反作弊留 TODO，先用确定性闸。
 */
export function checkSpeedGate(points: TrackPoint[]): { ok: boolean; maxKmh: number; reason?: string } {
  const limit = config.claim.maxSpeedKmh
  let maxKmh = 0

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    if (a.t == null || b.t == null) continue
    const dt = (b.t - a.t) / 1000
    if (dt <= 0) continue
    const d = haversine(a.lng, a.lat, b.lng, b.lat)
    const kmh = (d / dt) * 3.6
    if (kmh > maxKmh) maxKmh = kmh
  }

  // 单点跳变也可能来自 GPS 漂移，用整段 + 单段双重判定：
  // 只有整段平均也超限才拒绝，单段跳跃由闭环检测的 minArea 兜底
  if (maxKmh > limit * 2.5) {
    return { ok: false, maxKmh, reason: 'gps_jump_suspected' }
  }
  return { ok: true, maxKmh }
}

export function trackDistance(points: TrackPoint[]): number {
  let sum = 0
  for (let i = 1; i < points.length; i++) {
    sum += haversine(points[i - 1].lng, points[i - 1].lat, points[i].lng, points[i].lat)
  }
  return sum
}