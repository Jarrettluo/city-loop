import { useCallback, useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { polygonToHexCells, type HexCell } from '../services/hexGrid'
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
  trail: [number, number][]
  preview: any | null
  selfId?: string | null
  follow: boolean
  focusSeq: number
  /** 点击定位时自增，触发平滑飞行（flyTo） */
  flyToSeq?: number
  expanded: boolean
  onToggleExpand: () => void
  onTerritoryClick: (userId: string) => void
  onMapMove: (bbox: { minLng: number; minLat: number; maxLng: number; maxLat: number }, zoom: number) => void
  onLocate: () => void
  onInfo: () => void
  running: boolean
  /** 当前区县名，例如「双流区」；为空则显示默认文案 */
  district?: string | null
  /** 当前位置（用于「核对位置是否正确」的圆点标记）；null 表示不显示 */
  selfLocation?: [number, number] | null
  /** 我的跑团地盘（全体成员领地的并集）；用来显示"我们队占的这一片" */
  clanTerritory?: { name: string; emoji: string; area_m2: number; geometry: any } | null
  /** 领地格子是否可点击/有 tooltip（开跑页要关掉，避免误触） */
  territoriesInteractive?: boolean
  /** 视觉重心上移比例：0=居中，0.17≈上移画布高度的 17%（约 1/3 处观感） */
  focusOffsetY?: number
}

/**
 * 底图：高德（AMap）标准路网瓦片
 *
 * 为什么用高德：
 *  - 国内可用性最好、路网/POI 最全，且中文标注是原生的
 *  - 栅格瓦片接口 webrd 不需要 Key 就能拉（Key 用于 JS API，见 .env 里的 VITE_AMAP_KEY）
 *
 * ⚠️ 高德用 GCJ-02 坐标系，而我们的数据是 WGS84 →
 *    所有要画到地图上的点/线/面都必须先过 toGcjLatLng / ringToGcj，
 *    否则在中国大陆会偏 300~600 米。
 * ⚠️ 实测高德栅格瓦片最高只到 z18（z19 返回空图），所以 maxZoom 设 18。
 */
const AMAP_KEY = import.meta.env.VITE_AMAP_KEY ?? '1cd62ca611c0ade3dd55ddfe3dcf070c'

/**
 * 高德瓦片参数说明（这几个是解决"模糊"的关键）：
 *  - scl=2 → 返回 512×512 的高清瓦片（默认 scl=1 只有 256×256，在高分屏上必然糊）
 *  - style=9 → 浅灰底 + 土黄主路，低饱和克制，叠彩色领地不打架
 *  - size=1 → 标准尺寸
 *  - wprd 域名支持 scl=2；webrd 只吃 scl=1
 */
const AMAP_STYLE = import.meta.env.VITE_AMAP_STYLE ?? '9'
const AMAP_SCL = import.meta.env.VITE_AMAP_SCL ?? '2'

/**
 * 高德把「高清路网」和「文字标注」拆成了两个接口：
 *  - wprd  → 完整底图（含路网），scl=2 时是 512px 高清，但**没有任何文字标注**
 *  - webst → 只有标注（路名/POI），scl=2 也是 512px，且是 **RGBA 透明层**
 *
 * 所以要"又清晰又有路名"，必须两层叠：
 *   底层 wprd(scl=2) 高清路网  +  上层 webst(scl=2) 透明标注
 * 只请求一层的话，要么糊（scl=1 的 256px），要么没有路名（scl=2 无标注）。
 */
const AMAP_BASE_URL =
  import.meta.env.VITE_TILE_URL ??
  `https://wprd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scl=${AMAP_SCL}&style=${AMAP_STYLE}&x={x}&y={y}&z={z}`

