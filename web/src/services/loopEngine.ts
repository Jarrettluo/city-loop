/**
 * 圈地几何引擎 —— 前端乐观预览层。
 *
 * 权威结算在服务端 PostGIS（见 db/postgis/02_functions.sql），
 * 这里用 ts-maps 的 LoopDetector 做实时闭合检测与面积估算，
 * 让玩家在圈上的瞬间就得到反馈，不必等网络。
 */
import { LoopDetector, type DetectedLoop, type LoopOptions } from '../lib/tsmaps/loop'
import { multiPolygonArea } from '../lib/tsmaps/area'
import { prepareClaim } from '../lib/tsmaps/validate'

export type { DetectedLoop }

export interface EngineOptions extends LoopOptions {
  /** 闭环后保留的点数，尾段成为下一圈的开头 */
  carryOver?: number
}

export const DEFAULT_ENGINE_OPTIONS: Required<EngineOptions> = {
  snapDistance: 28, // 25-35m 之间，兼顾城市高楼与空旷公园
  minArea: 200, // 低于 200㎡ 视为 GPS 噪声
  minLoopLength: 120,
  minPoints: 4,
  carryOver: 2,
}

export interface TimedPoint {
  lng: number
  lat: number
  t: number
}

export class LoopEngine {
  private detector: LoopDetector
  /** 与 detector.track 一一对应的带时间戳点（服务端速度闸需要 t） */
  private timed: TimedPoint[] = []
  /** 刚闭合的这一圈对应的带时间戳轨迹 */
  lastLoopTrack: TimedPoint[] = []

  constructor(options: EngineOptions = {}) {
    const opts = { ...DEFAULT_ENGINE_OPTIONS, ...options }
    const { carryOver, ...loopOptions } = opts
    this.detector = new LoopDetector({ ...loopOptions, carryOver })
  }

  get track() {
    return this.detector.track
  }

  /** 全部轨迹（含时间戳） */
  get trackTimed(): TimedPoint[] {
    return this.timed
  }

  get length() {
    return this.detector.length
  }

  reset() {
    const carryOver = DEFAULT_ENGINE_OPTIONS.carryOver
    this.detector = new LoopDetector({ ...DEFAULT_ENGINE_OPTIONS, carryOver })
    this.timed = []
    this.lastLoopTrack = []
  }

  /**
   * 喂一个点；闭合则返回检测到的环。
   * 时间戳必须一起带上：服务端速度闸靠 t 计算真实配速，
   * 缺 t 会让反作弊静默失效（线上曾因此完全拦不住开车刷地）。
   */
  push(lng: number, lat: number, t: number = Date.now()): DetectedLoop | null {
    const before = this.detector.track.length
    const loop = this.detector.push([lng, lat])

    // 检测器会丢弃「原地不动」的重复点，timed 必须保持同长度
    if (this.detector.track.length > before) this.timed.push({ lng, lat, t })

    if (!loop) return null

    // startIndex / endIndex 是「裁剪前」的下标，此时 timed 仍与之一一对应
    this.lastLoopTrack = this.timed.slice(
      Math.max(0, loop.startIndex),
      Math.min(this.timed.length, loop.endIndex + 1),
    )

    // 与 detector._consume 的裁剪保持一致（保留 carryOver 个尾巴点作为下一圈起点）
    const keep = Math.max(1, DEFAULT_ENGINE_OPTIONS.carryOver)
    this.timed = this.timed.slice(Math.max(0, loop.endIndex - keep + 1))

    return loop
  }
}

/** 最小 GeoJSON 类型（不再依赖 @types/leaflet / @types/geojson） */
export type GeoPolygon = { type: 'Polygon'; coordinates: number[][][] }
export type GeoMultiPolygon = { type: 'MultiPolygon'; coordinates: number[][][][] }
export interface GeoFeature<G> {
  type: 'Feature'
  properties: Record<string, unknown>
  geometry: G
}

/** 环 → GeoJSON Polygon（已做自交修复） */
export function loopToPolygon(loop: DetectedLoop): GeoFeature<GeoPolygon | GeoMultiPolygon> | null {
  try {
    const prepared = prepareClaim(loop.ring) as number[][][][]
    if (!prepared || prepared.length === 0) return null

    if (prepared.length === 1) {
      return {
        type: 'Feature',
        properties: {},
        geometry: { type: 'Polygon', coordinates: prepared[0] as any },
      }
    }
    return {
      type: 'Feature',
      properties: {},
      geometry: { type: 'MultiPolygon', coordinates: prepared as any },
    }
  } catch {
    return null
  }
}

/** 球面面积（㎡），与后端 ST_Area(::geography) 一致口径 */
export function loopArea(loop: DetectedLoop): number {
  try {
    const prepared = prepareClaim(loop.ring) as number[][][][]
    return prepared ? multiPolygonArea(prepared) : loop.area
  } catch {
    return loop.area
  }
}

export function formatArea(m2: number): string {
  if (m2 < 10_000) return `${Math.round(m2)} ㎡`
  if (m2 < 1_000_000) return `${(m2 / 10_000).toFixed(2)} 万㎡`
  return `${(m2 / 1_000_000).toFixed(2)} km²`
}

export function formatDistance(m: number): string {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`
}