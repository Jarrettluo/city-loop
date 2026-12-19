import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { mysqlPool } from '../db/mysql.js'
import { userFromRequest } from '../auth.js'
import { setRunnerPosition } from '../db/redis.js'
import { config } from '../config.js'
import { trackDistance, type TrackPoint } from '../geo/speedGate.js'
import { broadcastRunners } from '../ws.js'

export async function registerRunRoutes(app: FastifyInstance) {
  /** 开始一次跑步会话 */
  app.post('/api/runs/start', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const id = randomUUID()
    await mysqlPool.query(
      'insert into runs (id, user_id, started_at, status) values (?,?,now(),?)',
      [id, jwt.sub, 'running'],
    )
    return { ok: true, run_id: id }
  })

  /**
   * 实时上报位置（写 Redis 在线位置，供其他跑者看到）。
   *
   * 跑步时约 1Hz（每秒 1 个点）→ 单独给一个宽松阀值，
   * 不能和普通接口共用全局阈值。按用户计（keyGenerator 用 userId），
   * 否则同一体育馆/公园的多个跑者共用一个出口 IP 会互相拖死。
   */
  app.post('/api/runs/:runId/ping', {
    config: {
      rateLimit: {
        max: config.rateLimit.pingMax,
        timeWindow: config.rateLimit.window,
        keyGenerator: (req: any) => userFromRequest(req)?.sub ?? req.ip,
      },
    },
  }, async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const { point } = req.body as { point: TrackPoint }
    if (!point || typeof point.lng !== 'number') {
      return reply.code(400).send({ ok: false, error: 'bad_point' })
    }
    await setRunnerPosition(jwt.sub, point.lng, point.lat)
    // broadcastRunners 内部会补上 type 字段；这里不要重复传
    broadcastRunners({ user_id: jwt.sub, lng: point.lng, lat: point.lat })
    return { ok: true }
  })

  /** 结束会话：落轨迹 + 距离 */
  app.post('/api/runs/:runId/finish', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const { runId } = req.params as any
    const { track, duration_s } = req.body as { track: TrackPoint[]; duration_s?: number }

    const [rows] = await mysqlPool.query(
      'select id, user_id, started_at from runs where id = ?',
      [runId],
    )
    const run = (rows as any[])[0]
    if (!run || run.user_id !== jwt.sub) {
      return reply.code(404).send({ ok: false, error: 'run_not_found' })
    }

    const pts = Array.isArray(track) ? track : []
    const geojson =
      pts.length >= 2
        ? {
            type: 'LineString',
            coordinates: pts.map(p => [p.lng, p.lat]),
          }
        : null

    await mysqlPool.query(
      `update runs
          set ended_at = now(), distance_m = ?, duration_s = ?, point_count = ?,
              track_geojson = ?, status = 'finished'
        where id = ?`,
      [trackDistance(pts), Number(duration_s ?? 0), pts.length, geojson ? JSON.stringify(geojson) : null, runId],
    )
    return { ok: true, distance_m: Math.round(trackDistance(pts)), point_count: pts.length }
  })

  /** 用户历史跑步记录 */
  app.get('/api/runs', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const q = req.query as any
    const limit = Math.min(Number(q.limit ?? 20), 100)
    const [rows] = await mysqlPool.query(
      `select id, started_at, ended_at, distance_m, duration_s, point_count, status
         from runs where user_id = ? order by started_at desc limit ?`,
      [jwt.sub, limit],
    )
    return { ok: true, runs: rows }
  })
}