/**
 * 模拟跑轨迹生成器 —— 用于没有 GPS 的环境（桌面验收 / 演示）。
 * 生成一条真实的跑圈轨迹：绕某个中心点的闭合环 + 轻微 GPS 抖动。
 */

export interface SimPoint {
  lng: number
  lat: number
  t: number
}

const R = 6371008.8
const rad = (d: number) => (d * Math.PI) / 180
const deg = (r: number) => (r * 180) / Math.PI

/** 绕中心点生成一圈轨迹（米制半径），带 GPS 抖动 */
export function generateLoop(
  centerLng: number,
  centerLat: number,
  radiusM: number,
  options: { points?: number; jitterM?: number; startAngle?: number; wobble?: number; intervalMs?: number } = {},
): SimPoint[] {
  const { points = 60, jitterM = 4, startAngle = 0, wobble = 0.12, intervalMs = 1000 } = options
  const out: SimPoint[] = []
  const latRad = rad(centerLat)
  const mPerDegLat = 111_132.95
  const mPerDegLng = 111_320 * Math.cos(latRad)

  for (let i = 0; i <= points; i++) {
    const t = i / points
    const angle = startAngle + t * Math.PI * 2
    // 让环不那么完美，像真的跑出来的
    const r = radiusM * (1 + Math.sin(angle * 3) * wobble * 0.5)
    const dx = Math.cos(angle) * r + (Math.random() - 0.5) * jitterM
    const dy = Math.sin(angle) * r + (Math.random() - 0.5) * jitterM

    out.push({
      lng: centerLng + dx / mPerDegLng,
      lat: centerLat + dy / mPerDegLat,
      t: Date.now() + i * intervalMs,
    })
  }
  return out
}

/** 生成一条"8 字形"轨迹，用来验证检测器会拒绝它 */
export function generateFigure8(centerLng: number, centerLat: number, radiusM: number, points = 80): SimPoint[] {
  const out: SimPoint[] = []
  const latRad = rad(centerLat)
  const mPerDegLat = 111_132.95
  const mPerDegLng = 111_320 * Math.cos(latRad)

  for (let i = 0; i <= points; i++) {
    const t = (i / points) * Math.PI * 2
    const x = Math.sin(t) * radiusM
    const y = Math.sin(t) * Math.cos(t) * radiusM
    out.push({
      lng: centerLng + x / mPerDegLng,
      lat: centerLat + y / mPerDegLat,
      t: Date.now() + i * 1000,
    })
  }
  return out
}

/** 按真实节奏逐点回放（用于模拟跑动动画） */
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