import type { FastifyInstance } from 'fastify'
import { registerAuthRoutes } from './auth.routes.js'
import { registerClaimRoutes } from './claims.routes.js'
import { registerTerritoryRoutes } from './territories.routes.js'
import { registerRunRoutes } from './runs.routes.js'
import { registerRankingRoutes } from './ranking.routes.js'
import { registerPrivacyRoutes } from './privacy.routes.js'

export async function registerRoutes(app: FastifyInstance) {
  await registerAuthRoutes(app)
  await registerClaimRoutes(app)
  await registerTerritoryRoutes(app)
  await registerRunRoutes(app)
  await registerRankingRoutes(app)
  await registerPrivacyRoutes(app)
}