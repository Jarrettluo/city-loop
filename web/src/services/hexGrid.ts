/**
 * 正六边形网格（自建，不用 H3）
 *
 * 为什么不用 H3：
 *  H3 用的是二十面体投影，格子会随位置产生局部旋转（在徐汇实测顶点在
 *  43°/103°/163°…，即整体偏了 13°），所以"正北方向是尖角"做不到。
 *
 * 本实现：
 *  - 正六边形 pointy-top：六个顶点在 30°/90°/150°/210°/270°/330°
 *    → 正北（90°）方向正好是一个尖角
 *  - 左右宽度 50m（两条竖直平边之间的距离）→ 外接圆半径 R = 50/√3 ≈ 28.87m
 *  - 行距 = 1.5R，奇数行横向偏移半个宽度，标准蜂窝堆叠
 *  - 在局部等距投影里计算，格子尺寸误差 < 0.1%
 */

export interface HexCell {
  /** 稳定 id（列:行），用于缓存/去重 */
  cell: string
  /** 六边形环，GeoJSON 顺序 [lng, lat] */
  ring: [number, number][]
  center: [number, number]
}

/** 左右宽度（米）—— 两条竖直边之间 */
const CELL_WIDTH_M = 50
/** 外接圆半径（中心到顶点） */
const R = CELL_WIDTH_M / Math.sqrt(3)
/** 行间距 */
const ROW_STEP_M = 1.5 * R

/** 单块领地的格数上限，防止超大领地拖死渲染 */
const HARD_MAX_CELLS = 4000

const M_PER_DEG_LAT = 111132.95
const metersPerDegLng = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180)

/** 多边形（含洞）转成"米制"环，便于做点在多边形内判定 */
type RingM = number[][] // [[x,y], ...]

interface PolyM {
  rings: RingM[]
  bbox: [number, number, number, number] // x0,y0,x1,y1
}

function toPolyM(geometry: any, refLat: number, refLng: number): PolyM[] {
  if (!geometry) return []
  const kx = metersPerDegLng(refLat)
  const ky = M_PER_DEG_LAT

  const convRing = (ring: number[][]): RingM =>
    ring.map(([lng, lat]) => [(lng - refLng) * kx, (lat - refLat) * ky])

  const polys: number[][][][] =
    geometry.type === 'Polygon'
      ? [geometry.coordinates]
      : geometry.type === 'MultiPolygon'
        ? geometry.coordinates
        : []

  return polys.map(poly => {
    const rings = poly.map(convRing).filter(r => r.length >= 3)
    let x0 = Infinity
    let y0 = Infinity
    let x1 = -Infinity
    let y1 = -Infinity
    for (const r of rings) {
      for (const [x, y] of r) {
        if (x < x0) x0 = x
        if (y < y0) y0 = y
        if (x > x1) x1 = x
        if (y > y1) y1 = y
      }
    }
    return { rings, bbox: [x0, y0, x1, y1] as [number, number, number, number] }
  })
}

/** 射线法：点在环内（支持多个环，奇偶规则 → 洞会被自然排除） */
function pointInRings(rings: RingM[], px: number, py: number): boolean {
  let inside = false
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]
      const [xj, yj] = ring[j]
      if (yi > py !== yj > py) {
        const xInt = ((xj - xi) * (py - yi)) / (yj - yi) + xi
        if (px < xInt) inside = !inside
      }
    }
  }
  return inside
}

/** 六边形顶点（pointy-top，尖朝正北） */
const VERTEX_ANGLES_DEG = [30, 90, 150, 210, 270, 330]

function hexRingAt(cx: number, cy: number): number[][] {
  return VERTEX_ANGLES_DEG.map(deg => {
    const a = (deg * Math.PI) / 180
    return [cx + R * Math.cos(a), cy + R * Math.sin(a)]
  })
}

/** 缓存（同一页面内按 key 复用，避免每帧重算） */
const cache = new Map<string, HexCell[]>()
const CACHE_MAX = 300

