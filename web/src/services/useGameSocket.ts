/**
 * WebSocket 客户端：接收「领地被入侵」与「跑者位置」推送。
 * 连接地址与页面同源（nginx 反代到后端 /ws）。
 *
 * ⚠️ 服务端现在要求必须带有效 token：GPS 属敏感个人信息，
 *    不能向匿名连接广播用户实时位置。因此：
 *    - 没有 token 就不连接（避免无谓的 4401 重连风暴）
 *    - 收到 4401（未认证）立即停止重连，等下次登录态变化再连
 */
import { useEffect, useRef } from 'react'
import { getToken } from '../api'

export interface WsHandlers {
  onInvaded?: (payload: { by: string; area_m2: number }) => void
  onTerritoryChanged?: (payload: { user_id: string }) => void
  onRunnerPosition?: (payload: { user_id: string; lng: number; lat: number }) => void
  onOpen?: () => void
  onClose?: () => void
  onUnauthorized?: () => void
}

/** 服务端定义的「未认证」关闭码 */
const CLOSE_UNAUTHORIZED = 4401

export function useGameSocket(handlers: WsHandlers, enabled: boolean) {
  const ws = useRef<WebSocket | null>(null)
  const retry = useRef(0)
  const alive = useRef(true)
  const h = useRef(handlers)
  h.current = handlers

  useEffect(() => {
    if (!enabled) return
    alive.current = true

    function connect() {
      if (!alive.current) return

      const token = getToken()
      // 没登录就不连：服务端会直接拒，重连没有意义
      if (!token) {
        h.current.onUnauthorized?.()
        return
      }

      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const url = `${proto}//${location.host}/runmap/ws?token=${encodeURIComponent(token)}`

      let socket: WebSocket
      try {
        socket = new WebSocket(url)
      } catch {
        return
      }
      ws.current = socket

      socket.onopen = () => {
        retry.current = 0
        h.current.onOpen?.()
      }

      socket.onmessage = ev => {
        let msg: any
        try {
          msg = JSON.parse(ev.data)
        } catch {
          return
        }
        if (msg.type === 'territory_invaded') h.current.onInvaded?.(msg)
        else if (msg.type === 'territory_changed') h.current.onTerritoryChanged?.(msg)
        else if (msg.type === 'runner_position') h.current.onRunnerPosition?.(msg)
      }

      socket.onclose = ev => {
        h.current.onClose?.()
        // 未认证（token 过期/失效）：不再重连，交给上层提示重新登录
        if (ev.code === CLOSE_UNAUTHORIZED) {
          h.current.onUnauthorized?.()
          return
        }
        if (!alive.current) return
        // 指数退避重连，最长 30s
        const delay = Math.min(30_000, 1000 * 2 ** retry.current)
        retry.current = Math.min(retry.current + 1, 5)
        setTimeout(connect, delay)
      }

      socket.onerror = () => {
        // 交由 onclose 处理重连
      }
    }

    connect()

    return () => {
      alive.current = false
      ws.current?.close()
      ws.current = null
    }
  }, [enabled])
}