import { WebSocketServer, WebSocket } from 'ws'
import type { Server } from 'node:http'
import { verifyToken } from './auth.js'

let wss: WebSocketServer | null = null

/** 所有已连接的客户端（MVP 全量广播；阶段2按视口/用户订阅分流） */
const clients = new Set<WebSocket>()

export function attachWs(server: Server) {
  wss = new WebSocketServer({ server, path: '/ws' })

  wss.on('connection', (socket, req) => {
    // token 可选：未登录也能看公共跑者位置，登录后才能收私有入侵提醒
    const url = new URL(req.url ?? '/ws', 'http://localhost')
    const token = url.searchParams.get('token')
    const jwt = token ? verifyToken(token) : null
    ;(socket as any).userId = jwt?.sub ?? null

    clients.add(socket)
    socket.send(JSON.stringify({ type: 'hello', user_id: jwt?.sub ?? null }))

    socket.on('close', () => clients.delete(socket))
    socket.on('error', () => clients.delete(socket))
  })

  return wss
}

function sendTo(target: (ws: WebSocket) => boolean, payload: any) {
  const data = JSON.stringify(payload)
  for (const ws of clients) {
    if (ws.readyState !== WebSocket.OPEN) continue
    if (target(ws)) {
      try {
        ws.send(data)
      } catch {
        clients.delete(ws)
      }
    }
  }
}

/** 领地被入侵 → 只推给被入侵者 */
export function broadcastInvasion(userId: string, payload: any) {
  sendTo(ws => (ws as any).userId === userId, payload)
  // 同时广播一条全局战报，所有人地图上能看到变色
  sendTo(() => true, { type: 'territory_changed', user_id: userId })
}

/** 跑者位置 → 广播给所有人（MVP；阶段2 按视口过滤） */
export function broadcastRunners(payload: any) {
  sendTo(() => true, payload)
}

export function broadcastTerritoryChanged(userId: string) {
  sendTo(() => true, { type: 'territory_changed', user_id: userId })
}