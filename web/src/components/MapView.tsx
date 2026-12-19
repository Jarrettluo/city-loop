import { useCallback, useEffect, useRef, useState } from 'react'
import { polygonToHexCells, hexesToOutlines, type HexCell } from '../services/hexGrid'
import { toGcjLatLng, gcj02ToWgs84, needsGcj } from '../services/coord'
import { Icon } from './Icon'

export interface TerritoryShape {
  user_id: string
  color: string
  nickname: string
  area_m2: number
  geometry: any
  /** 首次占领时间（点击格子时显示） */
  firstClaimedAt?: string | null
  /** 最近更新时间 */
  updatedAt?: string | null
  /** 头像 URL，没有则用昵称首字 */
  avatarUrl?: string | null
}

interface Props {
  center: [number, number]
  zoom: number
  territories: TerritoryShape[]
  /**
   * 轨迹段（每条都是一段连续奔跑）。
   * ⚠️ 必须是多段：定位中断（锁屏/切后台/进隧道）后要断开，
   *    否则地图上会出现一条根本没跑过的直线。
   */
  trail: [number, number][][]
  preview: any | null
  selfId?: string | null
  follow: boolean
  focusSeq: number
  /** 点击定位时自增，触发平滑飞行 */
  flyToSeq?: number
  expanded: boolean
  onToggleExpand: () => void
  onTerritoryClick: (userId: string) => void
  onMapMove: (bbox: { minLng: number; minLat: number; maxLng: number; maxLat: number }, zoom: number) => void
  onLocate: () => void
  onInfo: () => void
  running: boolean
  district?: string | null
  selfLocation?: [number, number] | null
  clanTerritory?: { name: string; emoji: string; area_m2: number; geometry: any } | null
  territoriesInteractive?: boolean
  focusOffsetY?: number
}

/* ══════════════════════════════════════════════════════════
   底图：高德官方 JS API（矢量渲染）

   为什么从 Leaflet + 栅格瓦片换成官方 JS API：
   1. 栅格瓦片是「图片」，高分屏(Dpr=3)上必须放大 → 必然有锯齿/发虚，
      而且高德的高清瓦片(scl=2)竟然不带路名，只能叠两层拼，方案很别扭。
   2. 官方 JS API 是**矢量渲染**：要素按当前 DPR 实时绘制，
      文字是真正的字体渲染（带抗锯齿），地图放大到 18 级也不糊。
   3. 原生支持 GCJ-02、POI 层级自动取舍、平滑动画。
   ══════════════════════════════════════════════════════════ */

/**
 * 高德 key 从构建期环境变量注入（web/.env，不进仓库）。
 * ⚠️ 不要在这里写硬编码兜底值：
 *   - 轮换 key 必须改代码再发版，容易漏
 *   - 配置漏读时静默用旧 key，问题表现为「地图能看但配额莫名消耗」
 *   缺配置时直接报错，让问题在构建/首屏就暴露。
 */
const AMAP_KEY = import.meta.env.VITE_AMAP_KEY as string | undefined
const AMAP_SECURITY = import.meta.env.VITE_AMAP_SECURITY as string | undefined

if (!AMAP_KEY) {
  // 只在开发时大声提醒；生产构建缺 key 会在地图加载时报错，不会静默降级
  console.error('[MapView] 缺少 VITE_AMAP_KEY，请检查 web/.env（参考 .env.example）')
}

/**
 * 地图样式（可在高德控制台自定义后换成自己的 style id）
 *  ⚠️ 2026-12-19 实测局部对比度：light 0.9 > fresh 0.9 > normal 0.9 > whitesmoke 0.4
 *     whitesmoke 太白太平，看着像"糊了"，但其实是样式本身层次太弱 →
 *     换 light：浅灰底 + 建筑/道路细线分明，文字可读性最好，也不抢领地色块。
 *  light     → 浅灰清爽（当前默认）
 *  whitesmoke→ 冷白极简（对比太低，别用）
 *  normal    → 标准白底（彩色元素多，略抢领地色）
 *  darkblue  → 深蓝（夜间）
 */
