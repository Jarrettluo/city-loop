import Redis from 'ioredis'
import { config } from '../config.js'

export const redis = new Redis({
  host: config.redis.host,
  port: config.redis.port,
  password: config.redis.password,
  lazyConnect: false,
  maxRetriesPerRequest: 2,
})

export async function redisHealth(): Promise<boolean> {
  try {
    const pong = await redis.ping()
    return pong === 'PONG'
  } catch {
    return false
  }
}

/** 在线跑者位置，TTL 60s */
export async function setRunnerPosition(userId: string, lng: number, lat: number) {
  await redis.set(
    `cl:pos:${userId}`,
    JSON.stringify({ lng, lat, t: Date.now() }),
    'EX',
    60,
  )
}

// ⚠️ 排行榜的 Redis ZSET 已移除：面积权威源是 PostGIS。
// Redis 只负责「在线跑者位置」这类短 TTL 的瞬时状态；
// 把面积缓存到 Redis 会无法反映「被抢」「衰减」，成为永远超期的第二数据源。