-- 城市跑图圈地 · 领地结算函数（PostGIS 权威结算）
-- 规则:
--   1. 新圈与旧圈重叠时，面积大的一方吞并面积小的一方（同面积时先提交者保有）
--   2. 同一平方米不允许被两人同时占有
--   3. 面积一律按球面 ST_Area(geom::geography) 计算
--   4. 隐私区从任何领地中切除
--   5. 全程单事务 + advisory lock 串行化，幂等键防重放

CREATE OR REPLACE FUNCTION claim_territory(
  p_user_id      uuid,
  p_geojson      jsonb,          -- GeoJSON geometry (Polygon / MultiPolygon)
  p_idem_key     text,
  p_min_area     double precision DEFAULT 200,
  p_min_perimeter double precision DEFAULT 120
) RETURNS jsonb
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_claim        geometry(MultiPolygon, 4326);
  v_claim_area   double precision;
  v_perimeter    double precision;
  v_raw          geometry;
  v_zone         geometry;
  v_other        RECORD;
  v_intersect    geometry;
  v_lost         double precision;
  v_remaining    geometry;
  v_stolen       jsonb := '[]'::jsonb;
  v_gained       double precision := 0;
  v_before       geometry(MultiPolygon, 4326);
  v_after        geometry(MultiPolygon, 4326);
  v_total        double precision := 0;
  v_resp         jsonb;
  v_cached       jsonb;
  v_min_fragment double precision := 30;   -- 丢弃 <30㎡ 的碎边角
  v_parts        int;
  v_total_area   double precision;
  v_largest_area double precision;
