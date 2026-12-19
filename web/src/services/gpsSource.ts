/**
 * GPS 数据源抽象层
 *
 * 为什么要有这一层：
 *   浏览器**没有真正的后台定位**。`watchPosition` 在锁屏/切后台后会被系统挂起，
 *   这是移动浏览器策略，任何 Web App 都绕不过去。当前 Web 端的应对是：
 *     1. Wake Lock 让屏幕不灭（屏幕亮着 GPS 就持续工作）—— `wakeLock.ts`
 *     2. 定位中断后断开轨迹，绝不把断点连成直线，避免圈出没跑过的地 —— `LoopEngine.markGap()`
 *     3. 轨迹按多段存（MultiLineString），历史回放不会出现假直线
 *
 *   但如果要真正支持锁屏记录（路跑刚需），必须走原生壳：
 *     Capacitor + @capacitor-community/background-geolocation
 *   它用系统级定位服务，App 在后台/锁屏仍持续回调，靠前台服务通知保活。
 *
 * 这一层的作用：
 *   把「点从哪来」和「点怎么用」解耦。将来接原生时，只需实现同一个接口，
 *   App.tsx 的业务逻辑（闭环检测/断点判断/圈地提交）一行都不用改。
 *
 * 接入原生时的最小改动清单：
 *   1. 装 @capacitor/core + @capacitor-community/background-geolocation
 *   2. 实现 NativeGpsSource（见文件末尾的实现骨架）
 *   3. App.tsx 里把 `new GpsTracker()` 换成 `createGpsSource()`
 *   4. Android: AndroidManifest 加 ACCESS_BACKGROUND_LOCATION + FOREGROUND_SERVICE
 *      iOS: Info.plist 加 NSLocationAlwaysAndWhenInUseUsageDescription
 *   5. 原生壳里不需要 Wake Lock（系统定位服务不受屏幕状态影响），
 *      但仍建议保留：屏幕亮着用户能看到实时数据
 */

export interface GpsPointLike {
  lng: number
  lat: number
  t: number
  accuracy: number
  speed: number
}

export type GpsErrorKindLike = 'denied' | 'unavailable' | 'timeout' | 'insecure' | 'unsupported'

/**
 * GPS 数据源统一接口。
 * Web 实现是 `GpsTracker`（gpsTracker.ts），原生实现见下方骨架。
 */
export interface GpsSource {
  /** 开始采点 */
  start(): void | Promise<void>
  /** 停止采点 */
  stop(): void | Promise<void>
  /** 是否正在采点 */
  readonly isRunning: boolean

  onPoint: ((p: GpsPointLike) => void) | null
  onError: ((kind: GpsErrorKindLike, message: string) => void) | null
  /** 客户端速度闸触发（服务端仍会做权威判定） */
  onSpeedViolation: (() => void) | null
}

/** 当前环境是否跑在原生壳里（Capacitor） */
export function isNativeShell(): boolean {
  return typeof (globalThis as any).Capacitor !== 'undefined'
}

/**
 * 原生实现骨架 —— 接入 Capacitor 时把这段补完即可。
 *
 * ```ts
 * import { BackgroundGeolocation } from '@capacitor-community/background-geolocation'
 *
 * export class NativeGpsSource implements GpsSource {
 *   private watcherId: string | null = null
 *   onPoint: ((p: GpsPointLike) => void) | null = null
 *   onError: ((kind: GpsErrorKindLike, message: string) => void) | null = null
 *   onSpeedViolation: (() => void) | null = null
 *
 *   get isRunning() { return this.watcherId !== null }
 *
 *   async start() {
 *     if (this.watcherId) return
 *     this.watcherId = await BackgroundGeolocation.addWatcher(
 *       {
 *         backgroundMessage: '正在记录你的跑步轨迹',
 *         backgroundTitle: '圈地为王',
 *         requestPermissions: true,
 *         stale: false,
 *         distanceFilter: 5,       // 每 5 米一个点
 *       },
 *       (position, error) => {
 *         if (error) {
 *           if (error.code === 'NOT_AUTHORIZED') this.onError?.('denied', '需要「始终允许」定位权限')
 *           else this.onError?.('unavailable', error.message)
 *           return
 *         }
 *         if (!position) return
 *         this.onPoint?.({
 *           lng: position.longitude,
 *           lat: position.latitude,
 *           t: position.time ?? Date.now(),
 *           accuracy: position.accuracy ?? 99,
 *           speed: position.speed ?? 0,
 *         })
 *       },
 *     )
 *   }
 *
 *   async stop() {
 *     if (!this.watcherId) return
 *     await BackgroundGeolocation.removeWatcher({ id: this.watcherId })
 *     this.watcherId = null
 *   }
 * }
 * ```
 *
 * 注意：原生的 `position.speed` 单位是 m/s，与 Web `GeolocationPosition.coords.speed` 一致。
 */
export const NATIVE_INTEGRATION_NOTE = `
接入原生后台定位需要：
  Android: ACCESS_FINE_LOCATION + ACCESS_BACKGROUND_LOCATION + FOREGROUND_SERVICE
  iOS:     NSLocationAlwaysAndWhenInUseUsageDescription
  插件:    @capacitor-community/background-geolocation
详见本文件顶部注释与 NativeGpsSource 骨架。
`