const MAP_STYLE = import.meta.env.VITE_AMAP_MAPSTYLE ?? 'amap://styles/light'

/**
 * AMap 最大缩放上限。
 * ⚠️ 实测（2026-12-19）：矢量数据只到 z18，z19 仅剩河道、z20 几乎全空（无路网/建筑/标注）。
 * 所以这里锁 18——再放大就是一片空白，看着像坏了。
 */
const MAX_ZOOM = 18

/** 是否需要对底图做 GCJ-02 偏移（高德=要） */
const GCJ = needsGcj()

/**
 * WGS84 [lat,lng] → GCJ-02 [lng,lat]（AMap 要 lng,lat 顺序）
 *
 * ⚠️ 注意 toGcjLatLng 返回的是 **[lat, lng]**，别按 [lng, lat] 解构，
 *    否则经纬度互换 → 纬度变成 121 超出墨卡托极限被钳到 85.05，
 *    地图会跑到北极附近，视口查询全查不到数据（领地和头像都画不出来）。
 */
function toAmapLngLat(lat: number, lng: number): [number, number] {
  if (!GCJ) return [lng, lat]
  const [gLat, gLng] = toGcjLatLng(lat, lng)
  return [gLng, gLat]
}

/**
 * 把地图中心设到「让 target 落在画面上方 offsetRatio 处」。
 *
 * ⚠️ 为什么不用 setCenter + panBy 两步（用户反馈「点开跑地图会跳一下」）：
 *    panBy 造成的偏移会被下一次 setCenter 清掉（跑动中每次定位都在 setCenter），
 *    而 follow 效果又有 200ms 节流，于是表现为：
 *      先回正（偏移丢了）→ 再跳上去（下一拍补偏移）→ 肉眼就是顿一下。
 *    这里一次性算出「带偏移的中心点」，任何调用路径得到的结果完全相同，
 *    既不会累积（连点两次也不会偏两倍）也不会丢失。
 */
function applyFocus(
  m: any,
  AMap: any,
  target: [number, number],
  offsetRatio: number,
) {
  if (!m) return
  const size = m.getSize?.()
  const w = size?.getWidth?.() ?? 0
  const h = size?.getHeight?.() ?? 0

  // 没有偏移需求（或容器还没尺寸）就直接居中
  if (!offsetRatio || !w || !h) {
    m.setCenter(target)
    return
  }

  const px = m.lngLatToContainer?.(target)
  const c = m.getCenter?.()
  const cPx = c ? m.lngLatToContainer?.(c) : null
  if (!px || !cPx || !AMap?.Pixel) {
    m.setCenter(target)
    return
  }

  // 目标应从 px 移到 (w/2, h*(0.5-offsetRatio))；内容位移与中心位移相反
  const dx = w / 2 - px.x
  const dy = h * (0.5 - offsetRatio) - px.y
  const newCenter = m.containerToLngLat(new AMap.Pixel(cPx.x - dx, cPx.y - dy))
  if (newCenter) m.setCenter(newCenter)
  else m.setCenter(target)
}

/** HTML 转义 */
function escapeHtml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 占领时间 → 「今天 14:02」 */
function fmtClaimTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '时间未知'
  const now = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) return `今天 ${p(d.getHours())}:${p(d.getMinutes())}`
  const diffDays = Math.floor((now.getTime() - d.getTime()) / 86400000)
  if (diffDays === 1) return `昨天 ${p(d.getHours())}:${p(d.getMinutes())}`
  if (diffDays < 7) return `${diffDays} 天前`
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

/**
 * 领地的头像位置：只取「最大的一块连片领地」的重心。
 *
 * ⚠️ 不能简单平均所有格子：一个用户可能有好几块互不相连的地，
 *    取平均会落到这些地块之间的空地上 → 头像飘在地盘外面。
 */