BEGIN
  -- ── 0. 串行化空间写入（MVP 全局锁；量大后可换网格细分锁）
  PERFORM pg_advisory_xact_lock(hashtext('cityloop.claim_territory'));

  -- ── 1. 幂等重放（必须带 user_id：全局按 key 匹配会让别人复用你的 key
  --    读到你的结算结果，含被抢明细与完整几何）
  SELECT response INTO v_cached
    FROM claim_requests
   WHERE idem_key = p_idem_key AND user_id = p_user_id;
  IF FOUND THEN
    RETURN v_cached;
  END IF;

  -- 同一个 key 已被别人用过：视为冲突，不做覆盖也不泄露内容
  IF EXISTS (SELECT 1 FROM claim_requests WHERE idem_key = p_idem_key) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'idempotency_key_conflict');
  END IF;

  -- ── 2. 几何清洗: 3D→2D，MakeValid 分解蝴蝶结，只保留多边形
  BEGIN
    v_raw := ST_Force2D(ST_GeomFromGeoJSON(p_geojson::text));
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_geojson');
  END;

  IF v_raw IS NULL OR ST_IsEmpty(v_raw) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'empty_geometry');
  END IF;

  v_raw := ST_MakeValid(v_raw);
  v_claim := ST_Multi(ST_CollectionExtract(v_raw, 3))::geometry(MultiPolygon, 4326);

  IF v_claim IS NULL OR ST_IsEmpty(v_claim) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_polygon_after_makevalid');
  END IF;

  v_claim := ST_SetSRID(v_claim, 4326);

  -- ── 2.5 8 字形拦截（计划明确要求：接受套索环、拒绝纯 8 字）
  --     自交环被 MakeValid 拆成多块后，若「非最大块」仍占总体 ≥5%，
  --     说明这是两条真实分支（8 字），而非 GPS 噪声造成的细小抽块。
  --     一律拒绝，避免「一次提交圈走两块不相邻的地」。
  SELECT count(*),
         coalesce(sum(ST_Area(g::geography)), 0),
         coalesce(max(ST_Area(g::geography)), 0)
    INTO v_parts, v_total_area, v_largest_area
    FROM (SELECT (ST_Dump(v_claim)).geom AS g) d;

  IF v_parts > 1 AND v_total_area > 0
     AND (v_total_area - v_largest_area) >= v_total_area * 0.05 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'reason', 'figure_eight_not_allowed',
      'parts', v_parts,
      'hint', '这一圈轨迹自己交叉了两次，换个路线跑个完整环'
    );
  END IF;

  -- ── 3. 面积 / 周长阈值（球面米制）
  v_claim_area := ST_Area(v_claim::geography);
  v_perimeter  := ST_Perimeter(v_claim::geography);

  IF v_claim_area < p_min_area THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'area_too_small',
                              'area_m2', round(v_claim_area::numeric, 2));
  END IF;
  IF v_perimeter < p_min_perimeter THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'loop_too_short',
                              'perimeter_m', round(v_perimeter::numeric, 2));
  END IF;

  -- ── 4. 隐私区切除（全局 + 所有人）
  -- ⚠️ 不能只切「自己的」：早期版本 WHERE user_id = p_user_id，
  --    导致别人的家/公司照样能被你圈走 —— 隐私区的意义就是「谁都不能占」。
  --    这里对所有隐私区做 difference，且不泄露隐私区位置（只体现在被切掉的面积上）。
  FOR v_zone IN
    SELECT geom FROM privacy_zones
  LOOP
    v_claim := ST_Difference(v_claim, v_zone)::geometry(MultiPolygon, 4326);
  END LOOP;

  IF v_claim IS NULL OR ST_IsEmpty(v_claim) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'fully_inside_privacy_zone');
  END IF;

  v_claim_area := ST_Area(v_claim::geography);

  -- ── 5. 大圈吃小圈结算
  --    与每一块相交领地比较面积；本圈更大则吞掉对方重叠部分，否则被对方切掉
  FOR v_other IN
    SELECT user_id, geom, area_m2
      FROM territories
     WHERE user_id <> p_user_id
       AND geom && v_claim
       AND ST_Intersects(geom, v_claim)
     ORDER BY area_m2 DESC
  LOOP
    v_intersect := ST_Intersection(v_other.geom, v_claim);
    IF v_intersect IS NULL OR ST_IsEmpty(v_intersect) THEN
      CONTINUE;
    END IF;

    v_lost := ST_Area(v_intersect::geography);
    IF v_lost <= 0 THEN
      CONTINUE;
    END IF;

    IF v_claim_area > v_other.area_m2 THEN
      -- 本圈更大 → 吞并对方被覆盖的部分
      v_remaining := ST_Difference(v_other.geom, v_claim);
      IF v_remaining IS NULL OR ST_IsEmpty(v_remaining) THEN
        DELETE FROM territories WHERE user_id = v_other.user_id;
      ELSE
        UPDATE territories
           SET geom = ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Force2D(v_remaining)), 3))::geometry(MultiPolygon, 4326),
               area_m2 = ST_Area(ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Force2D(v_remaining)), 3))::geometry(MultiPolygon, 4326)::geography),
               version = version + 1,
               updated_at = now()
         WHERE user_id = v_other.user_id;
      END IF;

      v_stolen := v_stolen || jsonb_build_object(
        'user_id', v_other.user_id,
        'area_m2', round(v_lost::numeric, 2)
      );
    ELSE
      -- 对方更大（或同面积先到）→ 本圈被切掉重叠部分
      v_claim := ST_Difference(v_claim, v_other.geom)::geometry(MultiPolygon, 4326);
      IF v_claim IS NULL OR ST_IsEmpty(v_claim) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'fully_covered_by_bigger_territory');
      END IF;
      v_claim_area := ST_Area(v_claim::geography);
    END IF;
  END LOOP;

  -- ── 6. 碎片清理: 丢弃过小碎片，保持形状干净
  WITH parts AS (
    SELECT (ST_Dump(v_claim)).geom AS g
  ), kept AS (
    SELECT ST_Collect(g) AS c FROM parts WHERE ST_Area(g::geography) >= v_min_fragment
  )
  SELECT ST_Multi(ST_CollectionExtract(ST_MakeValid(c), 3))::geometry(MultiPolygon, 4326)
    INTO v_claim
    FROM kept;

  IF v_claim IS NULL OR ST_IsEmpty(v_claim) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'only_fragments');
  END IF;

  v_claim_area := ST_Area(v_claim::geography);

  -- ── 7. 并入本人领地
  SELECT geom, area_m2 INTO v_before, v_total
    FROM territories WHERE user_id = p_user_id;

  IF v_before IS NULL THEN
    v_gained := v_claim_area;
    INSERT INTO territories (user_id, geom, area_m2, first_claimed_at, updated_at, last_active_at, decayed_days)
    VALUES (p_user_id, v_claim, v_claim_area, now(), now(), now(), 0);
  ELSE
    -- 增量 = 新圈中原本不属于自己的部分
    v_gained := ST_Area(ST_Difference(v_claim, v_before)::geography);
    v_after := ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Union(v_before, v_claim)), 3))::geometry(MultiPolygon, 4326);
    -- ⚠️ 必须同时重置 last_active_at / decayed_days：
    --    否则“老实跑步的人”也会因历史计时被继续衰减，且已衰减的天数不归零会把差额算错
    UPDATE territories
       SET geom = v_after,
           area_m2 = ST_Area(v_after::geography),
           last_active_at = now(),
           decayed_days = 0,
           version = version + 1,
           updated_at = now()
     WHERE user_id = p_user_id;
  END IF;

  SELECT area_m2 INTO v_total FROM territories WHERE user_id = p_user_id;

  -- ── 8. 落圈地记录
  INSERT INTO claims (user_id, idem_key, ring, area_m2, perimeter_m, gained_m2, stolen)
  VALUES (p_user_id, p_idem_key, v_claim, v_claim_area, v_perimeter, v_gained, v_stolen);

  -- ── 9. 组装响应 + 写幂等表
  v_resp := jsonb_build_object(
    'ok', true,
    'area_claimed_m2', round(v_claim_area::numeric, 2),
    'area_gained_m2', round(v_gained::numeric, 2),
    'total_area_m2', round(v_total::numeric, 2),
    'perimeter_m', round(v_perimeter::numeric, 2),
    'stolen', v_stolen,
    'geometry', ST_AsGeoJSON(v_claim)::jsonb,
    'idem_key', p_idem_key
  );

  INSERT INTO claim_requests (user_id, idem_key, response) VALUES (p_user_id, p_idem_key, v_resp);

  RETURN v_resp;
END;
$fn$;

-- 可视化用: 视口内领地
-- ⚠️ first_claimed_at 是前端「点击格子显示何时被占」的必需字段。
-- 线上曾出现过仓库版本落后于线上（缺这一列）→ 从仓库重建会静默丢失功能。
DROP FUNCTION IF EXISTS territories_in_bbox(double precision, double precision, double precision, double precision);
CREATE OR REPLACE FUNCTION territories_in_bbox(
  min_lng double precision, min_lat double precision,
  max_lng double precision, max_lat double precision
) RETURNS TABLE (
  user_id uuid, area_m2 double precision, first_claimed_at timestamptz, updated_at timestamptz, geojson jsonb
)
LANGUAGE sql
AS $fn$
  SELECT t.user_id, t.area_m2, t.first_claimed_at, t.updated_at, ST_AsGeoJSON(t.geom)::jsonb
    FROM territories t
   WHERE t.geom && ST_MakeEnvelope(min_lng, min_lat, max_lng, max_lat, 4326)
   ORDER BY t.area_m2 DESC
   LIMIT 500;
$fn$;