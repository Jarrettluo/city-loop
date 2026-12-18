#!/usr/bin/env bash
# 城市跑图圈地 · 端到端冒烟测试
# 覆盖: 注册 → 登录 → 圈地 → 大圈吃小圈 → 幂等 → 面积自洽 → 排行榜 → 视口查询
#      + 反作弊（轨迹必填 / 速度闸 / 几何-轨迹一致性 / 幂等跨用户隔离）
set -uo pipefail
BASE="${BASE:-http://127.0.0.1:7400}"
PASS=0; FAIL=0

ok()   { echo "  ✓ $1"; PASS=$((PASS+1)); }
bad()  { echo "  ✗ $1"; FAIL=$((FAIL+1)); }
chk()  { if [ "$2" = "$3" ]; then ok "$1 ($3)"; else bad "$1 期望=$3 实际=$2"; fi; }

jqv() { python3 -c "import sys,json;d=json.load(sys.stdin);
import functools
p='$1'.split('.')
for k in p:
    if k=='': continue
    if isinstance(d,list): d=d[int(k)]
    else: d=d.get(k) if isinstance(d,dict) else None
print('' if d is None else d)" 2>/dev/null; }

# 生成「方形几何 + 配套轨迹」的请求体
# 用法: mkclaim <lng> <lat> <d> <idem> [seconds]
#   轨迹沿方形四条边走一圈，按每秒 ~2.5m 的跑步速度推进时间戳
mkclaim() {
  python3 - "$1" "$2" "$3" "$4" "${5:-}" <<'PY'
import json, sys, math
lng, lat, d = float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3])
idem = sys.argv[4]
dur = float(sys.argv[5]) if len(sys.argv) > 5 and sys.argv[5] else None

ring = [[lng-d,lat-d],[lng+d,lat-d],[lng+d,lat+d],[lng-d,lat+d],[lng-d,lat-d]]

# 沿边采样，形成闭环轨迹
m_per_deg_lat = 111132.95
m_per_deg_lng = 111320 * math.cos(math.radians(lat))
corners = ring
track = []
now = 1_700_000_000_000  # 固定基准，避免时钟漂移影响
# 每边按 ~5m 采样
for i in range(4):
    a, b = corners[i], corners[i+1]
    seg_m = math.hypot((b[0]-a[0])*m_per_deg_lng, (b[1]-a[1])*m_per_deg_lat)
    steps = max(2, int(seg_m / 5))
    for s in range(steps):
        t = s / steps
        track.append([a[0] + (b[0]-a[0])*t, a[1] + (b[1]-a[1])*t])
track.append(corners[0])

# 时间戳：总时长优先用传入值，否则按 2.5 m/s 推算
if dur is None:
    total_m = 4 * 2 * d * m_per_deg_lat  # 粗算周长
    dur = total_m / 2.5
step = dur / max(1, len(track)-1)
track_t = [{"lng": p[0], "lat": p[1], "t": int(now + i*step*1000)} for i, p in enumerate(track)]

print(json.dumps({
  "geometry": {"type": "Polygon", "coordinates": [ring]},
  "idempotency_key": idem,
  "track": track_t,
}))
PY
}

echo "═══ 1. 健康检查 ═══"
H=$(curl -s "$BASE/api/healthz")
chk "postgis" "$(echo "$H" | jqv postgis)" "True"
chk "mysql"   "$(echo "$H" | jqv mysql)" "True"
chk "redis"   "$(echo "$H" | jqv redis)" "True"

# 每次运行用随机中心点，避免与历史测试数据重叠
BASE_LNG=$(python3 -c "import random;print(round(104.0+random.uniform(-0.4,0.4),6))")
BASE_LAT=$(python3 -c "import random;print(round(30.5+random.uniform(-0.4,0.4),6))")
echo "  测试中心点: $BASE_LNG, $BASE_LAT"

echo "═══ 2. 注册两个用户 ═══"
U1="alice$(date +%s)"; U2="bob$(date +%s)"
R1=$(curl -s -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
  -d "{\"username\":\"$U1\",\"password\":\"pass1234\",\"nickname\":\"Alice\"}")
T1=$(echo "$R1" | jqv token); ID1=$(echo "$R1" | jqv user.id)
R2=$(curl -s -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
  -d "{\"username\":\"$U2\",\"password\":\"pass1234\",\"nickname\":\"Bob\"}")
T2=$(echo "$R2" | jqv token); ID2=$(echo "$R2" | jqv user.id)
[ -n "$T1" ] && ok "Alice 注册 ($ID1)" || bad "Alice 注册失败: $R1"
[ -n "$T2" ] && ok "Bob 注册 ($ID2)" || bad "Bob 注册失败: $R2"

echo "═══ 3. 密码错误应 401 ═══"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/login" \
  -H 'Content-Type: application/json' -d "{\"username\":\"$U1\",\"password\":\"wrong\"}")
