import type { FastifyInstance } from 'fastify'
import { pgPool } from '../db/pg.js'
import { mysqlPool } from '../db/mysql.js'
import { userFromRequest } from '../auth.js'


export async function registerTerritoryRoutes(app: FastifyInstance) {
  /** 视口内领地（地图渲染） */
  app.get('/api/territories', async (req, reply) => {
    const q = req.query as any
    const minLng = Number(q.minLng ?? -180)
    const minLat = Number(q.minLat ?? -85)
    const maxLng = Number(q.maxLng ?? 180)
    const maxLat = Number(q.maxLat ?? 85)
    if ([minLng, minLat, maxLng, maxLat].some(Number.isNaN)) {
      return reply.code(400).send({ ok: false, error: 'bad_bbox' })
    }

    const { rows } = await pgPool.query(
      'select * from territories_in_bbox($1,$2,$3,$4)',
      [minLng, minLat, maxLng, maxLat],
    )
    const ids = rows.map(r => r.user_id)
    let users: any[] = []
    if (ids.length > 0) {
      const [urows] = await mysqlPool.query(
        'select id, username, nickname, color, avatar_url from users where id in (?)',
        [ids],
      )
      users = urows as any[]
    }
    const byId = new Map(users.map(u => [u.id, u]))

    return {
      ok: true,
      territories: rows.map(r => ({
        user_id: r.user_id,
        area_m2: Math.round(r.area_m2),
        first_claimed_at: r.first_claimed_at,
        updated_at: r.updated_at,
        geometry: r.geojson,
        // 点击格子要显示"谁、什么时候占的"，这里一并带上
        user: byId.get(r.user_id) ?? null,
      })),
    }
  })

  /** 单个用户的领地 + 圈地历史 */
  app.get('/api/territories/:userId', async (req, reply) => {
    const { userId } = req.params as any
    // ⚠️ 必须 ST_AsGeoJSON：直接查 geom 拿到的是一串 WKB 十六进制（0106000020E6100000...），
    // 前端解析不了 → 「我的」页块数会算成 0。
    const { rows } = await pgPool.query(
      `select ST_AsGeoJSON(geom)::jsonb as geom, area_m2, first_claimed_at, updated_at
         from territories where user_id = $1`,
      [userId],
    )
    const [urows] = await mysqlPool.query(
      'select id, username, nickname, color, avatar_url, total_area_m2 from users where id = ?',
      [userId],
    )
    const user = (urows as any[])[0]
    if (!user && rows.length === 0) return reply.code(404).send({ ok: false, error: 'not_found' })

    const { rows: claimRows } = await pgPool.query(
      `select id, area_m2, gained_m2, perimeter_m, ST_AsGeoJSON(ring)::jsonb as geom, created_at
         from claims where user_id = $1 order by created_at desc limit 50`,
      [userId],
    )

    return {
      ok: true,
      user,
      territory: rows[0]
        ? {
            area_m2: Math.round(rows[0].area_m2),
            first_claimed_at: rows[0].first_claimed_at,
            updated_at: rows[0].updated_at,
            geometry: rows[0].geom,
          }
        : null,
      claims: claimRows.map(c => ({
        id: c.id,
        area_m2: Math.round(c.area_m2),
        gained_m2: Math.round(c.gained_m2),
        perimeter_m: Math.round(c.perimeter_m),
        geometry: c.geom,
        created_at: c.created_at,
      })),
    }
  })

  /**
   * 排行榜（供「领地图层详情」等旧入口使用）。
   *
   * ⚠️ 历史上这里读 Redis ZSET，但面积只在圈地时写入 Redis：
   *    - 领地被别人抢走后，Redis 里还是旧值
   *    - 领地衰减后，Redis 不更新
   *    → Redis 成了一个会永远滞后/错误的第二数据源。
   *    现在统一以 PostGIS 为权威源（与 /api/ranking 完全同源）。
   */
  app.get('/api/leaderboard', async (req, reply) => {
    const q = req.query as any
    const n = Math.min(Number(q.limit ?? 20), 100)

    const { rows } = await pgPool.query(
      'select user_id, area_m2 from territories order by area_m2 desc limit $1',
      [n],
    )

    const entries = rows.map(r => ({ user_id: r.user_id as string, area_m2: Number(r.area_m2) }))
    const ids = entries.map(e => e.user_id)
    let users: any[] = []
    if (ids.length > 0) {
      const [urows] = await mysqlPool.query(
        'select id, username, nickname, color, avatar_url from users where id in (?)',
        [ids],
      )
      users = urows as any[]
    }
    const byId = new Map(users.map(u => [u.id, u]))

    return {
      ok: true,
      leaderboard: entries.map((e, i) => ({
        rank: i + 1,
        area_m2: Math.round(e.area_m2),
        user: byId.get(e.user_id) ?? { id: e.user_id },
      })),
    }
  })

  /** 战报流 */
  app.get('/api/events', async (req, reply) => {
    const q = req.query as any
    const limit = Math.min(Number(q.limit ?? 30), 100)
    const [rows] = await mysqlPool.query(
      `select e.id, e.type, e.actor_id, e.target_id, e.area_m2, e.created_at,
              a.nickname as actor_nick, a.color as actor_color,
              t.nickname as target_nick
         from territory_events e
         left join users a on a.id = e.actor_id
         left join users t on t.id = e.target_id
        order by e.created_at desc limit ?`,
      [limit],
    )
    return { ok: true, events: rows }
  })
}