/**
 * WebSocket 客户端：接收「领地被入侵」与「跑者位置」推送。
 * 连接地址与页面同源（nginx 反代到后端 /ws）。
 */
import { useEffect, useRef } from 'react'
import { getToken } from '../api'

export interface WsHandlers {
  onInvaded?: (payload: { by: string; area_m2: number }) => void
  onTerritoryChanged?: (payload: { user_id: string }) => void
  onRunnerPosition?: (payload: { user_id: string; lng: number; lat: number }) => void
  onOpen?: () => void
  onClose?: () => void
}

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
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const token = getToken()
      const url = `${proto}//${location.host}/runmap/ws${token ? `?token=${encodeURIComponent(token)}` : ''}`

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

      socket.onclose = () => {
        h.current.onClose?.()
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