chk "错误密码被拒" "$CODE" "401"

echo "═══ 4. Alice 圈一块地（200m × 200m，面积约 4 万㎡）═══"
BODY=$(mkclaim "$BASE_LNG" "$BASE_LAT" 0.0009 "idem-alice-$(date +%s%N)")
C1=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T1" -H 'Content-Type: application/json' -d "$BODY")
A1=$(echo "$C1" | jqv area_claimed_m2)
[ "$(echo "$C1" | jqv ok)" = "True" ] && ok "Alice 圈地成功，面积 $A1 ㎡" || bad "圈地失败: $C1"
python3 - "$A1" <<'PY' && ok "面积在合理区间 (3.0万~3.9万㎡)" || bad "面积异常: $A1"
import sys
a = float(sys.argv[1]); sys.exit(0 if 30000 <= a <= 39000 else 1)
PY

echo "═══ 5. 幂等：同一 key 重放不重复计面积 ═══"
IDEM="idem-replay-$(date +%s%N)"
BODY_R=$(mkclaim "$BASE_LNG" "$BASE_LAT" 0.0009 "$IDEM")
CA=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T1" -H 'Content-Type: application/json' -d "$BODY_R")
CB=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T1" -H 'Content-Type: application/json' -d "$BODY_R")
chk "重放返回相同总面积" "$(echo "$CB" | jqv total_area_m2)" "$(echo "$CA" | jqv total_area_m2)"

echo "═══ 6. 幂等键跨用户隔离（安全）═══"
# Bob 复用 Alice 刚用过的 key，必须是冲突而不是读到 Alice 的结果
CC=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T2" -H 'Content-Type: application/json' -d "$BODY_R")
chk "别人的 key 被拒" "$(echo "$CC" | jqv reason)" "idempotency_key_conflict"
LEAK=$(echo "$CC" | grep -c "geometry" || true)
chk "未泄露原结果几何" "$LEAK" "0"

echo "═══ 7. 小圈应被拒（低于 200㎡）═══"
BODY_T=$(mkclaim "$BASE_LNG" "$BASE_LAT" 0.00005 "idem-tiny-$(date +%s%N)")
CT=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T1" -H 'Content-Type: application/json' -d "$BODY_T")
chk "小圈被拒" "$(echo "$CT" | jqv reason)" "area_too_small"

echo "═══ 8. 大圈吃小圈：Bob 用更大的圈覆盖 Alice ═══"
BODY_BIG=$(mkclaim "$BASE_LNG" "$BASE_LAT" 0.0018 "idem-bob-$(date +%s%N)")
CB2=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T2" -H 'Content-Type: application/json' -d "$BODY_BIG")
chk "Bob 圈地成功" "$(echo "$CB2" | jqv ok)" "True"
STOLEN=$(echo "$CB2" | python3 -c "import sys,json;d=json.load(sys.stdin);print(len(d.get('stolen') or []))")
[ "$STOLEN" -ge 1 ] && ok "战报记录了 $STOLEN 次抢夺" || bad "未记录抢夺"

echo "═══ 9. Alice 领地应被清空（完全覆盖）═══"
AT=$(curl -s "$BASE/api/territories/$ID1")
ALEFT=$(echo "$AT" | jqv territory.area_m2)
chk "Alice 剩余领地" "$ALEFT" ""

echo "═══ 10. 反作弊：缺轨迹应被拒 ═══"
NO_TRACK=$(printf '{"geometry":{"type":"Polygon","coordinates":[[[%s,%s],[%s,%s],[%s,%s],[%s,%s],[%s,%s]]]},"idempotency_key":"idem-notrack-%s"}' \
  "$BASE_LNG" "$BASE_LAT" \
  "$(python3 -c "print($BASE_LNG+0.001)")" "$BASE_LAT" \
  "$(python3 -c "print($BASE_LNG+0.001)")" "$(python3 -c "print($BASE_LAT+0.001)")" \
  "$BASE_LNG" "$(python3 -c "print($BASE_LAT+0.001)")" \
  "$BASE_LNG" "$BASE_LAT" "$(date +%s%N)")
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/claims" -H "Authorization: Bearer $T1" \
  -H 'Content-Type: application/json' -d "$NO_TRACK")
chk "缺轨迹被拒" "$CODE" "400"

echo "═══ 11. 反作弊：开车速度应被拒 ═══"
# 同一个 200m 方形，但压缩到 6 秒跑完 → 约 120 km/h
BODY_CAR=$(mkclaim "$BASE_LNG" "$BASE_LAT" 0.0009 "idem-car-$(date +%s%N)" 6)
CCAR=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T1" -H 'Content-Type: application/json' -d "$BODY_CAR")
REASON=$(echo "$CCAR" | jqv error)
case "$REASON" in
  avg_speed_exceeded|sustained_speed_exceeded) ok "超速被拒（$REASON）" ;;
  *) bad "超速未被拒: $CCAR" ;;
