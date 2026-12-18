-- 城市跑图圈地 · 跑团与好友（排行榜页需要）
USE cityloop;

-- ─────────────────────────────────────────────────────────────
-- 跑团
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS clans (
  id         CHAR(36) PRIMARY KEY,
  name       VARCHAR(32) NOT NULL,
  emoji      VARCHAR(8) NOT NULL DEFAULT '🏃',
  intro      VARCHAR(200) NULL,
  owner_id   CHAR(36) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_clan_name (name),
  KEY idx_clan_owner (owner_id)
) ENGINE=InnoDB;

-- 一个用户同一时间只能在一个跑团里
CREATE TABLE IF NOT EXISTS clan_members (
  clan_id   CHAR(36) NOT NULL,
  user_id   CHAR(36) NOT NULL,
  joined_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (clan_id, user_id),
  UNIQUE KEY uk_clan_user (user_id),
  KEY idx_clan_member_clan (clan_id),
  CONSTRAINT fk_cm_clan FOREIGN KEY (clan_id) REFERENCES clans(id) ON DELETE CASCADE,
  CONSTRAINT fk_cm_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─────────────────────────────────────────────────────────────
-- 好友（单向关注，好友榜取"我关注的人 + 我"）
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS friends (
  user_id    CHAR(36) NOT NULL,
  friend_id  CHAR(36) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, friend_id),
  KEY idx_friend_target (friend_id),
  CONSTRAINT fk_fr_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_fr_target FOREIGN KEY (friend_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;