/**
 * GPS 追踪器 —— 移植自 Territory-Jogger (src/services/gpsTracker.ts), MIT
 *
 * 改动:
 *  - 去掉对 location 服务单例的依赖，改为纯回调
 *  - 保留核心: 20km/h 速度闸 + 10 秒滑动窗口 + 精度过滤
 *  - 增加错误降级回调（权限拒绝/超时/不可用）
 */

export interface GpsPoint {
  lng: number
  lat: number
  t: number
  accuracy: number
  speed: number
}

export type GpsErrorKind = 'denied' | 'unavailable' | 'timeout' | 'insecure' | 'unsupported'

/** 超过此速度判定为非跑步（20 km/h） */
const MAX_SPEED_MS = 20 / 3.6
const SPEED_WINDOW_MS = 10_000
/** 精度差于此值的点直接丢弃（米） */
const MAX_ACCURACY_M = 35

const R = 6371008.8
const rad = (d: number) => (d * Math.PI) / 180

/** 两点间大圆距离（米）；导出供断点检测等功能复用 */
export function haversineM(lng1: number, lat1: number, lng2: number, lat2: number): number {
  return haversine(lng1, lat1, lng2, lat2)
}

function haversine(lng1: number, lat1: number, lng2: number, lat2: number): number {
  const dLat = rad(lat2 - lat1)
  const dLng = rad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)))
}

export class GpsTracker {
  private watchId: number | null = null
  private last: GpsPoint | null = null
  private speedBuffer: { speed: number; t: number }[] = []
  private violationFired = false

  onPoint: ((p: GpsPoint) => void) | null = null
  onError: ((kind: GpsErrorKind, message: string) => void) | null = null
  /** 速度闸触发（可能是开车） */
  onSpeedViolation: (() => void) | null = null

  get isRunning() {
    return this.watchId !== null
  }

  start() {
    if (this.watchId !== null) return

    if (!('geolocation' in navigator)) {
      this.onError?.('unsupported', '浏览器不支持定位')
      return
    }
    if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
      this.onError?.('insecure', '定位需要 HTTPS 环境，当前页面不安全')
      return
    }

    this.watchId = navigator.geolocation.watchPosition(
      pos => this.handlePosition(pos),
      err => this.handleError(err),
      {
        enableHighAccuracy: true,
        maximumAge: 2000,
        timeout: 15000,
      },
    )
  }

  stop() {
    if (this.watchId !== null) {
      navigator.geolocation.clearWatch(this.watchId)
      this.watchId = null
    }
    this.last = null
    this.speedBuffer = []
    this.violationFired = false
  }

  private handlePosition(pos: GeolocationPosition) {
    const { latitude, longitude, accuracy, speed } = pos.coords
    const t = pos.timestamp

    if (accuracy != null && accuracy > MAX_ACCURACY_M) return
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return

    let derived = speed ?? 0
    if ((speed === null || speed === undefined) && this.last) {
      const dt = (t - this.last.t) / 1000
      if (dt > 0) derived = haversine(this.last.lng, this.last.lat, longitude, latitude) / dt
    }

    const point: GpsPoint = { lng: longitude, lat: latitude, t, accuracy: accuracy ?? 99, speed: derived }
    this.last = point
    this.checkSpeed(point)
    this.onPoint?.(point)
  }

  /** 10 秒滑动窗口平均速度闸，抗单点 GPS 漂移 */
  private checkSpeed(point: GpsPoint) {
    if (this.violationFired) return
    const now = Date.now()
    this.speedBuffer.push({ speed: point.speed, t: now })
    this.speedBuffer = this.speedBuffer.filter(s => s.t >= now - SPEED_WINDOW_MS)
    if (this.speedBuffer.length < 3) return

    const oldest = this.speedBuffer[0]
    const windowDuration = (now - oldest.t) / 1000
    if (windowDuration < SPEED_WINDOW_MS / 1000) return

    const avg = this.speedBuffer.reduce((s, x) => s + x.speed, 0) / this.speedBuffer.length
    if (avg > MAX_SPEED_MS) {
      this.violationFired = true
      this.onSpeedViolation?.()
    }
  }

  private handleError(err: GeolocationPositionError) {
    if (err.code === err.PERMISSION_DENIED) {
      this.onError?.('denied', '定位权限被拒绝，请在浏览器设置中允许定位')
    } else if (err.code === err.POSITION_UNAVAILABLE) {
      this.onError?.('unavailable', '暂时拿不到定位信号，请到空旷处再试')
    } else if (err.code === err.TIMEOUT) {
      this.onError?.('timeout', '定位超时，正在重试…')
    } else {
      this.onError?.('unavailable', err.message || '定位失败')
    }
  }
}

/** 权限预检，用于进入页面时给友好提示 */
export async function checkGeolocationPermission(): Promise<PermissionState | 'unsupported'> {
  if (!('geolocation' in navigator)) return 'unsupported'
  if (!navigator.permissions?.query) return 'prompt'
  try {
    const st = await navigator.permissions.query({ name: 'geolocation' as PermissionName })
    return st.state
  } catch {
    return 'prompt'
  }
}