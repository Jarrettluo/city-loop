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
    const { track, segments, duration_s } = req.body as {
      /** 兼容旧客户端：单段轨迹 */
      track?: TrackPoint[]
      /** 新格式：多段（定位中断后必须断开，不能连成直线） */
      segments?: TrackPoint[][]
      duration_s?: number
    }

    const [rows] = await mysqlPool.query(
      'select id, user_id, started_at from runs where id = ?',
      [runId],
    )
    const run = (rows as any[])[0]
    if (!run || run.user_id !== jwt.sub) {
      return reply.code(404).send({ ok: false, error: 'run_not_found' })
    }

    // 归一化成多段；旧格式当成单段
    let segs: TrackPoint[][] = []
    if (Array.isArray(segments)) {
      segs = segments.filter(s => Array.isArray(s) && s.length >= 2)
    } else if (Array.isArray(track)) {
      segs = track.length >= 2 ? [track] : []
    }
    // 每段至少 2 个点才有意义
    segs = segs.map(s => s.filter(p => Number.isFinite(p?.lng) && Number.isFinite(p?.lat)))
      .filter(s => s.length >= 2)

    /**
     * 多段存成 MultiLineString。
     *
     * ⚠️ 绝不能拼成单条 LineString：断点（锁屏/进隧道）会被连成一条直线，
     *    回放时会显示根本没跑过的路径，也会让里程虚高。
     */
    const geojson =
      segs.length === 0
        ? null
        : segs.length === 1
          ? { type: 'LineString', coordinates: segs[0].map(p => [p.lng, p.lat]) }
          : { type: 'MultiLineString', coordinates: segs.map(s => s.map(p => [p.lng, p.lat])) }

    const flat = segs.flat()
    // 距离逐段累加：不跨断点
    const distance = segs.reduce((sum, s) => sum + trackDistance(s), 0)

    await mysqlPool.query(
      `update runs
          set ended_at = now(), distance_m = ?, duration_s = ?, point_count = ?,
              track_geojson = ?, status = 'finished'
        where id = ?`,
      [distance, Number(duration_s ?? 0), flat.length, geojson ? JSON.stringify(geojson) : null, runId],
    )
    return { ok: true, distance_m: Math.round(distance), point_count: flat.length, segments: segs.length }
  })

  /** 用户历史跑步记录 */
  app.get('/api/runs', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const q = req.query as any
    const limit = Math.min(Number(q.limit ?? 20), 100)
    /** 是否带上轨迹几何（平均 1.2KB/条，带上也不重；列表页默认不带） */
    const withTrack = q.with_track === '1' || q.with_track === 'true'

    const [rows] = await mysqlPool.query(
      `select id, started_at, ended_at, distance_m, duration_s, point_count, status
              ${withTrack ? ', track_geojson' : ''}
         from runs where user_id = ? order by started_at desc limit ?`,
      [jwt.sub, limit],
    )

    const runs = (rows as any[]).map(r => {
      if (!withTrack) return r
      // mysql2 对 JSON 列会自动反序列化；字符串形式做兼容
      let track = r.track_geojson
      if (typeof track === 'string') {
        try { track = JSON.parse(track) } catch { track = null }
      }
      const { track_geojson, ...rest } = r
      return { ...rest, track: track ?? null }
    })

    return { ok: true, runs }
  })

  /** 单次跑步详情（含轨迹，供轨迹回放） */
  app.get('/api/runs/:runId', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const { runId } = req.params as any

    const [rows] = await mysqlPool.query(
      `select id, started_at, ended_at, distance_m, duration_s, point_count, status, track_geojson
         from runs where id = ? and user_id = ?`,
      [runId, jwt.sub],
    )
    const run = (rows as any[])[0]
    if (!run) return reply.code(404).send({ ok: false, error: 'not_found' })

    let track = run.track_geojson
    if (typeof track === 'string') {
      try { track = JSON.parse(track) } catch { track = null }
    }
    delete run.track_geojson
    return { ok: true, run: { ...run, track: track ?? null } }
  })
}