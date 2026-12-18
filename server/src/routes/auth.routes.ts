import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { mysqlPool } from '../db/mysql.js'
import { hashPassword, verifyPassword, signToken, userFromRequest } from '../auth.js'
import { config } from '../config.js'

/**
 * 登录/注册专用限流配置。
 * 全局是 120/min，但登录被撞库、注册被灌垃圾账号时，全局阀值太宽了。
 * 登录失败一律返回同一错误码，不区分「用户不存在」和「密码错」，
 * 否则等于给攻击者一个用户名枚举接口。
 */
const AUTH_RATE = {
  rateLimit: {
    max: config.rateLimit.authMax,
    timeWindow: config.rateLimit.window,
  },
}

/**
 * 领地图层配色（低饱和高级色系，循环使用）
 * 设计考虑：
 *  - 都压过饱和度，叠在浅色地图上不刺眼
 *  - 明度接近，谁大谁小不靠亮度区分，靠色相
 *  - 8 色循环，相邻色相拉开，尽量避免同屏撞色
 */
const COLORS = [
  '#3D8B8B', // 墨青
  '#B5716E', // 陶土红
  '#6F8F6A', // 苔绿
  '#C08F52', // 赭石
  '#6B7BA8', // 雾蓝
  '#9B6B8E', // 灰紫
  '#4A8CA8', // 湖蓝
  '#A87E4F', // 驼色
]

function pickColor(seed: number) {
  return COLORS[seed % COLORS.length]
}

export async function registerAuthRoutes(app: FastifyInstance) {
  app.post('/api/auth/register', { config: AUTH_RATE }, async (req, reply) => {
    const { username, password, nickname } = req.body as any
    if (!username || !password) {
      return reply.code(400).send({ ok: false, error: 'username_password_required' })
    }
    if (String(username).length < 2 || String(password).length < 4) {
      return reply.code(400).send({ ok: false, error: 'too_short' })
    }

    const [rows] = await mysqlPool.query('select id from users where username = ?', [username])
    if ((rows as any[]).length > 0) {
      return reply.code(409).send({ ok: false, error: 'username_taken' })
    }

    const id = randomUUID()
    const color = pickColor(Math.floor(Math.random() * COLORS.length))
    await mysqlPool.query(
      'insert into users (id, username, password_hash, nickname, color) values (?,?,?,?,?)',
      [id, username, hashPassword(password), nickname || username, color],
    )
    await mysqlPool.query(
      'insert into territory_meta (user_id) values (?) on duplicate key update user_id=user_id',
      [id],
    )

    const token = signToken({ sub: id, username })
    return { ok: true, token, user: { id, username, nickname: nickname || username, color } }
  })

  app.post('/api/auth/login', { config: AUTH_RATE }, async (req, reply) => {
    const { username, password } = req.body as any
    if (!username || !password) {
      return reply.code(400).send({ ok: false, error: 'username_password_required' })
    }
    const [rows] = await mysqlPool.query(
      'select id, username, password_hash, nickname, color, avatar_url, total_area_m2 from users where username = ?',
      [username],
    )
    const user = (rows as any[])[0]
    if (!user || !verifyPassword(password, user.password_hash)) {
      // 不区分「用户不存在」与「密码错」，避免用户名枚举
      return reply.code(401).send({ ok: false, error: 'bad_credentials' })
    }
    const token = signToken({ sub: user.id, username: user.username })
    return {
      ok: true,
      token,
      user: {
        id: user.id,
        username: user.username,
        nickname: user.nickname,
        color: user.color,
        avatar_url: user.avatar_url,
        total_area_m2: user.total_area_m2,
      },
    }
  })

  app.get('/api/auth/me', async (req, reply) => {
    const jwt = userFromRequest(req)
    if (!jwt) return reply.code(401).send({ ok: false, error: 'unauthorized' })
    const [rows] = await mysqlPool.query(
      'select id, username, nickname, color, avatar_url, total_area_m2, created_at from users where id = ?',
      [jwt.sub],
    )
    const user = (rows as any[])[0]
    if (!user) return reply.code(404).send({ ok: false, error: 'not_found' })
    return { ok: true, user }
  })
}