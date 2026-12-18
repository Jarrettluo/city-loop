-- ============================================================
-- 迁移 03: 幂等键按用户隔离
-- ============================================================
-- 背景（安全缺陷）：
--   claim_requests 原以 idem_key 为全局主键，重放查询只按 key 匹配、
--   不校验 user_id。攻击者只要猜到/复用别人的 key，就能读到对方的
--   结算结果（含被抢明细与完整几何）。
--
-- 修复：
--   主键改为 (user_id, idem_key)，查询与写入均带 user_id。
--   同一用户的幂等语义不变（断网重试仍返回上次结果）。
--
-- 回滚：见文件末尾注释块。
-- ============================================================

BEGIN;

-- 1. 去掉旧主键
ALTER TABLE claim_requests DROP CONSTRAINT IF EXISTS claim_requests_pkey;

-- 2. 建复合主键（若历史数据有重复 user_id+idem_key 会失败，需先清理）
ALTER TABLE claim_requests
  ADD CONSTRAINT claim_requests_pkey PRIMARY KEY (user_id, idem_key);

-- 3. 保留按 key 查询的索引（运维排查用，不再唯一）
CREATE INDEX IF NOT EXISTS claim_requests_idem_idx ON claim_requests (idem_key);

COMMIT;

-- ── 回滚 SQL（如需）────────────────────────────────────────────
-- BEGIN;
-- ALTER TABLE claim_requests DROP CONSTRAINT IF EXISTS claim_requests_pkey;
-- ALTER TABLE claim_requests ADD CONSTRAINT claim_requests_pkey PRIMARY KEY (idem_key);
-- DROP INDEX IF EXISTS claim_requests_idem_idx;
-- COMMIT;