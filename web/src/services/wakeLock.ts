/**
 * 屏幕常亮（Screen Wake Lock）
 *
 * 为什么需要：
 *   浏览器里**没有真正的后台定位**。`navigator.geolocation.watchPosition`
 *   在锁屏 / 切到其他 App 后会被系统挂起：
 *     - Android Chrome：进入后台几十秒后停止上报
 *     - iOS Safari：更严格，几乎立刻停止
 *   这不是代码 bug，是移动浏览器的策略限制，任何 Web App 都绕不过去。
 *
 *   所以在 Web 端能做的只有两件事：
 *     1. 让屏幕别灭（Wake Lock）—— 屏幕亮着，GPS 就持续工作
 *     2. 万一断了，别把断点连成直线（否则会圈出根本没跑过的地）
 *
 *   真正的后台记录必须走原生壳（Capacitor BackgroundGeolocation），见 gpsSource.ts。
 *
 * 已知限制：
 *   - iOS Safari 16.4+ 才支持；更老的版本只能靠"别锁屏"的提示
 *   - 切到其他 App 时 Wake Lock 会被系统自动释放，回到前台要重新申请
 *     （这里监听 visibilitychange 自动重取）
 */

type WakeLockSentinelLike = {
  released: boolean
  release: () => Promise<void>
  addEventListener: (type: string, cb: () => void) => void
}

export type WakeLockStatus = 'unsupported' | 'granted' | 'denied' | 'released'

export class ScreenWakeLock {
  private sentinel: WakeLockSentinelLike | null = null
  private want = false
  private listening = false

  /** 状态变化回调（给 UI 显示"屏幕保持常亮"/"切后台会停"） */
  onStatus: ((status: WakeLockStatus, reason?: string) => void) | null = null

  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'wakeLock' in navigator
  }

  /** 申请常亮。跑动中调用；重复调用是安全的。 */
  async acquire(): Promise<WakeLockStatus> {
    this.want = true

    if (!ScreenWakeLock.isSupported()) {
      this.onStatus?.('unsupported')
      return 'unsupported'
    }
    if (this.sentinel && !this.sentinel.released) {
      this.onStatus?.('granted')
      return 'granted'
    }

    this.installVisibilityListener()

    try {
      const sentinel = (await (navigator as any).wakeLock.request(
        'screen',
      )) as WakeLockSentinelLike

      this.sentinel = sentinel
      // 系统主动释放（切后台、来电、省电模式）时会触发 released
      sentinel.addEventListener('release', () => {
        this.sentinel = null
        if (this.want) this.onStatus?.('released', 'system')
      })

      this.onStatus?.('granted')
      return 'granted'
    } catch (e: any) {
      // 常见原因：页面不可见（规范要求 visible 才能申请）、用户/系统拒绝、省电模式
      const reason = e?.name === 'NotAllowedError' ? 'denied' : String(e?.message ?? e)
      this.onStatus?.('denied', reason)
      return 'denied'
    }
  }

  /** 结束跑步时释放，别一直占着 */
  async release(): Promise<void> {
    this.want = false
    const s = this.sentinel
    this.sentinel = null
    if (s && !s.released) {
      try {
        await s.release()
      } catch {
        /* ignore */
      }
    }
  }

  /** 页面重新可见时自动重取（系统在切后台时会释放，不重取就一直黑屏） */
  private installVisibilityListener() {
    if (this.listening || typeof document === 'undefined') return
    this.listening = true
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return
      if (!this.want) return
      if (this.sentinel && !this.sentinel.released) return
      void this.acquire()
    })
  }
}