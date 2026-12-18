import Fastify from 'fastify'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import { config } from './config.js'
import { pgHealth } from './db/pg.js'
import { mysqlHealth } from './db/mysql.js'
import { redisHealth } from './db/redis.js'
import { registerRoutes } from './routes/index.js'
import { attachWs } from './ws.js'

const app = Fastify({
  // nginx 在 127.0.0.1 反代过来；不信任代理的话限流会把所有人算成同一个 IP
  trustProxy: config.trustProxy,
  logger: { level: process.env.LOG_LEVEL ?? 'info' },
  // 请求体上限：一条 GPS 圈最多几十 KB，2MB 足够且能挡住灌包攻击
  bodyLimit: 2 * 1024 * 1024,
})

// ── CORS：白名单，不用 origin: true（那等于 *）───────────────
await app.register(cors, {
  origin(origin, cb) {
    // 同源/服务端到服务端请求没有 Origin 头，放行
    if (!origin) return cb(null, true)
    if (config.corsOrigins.includes(origin)) return cb(null, true)
    cb(new Error('not_allowed_by_cors'), false)
  },
  credentials: false,
  methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
})

// ── 基础安全响应头（nginx 也会加，但服务单独暴露时也要有）──
app.addHook('onSend', async (_req, reply, payload) => {
  reply.header('X-Content-Type-Options', 'nosniff')
  reply.header('X-Frame-Options', 'DENY')
  reply.header('Referrer-Policy', 'no-referrer')
  reply.header('Permissions-Policy', 'geolocation=(self)')
  return payload
})

// ── 全局限流（默认按 IP）──
await app.register(rateLimit, {
  global: true,
  max: config.rateLimit.max,
  timeWindow: config.rateLimit.window,
  // 超限直接 429，并带上 Retry-After
  errorResponseBuilder: (_req, ctx) => ({
    ok: false,
    error: 'rate_limited',
    retry_after_s: Math.ceil(ctx.ttl / 1000),
  }),
})

// 健康检查不参与限流（监控高频轮询不应被挡）
app.get('/api/healthz', { config: { rateLimit: false } }, async () => {
  const [pg, my, rd] = await Promise.all([pgHealth(), mysqlHealth(), redisHealth()])
  return { ok: pg && my && rd, postgis: pg, mysql: my, redis: rd, ts: Date.now() }
})

await registerRoutes(app)

// ── 统一错误处理：CORS 拒绝 → 403；其余不泄露堆栈 ──────────
app.setErrorHandler((err: any, req, reply) => {
  if (err?.message === 'not_allowed_by_cors') {
    return reply.code(403).send({ ok: false, error: 'cors_forbidden' })
  }

  // @fastify/rate-limit 抛出的是携带我们自定义 payload 的普通对象，
  // 没有 statusCode，若不单独识别会被当成 500（实测踩过）。
  if (err?.error === 'rate_limited' || err?.code === 'FST_ERR_RATE_LIMIT') {
    reply.header('Retry-After', String(err?.retry_after_s ?? 60))
    return reply.code(429).send({
      ok: false,
      error: 'rate_limited',
      retry_after_s: err?.retry_after_s ?? 60,
    })
  }

  const status = err?.statusCode && err.statusCode >= 400 ? err.statusCode : 500
  if (status >= 500) req.log.error({ err }, 'unhandled error')
  return reply.code(status).send({
    ok: false,
    error: status >= 500 ? 'internal_error' : (err?.code ?? 'bad_request'),
  })
})

// ── 优雅退出：让在途请求结算完 ─────────────────────────────
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    app.log.info(`${sig} received, closing…`)
    try {
      await app.close()
    } finally {
      process.exit(0)
    }
  })
}

await app.listen({ port: config.port, host: '127.0.0.1' })

// WebSocket 复用同一个 http server
attachWs(app.server)

app.log.info(
  `city-loop server on :${config.port} (cors=${config.corsOrigins.length} origins, rate=${config.rateLimit.max}/min)`,
)