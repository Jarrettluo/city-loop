import Fastify from 'fastify'
import cors from '@fastify/cors'
import { config } from './config.js'
import { pgHealth } from './db/pg.js'
import { mysqlHealth } from './db/mysql.js'
import { redisHealth } from './db/redis.js'
import { registerRoutes } from './routes/index.js'
import { attachWs } from './ws.js'

const app = Fastify({ logger: { level: 'info' } })

await app.register(cors, { origin: true })

app.get('/api/healthz', async () => {
  const [pg, my, rd] = await Promise.all([pgHealth(), mysqlHealth(), redisHealth()])
  return { ok: pg && my && rd, postgis: pg, mysql: my, redis: rd, ts: Date.now() }
})

await registerRoutes(app)

await app.listen({ port: config.port, host: '127.0.0.1' })

// WebSocket 复用同一个 http server
attachWs(app.server)

app.log.info(`city-loop server on :${config.port}`)