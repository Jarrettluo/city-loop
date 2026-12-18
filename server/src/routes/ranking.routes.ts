import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { mysqlPool } from '../db/mysql.js'
import { pgPool } from '../db/pg.js'
import { userFromRequest } from '../auth.js'

/** 从 PostGIS 批量取用户面积（排行榜的权威数据源） */
async function areasOf(userIds: string[]): Promise<Map<string, number>> {
  if (userIds.length === 0) return new Map()
  const { rows } = await pgPool.query(
    'select user_id, area_m2 from territories where user_id = any($1::uuid[])',
    [userIds],
  )
  return new Map(rows.map(r => [r.user_id, Number(r.area_m2)]))
}

/** 取用户基本信息 */
async function usersOf(userIds: string[]): Promise<Map<string, any>> {
  if (userIds.length === 0) return new Map()
  const [rows] = await mysqlPool.query(
    'select id, username, nickname, color, avatar_url from users where id in (?)',
    [userIds],
  )
  return new Map((rows as any[]).map(u => [u.id, u]))
}

interface RankRow {
  rank: number
  user_id: string
  area_m2: number
  nickname: string
  color: string
  clan_name?: string | null
  clan_emoji?: string | null
}

/** 排序并加名次，附带跑团名 */
async function buildUserRanking(userIds: string[]): Promise<RankRow[]> {
  const [areaMap, userMap] = await Promise.all([areasOf(userIds), usersOf(userIds)])

  // 用户 → 跑团
  let clanOf = new Map<string, { name: string; emoji: string }>()
  if (userIds.length > 0) {
    const [rows] = await mysqlPool.query(
      `select cm.user_id, c.name, c.emoji
         from clan_members cm join clans c on c.id = cm.clan_id
        where cm.user_id in (?)`,
      [userIds],
    )
    clanOf = new Map((rows as any[]).map(r => [r.user_id, { name: r.name, emoji: r.emoji }]))
  }

  const list = userIds
    .map(id => {
      const u = userMap.get(id)
      if (!u) return null
      const clan = clanOf.get(id)
      return {
        user_id: id,
        area_m2: areaMap.get(id) ?? 0,
        nickname: u.nickname,
        color: u.color,
        clan_name: clan?.name ?? null,
        clan_emoji: clan?.emoji ?? null,
      }
    })
    .filter(Boolean) as Omit<RankRow, 'rank'>[]

  list.sort((a, b) => b.area_m2 - a.area_m2)
  return list.map((r, i) => ({ ...r, rank: i + 1 }))
}