function polygonCentroid(
  hexes: { cell: string; center: [number, number] }[],
): [number, number] | null {
  if (hexes.length === 0) return null
  if (hexes.length === 1) return hexes[0].center

  const byId = new Map<string, number>()
  hexes.forEach((h, i) => byId.set(h.cell, i))

  const key = (c: number, r: number) => `${c}:${r}`

  /** odd-r 布局的六个邻居 */
  const neighborsOf = (col: number, row: number): string[] => {
    const dq = (row & 1) === 1 ? 1 : -1
    return [
      key(col + 1, row),
      key(col - 1, row),
      key(col, row - 1),
      key(col + dq, row - 1),
      key(col, row + 1),
      key(col + dq, row + 1),
    ]
  }

  const visited = new Uint8Array(hexes.length)
  let bestCluster: number[] = []

  for (let i = 0; i < hexes.length; i++) {
    if (visited[i]) continue
    const stack = [i]
    visited[i] = 1
    const cluster: number[] = []
    while (stack.length) {
      const idx = stack.pop()!
      cluster.push(idx)
      const [cStr, rStr] = hexes[idx].cell.split(':')
      const col = Number(cStr)
      const row = Number(rStr)
      for (const nb of neighborsOf(col, row)) {
        const ni = byId.get(nb)
        if (ni !== undefined && !visited[ni]) {
          visited[ni] = 1
          stack.push(ni)
        }
      }
    }
    if (cluster.length > bestCluster.length) bestCluster = cluster
  }

  const use = bestCluster.length ? bestCluster : hexes.map((_, i) => i)
  let sx = 0
  let sy = 0
  for (const i of use) {
    sx += hexes[i].center[0]
    sy += hexes[i].center[1]
  }
  return [sx / use.length, sy / use.length]
}

/** 把 GeoJSON Polygon/MultiPolygon 的环递归取出 */
function extractRings(node: any, out: number[][][]): void {
  if (!Array.isArray(node) || node.length === 0) return
  if (typeof node[0]?.[0] === 'number') {
    out.push(node as number[][])
    return
  }
  for (const child of node) extractRings(child, out)
}

/* ────────── AMap 脚本加载（单例） ────────── */
let amapPromise: Promise<any> | null = null

function loadAMap(): Promise<any> {
  if ((window as any).AMap) return Promise.resolve((window as any).AMap)
  if (amapPromise) return amapPromise

  amapPromise = new Promise((resolve, reject) => {
    if (!AMAP_KEY) {
      reject(new Error('missing_vite_amap_key'))
      return
    }

    // ⚠️ 安全密钥必须在 loader.js 之前注入，否则高德会降级到 2D 栅格
    if (AMAP_SECURITY && !(window as any)._AMapSecurityConfig) {
      ;(window as any)._AMapSecurityConfig = { securityJsCode: AMAP_SECURITY }
    }

    const injectLoader = () => {
      if (!(window as any).AMapLoader) {
        const s = document.createElement('script')
        s.src = 'https://webapi.amap.com/loader.js'
        s.async = true
        s.onload = () => loadPlugins()
        s.onerror = () => reject(new Error('amap loader 加载失败'))
        document.head.appendChild(s)
      } else {
        loadPlugins()
      }
    }
    const loadPlugins = () => {
      const loader = (window as any).AMapLoader
      if (!loader) return reject(new Error('AMapLoader 不可用'))
      loader
        .load({ key: AMAP_KEY, version: '2.0', plugins: [] })
        .then((AMap: any) => resolve(AMap))
        .catch((e: any) => reject(e))
    }
    injectLoader()
  })
  return amapPromise
}

