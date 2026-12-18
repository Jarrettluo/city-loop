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

export class LoopEngine {
  private detector: LoopDetector

  constructor(options: EngineOptions = {}) {
    const opts = { ...DEFAULT_ENGINE_OPTIONS, ...options }
    const { carryOver, ...loopOptions } = opts
    this.detector = new LoopDetector({ ...loopOptions, carryOver })
  }

  get track() {
    return this.detector.track
  }

  get length() {
    return this.detector.length
  }

  reset() {
    const carryOver = DEFAULT_ENGINE_OPTIONS.carryOver
    this.detector = new LoopDetector({ ...DEFAULT_ENGINE_OPTIONS, carryOver })
  }

  /** 喂一个点；闭合则返回检测到的环 */
  push(lng: number, lat: number): DetectedLoop | null {
    return this.detector.push([lng, lat])
  }
}

/** 环 → GeoJSON Polygon（已做自交修复） */
export function loopToPolygon(loop: DetectedLoop): GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon> | null {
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