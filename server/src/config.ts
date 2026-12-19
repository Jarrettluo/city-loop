import 'dotenv/config'

function req(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback
  if (v === undefined) throw new Error(`Missing env: ${name}`)
  return v
}

export const config = {
  port: Number(process.env.PORT ?? 7400),
  jwtSecret: req('JWT_SECRET', 'dev-only-change-me'),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '30d',

  mysql: {
    host: process.env.MYSQL_HOST ?? '127.0.0.1',
    port: Number(process.env.MYSQL_PORT ?? 3306),
    user: process.env.MYSQL_USER ?? 'root',
    password: req('MYSQL_PASSWORD'),
    database: process.env.MYSQL_DATABASE ?? 'cityloop',
  },

  pg: {
    host: process.env.PG_HOST ?? '127.0.0.1',
    port: Number(process.env.PG_PORT ?? 5434),
    user: process.env.PG_USER ?? 'cityloop',
    password: req('PG_PASSWORD'),
    database: process.env.PG_DATABASE ?? 'cityloop_geo',
  },

  redis: {
    host: process.env.REDIS_HOST ?? '127.0.0.1',
    port: Number(process.env.REDIS_PORT ?? 6379),
    password: process.env.REDIS_PASSWORD || undefined,
  },

  claim: {
    minAreaM2: Number(process.env.CLAIM_MIN_AREA_M2 ?? 200),
    minPerimeterM: Number(process.env.CLAIM_MIN_PERIMETER_M ?? 120),
    maxSpeedKmh: Number(process.env.MAX_SPEED_KMH ?? 20),
  },

  /**
   * 允许的跨域来源。生产环境绝不能是 `*`：
   * 本服务用 Bearer token（非 cookie），风险比 cookie 低，但 `*` 仍会让
   * 任意站点都能替用户发请求做刷地/探测。列白名单最稳妥。
   */
  corsOrigins: (process.env.CORS_ORIGINS ??
    'https://vibecoding.nav4agents.com,http://vibecoding.nav4agents.com,http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean),

  rateLimit: {
    /**
     * 全局：每分钟每 IP 上限。
     *
     * ⚠️ 不能设太小：跑步时每秒 1 个 GPS ping（=60/min）就已占掉一半配额，
     *    再加视口查询/战报拉取，正常用户自己就会撞上 120/min（实测踩过）。
     *    公开数据接口本身不敏感，真正的挤压在登录/圈地上。
     */
    max: Number(process.env.RATE_LIMIT_MAX ?? 600),
    /** 登录/注册：更严（防撞库、防批量注册） */
    authMax: Number(process.env.RATE_LIMIT_AUTH_MAX ?? 10),
    /** GPS 位置上报：跑步 1Hz，留足余量（按用户，不是按 IP） */
    pingMax: Number(process.env.RATE_LIMIT_PING_MAX ?? 240),
    /** 圈地：一次提交要算几何，比 ping 重得多 */
    claimMax: Number(process.env.RATE_LIMIT_CLAIM_MAX ?? 30),
    window: '1 minute',
  },

  /** 是否信任反向代理（nginx 在 127.0.0.1），影响 req.ip 取值 */
  trustProxy: process.env.TRUST_PROXY !== 'false',
}