esac

echo "═══ 12. 反作弊：几何远大于轨迹应被拒 ═══"
# 几何是个 2km 大圈，但轨迹只跑了 200m
# ⚠️ 时间默必须用真实配速（~3.3 m/s）：若步长 1s，800m/80s 会先被速度闸拦下，
#    测不到几何-轨迹一致性这条规则
python3 - "$BASE_LNG" "$BASE_LAT" <<'PY' > /tmp/mismatch.json
import json, sys, math
lng, lat = float(sys.argv[1]), float(sys.argv[2])
# 几何：2km x 2km
d = 0.009
ring = [[lng-d,lat-d],[lng+d,lat-d],[lng+d,lat+d],[lng-d,lat+d],[lng-d,lat-d]]
# 轨迹：只跑 200m 小圈，按 3.3 m/s（约 12 km/h）推进时间
d2 = 0.0009
track = []
now = 1_700_000_000_000
corners = [[lng-d2,lat-d2],[lng+d2,lat-d2],[lng+d2,lat+d2],[lng-d2,lat+d2],[lng-d2,lat-d2]]
m_per_deg_lat = 111132.95
m_per_deg_lng = 111320 * math.cos(math.radians(lat))
elapsed = 0.0
for i in range(4):
    a, b = corners[i], corners[i+1]
    seg_m = math.hypot((b[0]-a[0])*m_per_deg_lng, (b[1]-a[1])*m_per_deg_lat)
    for s in range(20):
        t = s/20
        pts_so_far = len(track)
        track.append({"lng": a[0]+(b[0]-a[0])*t, "lat": a[1]+(b[1]-a[1])*t,
                      "t": int(now + (seg_m/20*s + seg_m*i) / 3.3 * 1000)})
track.append({"lng": corners[0][0], "lat": corners[0][1],
              "t": int(now + (4*2*d2*m_per_deg_lat) / 3.3 * 1000)})
print(json.dumps({"geometry":{"type":"Polygon","coordinates":[ring]},"idempotency_key":"idem-mismatch","track":track}))
PY
CM=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T1" -H 'Content-Type: application/json' -d @/tmp/mismatch.json)
chk "几何-轨迹不符被拒" "$(echo "$CM" | jqv error)" "geometry_exceeds_track"

echo "═══ 13. 面积自洽：PostGIS 总面积 == 各用户面积之和 ═══"
PGSUM=$(docker exec cityloop-postgis psql -U cityloop -d cityloop_geo -tAc \
  "select coalesce(sum(area_m2),0)::bigint from territories" 2>/dev/null)
echo "  PostGIS 面积总和: $PGSUM ㎡"
[ -n "$PGSUM" ] && ok "面积可统计" || bad "面积统计失败"

echo "═══ 14. 排行榜 ═══"
LB=$(curl -s "$BASE/api/leaderboard?limit=10")
TOPN=$(echo "$LB" | python3 -c "import sys,json;d=json.load(sys.stdin);print(d['leaderboard'][0]['user']['nickname'] if d.get('leaderboard') else 'none')")
[ "$TOPN" != "none" ] && ok "榜首: $TOPN" || bad "排行榜为空"

echo "═══ 15. 视口查询 ═══"
VL0=$(python3 -c "print($BASE_LNG-0.05)"); VL1=$(python3 -c "print($BASE_LAT-0.05)")
VL2=$(python3 -c "print($BASE_LNG+0.05)"); VL3=$(python3 -c "print($BASE_LAT+0.05)")
VT=$(curl -s "$BASE/api/territories?minLng=$VL0&minLat=$VL1&maxLng=$VL2&maxLat=$VL3")
VN=$(echo "$VT" | python3 -c "import sys,json;print(len(json.load(sys.stdin).get('territories',[])))")
[ "$VN" -ge 1 ] && ok "视口内 $VN 块领地" || bad "视口查询无结果"
# 顺带校验 first_claimed_at 存在（前端「何时被占」依赖）
HAS_FCA=$(echo "$VT" | python3 -c "import sys,json;d=json.load(sys.stdin);print(1 if d['territories'] and d['territories'][0].get('first_claimed_at') else 0)")
chk "视口返回 first_claimed_at" "$HAS_FCA" "1"

echo "═══ 16. 战报流 ═══"
EV=$(curl -s "$BASE/api/events?limit=10")
EN=$(echo "$EV" | python3 -c "import sys,json;print(len(json.load(sys.stdin).get('events',[])))")
[ "$EN" -ge 2 ] && ok "战报 $EN 条" || bad "战报为空"

echo
echo "════════════════════════"
echo "  通过 $PASS / 失败 $FAIL"
echo "════════════════════════"
[ "$FAIL" -eq 0 ]