/**
 * 跑步轨迹预览 / 回放
 *
 * 用法：
 *   <TrackPreview track={geojson} color="#11b3c9" />
 *   - geojson 可以是 LineString 或 MultiLineString（定位断点后是多段）
 *
 * 设计要点：
 *  1. 每条轨迹段单独一条折线 —— MultiLineString 若拼成一条会画出断点直线
 *  2. 只读：不加载领地、不显示定位点，纯粹「这次跑了哪条路」
 *  3. 自适应视野：按轨迹 bbox 自动 fitView，短距离不会被缩得看不见
 *  4. 轨迹可能是 WGS84 → 需要转 GCJ-02 才能对齐高德底图
 */
import { useEffect, useRef } from 'react'
import { loadAMap, MAX_ZOOM, MAP_STYLE } from '../services/amap'
import { toGcjLatLng, needsGcj } from '../services/coord'

const GCJ = needsGcj()

function toAmapLngLat(lat: number, lng: number): [number, number] {
  if (!GCJ) return [lng, lat]
  const [gLat, gLng] = toGcjLatLng(lat, lng)
  return [gLng, gLat]
}

/** 从 GeoJSON 轨迹里取出所有线段（兼容旧的单段 LineString） */
export function trackToSegments(track: any): [number, number][][] {
  if (!track) return []
  const type = track.type
  const coords = track.coordinates
  if (!Array.isArray(coords)) return []

  const isPair = (p: any) => Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number'

  if (type === 'LineString' && coords.every(isPair)) {
    // GeoJSON 是 [lng, lat]，组件内部用 [lat, lng] 方便对等高德
    return [coords.map((c: number[]) => [c[1], c[0]] as [number, number])]
  }
  if (type === 'MultiLineString') {
    return coords
      .filter((seg: any) => Array.isArray(seg) && seg.length >= 2)
      .map((seg: number[][]) => seg.map(c => [c[1], c[0]] as [number, number]))
  }
  return []
}

interface Props {
  /** GeoJSON 轨迹（LineString / MultiLineString） */
  track: any
  /** 线条颜色，默认与跑步 HUD 一致 */
  color?: string
  /** 高度，默认 200px */
  height?: number
  className?: string
}

export default function TrackPreview({ track, color = '#11b3c9', height = 200, className }: Props) {
  const holder = useRef<HTMLDivElement>(null)
  const mapRef = useRef<any>(null)

  useEffect(() => {
    const segments = trackToSegments(track)
    if (!holder.current || segments.length === 0) return

    let dead = false
    mapRef.current?.destroy?.()
    mapRef.current = null

    const allPts = segments.flat()
    if (allPts.length === 0) return

    // 先用轨迹中心开图，再 fitView 到实际范围
    const mid = allPts[Math.floor(allPts.length / 2)]

    loadAMap()
      .then(AMap => {
        if (dead || !holder.current) return

        const map = new AMap.Map(holder.current, {
          zoom: 16,
          zooms: [2, MAX_ZOOM],
          center: toAmapLngLat(mid[0], mid[1]),
          viewMode: '2D',
          mapStyle: MAP_STYLE,
          // 轨迹回放不需要 POI 详情，只要底图和路网，避免视觉噪音
          features: ['bg', 'road', 'building'],
          // 只读地图：禁掉双击缩放容易误触的交互
          doubleClickZoom: false,
        })
        mapRef.current = map

        segments.forEach(seg => {
          if (seg.length < 2) return
          const path = seg.map(([lat, lng]) => toAmapLngLat(lat, lng))
          new AMap.Polyline({
            map,
            path,
            strokeColor: color,
            strokeWeight: 4,
            strokeOpacity: 0.95,
            lineJoin: 'round',
            lineCap: 'round',
            zIndex: 120,
          })
        })

        // 起点/终点标记：让用户一眼看出从哪跑到哪
        const start = allPts[0]
        const end = allPts[allPts.length - 1]
        new AMap.Marker({
          map,
          position: toAmapLngLat(start[0], start[1]),
          content:
            '<div style="width:12px;height:12px;border-radius:50%;background:#16a34a;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.3)"></div>',
          offset: new AMap.Pixel(-7, -7),
          zIndex: 130,
        })
        new AMap.Marker({
          map,
          position: toAmapLngLat(end[0], end[1]),
          content:
            '<div style="width:12px;height:12px;border-radius:50%;background:#dc2626;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.3)"></div>',
          offset: new AMap.Pixel(-7, -7),
          zIndex: 130,
        })

        // 视野自适应：涵盖所有线段
        map.setFitView?.(undefined, false, [40, 40, 40, 40], MAX_ZOOM)
      })
      .catch(err => {
        console.error('[TrackPreview] 地图加载失败', err)
      })

    return () => {
      dead = true
      mapRef.current?.destroy?.()
      mapRef.current = null
    }
  }, [track, color])

  const segments = trackToSegments(track)
  if (segments.length === 0) {
    return (
      <div
        className={className}
        style={{
          height,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#f2f7f6',
          borderRadius: 12,
          color: 'var(--muted)',
          fontSize: 12,
        }}
      >
        这次没有留下轨迹
      </div>
    )
  }

  return <div ref={holder} className={className} style={{ height, borderRadius: 12, overflow: 'hidden' }} />
}