export default function MapView({
  center,
  zoom,
  territories,
  trail,
  preview,
  selfId,
  follow,
  focusSeq,
  flyToSeq,
  expanded,
  onToggleExpand,
  onTerritoryClick,
  onMapMove,
  onLocate,
  onInfo,
  running,
  district,
  selfLocation,
  clanTerritory,
  territoriesInteractive = true,
  focusOffsetY = 0,
}: Props) {
  const holder = useRef<HTMLDivElement>(null)
  const map = useRef<any>(null)
  const AMapRef = useRef<any>(null)
  /** 每个用户一个 Polygon（多环，比每格一个快很多） */
  /** 每个用户可能对应多个轮廓（不相连的领地），所以存数组 */
  const layers = useRef<Map<string, any[]>>(new Map())
  const trailLine = useRef<any[]>([])
  const previewGroup = useRef<any[]>([])
  const meMarker = useRef<any>(null)
  const clanPoly = useRef<any>(null)
  const avatarMarkers = useRef<Map<string, any>>(new Map())
  const infoWindow = useRef<any>(null)
  const centerRef = useRef(center)
  centerRef.current = center
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  /** 防止「跟随」与「用户手动拖动」打架 */
  const lastSelfMove = useRef(0)
  /** 地图是否 ready（AMap 异步加载 + complete 事件）。
   *  领地/头像/定位点等 effect 必须依赖它，否则在地图就绪前跑一次就再也不跑了。 */
  const [ready, setReady] = useState(false)

  /* ══════════ 初始化地图 ══════════ */
  useEffect(() => {
    let dead = false
    if (!holder.current || map.current) return

    loadAMap()
      .then(AMap => {
        if (dead || !holder.current) return
        AMapRef.current = AMap

        const c = toAmapLngLat(center[0], center[1])
        const m = new AMap.Map(holder.current, {
          zoom: Math.min(zoom, MAX_ZOOM),
          zooms: [2, MAX_ZOOM],
          center: c,
          viewMode: '2D',
          mapStyle: MAP_STYLE,
          // 背景 + 道路 + 建筑 + POI（POI 才有楼名/园区名，去掉会只剩路名很空）
          features: ['bg', 'road', 'building', 'point'],
          showLabel: true,
          resizeEnable: true,
          doubleClickZoom: true,
          dragEnable: true,
          zoomEnable: true,
          jogEnable: false,
          animateEnable: true,
        })
        map.current = m

        infoWindow.current = new AMap.InfoWindow({
          isCustom: false,
          offset: new AMap.Pixel(0, -10),
          closeWhenClickMap: true,
        })

        const emit = () => {
          if (dead) return
          const b = m.getBounds()
          if (!b) return
          const sw = b.getSouthWest()
          const ne = b.getNorthEast()
          if (GCJ) {
            const [w, s] = gcj02ToWgs84(sw.lng, sw.lat)
            const [e, n] = gcj02ToWgs84(ne.lng, ne.lat)
            onMapMove({ minLng: w, minLat: s, maxLng: e, maxLat: n }, m.getZoom())
          } else {
            onMapMove(
              { minLng: sw.lng, minLat: sw.lat, maxLng: ne.lng, maxLat: ne.lat },
              m.getZoom(),
            )
          }
        }

        m.on('complete', () => {
          if (dead) return
          ;(window as any).__clMap = m
          ;(window as any).__clAMap = AMap
          setReady(true)

          // ⚠️ 关键的竞态修复：
          // AMap 是异步加载的，等它 ready 时，GPS 可能已经先到了
          // （那时 focusSeq 的 effect 已经执行过，但 map.current 还是 null 被跳过）。
          // 所以这里必须主动把最新的 center 套上去，否则地图会一直停在默认中心。
          const c2 = centerRef.current
          if (Number.isFinite(c2[0]) && Number.isFinite(c2[1]) && (c2[0] !== 0 || c2[1] !== 0)) {
            const z2 = Math.min(Math.max(zoomRef.current, 3), MAX_ZOOM)
            m.setZoom(z2)
            // 与 focus/follow 同一套偏移计算，避免首帧位置和其他路径不一致
            applyFocus(m, AMap, toAmapLngLat(c2[0], c2[1]), focusOffsetY)
          }
          emit()
        })
        m.on('moveend', emit)
        m.on('zoomend', emit)

        const ro = new ResizeObserver(() => {
          if (!dead && m) m.resize()
        })
        if (holder.current) ro.observe(holder.current)
        ;(map.current as any).__ro = ro
      })
      .catch(err => {
        console.error('[MapView] AMap 初始化失败', err)
      })

    return () => {
      dead = true
      const m = map.current
      if (m) {
        m.__ro?.disconnect?.()
        m.destroy?.()
        map.current = null
      }
      layers.current.clear()
      avatarMarkers.current.clear()
      previewGroup.current = []
      trailLine.current = []
      meMarker.current = null
      clanPoly.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* ══════════ 尺寸变化（全屏切换） ══════════
   *
   * ⚠️ 用户反馈「点开跑地图会跳一下」的根因就在这：
   *   开跑会让地图卡片从 46vh（≈460px）变成全屏（≈844px）。
   *   而 focusOffsetY 是「按容器高度比例的像素偏移」，之前只在旧高度下算过一次，
   *   resize() 只重算地图瓦片，不会重算偏移 →
   *   实测差 125m（约 65px 的视觉错位），表现为画面猛地一顿。
   *
   *   修法：resize 之后用同样的 applyFocus 重新套一次偏移，
   *   保证任何容器尺寸下「目标点都稳定落在画面上方 1/3」。
   */
  useEffect(() => {
    const t = setTimeout(() => {
      const m = map.current
      if (!m) return
      m.resize?.()

      const AMap = AMapRef.current
      const c = centerRef.current
      if (AMap && focusOffsetY && Number.isFinite(c[0]) && Number.isFinite(c[1])) {
        applyFocus(m, AMap, toAmapLngLat(c[0], c[1]), focusOffsetY)
      }
    }, 220)
    return () => clearTimeout(t)
  }, [running, expanded, focusOffsetY])

  /* ══════════ 显式重新居中 ══════════
   *
   * ⚠️ 两个坑（用户反馈「点开跑地图会跳一下」）：
   *  1. 原来用 Math.max(m.getZoom(), 16) 强改缩放 —— 用户缩到 13 看整片领地，
   *     一点开跑就被拽回 16，视觉上就是"猛地一跳"。现在保持当前缩放，只挪中心。
   *  2. follow 模式（跑动中）每次 setCenter 后自己会补 panBy；
   *     这里再 panBy 一次 → 偏移叠加成 2 倍，地图"往下窜一截"。
   *     所以 follow 时这个 effect 不碰偏移，交给跟随逻辑统一处理。
   */
  useEffect(() => {
    const m = map.current
    const AMap = AMapRef.current
    if (!m || !AMap || focusSeq === 0) return
    const c = centerRef.current
    if (!Number.isFinite(c[0]) && !Number.isFinite(c[1])) return
    if (!Number.isFinite(c[0]) || !Number.isFinite(c[1])) return

    // 统一走 applyFocus：不管是不是 follow，结果都带同样的偏移
    applyFocus(m, AMap, toAmapLngLat(c[0], c[1]), focusOffsetY)
  }, [focusSeq, focusOffsetY])

  /* ══════════ 点定位：平滑飞过去 ══════════
   *
   * ⚠️ 必须和 focus / follow 用同一套 applyFocus：
   *   这里原来用 setZoomAndCenter + panBy，与另两条路径算出的中心点不同，
   *   表现在「首次定位飞过去」与「进入准备页重算」之间会有 ~25m 的来回微跳。
   *   现在三条路径共用同一个函数，结果完全一致。
   */
  useEffect(() => {
    const m = map.current
    const AMap = AMapRef.current
    if (!m || !AMap || !flyToSeq) return
    const c = centerRef.current
    if (!Number.isFinite(c[0]) || !Number.isFinite(c[1])) return

    applyFocus(m, AMap, toAmapLngLat(c[0], c[1]), focusOffsetY)
  }, [flyToSeq, focusOffsetY])

  /* ══════════ 跑动中跟随 ══════════ */
  useEffect(() => {
    const m = map.current
    if (!m || !follow) return
    if (!Number.isFinite(center[0]) || !Number.isFinite(center[1])) return
    if (center[0] === 0 && center[1] === 0) return
    const now = Date.now()
    // 200ms 内不重复设置，避免 GPS 抖动导致画面抖
    if (now - lastSelfMove.current < 200) return
    lastSelfMove.current = now

    const AMap = AMapRef.current
    if (!AMap) {
      m.setCenter(toAmapLngLat(center[0], center[1]))
      return
    }
    // 与 focus 用同一个函数：偏移恒定，不会因两条路径交替而抖动
    applyFocus(m, AMap, toAmapLngLat(center[0], center[1]), focusOffsetY)
  }, [center, follow, focusOffsetY])

  /* ══════════ 领地 → 六边形格 ══════════ */
  useEffect(() => {
    const m = map.current
    const AMap = AMapRef.current
    if (!m || !AMap) return

    const seen = new Set<string>()

    for (const t of territories) {
      seen.add(t.user_id)
      const hexes: HexCell[] = polygonToHexCells(
        t.geometry,
        t.area_m2,
        `${t.user_id}:${t.area_m2}`,
      )
      if (hexes.length === 0) continue

      /* ⚠️ 关键坑（踩过，别再改回去）：
         AMap.Polygon 的 path 传多个环时，**第 2 个及之后的环会被当作「洞」**，
         不是多个独立面。早期把几千个六边形直接塞进一个 path，
         结果只有第 1 个格子被填充，其余全变镂空 →
         信息栏显示「316 块」但地图上几乎看不到东西。

         正确做法：先把相邻格子合并成闭合轮廓（hexesToOutlines），
         每个轮廓单独一个 Polygon；同一个轮廓里的洞才放进同一个 path。 */
      const outlines = hexesToOutlines(hexes)

      const isSelf = t.user_id === selfId
      const style = {
        strokeColor: t.color,
        strokeWeight: 1,
        strokeOpacity: isSelf ? 0.95 : 0.8,
        fillColor: t.color,
        fillOpacity: isSelf ? 0.42 : 0.26,
        lineJoin: 'round' as const,
        // 开跑页关掉交互，避免误触
        bubble: territoriesInteractive,
        zIndex: isSelf ? 120 : 100,
      }

      // 每个用户可能有多个不相连的轮廓 → 存数组
      const prevPolys = layers.current.get(t.user_id) ?? []
      const nextPolys: any[] = []

      outlines.forEach((o, idx) => {
        // 第一个环是外轮廓，后面的都是洞（正是 AMap 期望的语义）
        const path = [o.outer, ...o.holes].map(ring =>
          ring.map(([lng, lat]) => toAmapLngLat(lat, lng)),
        )

        const existing = prevPolys[idx]
        if (existing) {
          existing.setOptions(style)
          existing.setPath(path)
          nextPolys.push(existing)
          return
        }

        const poly = new AMap.Polygon({ ...style, path })
        if (territoriesInteractive) {
          poly.on('click', (e: any) => {
            // 弹窗：谁、什么时候、多大
            if (infoWindow.current && e?.lnglat) {
              const when = t.firstClaimedAt ? fmtClaimTime(t.firstClaimedAt) : '时间未知'
              infoWindow.current.setContent(
                `<div class="terr-pop">` +
                  `<div class="terr-pop-row"><b>${escapeHtml(t.nickname)}</b> 的地盘</div>` +
                  `<div class="terr-pop-row terr-pop-sub">${when} 圈下</div>` +
                  `<div class="terr-pop-row terr-pop-sub">${(t.area_m2 / 10000).toFixed(2)} 万㎡</div>` +
                  `</div>`,
              )
              infoWindow.current.open(m, e.lnglat)
            }
            onTerritoryClick(t.user_id)
          })
        }
        poly.setMap(m)
        nextPolys.push(poly)
      })

      // 轮廓数变少时，把多余的图层摘掉
      for (let i = outlines.length; i < prevPolys.length; i++) {
        prevPolys[i]?.setMap?.(null)
      }
      layers.current.set(t.user_id, nextPolys)

      // ── 领地上方圆形头像（无头像用昵称首字）──
      if (territoriesInteractive) {
        const c = polygonCentroid(hexes)
        if (c) {
          const pos = toAmapLngLat(c[1], c[0])
          const initial = (t.nickname || '?').slice(0, 1)
          const inner = t.avatarUrl
            ? `<img src="${escapeHtml(t.avatarUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;display:block"/>`
            : escapeHtml(initial)
          const html =
            `<div class="terr-av" style="border-color:${t.color};background:${t.avatarUrl ? '#fff' : t.color}">${inner}</div>`

          const prev = avatarMarkers.current.get(t.user_id)
          if (prev) {
            prev.setPosition(pos)
            prev.setContent(html)
          } else {
            const mk = new AMap.Marker({
              position: pos,
              content: html,
              offset: new AMap.Pixel(-15, -15),
              zIndex: 200,
              bubble: false,
            })
            mk.setMap(m)
            avatarMarkers.current.set(t.user_id, mk)
          }
        }
      }
    }

    // 清理已消失的
    for (const [id, polys] of layers.current) {
      if (!seen.has(id)) {
        polys.forEach(p => p?.setMap?.(null))
        layers.current.delete(id)
      }
    }
    for (const [id, mk] of avatarMarkers.current) {
      if (!seen.has(id) || !territoriesInteractive) {
        mk.setMap(null)
        avatarMarkers.current.delete(id)
      }
    }
  }, [territories, selfId, onTerritoryClick, territoriesInteractive])

  /* ══════════ 跑步轨迹 ══════════ */
  useEffect(() => {
    const m = map.current
    const AMap = AMapRef.current
    if (!m || !AMap) return

    const prev: any[] = trailLine.current ?? []
    const next: any[] = []

    trail.forEach((seg, idx) => {
      const path = seg.map(([lat, lng]) => toAmapLngLat(lat, lng))
      const line = prev[idx]
      if (line) {
        line.setPath(path)
        next.push(line)
        return
      }
      const created = new AMap.Polyline({
        path,
        strokeColor: '#11b3c9',
        strokeWeight: 4.5,
        strokeOpacity: 0.95,
        lineJoin: 'round',
        lineCap: 'round',
        zIndex: 150,
      })
      created.setMap(m)
      next.push(created)
    })

    // 段数变少（很少见：只有重置时）→ 把多余的线摘掉
    for (let i = trail.length; i < prev.length; i++) {
      prev[i]?.setMap?.(null)
    }
    trailLine.current = next
  }, [trail])

  /* ══════════ 闭环预览（绿色格子） ══════════ */
  useEffect(() => {
    const m = map.current
    const AMap = AMapRef.current
    if (!m || !AMap) return

    // 先清掉旧的
    for (const p of previewGroup.current) p.setMap(null)
    previewGroup.current = []

    if (!preview) return

    const geom = preview.geometry ?? preview
    const hexes = polygonToHexCells(geom, 0, undefined)
    if (hexes.length === 0) return

    if (hexes.length === 1) {
      const path = hexes[0].ring.map(([lng, lat]) => toAmapLngLat(lat, lng))
      const p = new AMap.Polygon({
        path,
        strokeColor: '#21b573',
        strokeWeight: 1.4,
        strokeStyle: 'dashed',
        fillColor: '#3ddc97',
        fillOpacity: 0.45,
        zIndex: 160,
      })
      p.setMap(m)
      previewGroup.current.push(p)
    } else {
      // 多个格子合成一个多环 Polygon，性能更好
      const path = hexes.map(h => h.ring.map(([lng, lat]) => toAmapLngLat(lat, lng)))
      const p = new AMap.Polygon({
        path,
        strokeColor: '#21b573',
        strokeWeight: 1.4,
        strokeStyle: 'dashed',
        fillColor: '#3ddc97',
        fillOpacity: 0.45,
        zIndex: 160,
      })
      p.setMap(m)
      previewGroup.current.push(p)
    }
  }, [preview])

  /* ══════════ 当前位置圆点 ══════════ */
  useEffect(() => {
    const m = map.current
    const AMap = AMapRef.current
    if (!m || !AMap) return

    if (!selfLocation) {
      if (meMarker.current) {
        meMarker.current.setMap(null)
        meMarker.current = null
      }
      return
    }

    const [lat, lng] = selfLocation
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return
    const pos = toAmapLngLat(lat, lng)

    if (meMarker.current) {
      meMarker.current.setPosition(pos)
    } else {
      const html =
        '<div class="me-dot-wrap"><span class="me-dot-ring"></span><span class="me-dot-core"></span></div>'
      const mk = new AMap.Marker({
        position: pos,
        content: html,
        offset: new AMap.Pixel(-13, -13),
        zIndex: 300,
        bubble: false,
      })
      mk.setMap(m)
      meMarker.current = mk
    }
  }, [selfLocation, ready])

  /* ══════════ 跑团势力范围（橙色虚线） ══════════ */
  useEffect(() => {
    const m = map.current
    const AMap = AMapRef.current
    if (!m || !AMap) return

    if (!clanTerritory?.geometry) {
      if (clanPoly.current) {
        clanPoly.current.setMap(null)
        clanPoly.current = null
      }
      return
    }

    const rings: number[][][] = []
    extractRings(clanTerritory.geometry.coordinates, rings)
    if (rings.length === 0) return

    const path = rings.map(r => r.map(([lng, lat]) => toAmapLngLat(lat, lng)))

    if (clanPoly.current) {
      clanPoly.current.setPath(path)
    } else {
      const poly = new AMap.Polygon({
        path,
        strokeColor: '#f59e0b',
        strokeWeight: 3,
        strokeOpacity: 0.9,
        strokeStyle: 'dashed',
        fillOpacity: 0,
        zIndex: 140,
        bubble: false,
      })
      poly.setMap(m)
      clanPoly.current = poly
    }
  }, [clanTerritory])

  /* ══════════ 渲染 ══════════ */
  return (
    <>
      <div ref={holder} style={{ position: 'absolute', inset: 0 }} />

      {/* 地图顶部浮层（准备页/跑动中隐藏） */}
      {!running && (
        <div className="map-top">
          <button
            className="map-icon-btn"
            onClick={onToggleExpand}
            aria-label={expanded ? '退出全屏' : '全屏查看'}
          >
            {expanded ? <Icon.Collapse /> : <Icon.Expand />}
          </button>
          <span style={{ flex: 1 }} />
          <span className="map-pill">
            {district ?? '跑团领地'} <span className="caret">⌄</span>
          </span>
        </div>
      )}

      {/* 地图右侧按钮（准备页/跑动中隐藏） */}
      {!running && (
        <div className="map-right">
          <button className="map-icon-btn" onClick={onInfo} aria-label="说明">
            <Icon.Info />
          </button>
          <button className="map-icon-btn" onClick={onLocate} aria-label="复位">
            <Icon.Locate />
          </button>
        </div>
      )}
    </>
  )
}