/**
 * 把领地多边形转成六边形格子。
 * cacheKey 建议用 `${userId}:${areaM2}`，面积变化即视为几何变了。
 */
export function polygonToHexCells(geometry: any, areaM2: number, cacheKey?: string): HexCell[] {
  void areaM2
  if (cacheKey) {
    const hit = cache.get(cacheKey)
    if (hit) return hit
  }

  // 参考点：用几何里第一个真实坐标，保证局部投影精度。
  // ⚠️ Polygon 和 MultiPolygon 的嵌套层级不同：
  //    Polygon      coordinates[0][0]   = [lng, lat]
  //    MultiPolygon coordinates[0][0][0] = [lng, lat]
  // 统一往下钻，直到拿到「两个数字」为止。
  const pickFirstPosition = (node: any): [number, number] | null => {
    if (!Array.isArray(node) || node.length === 0) return null
    if (typeof node[0] === 'number' && typeof node[1] === 'number') {
      return [node[0], node[1]]
    }
    for (const child of node) {
      const got = pickFirstPosition(child)
      if (got) return got
    }
    return null
  }

  const firstPos = pickFirstPosition(geometry?.coordinates)
  if (!firstPos) return []
  const [refLng, refLat] = firstPos
  if (!Number.isFinite(refLat) || !Number.isFinite(refLng)) return []

  const polys = toPolyM(geometry, refLat, refLng)
  if (polys.length === 0) return []

  const kx = metersPerDegLng(refLat)
  const ky = M_PER_DEG_LAT

  const out: HexCell[] = []
  const seen = new Set<string>()

  for (const poly of polys) {
    const [x0, y0, x1, y1] = poly.bbox
    if (!Number.isFinite(x0) || x1 - x0 > 60000 || y1 - y0 > 60000) continue

    const colStart = Math.floor(x0 / CELL_WIDTH_M) - 1
    const colEnd = Math.ceil(x1 / CELL_WIDTH_M) + 1
    const rowStart = Math.floor(y0 / ROW_STEP_M) - 1
    const rowEnd = Math.ceil(y1 / ROW_STEP_M) + 1

    // 超大范围兜底（异常几何）
    if ((colEnd - colStart) * (rowEnd - rowStart) > 200000) continue

    for (let row = rowStart; row <= rowEnd; row++) {
      const offset = (row & 1) === 1 ? CELL_WIDTH_M / 2 : 0
      for (let col = colStart; col <= colEnd; col++) {
        const cx = col * CELL_WIDTH_M + offset
        const cy = row * ROW_STEP_M
        if (!pointInRings(poly.rings, cx, cy)) continue

        const id = `${col}:${row}`
        if (seen.has(id)) continue
        seen.add(id)

        // 米制 → 经纬度（GeoJSON 顺序 [lng, lat]）
        const ringLL = hexRingAt(cx, cy).map(([mx, my]) => [
          refLng + mx / kx,
          refLat + my / ky,
        ]) as [number, number][]

        out.push({
          cell: id,
          ring: ringLL,
          center: [refLng + cx / kx, refLat + cy / ky],
        })

        if (out.length >= HARD_MAX_CELLS) break
      }
      if (out.length >= HARD_MAX_CELLS) break
    }
  }

  if (cacheKey) {
    if (cache.size >= CACHE_MAX) cache.clear()
    cache.set(cacheKey, out)
  }
  return out
}

/** 格子数（信息栏显示用） */
export function countCells(hexes: HexCell[]): number {
  return hexes.length
}

export function clearHexCache() {
  cache.clear()
}
/* ══════════════════════════════════════════════════════════
   六边形格子 → 合并轮廓

   为什么需要这一步（踩过的坑）：
     高德 AMap.Polygon 的 path 传「多个环」时，**第 2 个及之后的环会被当作洞**，
     不是多个独立面。把几千个六边形塞进一个 path，结果只有第 1 个格子被填充，
     其余全变成镂空 → 地图上看起来"领地没画出来"（实际格数统计是对的）。

   做法：相邻格子共享的边互相抵消，剩下的边首尾相连成闭合轮廓。
   外轮廓与洞的走向天然相反，用带符号面积区分。
   ══════════════════════════════════════════════════════════ */

