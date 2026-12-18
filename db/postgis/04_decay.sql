-- ============================================================
-- 迁移 04: 领地衰减
-- ============================================================
-- 规则（与需求一致）：
--   连续 7 天不出门 → 从第 8 天起每天衰减 10%
--   衰减到 < 1000 ㎡ 直接清空（占地太小没有意义）
--   一旦再次圈地 → 计时归零，衰减记录清空
--
-- 为什么不用 pg_cron：容器里没有该扩展（pg_available_extensions 查无此项）。
-- 改用宿主 systemd timer 每天调用一次 apply_territory_decay()。
--
-- 幂等设计（关键）：
--   不是「每次调用衰减 10%」，而是「算清楚应衰减多少天，只补差额」。
--   decayed_days 记录已经衰减过的天数，重复调用不会二次衰减。
--   否则定时器一天被触发两次，地就被多扣一倍。
-- ============================================================

BEGIN;

-- 领地活跃时间与已衰减天数
ALTER TABLE territories
  ADD COLUMN IF NOT EXISTS last_active_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS decayed_days int NOT NULL DEFAULT 0;

COMMENT ON COLUMN territories.last_active_at IS '该用户最后一次成功圈地的时间；衰减计时从这里开始';
COMMENT ON COLUMN territories.decayed_days IS '已按 10%/天 结算过的天数；重复调用不会二次衰减';

COMMIT;

-- ── 衰减主函数 ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION apply_territory_decay(
  p_now            timestamptz DEFAULT now(),
  p_grace_days     int   DEFAULT 7,
  p_daily_rate     double precision DEFAULT 0.10,
  p_min_area_m2    double precision DEFAULT 1000
) RETURNS jsonb
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_row        RECORD;
  v_owed       int;
  v_factor     double precision;
  v_new_geom   geometry;
  v_new_area   double precision;
  v_decayed    int := 0;
  v_deleted    int := 0;
  v_skipped    int := 0;
BEGIN
  FOR v_row IN
    SELECT user_id, geom, area_m2, last_active_at, decayed_days
      FROM territories
     FOR UPDATE
  LOOP
    -- 已经过了几天（向下取整，不满一天不算）
    DECLARE
      v_inactive int := floor(extract(epoch from (p_now - v_row.last_active_at)) / 86400);
      v_payable  int := greatest(0, v_inactive - p_grace_days);
    BEGIN
      v_owed := v_payable - coalesce(v_row.decayed_days, 0);
      IF v_owed <= 0 THEN
        v_skipped := v_skipped + 1;
        CONTINUE;
      END IF;

      -- ⚠️ 关键：几何按线性比例缩放，面积按「平方」变化。
      --    想让面积剩 (1-rate)^days，线性缩放因子必须是它的平方根。
      --    直接乘 (1-rate)^days 会把 10%/天 变成 1-(0.9²)=19%/天（实测踩过）。
      v_factor := sqrt(power(1.0 - p_daily_rate, v_owed));

      -- 逐块（MultiPolygon 的每个 part）绕自身质心缩放，
      -- 避免整体质心落在几块地中间时把远处的块挤成一团。
      SELECT ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Collect(g2)), 3))::geometry(MultiPolygon, 4326)
        INTO v_new_geom
        FROM (
          SELECT ST_Translate(
                   ST_Scale(
                     ST_Translate(d.geom, -ST_X(ST_Centroid(d.geom)), -ST_Y(ST_Centroid(d.geom))),
                     v_factor, v_factor
                   ),
                   ST_X(ST_Centroid(d.geom)), ST_Y(ST_Centroid(d.geom))
                 ) AS g2
            FROM (SELECT (ST_Dump(v_row.geom)).geom AS geom) d
        ) s;

      IF v_new_geom IS NULL OR ST_IsEmpty(v_new_geom) THEN
        DELETE FROM territories WHERE user_id = v_row.user_id;
        v_deleted := v_deleted + 1;
        CONTINUE;
      END IF;

      v_new_area := ST_Area(v_new_geom::geography);

      -- 衰减到阈值以下直接清空（占地太小没有维持价值）
      IF v_new_area < p_min_area_m2 THEN
        DELETE FROM territories WHERE user_id = v_row.user_id;
        v_deleted := v_deleted + 1;
      ELSE
        UPDATE territories
           SET geom = v_new_geom,
               area_m2 = v_new_area,
               decayed_days = v_payable,
               version = version + 1,
               updated_at = p_now
         WHERE user_id = v_row.user_id;
        v_decayed := v_decayed + 1;
      END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'executed_at', p_now,
    'decayed', v_decayed,
    'deleted', v_deleted,
    'skipped', v_skipped
  );
END;
$fn$;

-- ── 活跃标记：圈地成功后由 claim_territory 调用 ─────────────
CREATE OR REPLACE FUNCTION touch_territory_activity(p_user_id uuid, p_at timestamptz DEFAULT now())
RETURNS void
LANGUAGE sql
AS $fn$
  UPDATE territories
     SET last_active_at = p_at,
         decayed_days = 0
   WHERE user_id = p_user_id;
$fn$;