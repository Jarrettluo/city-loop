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
import { haversineM } from './gpsTracker'

/** 一段轨迹的长度（米）；恢复历史分段时用来累计里程 */
function pathLen(pts: { lng: number; lat: number }[]): number {
  let sum = 0
  for (let i = 1; i < pts.length; i++) {
    sum += haversineM(pts[i - 1].lng, pts[i - 1].lat, pts[i].lng, pts[i].lat)
  }
  return sum
}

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
  /**
   * 已结束的轨迹段。
   *
   * 定位中断（锁屏/切后台/进隧道）后必须断开，绝不能把断点连成直线：
   *  
   *   1. 画面会画出一条根本没跑过的直线
   *   2. 更严重：断点 + 回程可能被闭环检测器当成一个环 → 圈到没跑过的地
   *      （例如从家跑到公司、坐地铁回来，断点连起来就是一大片虚假领地）
   *
   * 所以 markGap() 会清空检测器，只保留「不跨断点」的轨迹段用于绘制。
   */
  private done: TimedPoint[][] = []
  /**
   * 累计里程（米）。
   * 不能用 detector.length：它在每圈闭合后会被裁剪，只代表「本圈已跑距离」。
   * 跑步总里程必须是整场累计，且跨断点的那一段跳变不能计入。
   */
  private accumulated = 0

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

  /** 本圈已跑距离（闭环后归零，用于「这圈跑了多远」） */
  get length() {
    return this.detector.length
  }

  /** 累计里程（米），跨圈跨断点都累计，用于跑步统计 */
  get totalLength() {
    return this.accumulated + this.detector.length
  }

  /** 用于绘制的轨迹段（每段都不跨定位断点） */
  get trailSegments(): TimedPoint[][] {
    const out = this.done.filter(s => s.length >= 2)
    if (this.timed.length >= 2) out.push(this.timed)
    return out
  }

  /**
   * 全部轨迹段（含已完成段 + 当前段），用于结束跑步时落库。
   * 必须是多段：拼成一条 LineString 会把断点连成直线，
   * 历史轨迹回放会变成根本没跑过的路径。
   */
  get allTimedSegments(): TimedPoint[][] {
    const out = this.done.filter(s => s.length >= 2)
    if (this.timed.length >= 2) out.push(this.timed)
    return out.filter(s => s.length >= 2)
  }

  reset() {
    const carryOver = DEFAULT_ENGINE_OPTIONS.carryOver
    this.detector = new LoopDetector({ ...DEFAULT_ENGINE_OPTIONS, carryOver })
    this.timed = []
    this.lastLoopTrack = []
    this.done = []
    this.accumulated = 0
  }

  /**
   * 标记一次定位中断（锁屏 / 切后台 / 信号丢失）。
   * 之后的点不会与断点之前的轨迹连成环，也不会被连成直线。
   */
  markGap(): void {
    // 断点之前的这一圈已跑距离计入累计
    this.accumulated += this.detector.length

    if (this.timed.length >= 2) {
      this.done.push(this.timed)
      // 防止内存无上限：只保留最近 4000 个点用于绘制
      let total = this.done.reduce((s, x) => s + x.length, 0)
      while (total > 4000 && this.done.length > 1) {
        total -= this.done[0].length
        this.done.shift()
      }
    }

    this.timed = []
    this.lastLoopTrack = []
    // 关键：清空检测器轨迹。不清的话断点会被当成一条真实线段参与闭环判定
    this.detector.reset()
  }

  /**
   * 从持久化数据恢复轨迹（刷新 / 进程被杀后重新进跑步页）。
   *
   * 做法：除最后一段外全部当作「已结束的段」压进 done，
   * 最后一段重新喂给检测器——这样闭环检测、里程累计都能接着算，
   * 不会因为刷新而丢掉「这一圈还没闭合」的上下文。
   */
  restore(segments: TimedPoint[][]): void {
    this.reset()
    if (!segments.length) return

    const clean = segments.filter(s => Array.isArray(s) && s.length >= 2)
    if (!clean.length) return

    const last = clean[clean.length - 1]
    // 前面几段当作已结束（只用于绘制，不参与闭环判定）
    for (let i = 0; i < clean.length - 1; i++) {
      this.done.push(clean[i])
      this.accumulated += pathLen(clean[i])
    }
    // 最后一段重新喂进检测器，保持「当前圈未闭合」的语义
    for (const p of last) {
      this.push(p.lng, p.lat, p.t)
    }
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

    /* 这一圈完整跑完了，其周长计入累计里程。
       ⚠️ 要扣除 detector 保留的尾巴点：那一段已经在 loop.perimeter 里算过，
          不扣的话 totalLength 会虚高（每个闭环多算 10-30m）。 */
    const leftover = this.detector.length
    this.accumulated += Math.max(0, loop.perimeter - leftover)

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