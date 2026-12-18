import type { FastifyInstance } from 'fastify'
import { pgPool } from '../db/pg.js'
import { mysqlPool } from '../db/mysql.js'
import { updateLeaderboard } from '../db/redis.js'
import { userFromRequest } from '../auth.js'
import { checkSpeedGate, checkGeometryMatchesTrack, type TrackPoint } from '../geo/speedGate.js'
import { config } from '../config.js'
import { haversine } from '../geo/haversine.js'
import { broadcastInvasion } from '../ws.js'

/** 粗算 GeoJSON 周长（米），仅用于与轨迹长度做量级校验；权威值仍由 PostGIS 计算 */
function perimeterOf(geometry: any): number {
  const rings: number[][][] =
    geometry?.type === 'Polygon'
      ? geometry.coordinates
      : geometry?.type === 'MultiPolygon'
        ? geometry.coordinates.flat()
        : []
  let total = 0
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      total += haversine(ring[i - 1][0], ring[i - 1][1], ring[i][0], ring[i][1])
    }
  }
  return total
}

interface ClaimBody {
  /** GeoJSON geometry: Polygon 或 MultiPolygon */
  geometry: any
  /** 幂等键，客户端每圈生成一次（ULID/UUID） */
  idempotency_key: string
  /** 可选：本圈的原始轨迹点，用于服务端速度闸 */
  track?: TrackPoint[]
}

export async function registerClaimRoutes(app: FastifyInstance) {
  /**
   * 提交一次圈地。
   * 前端做乐观预览，这里做权威结算（大圈吃小圈 + 隐私区 + 幂等）。
   */
  app.post('/api/claims', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })

    const body = req.body as ClaimBody
    if (!body?.geometry || !body?.idempotency_key) {
      return reply.code(400).send({ ok: false, error: 'geometry_and_idempotency_key_required' })
    }
    if (String(body.idempotency_key).length < 8) {
      return reply.code(400).send({ ok: false, error: 'idempotency_key_too_short' })
    }

    // ── 反作弊：轨迹是必填项，没有轨迹就无法判定真伪
    //    早期版本 track 可选、缺 t 直接静默跳过 → 限速形同虚设（线上可开车刷地）
    if (!Array.isArray(body.track) || body.track.length < 2) {
      return reply.code(400).send({ ok: false, error: 'track_required' })
    }

    const gate = checkSpeedGate(body.track)
    if (!gate.ok) {
      return reply.code(422).send({
        ok: false,
        error: gate.reason ?? 'speed_violation',
        max_kmh: Math.round(gate.maxKmh * 10) / 10,
        avg_kmh: Math.round(gate.avgKmh * 10) / 10,
      })
    }

    // 几何必须与轨迹对得上：周长不可能远大于实际跑过的距离
    const geoCheck = checkGeometryMatchesTrack(
      perimeterOf(body.geometry),
      body.track,
    )
    if (!geoCheck.ok) {
      return reply.code(422).send({
        ok: false,
        error: geoCheck.reason ?? 'geometry_track_mismatch',
        track_length_m: Math.round(geoCheck.trackLengthM),
      })
    }

    const client = await pgPool.connect()
    try {
      const r = await client.query(
        'select claim_territory($1, $2::jsonb, $3, $4, $5) as result',
        [
          jwt.sub,
          JSON.stringify(body.geometry),
          body.idempotency_key,
          config.claim.minAreaM2,
          config.claim.minPerimeterM,
        ],
      )
      const result = r.rows[0]?.result
      if (!result?.ok) {
        return reply.code(422).send(result ?? { ok: false, error: 'claim_failed' })
      }

      // ── 同步业务库镜像 + 战报
      await mysqlPool.query(
        'update users set total_area_m2 = ? where id = ?',
        [result.total_area_m2, jwt.sub],
      )
      await mysqlPool.query(
        `insert into territory_meta (user_id, area_m2, claim_count, first_claim_at)
         values (?, ?, 1, now())
         on duplicate key update area_m2 = values(area_m2), claim_count = claim_count + 1`,
        [jwt.sub, result.total_area_m2],
      )

      await mysqlPool.query(
        'insert into territory_events (type, actor_id, area_m2, detail) values (?,?,?,?)',
        ['claim', jwt.sub, result.area_gained_m2, JSON.stringify({ idem: body.idempotency_key })],
      )

      for (const s of result.stolen ?? []) {
        await mysqlPool.query(
          'insert into territory_events (type, actor_id, target_id, area_m2, detail) values (?,?,?,?,?)',
          ['steal', jwt.sub, s.user_id, s.area_m2, JSON.stringify({ idem: body.idempotency_key })],
        )
        // 重算被抢者的总面积极镜像
        const [mrows] = await mysqlPool.query(
          'select area_m2 from territory_meta where user_id = ?',
          [s.user_id],
        )
        if ((mrows as any[]).length > 0) {
          const { rows } = await pgPool.query('select area_m2 from territories where user_id = $1', [s.user_id])
          if (rows[0]) {
            await mysqlPool.query('update territory_meta set area_m2 = ? where user_id = ?', [
              rows[0].area_m2,
              s.user_id,
            ])
            await mysqlPool.query('update users set total_area_m2 = ? where id = ?', [
              rows[0].area_m2,
              s.user_id,
            ])
            await updateLeaderboard(s.user_id, rows[0].area_m2)
          }
        }
        broadcastInvasion(s.user_id, {
          type: 'territory_invaded',
          by: jwt.sub,
          area_m2: s.area_m2,
        })
      }

      await updateLeaderboard(jwt.sub, result.total_area_m2)

      return result
    } catch (err: any) {
      req.log.error({ err }, 'claim failed')
      return reply.code(500).send({ ok: false, error: 'claim_error', message: err?.message })
    } finally {
      client.release()
    }
  })
}