/**
 * 标注层（透明底，只带文字和图标）
 *
 * ⚠️ 实测结果（这层很容易配错）：
 *   webst style=8 → RGBA 真透明层（scl=2 时 512px、81.9% 透明、含路名）
 *   webst style=7 → 100% 不透明的整幅底图（没有透明通道）
 *   webst style=9 → 同样 100% 不透明
 * 所以标注层必须**固定用 style=8**，不能跟着底图的 style 走，
 * 否则会糊上一张不透明的图，把高清底图和领地一起盖掉。
 */
const AMAP_LABEL_STYLE = '8'
/**
 * 标注层同样用 scl=2（512px 图像塞进 256 CSS px 的槽位）。
 *
 * ⚠️ 这里 scl 必须是 1，不能用 2：
 *    实测高德 scl=2 的标注瓦片**完全没有文字**（同一位置 scl=1 有
 *    "万源路/宜山路/合川路/字节跳动" 等几十个标注，scl=2 是一片空白）。
 *    所以文字只能从 scl=1 拿。
 *
 * 拿 scl=1 又要不糊，用 tileSize:128 + zoomOffset:1：
 *    显示 z 级时去请求 z+1 的瓦片（内容更细），
 *    256px 图像只占 128 CSS px → DPR3 下拉伸 1.5 倍（而不是 3 倍）。
 */
const AMAP_LABEL_URL = `https://webst0{s}.is.autonavi.com/appmaptile?style=${AMAP_LABEL_STYLE}&scl=1&x={x}&y={y}&z={z}`

/** 用户自定义瓦片源时（VITE_TILE_URL），只用单层，不叠标注 */
const USE_CUSTOM_TILE = Boolean(import.meta.env.VITE_TILE_URL)

const TILE_OPTS = {
  subdomains: ['1', '2', '3', '4'] as string[],
  maxZoom: 18,
  maxNativeZoom: 18,
  // 512px 瓦片按 256 铺，高分屏上就是 2 倍图 → 清晰
  tileSize: 256,
  zoomOffset: 0,
  detectRetina: false,
  attribution: '&copy; <a href="https://www.amap.com/">高德地图</a> · GCJ-02',
}

/** 是否需要对底图做 GCJ-02 偏移（高德=要，换成 OSM 时可置 VITE_BASEMAP_GCJ=0 关掉） */
const GCJ = needsGcj()

/** WGS84 [lat,lng] → 底图所需坐标系 [lat,lng] */
function mapLatLng(lat: number, lng: number): [number, number] {
  return GCJ ? toGcjLatLng(lat, lng) : [lat, lng]
}

/** HTML 转义（popup 里拼接昵称，防注入） */
function escapeHtml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 占领时间 → 「今天 14:02」「12月18日」这种人话 */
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
 * 领地的头像位置（只取「最大的一块连片领地」的重心）。
 *
 * ⚠️ 不能简单平均所有格子：一个用户可能有好几块互不相连的地
 *    （跑了几次、分散在城里各处），把所有格心取平均会落到
 *    这些地块之间的空地上 —— 表现就是"头像偏移严重、飘在地盘外面"。
 *
 * 做法：按网格相邻关系做连通聚类，取格数最多的那一簇，再算它的重心。
 * 这样头像一定落在最大那块地盘的里面。
 */
