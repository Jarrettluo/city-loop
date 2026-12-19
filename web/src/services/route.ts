/**
 * 极简路由（只有「主页」和「跑步页」两个状态）
 *
 * 为什么自己写而不是装 react-router：
 *  整个 App 只有两条路径，装一个 30KB 的路由库不值当。
 *  这里用 History API 做最小实现，行为完全可控。
 *
 * 路径设计：
 *   /runmap/        → 主页（地图/战报/排行榜/好友/我的）
 *   /runmap/run     → 跑步页（准备 / 跑动中），可刷新、可直达
 *
 * nginx 已有 `try_files $uri $uri/ /runmap/index.html;`
 * 所以 /runmap/run 这类前端路由能正确回落到 index.html，不会 404。
 */

const HOME_PATH = '/runmap/'
const RUN_PATH = '/runmap/run'

/** 去掉末尾斜杠后比较，兼容 /runmap/run/ 与 /runmap/run */
function normalize(p: string): string {
  return p.replace(/\/+$/, '') || '/'
}

/** 当前是否在跑步页 */
export function isRunRoute(): boolean {
  return normalize(location.pathname) === normalize(RUN_PATH)
}

/**
 * 进入跑步页。
 *
 * 用 pushState 而不是 replace：这样浏览器「后退」能回到主页，
 * 而主页那次记录仍在历史里，符合用户直觉。
 */
export function pushRunRoute(): void {
  if (isRunRoute()) return
  try {
    history.pushState({ cl: 'run' }, '', RUN_PATH)
  } catch {
    /* 极端情况下（如 file://）失败就忽略，页面状态仍然正确 */
  }
}

/**
 * 回到主页。
 *
 * ⚠️ 用 replaceState 而不是 history.back()：
 *   用户可能是直接从外部链接打开 /runmap/run（没有上一条历史），
 *   这时 back() 会把人带出整个站点。replaceState 永远安全。
 *   同时它把历史里的 run 记录替换成首页，后退行为也保持合理。
 */
export function replaceHomeRoute(): void {
  if (!isRunRoute()) return
  try {
    history.replaceState({ cl: 'home' }, '', HOME_PATH)
  } catch {
    /* ignore */
  }
}

/** 监听浏览器前进/后退 */
export function onRouteChange(cb: (onRun: boolean) => void): () => void {
  const handler = () => cb(isRunRoute())
  window.addEventListener('popstate', handler)
  return () => window.removeEventListener('popstate', handler)
}