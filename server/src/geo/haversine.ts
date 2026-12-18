const R = 6371008.8 // 地球平均半径，与 ts-maps 的 area.ts 保持一致

const rad = (d: number) => (d * Math.PI) / 180

/** 两点间大圆距离（米） */
export function haversine(lng1: number, lat1: number, lng2: number, lat2: number): number {
  const dLat = rad(lat2 - lat1)
  const dLng = rad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)))
}

/** 环的球面面积（平方米），与 turf.area / ST_Area(geography) 同量级 */
export function ringArea(ring: [number, number][]): number {
  if (ring.length < 3) return 0
  let total = 0
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i]
    const [x2, y2] = ring[(i + 1) % ring.length]
    total += rad(x2 - x1) * (2 + Math.sin(rad(y1)) + Math.sin(rad(y2)))
  }
  return Math.abs((total * R * R) / 2)
}