function polygonCentroid(
  hexes: { cell: string; center: [number, number] }[],
): [number, number] | null {
  if (hexes.length === 0) return null
  if (hexes.length === 1) return hexes[0].center

  // cell id 形如 "col:row"，用它算相邻关系（pointy-top 蜂窝：奇偶行错半格）
  const byId = new Map<string, number>()
  hexes.forEach((h, i) => byId.set(h.cell, i))

  const key = (c: number, r: number) => `${c}:${r}`

  /**
   * 六个邻居的键（odd-r 布局：奇数行整体右移半格，与 hexGrid 的生成逻辑一致）
   *   even row: E/W + NE/NW/SE/SW 都在同一列或左一列
   *   odd  row: E/W + NE/NW/SE/SW 在同列或右一列
   */
  const neighborsOf = (col: number, row: number): string[] => {
    const odd = (row & 1) === 1
    const dq = odd ? 1 : -1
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

/**
 * 格子样式：
 *  - 描边统一 1px（1px 以上在格密集时会糊成一片）
 *  - 自己的地盘填充更实，别人的更淡
 *  - 不再用虚线：1px 的虚线在手机上看着像噪点
 */
function hexStyle(color: string, isSelf: boolean): L.PathOptions {
  return {
    color,
    weight: 1,
    opacity: isSelf ? 0.95 : 0.8,
    fillColor: color,
    fillOpacity: isSelf ? 0.42 : 0.26,
    lineJoin: 'round',
  }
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
  const map = useRef<L.Map | null>(null)
  /** 每个用户一个图层（多环 MultiPolygon，比每格一个图层快很多） */
  const layers = useRef<Map<string, L.Polygon>>(new Map())
  const trailLayer = useRef<L.Polyline | null>(null)
  const previewLayer = useRef<L.LayerGroup | null>(null)
  const meMarker = useRef<L.Marker | null>(null)
  const clanLayer = useRef<L.Polygon | null>(null)
  /** 每个领地上方的圆形头像标记 */
  const avatarMarkers = useRef<Map<string, L.Marker>>(new Map())
  const centerRef = useRef(center)
  centerRef.current = center

  // 初始化地图
  useEffect(() => {
    if (!holder.current || map.current) return
    const m = L.map(holder.current, {
      center,
      zoom,
      zoomControl: false,
      attributionControl: true,
      // 六边形格子数量可能上千，用 Canvas 渲染比 SVG 快很多
      preferCanvas: true,
    })
    // ① 底层：高清路网（无文字）
    L.tileLayer(AMAP_BASE_URL, TILE_OPTS as any).addTo(m)
    // ② 上层：透明标注层（路名/POI），两层都 512px 所以不会糊
    if (!USE_CUSTOM_TILE) {
      // 标注层放在 tilePane 里、比底图高一点：
      // 这样路名可见，但不会盖住领地格子（领地画在 overlayPane）
      //
      // ⚠️ 关键技巧：tileSize:128 + zoomOffset:1
      //    这样显示 z 级时会去请求 z+1 的标注瓦片，256px 图像只占 128 CSS px，
      //    在 DPR=3 屏幕上拉伸比例从 3.0x 降到 1.5x → 文字明显更干净。
      //    代价：标注密度变高（会显示楼栋号等细碎 POI）。
      //    maxNativeZoom 必须设 17：offset+1 后最高只请求到 z18（高德 z19 是空图）。
      L.tileLayer(AMAP_LABEL_URL, {
        subdomains: ['1', '2', '3', '4'] as string[],
        tileSize: 128,
        zoomOffset: 1,
        maxZoom: 18,
        maxNativeZoom: 17,
        attribution: '',
        pane: 'tilePane',
        zIndex: 2,
      } as any).addTo(m)
    }
    L.control.zoom({ position: 'topright' }).addTo(m)

    const emit = () => {
      const b = m.getBounds()
      // ⚠️ 地图 bounds 是底图坐标系（高德=GCJ-02），数据库存的是 WGS84
      //    → 必须反算回去，否则查的是"偏移了 500 米"的那块区域，领地对不上
      if (GCJ) {
        const [w, s] = gcj02ToWgs84(b.getWest(), b.getSouth())
        const [e, n] = gcj02ToWgs84(b.getEast(), b.getNorth())
        onMapMove({ minLng: w, minLat: s, maxLng: e, maxLat: n }, m.getZoom())
      } else {
        onMapMove(
          { minLng: b.getWest(), minLat: b.getSouth(), maxLng: b.getEast(), maxLat: b.getNorth() },
          m.getZoom(),
        )
      }
    }
    m.whenReady(emit)
    m.on('moveend', emit)
    m.on('zoomend', emit)

    map.current = m
    // 调试/自动化测试用：暴露实例，便于反查坐标是否与底图对齐
    // （只读引用，不影响运行时行为）
    ;(window as any).__clMap = m
    // 容器尺寸变化（卡片高度动画）后需要重新计算
    const ro = new ResizeObserver(() => m.invalidateSize())
    ro.observe(holder.current)

    return () => {
      ro.disconnect()
      m.remove()
      map.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 运行时切换全屏时，尺寸变化后重新布局
  useEffect(() => {
    const m = map.current
    if (!m) return
    const t = setTimeout(() => m.invalidateSize(), 220)
    return () => clearTimeout(t)
  }, [running, expanded])

  /**
   * 把目标点从画面正中抬到 focusOffsetY 高度的位置。
   * Leaflet 的 panBy 是移动地图内容，所以要往上抬 → y 取负值。
   */
  const liftFocus = useCallback(
    (m: L.Map) => {
      if (!focusOffsetY) return
      const size = m.getSize()
      const h = size?.y ?? 0
      // ⚠️ 地图在 display:none（切到排行榜/我的等页面）时 getSize() 是 0，
      //    继续 panBy 会算出 NaN → Leaflet 抛 "Invalid LatLng object: (NaN, NaN)"
      //    整个 React 树挂掉，表现为"点其他按钮不生效"。所以这里必须挡掉。
      if (!Number.isFinite(h) || h <= 0) return
      // `_loaded` 是 Leaflet 的私有标记，类型定义里没有 → 断言后访问
      if (!(m as any)._loaded) return
      // panBy 的 offset 加在"视图中心"上：中心南移 h*offset →
      // 同一个点会出现在屏幕上方 h*offset 处（即从正中抬到约 1/3 高度）
      m.panBy([0, h * focusOffsetY], { animate: false })
    },
    [focusOffsetY],
  )

  // 显式重新居中（进入页面/开跑时）
  useEffect(() => {
    const m = map.current
    if (!m || focusSeq === 0) return
    const c = centerRef.current
    if (!Number.isFinite(c[0]) || !Number.isFinite(c[1])) return
    const size = m.getSize()
    if (!size || size.y <= 0) return
    m.setView(mapLatLng(c[0], c[1]), Math.max(m.getZoom(), 16), { animate: true })
    liftFocus(m)
  }, [focusSeq, liftFocus])

  // 点击定位：平滑飞行过去，落点同样抬到上方 1/3
  useEffect(() => {
    const m = map.current
    if (!m || !flyToSeq) return
    const c = centerRef.current
    if (!Number.isFinite(c[0]) || !Number.isFinite(c[1])) return
    const size = m.getSize()
    if (!size || size.y <= 0) return
    m.flyTo(mapLatLng(c[0], c[1]), Math.max(m.getZoom(), 16), {
      duration: 0.9,
      easeLinearity: 0.25,
    })
    // 等飞行动画结束再抬（飞行中 panBy 会打架）
    const t = setTimeout(() => liftFocus(m), 950)
    return () => clearTimeout(t)
  }, [flyToSeq, liftFocus])

  // 跑动中跟随
  // ⚠️ 必须同样抬升 focusOffsetY，否则每个 GPS 点重新居中会把
  // 「定位点在上方 1/3」的效果冲掉（定位点又回到画面正中）
  useEffect(() => {
    const m = map.current
    if (!m || !follow) return
    if (!Number.isFinite(center[0]) || !Number.isFinite(center[1])) return
    if (center[0] === 0 && center[1] === 0) return
    const size = m.getSize()
    if (!size || size.y <= 0) return
    m.setView(mapLatLng(center[0], center[1]), m.getZoom(), { animate: false })
    liftFocus(m)
  }, [center, follow, liftFocus])

  // 领地 → 六边形格（每用户合成一个 MultiPolygon 图层）
  useEffect(() => {
    const m = map.current
    if (!m) return

    const seen = new Set<string>()
    for (const t of territories) {
      seen.add(t.user_id)
      const hexes: HexCell[] = polygonToHexCells(
        t.geometry,
        t.area_m2,
        `${t.user_id}:${t.area_m2}`,
      )
      if (hexes.length === 0) continue

      // Leaflet 多面：[[[ring1]], [[ring2]], ...]，一次画完，避免上千个独立图层
      const multi = hexes.map(h => {
        const ring = h.ring.map(([lng, lat]) => mapLatLng(lat, lng))
        return [ring]
      })

      const style = hexStyle(t.color, t.user_id === selfId)
      const existing = layers.current.get(t.user_id)

      if (existing) {
        existing.setStyle(style)
        existing.setLatLngs(multi as any)
        // Canvas 渲染器在事件触发时才读 options.interactive，改这里即可生效
        existing.options.interactive = territoriesInteractive
        if (!territoriesInteractive) existing.unbindTooltip()
      } else {
        const poly = L.polygon(multi as any, {
          ...style,
          // 开跑页关掉交互：手指点地图不会误触到领地
          interactive: territoriesInteractive,
        })
        if (territoriesInteractive) {
          // 点击格子 → 弹窗显示「谁、什么时候占的、多大」
          const when = t.firstClaimedAt ? fmtClaimTime(t.firstClaimedAt) : '时间未知'
          const areaTxt = (t.area_m2 / 10000).toFixed(2)
          poly.bindPopup(
            `<div class="terr-pop">` +
              `<div class="terr-pop-row"><b>${escapeHtml(t.nickname)}</b> 的地盘</div>` +
              `<div class="terr-pop-row terr-pop-sub">${when} 圈下</div>` +
              `<div class="terr-pop-row terr-pop-sub">${areaTxt} 万㎡</div>` +
              `</div>`,
            { closeButton: false, offset: [0, -6], className: 'terr-popup' },
          )
          poly.on('click', () => onTerritoryClick(t.user_id))
        }
        poly.addTo(m)
        layers.current.set(t.user_id, poly)
      }

      // ── 领地上方放一个圆形头像（无头像用昵称首字）──
      if (territoriesInteractive) {
        const c = polygonCentroid(hexes)
        if (c) {
          const pos = mapLatLng(c[1], c[0])
          const initial = (t.nickname || '?').slice(0, 1)
          const html = t.avatarUrl
            ? `<span class="terr-av" style="border-color:${t.color}"><img src="${escapeHtml(t.avatarUrl)}" alt="" /></span>`
            : `<span class="terr-av" style="border-color:${t.color};background:${t.color}">${escapeHtml(initial)}</span>`

          const icon = L.divIcon({
            className: 'terr-av-wrap',
            html,
            iconSize: [30, 30],
            iconAnchor: [15, 15],
          })

          const prev = avatarMarkers.current.get(t.user_id)
          if (prev) {
            prev.setLatLng(pos)
            prev.setIcon(icon)
          } else {
            const mk = L.marker(pos, { icon, interactive: false, keyboard: false, zIndexOffset: 500 })
            mk.addTo(m)
            avatarMarkers.current.set(t.user_id, mk)
          }
        }
      }
    }

    for (const [id, layer] of layers.current) {
      if (!seen.has(id)) {
        layer.remove()
        layers.current.delete(id)
      }
    }
    // 清掉已消失领地的头像
    for (const [id, mk] of avatarMarkers.current) {
      if (!seen.has(id) || !territoriesInteractive) {
        mk.remove()
        avatarMarkers.current.delete(id)
      }
    }
  }, [territories, selfId, onTerritoryClick, territoriesInteractive])

  // 轨迹
  useEffect(() => {
    const m = map.current
    if (!m) return
    if (!trailLayer.current) {
      trailLayer.current = L.polyline([], {
        color: '#11b3c9',
        weight: 4.5,
        opacity: 0.95,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(m)
    }
    trailLayer.current.setLatLngs(trail.map(([lat, lng]) => mapLatLng(lat, lng)))
  }, [trail])

  // 闭环预览（同样画成格子，保持视觉一致）
  useEffect(() => {
    const m = map.current
    if (!m) return
    if (previewLayer.current) {
      previewLayer.current.remove()
      previewLayer.current = null
    }
    if (!preview) return

    const g = L.layerGroup().addTo(m)
    const geom = preview.geometry ?? preview
    const hexes = polygonToHexCells(geom, 0, undefined)
    if (hexes.length > 0) {
      for (const h of hexes) {
        // GeoJSON [lng, lat] → Leaflet [lat, lng]
        const latlngs = h.ring.map(([lng, lat]) => mapLatLng(lat, lng))
        L.polygon(latlngs, {
          color: '#21b573',
          weight: 1.4,
          fillColor: '#3ddc97',
          fillOpacity: 0.45,
          dashArray: '5 3',
        }).addTo(g)
      }
    } else {
      // 格子生成失败时退回原始多边形
      L.geoJSON(preview, {
        style: {
          color: '#21b573',
          weight: 2,
          fillColor: '#3ddc97',
          fillOpacity: 0.3,
          dashArray: '6 4',
        },
      }).addTo(g)
    }
    previewLayer.current = g
  }, [preview])

  // 当前位置圆点（准备页用来核对定位是否准确）
  useEffect(() => {
    const m = map.current
    if (!m) return

    if (!selfLocation) {
      if (meMarker.current) {
        meMarker.current.remove()
        meMarker.current = null
      }
      return
    }

    const [lat, lng] = selfLocation
    const icon = L.divIcon({
      className: 'me-dot-wrap',
      html: '<span class="me-dot-ring"></span><span class="me-dot-core"></span>',
      iconSize: [22, 22],
      iconAnchor: [11, 11],
    })

    const pos = mapLatLng(lat, lng)
    if (meMarker.current) {
      meMarker.current.setLatLng(pos)
    } else {
      meMarker.current = L.marker(pos, {
        icon,
        interactive: false,
        keyboard: false,
        zIndexOffset: 1000,
      }).addTo(m)
    }
  }, [selfLocation])

  // 跑团地盘：成员领地的并集轮廓，用虚线粗描边表示"我们队的势力范围"
  useEffect(() => {
    const m = map.current
    if (!m) return

    if (!clanTerritory?.geometry) {
      if (clanLayer.current) {
        clanLayer.current.remove()
        clanLayer.current = null
      }
      return
    }

    // 沿多边形外环描边即可（不需要铺满，避免盖住成员各自的地盘颜色）
    const rings: [number, number][][] = []
    const pushRing = (ring: number[][]) => {
      rings.push(ring.map(([lng, lat]) => mapLatLng(lat, lng)))
    }
    const g = clanTerritory.geometry
    if (g.type === 'Polygon') {
      g.coordinates.forEach(pushRing)
    } else if (g.type === 'MultiPolygon') {
      g.coordinates.forEach((poly: number[][][]) => poly.forEach(pushRing))
    }

    const style: L.PathOptions = {
      color: '#f59e0b',
      weight: 3,
      opacity: 0.9,
      fillOpacity: 0,
      dashArray: '10 6',
      lineCap: 'round',
    }

    if (clanLayer.current) {
      clanLayer.current.setStyle(style)
      clanLayer.current.setLatLngs(rings as any)
    } else {
      clanLayer.current = L.polygon(rings as any, style).addTo(m)
      clanLayer.current.bindTooltip(
        `${clanTerritory.emoji} ${clanTerritory.name}的势力范围 · ${(clanTerritory.area_m2 / 10000).toFixed(2)} 万㎡`,
        { sticky: true, direction: 'top' },
      )
    }
  }, [clanTerritory])

  return (
    <>
      <div ref={holder} style={{ position: 'absolute', inset: 0 }} />

      {/* 地图顶部浮层（准备页/跑动中隐藏，保持地图纯净） */}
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