export async function registerRankingRoutes(app: FastifyInstance) {
  /**
   * 排行榜。scope = city | friends | clan
   * - city: 全服（MVP 没有按城市切分，先用全量）
   * - friends: 我关注的人 + 我
   * - clan: 按跑团汇总
   */
  app.get('/api/ranking', async (req, reply) => {
    const jwt = userFromRequest(req)
    const q = req.query as any
    const scope: 'city' | 'friends' | 'clan' = ['city', 'friends', 'clan'].includes(q.scope)
      ? q.scope
      : 'city'
    const limit = Math.min(Number(q.limit ?? 50), 100)

    if (scope === 'city') {
      const [rows] = await mysqlPool.query('select id from users order by created_at asc limit 500')
      const ids = (rows as any[]).map(r => r.id)
      const ranking = await buildUserRanking(ids)

      let me: RankRow | null = null
      if (jwt) {
        const mine = ranking.find(r => r.user_id === jwt.sub) ?? null
        me = mine
        // 我不在前 500 里也要能显示自己的名次
        if (!me) {
          const all = await buildUserRanking(
            ((await mysqlPool.query('select id from users'))[0] as any[]).map(r => r.id),
          )
          me = all.find(r => r.user_id === jwt.sub) ?? null
        }
      }
      return { ok: true, scope, ranking: ranking.slice(0, limit), me }
    }

    if (scope === 'friends') {
      if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
      const [rows] = await mysqlPool.query('select friend_id from friends where user_id = ?', [jwt.sub])
      const ids = [...new Set([jwt.sub, ...(rows as any[]).map(r => r.friend_id)])]
      const ranking = await buildUserRanking(ids)
      return {
        ok: true,
        scope,
        ranking: ranking.slice(0, limit),
        me: ranking.find(r => r.user_id === jwt.sub) ?? null,
      }
    }

    // clan：按跑团成员面积求和
    const [clans] = await mysqlPool.query('select id, name, emoji, intro from clans order by created_at asc')
    const clanList = clans as any[]
    if (clanList.length === 0) {
      return { ok: true, scope, clans: [], me: null }
    }

    const [memRows] = await mysqlPool.query(
      'select clan_id, user_id from clan_members where clan_id in (?)',
      [clanList.map(c => c.id)],
    )
    const members = memRows as any[]
    const allUserIds = [...new Set(members.map(m => m.user_id))]
    const areaMap = await areasOf(allUserIds)

    const byClan = new Map<string, { total: number; count: number; members: { id: string; area: number }[] }>()
    for (const c of clanList) byClan.set(c.id, { total: 0, count: 0, members: [] })
    for (const m of members) {
      const bucket = byClan.get(m.clan_id)
      if (!bucket) continue
      const a = areaMap.get(m.user_id) ?? 0
      bucket.total += a
      bucket.count += 1
      bucket.members.push({ id: m.user_id, area: a })
    }

    const clanRanking = clanList
      .map(c => {
        const b = byClan.get(c.id)!
        return {
          clan_id: c.id,
          name: c.name,
          emoji: c.emoji,
          intro: c.intro,
          area_m2: Math.round(b.total),
          member_count: b.count,
          avg_m2: b.count > 0 ? Math.round(b.total / b.count) : 0,
        }
      })
      .sort((a, b) => b.area_m2 - a.area_m2)
      .map((r, i) => ({ ...r, rank: i + 1 }))

    let myClan = null
    if (jwt) {
      const [mine] = await mysqlPool.query('select clan_id from clan_members where user_id = ?', [jwt.sub])
      const cid = (mine as any[])[0]?.clan_id
      if (cid) myClan = clanRanking.find(r => r.clan_id === cid) ?? null
    }

    return { ok: true, scope, clans: clanRanking.slice(0, limit), me: myClan }
  })

  // ── 跑团：创建 / 加入 / 退出 / 我的
  app.post('/api/clans', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const { name, emoji, intro } = req.body as any
    if (!name || String(name).trim().length < 2) {
      return reply.code(400).send({ ok: false, error: 'name_too_short' })
    }

    const [exist] = await mysqlPool.query('select id from clans where name = ?', [String(name).trim()])
    if ((exist as any[]).length > 0) {
      return reply.code(409).send({ ok: false, error: 'name_taken' })
    }

    const [mine] = await mysqlPool.query('select clan_id from clan_members where user_id = ?', [jwt.sub])
    if ((mine as any[]).length > 0) {
      return reply.code(409).send({ ok: false, error: 'already_in_clan' })
    }

    const id = randomUUID()
    await mysqlPool.query('insert into clans (id, name, emoji, intro, owner_id) values (?,?,?,?,?)', [
      id,
      String(name).trim(),
      emoji || '🏃',
      intro || null,
      jwt.sub,
    ])
    await mysqlPool.query('insert into clan_members (clan_id, user_id) values (?,?)', [id, jwt.sub])
    return { ok: true, clan: { id, name: String(name).trim(), emoji: emoji || '🏃' } }
  })

  app.get('/api/clans', async () => {
    const [rows] = await mysqlPool.query(
      `select c.id, c.name, c.emoji, c.intro,
              (select count(*) from clan_members m where m.clan_id = c.id) as member_count
         from clans c order by c.created_at asc`,
    )
    return { ok: true, clans: rows }
  })

  app.post('/api/clans/:clanId/join', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const { clanId } = req.params as any

    const [clan] = await mysqlPool.query('select id from clans where id = ?', [clanId])
    if ((clan as any[]).length === 0) return reply.code(404).send({ ok: false, error: 'clan_not_found' })

    const [mine] = await mysqlPool.query('select clan_id from clan_members where user_id = ?', [jwt.sub])
    const cur = (mine as any[])[0]?.clan_id
    if (cur === clanId) return { ok: true, already: true }
    if (cur) return reply.code(409).send({ ok: false, error: 'already_in_clan' })

    await mysqlPool.query('insert into clan_members (clan_id, user_id) values (?,?)', [clanId, jwt.sub])
    return { ok: true }
  })

  app.post('/api/clans/leave', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    await mysqlPool.query('delete from clan_members where user_id = ?', [jwt.sub])
    return { ok: true }
  })

  app.get('/api/clans/mine', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const [rows] = await mysqlPool.query(
      `select c.id, c.name, c.emoji, c.intro, c.owner_id,
              (select count(*) from clan_members m2 where m2.clan_id = c.id) as member_count
         from clan_members m join clans c on c.id = m.clan_id
        where m.user_id = ?`,
      [jwt.sub],
    )
    return { ok: true, clan: (rows as any[])[0] ?? null }
  })

  /**
   * 跑团地盘：所有成员领地的并集（团队站位范围）
   * 前端用它在地图上画出「我们队占的这一片」
   */
  app.get('/api/clans/:clanId/territory', async (req, reply) => {
    const { clanId } = req.params as any

    const [clanRows] = await mysqlPool.query(
      'select id, name, emoji, intro from clans where id = ?',
      [clanId],
    )
    const clan = (clanRows as any[])[0]
    if (!clan) return reply.code(404).send({ ok: false, error: 'clan_not_found' })

    const [memRows] = await mysqlPool.query(
      'select user_id from clan_members where clan_id = ?',
      [clanId],
    )
    const memberIds = (memRows as any[]).map(r => r.user_id)
    if (memberIds.length === 0) {
      return { ok: true, clan, member_count: 0, area_m2: 0, geometry: null, members: [] }
    }

    // 并集在 PostGIS 里算（权威几何），再用球面算总面积
    const { rows } = await pgPool.query(
      `with merged as (
         select ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Union(geom)), 3))::geometry(MultiPolygon,4326) as g
           from territories where user_id = any($1::uuid[])
       )
       select ST_AsGeoJSON(g)::jsonb as geojson,
              ST_Area(g::geography) as area_m2
         from merged`,
      [memberIds],
    )
    const row = rows[0]

    const areaMap = await areasOf(memberIds)
    const userMap = await usersOf(memberIds)
    const members = memberIds
      .map(id => ({
        user_id: id,
        nickname: userMap.get(id)?.nickname ?? '未知',
        color: userMap.get(id)?.color ?? '#8ba09c',
        area_m2: Math.round(areaMap.get(id) ?? 0),
      }))
      .sort((a, b) => b.area_m2 - a.area_m2)

    return {
      ok: true,
      clan,
      member_count: memberIds.length,
      area_m2: Math.round(Number(row?.area_m2 ?? 0)),
      geometry: row?.geojson ?? null,
      members,
    }
  })

  // ── 好友：关注 / 取关 / 列表 / 搜索
  app.post('/api/friends/:userId', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const { userId } = req.params as any
    if (userId === jwt.sub) return reply.code(400).send({ ok: false, error: 'cannot_follow_self' })

    const [target] = await mysqlPool.query('select id from users where id = ?', [userId])
    if ((target as any[]).length === 0) return reply.code(404).send({ ok: false, error: 'user_not_found' })

    await mysqlPool.query(
      'insert into friends (user_id, friend_id) values (?,?) on duplicate key update user_id=user_id',
      [jwt.sub, userId],
    )
    return { ok: true }
  })

  app.delete('/api/friends/:userId', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const { userId } = req.params as any
    await mysqlPool.query('delete from friends where user_id = ? and friend_id = ?', [jwt.sub, userId])
    return { ok: true }
  })

  app.get('/api/friends', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const [rows] = await mysqlPool.query(
      `select u.id, u.username, u.nickname, u.color
         from friends f join users u on u.id = f.friend_id
        where f.user_id = ? order by f.created_at desc`,
      [jwt.sub],
    )
    return { ok: true, friends: rows }
  })

  /** 搜人（按用户名/昵称模糊匹配，用于加好友） */
  app.get('/api/users/search', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const q = String((req.query as any).q ?? '').trim()
    if (q.length < 1) return { ok: true, users: [] }

    const [rows] = await mysqlPool.query(
      `select u.id, u.username, u.nickname, u.color,
              (select count(*) from friends f where f.user_id = ? and f.friend_id = u.id) as is_friend
         from users u
        where u.id <> ? and (u.username like ? or u.nickname like ?)
        order by u.created_at asc limit 20`,
      [jwt.sub, jwt.sub, `%${q}%`, `%${q}%`],
    )
    return { ok: true, users: rows }
  })
}