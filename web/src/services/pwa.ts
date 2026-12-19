/**
 * PWA 注册与安装提示
 *
 * 为什么需要 PWA：
 *   iOS 上 Safari 无法装 .ipa（Linux 服务器不能编译 iOS），
 *   但「添加到主屏幕」可以得到接近原生 App 的体验：
 *   - 独立图标、全屏无地址栏
 *   - 独立的存储空间（不会被 Safari 清缓存带走）
 *   - 启动更快（有 Service Worker 缓存）
 *
 * ⚠️ iOS 的限制（必须在 UI 上说清楚，别让用户以为坏了）：
 *   1. 必须用 **Safari** 打开，Chrome for iOS 不能安装
 *   2. 入口在「分享」按钮 → 「添加到主屏幕」，不是自动弹窗
 *   3. 即使装到主屏幕，**锁屏后 GPS 仍会停止**（iOS 不给 Web App 后台定位）
 */

const SW_URL = '/runmap/sw.js'
const SW_SCOPE = '/runmap/'

let registered = false

/** 是否是 iOS（含 iPadOS，iPad 的 UA 伪装成 Mac） */
export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/.test(ua)) return true
  // iPadOS 13+ 的 Safari 报 "Macintosh"，靠触摸点数区分
  return /Macintosh/.test(ua) && typeof document !== 'undefined' && 'ontouchend' in document
}

/** 是否已作为 PWA 独立窗口运行 */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false
  return (
    (window.navigator as any).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  )
}

/** 是否是 Safari（iOS 上只有 Safari 能「添加到主屏幕」） */
export function isSafari(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  // 排除 Chrome/Edg/FxiOS/OPiOS/CriOS
  return /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|Chrome|Android/.test(ua)
}

/**
 * 注册 Service Worker。
 * ⚠️ 只在 HTTPS 或 localhost 下有效；否则静默跳过（不要让报错吓到用户）。
 */
export async function registerServiceWorker(): Promise<boolean> {
  if (registered) return true
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false
  if (!window.isSecureContext) return false

  try {
    const reg = await navigator.serviceWorker.register(SW_URL, { scope: SW_SCOPE })
    registered = true

    // 发现新版本：提示用户刷新（不强制，跑步中刷新会丢当前轨迹）
    reg.addEventListener('updatefound', () => {
      const sw = reg.installing
      if (!sw) return
      sw.addEventListener('statechange', () => {
        if (sw.state === 'installed' && navigator.serviceWorker.controller) {
          window.dispatchEvent(new CustomEvent('cl:update-ready'))
        }
      })
    })

    return true
  } catch (e) {
    console.warn('[pwa] Service Worker 注册失败', e)
    return false
  }
}

/** 让等待中的新版本立即接管（用户点「更新」时调用） */
export async function applyUpdate(): Promise<void> {
  if (!('serviceWorker' in navigator)) return
  const reg = await navigator.serviceWorker.getRegistration(SW_SCOPE)
  reg?.waiting?.postMessage('skip-waiting')
  window.location.reload()
}

/** 记录「安装提示已关闭」，避免每次进来都弹 */
const DISMISS_KEY = 'cl_pwa_hint_dismissed_at'
const DISMISS_DAYS = 14

export function shouldShowInstallHint(): boolean {
  if (typeof localStorage === 'undefined') return false
  if (isStandalone()) return false
  if (!isIOS()) return false
  // 只有 Safari 能装，别的浏览器提示了也没用
  if (!isSafari()) return false

  const last = Number(localStorage.getItem(DISMISS_KEY) ?? 0)
  if (!last) return true
  return Date.now() - last > DISMISS_DAYS * 86400_000
}

export function dismissInstallHint(): void {
  try {
    localStorage.setItem(DISMISS_KEY, String(Date.now()))
  } catch {
    /* 隐私模式下可能写不进去，忽略 */
  }
}