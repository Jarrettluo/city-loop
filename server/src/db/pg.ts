import pg from 'pg'
import { config } from '../config.js'

export const pgPool = new pg.Pool({
  host: config.pg.host,
  port: config.pg.port,
  user: config.pg.user,
  password: config.pg.password,
  database: config.pg.database,
  max: 10,
})

export async function pgHealth(): Promise<boolean> {
  try {
    const r = await pgPool.query('select postgis_version() as v')
    return Boolean(r.rows[0]?.v)
  } catch {
    return false
  }
}