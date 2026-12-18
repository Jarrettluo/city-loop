/**
 * 模拟跑轨迹生成器 —— 用于没有 GPS 的环境（桌面验收 / 演示）。
 * 生成一条真实的跑圈轨迹：绕某个中心点的闭合环 + 轻微 GPS 抖动。
 *
 * ⚠️ 时间戳必须按真实配速生成（默认 ~10 km/h）。
 *    早期版本每点固定 1 秒 → 600m 的圈「64 秒跑完」= 33 km/h，
 *    被服务端速度闸正确判为超速，导致演示功能在反作弊上线后全部失效。
 */

export interface SimPoint {
  lng: number
  lat: number
  t: number
}

const R = 6371008.8
const rad = (d: number) => (d * Math.PI) / 180
const deg = (r: number) => (r * 180) / Math.PI

/** 默认配速：2.8 m/s ≈ 10 km/h，正常慢跑 */
const DEFAULT_SPEED_MPS = 2.8
const M_PER_DEG_LAT = 111_132.95

function haversine(a: { lng: number; lat: number }, b: { lng: number; lat: number }): number {
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * 按累计距离分配时间戳：t = start + 距离 / 速度。
 * 这样轨迹的「配速」在服务端速度闸看来就是真实跑步。
 */
function assignTimestamps(
  pts: { lng: number; lat: number }[],
  speedMps = DEFAULT_SPEED_MPS,
  startMs = Date.now(),
): SimPoint[] {
  let cum = 0
  return pts.map((p, i) => {
    if (i > 0) cum += haversine(pts[i - 1], p)
    return { ...p, t: Math.round(startMs + (cum / speedMps) * 1000) }
  })
}

/** 绕中心点生成一圈轨迹（米制半径），带 GPS 抖动 */
export function generateLoop(
  centerLng: number,
  centerLat: number,
  radiusM: number,
  options: {
    points?: number
    jitterM?: number
    startAngle?: number
    wobble?: number
    /** 配速（米/秒），默认 2.8 ≈ 10km/h */
    speedMps?: number
  } = {},
): SimPoint[] {
  const { points = 60, jitterM = 4, startAngle = 0, wobble = 0.12, speedMps = DEFAULT_SPEED_MPS } = options
  const latRad = rad(centerLat)
  const mPerDegLng = 111_320 * Math.cos(latRad)

  const coords: { lng: number; lat: number }[] = []
  for (let i = 0; i <= points; i++) {
    const t = i / points
    const angle = startAngle + t * Math.PI * 2
    // 让环不那么完美，像真的跑出来的
    const r = radiusM * (1 + Math.sin(angle * 3) * wobble * 0.5)
    const dx = Math.cos(angle) * r + (Math.random() - 0.5) * jitterM
    const dy = Math.sin(angle) * r + (Math.random() - 0.5) * jitterM
    coords.push({
      lng: centerLng + dx / mPerDegLng,
      lat: centerLat + dy / M_PER_DEG_LAT,
    })
  }
  return assignTimestamps(coords, speedMps)
}

/** 生成一条"8 字形"轨迹，用来验证检测器不会把它当成一个完整的圈 */
export function generateFigure8(
  centerLng: number,
  centerLat: number,
  radiusM: number,
  points = 80,
  speedMps = DEFAULT_SPEED_MPS,
): SimPoint[] {
  const latRad = rad(centerLat)
  const mPerDegLng = 111_320 * Math.cos(latRad)

  const coords: { lng: number; lat: number }[] = []
  for (let i = 0; i <= points; i++) {
    const t = (i / points) * Math.PI * 2
    const x = Math.sin(t) * radiusM
    const y = Math.sin(t) * Math.cos(t) * radiusM
    coords.push({
      lng: centerLng + x / mPerDegLng,
      lat: centerLat + y / M_PER_DEG_LAT,
    })
  }
  return assignTimestamps(coords, speedMps)
}

/** 按真实节奏逐点回放（用于模拟跑动动画；动画速度与轨迹配速解耦） */
export async function replay(
  points: SimPoint[],
  onPoint: (p: SimPoint, index: number) => void,
  speedMs = 120,
  shouldStop?: () => boolean,
): Promise<void> {
  for (let i = 0; i < points.length; i++) {
    if (shouldStop?.()) return
    onPoint(points[i], i)
    await new Promise(r => setTimeout(r, speedMs))
  }
}