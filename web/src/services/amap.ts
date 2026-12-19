/**
 * 高德 JSAPI 加载器（共享）
 *
 * 从 MapView 抽出来，供「跑步轨迹回放」等需要独立小地图的组件复用。
 * 为什么要单独一个文件：AMap loader 全局只能加载一次，多处各自写一份
 * 容易出现「两个组件同时注入 loader.js → 重复初始化」的竞态。
 */

let amapPromise: Promise<any> | null = null

export const AMAP_KEY = import.meta.env.VITE_AMAP_KEY as string | undefined
export const AMAP_SECURITY = import.meta.env.VITE_AMAP_SECURITY as string | undefined
export const MAP_STYLE = import.meta.env.VITE_AMAP_MAPSTYLE ?? 'amap://styles/light'

/**
 * AMap 最大缩放上限。
 * ⚠️ 实测（2026-12-19）：矢量数据只到 z18，z19 仅剩河道、z20 几乎全空（无路网/建筑/标注）。
 * 所以锁 18——再放大就是一片空白，看着像坏了。
 */
export const MAX_ZOOM = 18

if (!AMAP_KEY) {
  console.error('[amap] 缺少 VITE_AMAP_KEY，请检查 web/.env（参考 .env.example）')
}

/** 加载 AMap（幂等，全局复用同一个 Promise） */
export function loadAMap(): Promise<any> {
  if ((window as any).AMap) return Promise.resolve((window as any).AMap)
  if (amapPromise) return amapPromise

  amapPromise = new Promise((resolve, reject) => {
    if (!AMAP_KEY) {
      reject(new Error('missing_vite_amap_key'))
      return
    }

    // ⚠️ 安全密钥必须在 loader.js 之前注入，否则高德会降级到 2D 栅格
    if (AMAP_SECURITY && !(window as any)._AMapSecurityConfig) {
      ;(window as any)._AMapSecurityConfig = { securityJsCode: AMAP_SECURITY }
    }

    const loadPlugins = () => {
      const loader = (window as any).AMapLoader
      if (!loader) return reject(new Error('AMapLoader 不可用'))
      loader
        .load({ key: AMAP_KEY, version: '2.0', plugins: [] })
        .then((AMap: any) => resolve(AMap))
        .catch((e: any) => reject(e))
    }

    if (!(window as any).AMapLoader) {
      const s = document.createElement('script')
      s.src = 'https://webapi.amap.com/loader.js'
      s.async = true
      s.onload = () => loadPlugins()
      s.onerror = () => reject(new Error('amap loader 加载失败'))
      document.head.appendChild(s)
    } else {
      loadPlugins()
    }
  })
  return amapPromise
}