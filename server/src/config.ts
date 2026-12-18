import 'dotenv/config'

function req(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback
  if (v === undefined) throw new Error(`Missing env: ${name}`)
  return v
}

export const config = {
  port: Number(process.env.PORT ?? 7400),
  jwtSecret: req('JWT_SECRET', 'dev-only-change-me'),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '30d',

  mysql: {
    host: process.env.MYSQL_HOST ?? '127.0.0.1',
    port: Number(process.env.MYSQL_PORT ?? 3306),
    user: process.env.MYSQL_USER ?? 'root',
    password: req('MYSQL_PASSWORD'),
    database: process.env.MYSQL_DATABASE ?? 'cityloop',
  },

  pg: {
    host: process.env.PG_HOST ?? '127.0.0.1',
    port: Number(process.env.PG_PORT ?? 5434),
    user: process.env.PG_USER ?? 'cityloop',
    password: req('PG_PASSWORD'),
    database: process.env.PG_DATABASE ?? 'cityloop_geo',
  },

  redis: {
    host: process.env.REDIS_HOST ?? '127.0.0.1',
    port: Number(process.env.REDIS_PORT ?? 6379),
    password: process.env.REDIS_PASSWORD || undefined,
  },

  claim: {
    minAreaM2: Number(process.env.CLAIM_MIN_AREA_M2 ?? 200),
    minPerimeterM: Number(process.env.CLAIM_MIN_PERIMETER_M ?? 120),
    maxSpeedKmh: Number(process.env.MAX_SPEED_KMH ?? 20),
  },
}