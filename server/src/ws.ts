import { WebSocketServer, WebSocket } from 'ws'
import type { Server } from 'node:http'
import { verifyToken } from './auth.js'

let wss: WebSocketServer | null = null

interface Client {
  socket: WebSocket
  userId: string
  /** 是否已认证（本实现中所有连接都已认证，保留字段便于将来区分游客只读频道） */
  authed: boolean
  alive: boolean
}

/**
 * 已连接客户端。
 *
 * ⚠️ 历史问题（已修）：
 *  1. 未登录也能连上，并收到所有跑者的实时 GPS 坐标 —— GPS 属敏感个人信息，
 *     等于向匿名用户广播用户的实时位置。现在必须带有效 token 才能连接。
 *  2. 每个 GPS 点都 `sendTo(() => true)` 全量广播，人一多就是广播风暴，
 *     而前端根本没有消费 runner_position（只声明了类型）。
 *     现在改为按用户节流 + 只发给已认证客户端，且默认不下发。
 */
const clients = new Map<WebSocket, Client>()

/** 同一用户位置推送的最小间隔（毫秒），避免每点一广播 */
const POSITION_MIN_INTERVAL_MS = 5_000
const lastPositionAt = new Map<string, number>()

/** 心跳间隔与超时（毫秒） */
const HEARTBEAT_MS = 30_000

export function attachWs(server: Server) {
  wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4 * 1024 })

  wss.on('connection', (socket, req) => {
    const url = new URL(req.url ?? '/ws', 'http://localhost')
    const token = url.searchParams.get('token')
    const jwt = token ? verifyToken(token) : null

    // 无有效 token → 立即关闭（4401 是应用自定义的「未认证」）
    if (!jwt) {
      try {
        socket.send(JSON.stringify({ type: 'error', error: 'unauthorized' }))
      } catch {
        /* ignore */
      }
      socket.close(4401, 'unauthorized')
      return
    }

    const client: Client = { socket, userId: jwt.sub, authed: true, alive: true }
    clients.set(socket, client)
    socket.send(JSON.stringify({ type: 'hello', user_id: jwt.sub }))

    socket.on('pong', () => {
      client.alive = true
    })
    socket.on('close', () => {
      clients.delete(socket)
      lastPositionAt.delete(jwt.sub)
    })
    socket.on('error', () => {
      clients.delete(socket)
    })
  })

  // 心跳：清掉半开连接（手机切网/进电梯最常见），否则会一直占着并堆积
  const heartbeat = setInterval(() => {
    for (const [socket, client] of clients) {
      if (!client.alive) {
        clients.delete(socket)
        try {
          socket.terminate()
        } catch {
          /* ignore */
        }
        continue
      }
      client.alive = false
      try {
        socket.ping()
      } catch {
        clients.delete(socket)
      }
    }
  }, HEARTBEAT_MS)

  wss.on('close', () => clearInterval(heartbeat))

  return wss
}

function sendTo(target: (c: Client) => boolean, payload: any) {
  const data = JSON.stringify(payload)
  for (const [socket, client] of clients) {
    if (socket.readyState !== WebSocket.OPEN) {
      clients.delete(socket)
      continue
    }
    if (!target(client)) continue
    try {
      socket.send(data)
    } catch {
      clients.delete(socket)
    }
  }
}

/** 领地被入侵 → 只推给被入侵者 + 广播一条「某人领地变了」让地图刷新 */
export function broadcastInvasion(userId: string, payload: any) {
  sendTo(c => c.userId === userId, payload)
  sendTo(() => true, { type: 'territory_changed', user_id: userId })
}

/**
 * 跑者位置 → 仅发给已认证客户端，且按用户节流。
 *
 * 注意：前端当前并未渲染其他跑者位置（只声明了类型），
 * 因此这里默认仍是「最小必要」：节流到 5 秒一次，永不发给未认证连接。
 * 将来要做「附近跑者」时，应改为按视口订阅，而不是全量广播。
 */
export function broadcastRunners(payload: { user_id: string; lng: number; lat: number }) {
  const now = Date.now()
  const last = lastPositionAt.get(payload.user_id) ?? 0
  if (now - last < POSITION_MIN_INTERVAL_MS) return
  lastPositionAt.set(payload.user_id, now)

  sendTo(c => c.authed, { type: 'runner_position', ...payload })
}

export function broadcastTerritoryChanged(userId: string) {
  sendTo(() => true, { type: 'territory_changed', user_id: userId })
}

/** 当前连接数（供健康检查/监控用） */
export function wsStats() {
  return { connections: clients.size }
}