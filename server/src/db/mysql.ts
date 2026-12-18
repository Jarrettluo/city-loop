import mysql from 'mysql2/promise'
import { config } from '../config.js'

export const mysqlPool = mysql.createPool({
  host: config.mysql.host,
  port: config.mysql.port,
  user: config.mysql.user,
  password: config.mysql.password,
  database: config.mysql.database,
  waitForConnections: true,
  connectionLimit: 10,
  charset: 'utf8mb4',
  // MySQL 容器跑在 UTC，但宿主机是 Asia/Shanghai。
  // 默认 mysql2 会把 DATETIME 字符串当本地时间解析 → 时间戳差 8 小时，
  // 前端会显示成"8 小时前"。显式声明为 UTC 才能得到正确的时间点。
  timezone: 'Z',
  dateStrings: false,
})

export async function mysqlHealth(): Promise<boolean> {
  try {
    const [rows] = await mysqlPool.query('select 1 as ok')
    return Boolean((rows as any[])[0]?.ok)
  } catch {
    return false
  }
}