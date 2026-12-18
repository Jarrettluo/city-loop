import Redis from 'ioredis'
import { config } from '../config.js'

export const redis = new Redis({
  host: config.redis.host,
  port: config.redis.port,
  password: config.redis.password,
  lazyConnect: false,
  maxRetriesPerRequest: 2,
})

export const LB_KEY = 'cl:lb:area'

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

/** 排行榜：ZSET 成员=userId，分值=面积 */
export async function updateLeaderboard(userId: string, areaM2: number) {
  await redis.zadd(LB_KEY, areaM2, userId)
}

export async function topLeaderboard(n: number) {
  return redis.zrevrange(LB_KEY, 0, n - 1, 'WITHSCORES')
}