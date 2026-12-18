-- 城市跑图圈地 · PostGIS 几何库
-- 目标库: cityloop_geo (PostgreSQL 16 + PostGIS 3.4)

CREATE EXTENSION IF NOT EXISTS postgis;

-- ─────────────────────────────────────────────────────────────
-- 领地: 每用户一行，geom 为多次圈地 ST_Union 合并后的 MultiPolygon
-- 面积缓存 area_m2 一律按球面 ST_Area(geom::geography) 计算
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS territories (
  user_id          uuid PRIMARY KEY,
  geom             geometry(MultiPolygon, 4326) NOT NULL,
  area_m2          double precision NOT NULL DEFAULT 0,
  version          bigint NOT NULL DEFAULT 1,
  first_claimed_at timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT territories_geom_valid CHECK (ST_IsValid(geom))
);
CREATE INDEX IF NOT EXISTS territories_geom_gix ON territories USING GIST (geom);
CREATE INDEX IF NOT EXISTS territories_area_idx ON territories (area_m2 DESC);

-- ─────────────────────────────────────────────────────────────
-- 圈地记录（历史轨迹 / 战报来源）
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS claims (
  id          bigserial PRIMARY KEY,
  user_id     uuid NOT NULL,
  idem_key    text NOT NULL,
  ring        geometry(MultiPolygon, 4326) NOT NULL,
  area_m2     double precision NOT NULL,
  perimeter_m double precision NOT NULL,
  gained_m2   double precision NOT NULL DEFAULT 0,
  stolen      jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS claims_user_idx ON claims (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS claims_ring_gix ON claims USING GIST (ring);
CREATE UNIQUE INDEX IF NOT EXISTS claims_idem_uidx ON claims (user_id, idem_key);

-- ─────────────────────────────────────────────────────────────
-- 隐私区: 家/公司等不可被占领区域（user_id 为 NULL 表示全局）
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS privacy_zones (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid,
  geom       geometry(Polygon, 4326) NOT NULL,
  radius_m   double precision,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS privacy_zones_gix ON privacy_zones USING GIST (geom);
CREATE INDEX IF NOT EXISTS privacy_zones_user_idx ON privacy_zones (user_id);

-- ─────────────────────────────────────────────────────────────
-- 幂等键: 与结算同一事务写入，天然防重放
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS claim_requests (
  idem_key   text PRIMARY KEY,
  user_id    uuid NOT NULL,
  response   jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS claim_requests_created_idx ON claim_requests (created_at);