export type Outline = {
  /** 外轮廓 [lng, lat][] */
  outer: [number, number][]
  /** 洞（隐私区切掉的部分会造成这种环） */
  holes: [number, number][][]
}

type Pt = [number, number]

const r7 = (n: number) => Math.round(n * 1e7) / 1e7
const vkey = (p: Pt) => `${r7(p[0])},${r7(p[1])}`

/** 平面带符号面积（正=逆时针，负=顺时针）；只用于判断外环/洞 */
function signedArea(ring: Pt[]): number {
  let s = 0
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    s += a[0] * b[1] - b[0] * a[1]
  }
  return s / 2
}

/** 点是否在环内（射线法） */
function pointInRing(p: Pt, ring: Pt[]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside
    }
  }
  return inside
}

/**
 * 把六边形格子合并成一或多个闭合轮廓。
 * 相邻格子共享的边会互相抵消，只留外边界，绘制量从「几千个格子」降到「几个轮廓」。
 */
export function hexesToOutlines(hexes: HexCell[]): Outline[] {
  if (hexes.length === 0) return []

  // ── 1. 边抵消 ──
  const edges = new Map<string, { a: Pt; b: Pt }>()
  for (const h of hexes) {
    const ring = h.ring as Pt[]
    for (let i = 0; i < ring.length; i++) {
      const a: Pt = [r7(ring[i][0]), r7(ring[i][1])]
      const b: Pt = [r7(ring[(i + 1) % ring.length][0]), r7(ring[(i + 1) % ring.length][1])]
      const ka = vkey(a)
      const kb = vkey(b)
      const rev = `${kb}|${ka}`
      const fwd = `${ka}|${kb}`
      if (edges.has(rev)) {
        edges.delete(rev) // 共享边：两个格子都用过 → 内部边，抵消
      } else if (!edges.has(fwd)) {
        edges.set(fwd, { a, b })
      }
    }
  }

  // ── 2. 按起点串成闭合环 ──
  const byStart = new Map<string, { a: Pt; b: Pt }[]>()
  for (const e of edges.values()) {
    const k = vkey(e.a)
    const list = byStart.get(k)
    if (list) list.push(e)
    else byStart.set(k, [e])
  }

  const used = new Set<{ a: Pt; b: Pt }>()
  const rings: Pt[][] = []

  for (const start of edges.values()) {
    if (used.has(start)) continue
    const ring: Pt[] = []
    let cur = start
    let guard = 0
    while (cur && !used.has(cur) && guard++ < 100000) {
      used.add(cur)
      ring.push(cur.a)
      const nexts = byStart.get(vkey(cur.b))
      cur = nexts?.find(e => !used.has(e)) as any
    }
    if (ring.length >= 3) rings.push(ring)
  }

  // ── 3. 区分外轮廓 / 洞，并把洞归到包含它的外轮廓 ──
  const outers: Pt[][] = []
  const holes: Pt[][] = []
  for (const r of rings) {
    // 经纬度直接算面积：只关心符号，量级不重要
    if (signedArea(r) > 0) outers.push(r)
    else holes.push(r)
  }

  // 全部同向的极端情况（例如只有一个格子）→ 按面积最大的当外轮廓
  if (outers.length === 0 && holes.length > 0) {
    holes.sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)))
    outers.push(holes.shift()!)
  }

  const result: Outline[] = outers.map(o => ({ outer: o, holes: [] }))
  for (const h of holes) {
    const p = h[0]
    const owner = result.find(r => pointInRing(p, r.outer))
    if (owner) owner.holes.push(h)
    // 找不到归属的洞直接丢弃（比画错位置好）
  }

  return result
}
