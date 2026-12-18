import type { FastifyInstance } from 'fastify'
import { pgPool } from '../db/pg.js'
import { userFromRequest } from '../auth.js'

/**
 * 隐私区：家 / 公司等敏感地点，任何人的圈都切不掉。
 *
 * 安全要点：
 *  1. user_id 一律取自 JWT，**绝不接受客户端传入**。
 *     否则任何人都能创建全局隐私区（user_id = NULL）来封锁整座城市。
 *  2. 只能读/删自己的隐私区；别人的隐私区位置对任何人（包括本接口）不可见。
 *     结算时只体现为「被切掉的面积」，不暴露具体位置。
 *  3. 半径限制 50–500m（与玩法要求一致），防止用超大半径当武器封锁地块。
 */

const MIN_RADIUS_M = 50
const MAX_RADIUS_M = 500
/** 单用户隐私区上限，防止滥用 */
const MAX_ZONES_PER_USER = 10

interface ZoneBody {
  lng: number
  lat: number
  radius_m: number
  label?: string
}

export async function registerPrivacyRoutes(app: FastifyInstance) {
  /** 我设置的所有隐私区 */
  app.get('/api/privacy-zones', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })

    const { rows } = await pgPool.query(
      `select id, radius_m, created_at, ST_AsGeoJSON(geom)::jsonb as geometry
         from privacy_zones
        where user_id = $1
        order by created_at desc`,
      [jwt.sub],
    )
    return { ok: true, zones: rows }
  })

  /** 新增一个隐私区（以点 + 半径生成圆形多边形） */
  app.post('/api/privacy-zones', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })

    const body = req.body as ZoneBody
    const lng = Number(body?.lng)
    const lat = Number(body?.lat)
    const radius = Number(body?.radius_m)

    if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return reply.code(400).send({ ok: false, error: 'bad_coordinates' })
    }
    if (!Number.isFinite(radius) || radius < MIN_RADIUS_M || radius > MAX_RADIUS_M) {
      return reply.code(400).send({
        ok: false,
        error: 'bad_radius',
        min: MIN_RADIUS_M,
        max: MAX_RADIUS_M,
      })
    }

    const { rows: cnt } = await pgPool.query(
      'select count(*)::int as n from privacy_zones where user_id = $1',
      [jwt.sub],
    )
    if ((cnt[0]?.n ?? 0) >= MAX_ZONES_PER_USER) {
      return reply.code(409).send({ ok: false, error: 'too_many_zones', max: MAX_ZONES_PER_USER })
    }

    // ST_Buffer 在地理坐标系上按米缓冲（geography 保证球面正确）
    // ⚠️ 不能写成 ST_Multi(...)::geometry(Polygon,4326)：ST_Multi 返回 MultiPolygon，
    //    往 Polygon 上强转直接报错。圆形缓冲区本身是单环 Polygon。
    const { rows } = await pgPool.query(
      `insert into privacy_zones (user_id, geom, radius_m)
       values (
         $1,
         ST_Buffer(ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, $4)::geometry::geometry(Polygon, 4326),
         $4
       )
       returning id, radius_m, created_at, ST_AsGeoJSON(geom)::jsonb as geometry`,
      [jwt.sub, lng, lat, radius],
    )

    const zone = rows[0]
    if (!zone) return reply.code(500).send({ ok: false, error: 'insert_failed' })

    // 已落地的领地里如果有落在隐私区内的部分，立即切除（保护立刻生效）
    const { rows: affected } = await pgPool.query(
      `with hit as (
         select t.user_id, t.geom, t.area_m2
           from territories t
          where t.geom && (select geom from privacy_zones where id = $1)
            and ST_Intersects(t.geom, (select geom from privacy_zones where id = $1))
       ), trimmed as (
         select user_id,
                ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Difference(geom, (select geom from privacy_zones where id = $1))), 3))::geometry(MultiPolygon,4326) as g
           from hit
       )
       update territories t
          set geom = tr.g,
              area_m2 = ST_Area(tr.g::geography),
              version = version + 1,
              updated_at = now()
         from trimmed tr
        where t.user_id = tr.user_id
          and tr.g is not null
          and not ST_IsEmpty(tr.g)
       returning t.user_id, t.area_m2`,
      [zone.id],
    )
    // 完全落在隐私区内的领地 → 直接删除
    await pgPool.query(
      `delete from territories
        where geom && (select geom from privacy_zones where id = $1)
          and ST_CoveredBy(geom, (select geom from privacy_zones where id = $1))`,
      [zone.id],
    )

    return { ok: true, zone, trimmed: affected.length }
  })

  /** 删除隐私区 */
  app.delete('/api/privacy-zones/:id', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const { id } = req.params as any

    // ⚠️ 带上 user_id：只能删自己的
    const { rowCount } = await pgPool.query(
      'delete from privacy_zones where id = $1 and user_id = $2',
      [id, jwt.sub],
    )
    if (!rowCount) return reply.code(404).send({ ok: false, error: 'not_found' })
    return { ok: true }
  })
}