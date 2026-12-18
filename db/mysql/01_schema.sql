-- 城市跑图圈地 · MySQL 业务库
-- 复用现有 alldocs-mysql 容器，独立库 cityloop

CREATE DATABASE IF NOT EXISTS cityloop
  DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

USE cityloop;

-- ─────────────────────────────────────────────────────────────
-- 用户
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id            CHAR(36) PRIMARY KEY,
  username      VARCHAR(32) NOT NULL UNIQUE,
  password_hash VARCHAR(100) NOT NULL,
  nickname      VARCHAR(32) NOT NULL,
  avatar_url    VARCHAR(500) NULL,
  color         VARCHAR(16) NOT NULL DEFAULT '#22d3ee',
  total_area_m2 DOUBLE NOT NULL DEFAULT 0,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ─────────────────────────────────────────────────────────────
-- 跑步会话（历史轨迹）
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS runs (
  id            CHAR(36) PRIMARY KEY,
  user_id       CHAR(36) NOT NULL,
  started_at    TIMESTAMP NOT NULL,
  ended_at      TIMESTAMP NULL,
  distance_m    DOUBLE NOT NULL DEFAULT 0,
  duration_s    INT NOT NULL DEFAULT 0,
  point_count   INT NOT NULL DEFAULT 0,
  track_geojson JSON NULL,
  status        ENUM('running','finished','aborted') NOT NULL DEFAULT 'running',
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_runs_user (user_id, started_at DESC),
  CONSTRAINT fk_runs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─────────────────────────────────────────────────────────────
-- 领地元数据镜像（几何在 PostGIS，此处只存可查询的业务字段）
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS territory_meta (
  user_id        CHAR(36) PRIMARY KEY,
  area_m2        DOUBLE NOT NULL DEFAULT 0,
  claim_count    INT NOT NULL DEFAULT 0,
  first_claim_at TIMESTAMP NULL,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_tmeta_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─────────────────────────────────────────────────────────────
-- 战报：占领 / 抢夺 / 衰减
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS territory_events (
  id          BIGINT AUTO_INCREMENT PRIMARY KEY,
  type        ENUM('claim','steal','decay','lost') NOT NULL,
  actor_id    CHAR(36) NOT NULL,
  target_id   CHAR(36) NULL,
  area_m2     DOUBLE NOT NULL DEFAULT 0,
  detail      JSON NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_events_created (created_at DESC),
  KEY idx_events_actor (actor_id, created_at DESC),
  KEY idx_events_target (target_id, created_at DESC)
) ENGINE=InnoDB;

-- ─────────────────────────────────────────────────────────────
-- 领地点赞（阶段2）
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS territory_likes (
  user_id      CHAR(36) NOT NULL,
  owner_id     CHAR(36) NOT NULL,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, owner_id)
) ENGINE=InnoDB;