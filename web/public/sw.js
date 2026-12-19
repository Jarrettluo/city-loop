/**
 * Service Worker —— 城市跑图圈地
 *
 * 目标（按重要性）：
 *  1. 断网时 App 能打开（跑步时地铁/公园断网很常见）
 *  2. 不缓存 API 响应：领地数据实时性极强，缓存会显示过期地盘
 *  3. 不缓存地图瓦片/JSAPI：高德自己管缓存，我们插手容易破坏其鉴权
 *  4. 更新要能被感知：改版后用户不能一直用旧代码
 *
 * 策略：
 *   - HTML / manifest：网络优先，失败回退缓存（保证能拿到新版）
 *   - 静态资源（/assets/*，带 hash）：缓存优先（内容不变，文件名变）
 *   - API（/runmap/api/*）：完全走网络，不拦截
 *   - 其他（图标等）：缓存优先 + 后台更新
 */

const VERSION = 'cl-v1'
const SHELL_CACHE = `${VERSION}-shell`
const ASSET_CACHE = `${VERSION}-assets`

/** 离线时可用的最小应用壳 */
const SHELL_URLS = [
  '/runmap/',
  '/runmap/manifest.webmanifest',
  '/runmap/icons/icon-192.png',
  '/runmap/icons/icon-512.png',
]

self.addEventListener('install', event => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE)
      // 任何一个失败都不应该让整个安装失败（图标缺失不该阻塞上线）
      await Promise.allSettled(SHELL_URLS.map(u => cache.add(u)))
      // 新版 SW 立即进入等待 → 配合 skipWaiting 尽快接管
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      // 清理旧版本缓存
      const names = await caches.keys()
      await Promise.all(
        names
          .filter(n => n.startsWith('cl-') && !n.startsWith(VERSION))
          .map(n => caches.delete(n)),
      )
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', event => {
  const req = event.request
  if (req.method !== 'GET') return

  const url = new URL(req.url)

  // 只处理同源请求；高德瓦片/JSAPI 等第三方一律不动
  if (url.origin !== self.location.origin) return

  // API：不缓存，直接走网络（领地/排行榜必须实时）
  if (url.pathname.startsWith('/runmap/api/')) return

  // 带 hash 的构建产物：缓存优先（文件名变了内容才会变）
  if (url.pathname.startsWith('/runmap/assets/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(ASSET_CACHE)
        const hit = await cache.match(req)
        if (hit) return hit
        const res = await fetch(req)
        if (res.ok) cache.put(req, res.clone())
        return res
      })(),
    )
    return
  }

  // 页面导航：网络优先，断网回退缓存（保证用户能拿到最新版）
  if (req.mode === 'navigate' || url.pathname === '/runmap/' || url.pathname.endsWith('.html')) {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req)
          if (res.ok) {
            const cache = await caches.open(SHELL_CACHE)
            cache.put('/runmap/', res.clone())
          }
          return res
        } catch {
          const cache = await caches.open(SHELL_CACHE)
          const hit = (await cache.match('/runmap/')) || (await cache.match(req))
          return (
            hit ||
            new Response('当前网络不可用，联网后即可继续跑步记录（已存的圈会在恢复后自动补传）', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            })
          )
        }
      })(),
    )
    return
  }

  // 其他同源静态资源（图标、manifest）：缓存优先 + 后台更新
  event.respondWith(
    (async () => {
      const cache = await caches.open(SHELL_CACHE)
      const hit = await cache.match(req)
      const network = fetch(req)
        .then(res => {
          if (res.ok) cache.put(req, res.clone())
          return res
        })
        .catch(() => null)

      return hit || (await network) || new Response('', { status: 504 })
    })(),
  )
})

/** 允许页面主动触发更新（改版提示用） */
self.addEventListener('message', event => {
  if (event.data === 'skip-waiting') void self.skipWaiting()
})