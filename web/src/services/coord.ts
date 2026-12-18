/**
 * WGS84 ⇄ GCJ-02 坐标转换
 *
 * 为什么必须有这一步：
 *  - 浏览器 GPS、PostGIS 里存的所有几何，都是 WGS84（国际标准）
 *  - 高德/腾讯/百度等国内底图用的是 GCJ-02（"火星坐标"，带国测局偏移）
 *  - 直接把 WGS84 的点叠在 GCJ-02 的瓦片上，在中国大陆会偏 300~600 米
 *
 * 约定：**数据层一律 WGS84，只在渲染到高德底图前转成 GCJ-02**。
 * 这样以后换回 OSM/Carto 或其他底图，只要把转换关掉即可，数据不用动。
 *
 * 算法为国测局公开的 GCJ-02 加密公式（业界通用实现）。
 */

const PI = Math.PI
const A = 6378245.0 // 克拉索夫斯基椭球长半轴
const EE = 0.00669342162296594323 // 第一偏心率平方

/** 中国大陆粗略范围之外不做偏移（境外高德也是 WGS84 对齐） */
export function outOfChina(lng: number, lat: number): boolean {
  return !(lng > 73.66 && lng < 135.05 && lat > 3.86 && lat < 53.55)
}

function transformLat(lng: number, lat: number): number {
  let ret =
    -100.0 +
    2.0 * lng +
    3.0 * lat +
    0.2 * lat * lat +
    0.1 * lng * lat +
    0.2 * Math.sqrt(Math.abs(lng))
  ret += ((20.0 * Math.sin(6.0 * lng * PI) + 20.0 * Math.sin(2.0 * lng * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(lat * PI) + 40.0 * Math.sin((lat / 3.0) * PI)) * 2.0) / 3.0
  ret += ((160.0 * Math.sin((lat / 12.0) * PI) + 320 * Math.sin((lat * PI) / 30.0)) * 2.0) / 3.0
  return ret
}

function transformLng(lng: number, lat: number): number {
  let ret =
    300.0 + lng + 2.0 * lat + 0.1 * lng * lng + 0.1 * lng * lat + 0.1 * Math.sqrt(Math.abs(lng))
  ret += ((20.0 * Math.sin(6.0 * lng * PI) + 20.0 * Math.sin(2.0 * lng * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(lng * PI) + 40.0 * Math.sin((lng / 3.0) * PI)) * 2.0) / 3.0
  ret += ((150.0 * Math.sin((lng / 12.0) * PI) + 300.0 * Math.sin((lng / 30.0) * PI)) * 2.0) / 3.0
  return ret
}

/** WGS84 → GCJ-02。返回 [lng, lat] */
export function wgs84ToGcj02(lng: number, lat: number): [number, number] {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return [lng, lat]
  if (outOfChina(lng, lat)) return [lng, lat]

  let dLat = transformLat(lng - 105.0, lat - 35.0)
  let dLng = transformLng(lng - 105.0, lat - 35.0)

  const radLat = (lat / 180.0) * PI
  let magic = Math.sin(radLat)
  magic = 1 - EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)

  dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI)
  dLng = (dLng * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI)

  return [lng + dLng, lat + dLat]
}

/** GCJ-02 → WGS84（迭代反解，误差 < 1m，够用） */
export function gcj02ToWgs84(lng: number, lat: number): [number, number] {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return [lng, lat]
  if (outOfChina(lng, lat)) return [lng, lat]

  let wgLng = lng
  let wgLat = lat
  for (let i = 0; i < 3; i++) {
    const [gLng, gLat] = wgs84ToGcj02(wgLng, wgLat)
    wgLng += lng - gLng
    wgLat += lat - gLat
  }
  return [wgLng, wgLat]
}

/* ── Leaflet 用的便捷包装：[lat, lng] 顺序 ── */

export type LatLng = [number, number]

/** WGS84 的 [lat,lng] → GCJ-02 的 [lat,lng] */
export function toGcjLatLng(lat: number, lng: number): LatLng {
  const [gLng, gLat] = wgs84ToGcj02(lng, lat)
  return [gLat, gLng]
}

/** 一个环（[lng,lat] 数组）整体转换 */
export function ringToGcj(ring: [number, number][]): LatLng[] {
  return ring.map(([lng, lat]) => toGcjLatLng(lat, lng))
}

/** 判断当前底图是否需要 GCJ 偏移（高德/腾讯需要，OSM/Carto 不需要） */
export function needsGcj(): boolean {
  const flag = import.meta.env.VITE_BASEMAP_GCJ
  if (flag === '0' || flag === 'false') return false
  if (flag === '1' || flag === 'true') return true
  // 默认：用高德底图 → 需要
  return true
}