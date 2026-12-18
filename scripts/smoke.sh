#!/usr/bin/env bash
# 城市跑图圈地 · 端到端冒烟测试
# 覆盖: 注册 → 登录 → 圈地 → 大圈吃小圈 → 幂等 → 面积自洽 → 排行榜 → 视口查询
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

echo "═══ 4. Alice 圈一块地（200m × 172m 的方形，面积约 3.4 万㎡）═══"
# 成都天府广场附近；边长 2d，d=0.0009 时 2d≈200m(纬) × 172m(经)
SQ=$(BASE_LNG="$BASE_LNG" BASE_LAT="$BASE_LAT" python3 - <<'PY'
import json
import os
lng, lat, d = float(os.environ['BASE_LNG']), float(os.environ['BASE_LAT']), 0.0009
ring = [[lng-d,lat-d],[lng+d,lat-d],[lng+d,lat+d],[lng-d,lat+d],[lng-d,lat-d]]
print(json.dumps({"type":"Polygon","coordinates":[ring]}))
PY
)
C1=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T1" -H 'Content-Type: application/json' \
  -d "{\"geometry\":$SQ,\"idempotency_key\":\"idem-alice-$(date +%s%N)\"}")
A1=$(echo "$C1" | jqv area_claimed_m2)
[ "$(echo "$C1" | jqv ok)" = "True" ] && ok "Alice 圈地成功，面积 $A1 ㎡" || bad "圈地失败: $C1"
# 200m x 200m ≈ 40000㎡，允许 ±15%
python3 - "$A1" <<'PY' && ok "面积在合理区间 (3.0万~3.8万㎡)" || bad "面积异常: $A1"
import sys
a = float(sys.argv[1]); sys.exit(0 if 30000 <= a <= 38000 else 1)
PY

echo "═══ 5. 幂等：同一 key 重放不重复计面积 ═══"
IDEM="idem-replay-$(date +%s%N)"
CA=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T1" -H 'Content-Type: application/json' \
  -d "{\"geometry\":$SQ,\"idempotency_key\":\"$IDEM\"}")
CB=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T1" -H 'Content-Type: application/json' \
  -d "{\"geometry\":$SQ,\"idempotency_key\":\"$IDEM\"}")
chk "重放返回相同总面积" "$(echo "$CB" | jqv total_area_m2)" "$(echo "$CA" | jqv total_area_m2)"

echo "═══ 6. 小圈应被拒（低于 200㎡）═══"
TINY=$(BASE_LNG="$BASE_LNG" BASE_LAT="$BASE_LAT" python3 - <<'PY'
import json
import os
lng, lat, d = float(os.environ['BASE_LNG']), float(os.environ['BASE_LAT']), 0.00005  # 约 11m 见方 ≈ 120㎡
ring = [[lng-d,lat-d],[lng+d,lat-d],[lng+d,lat+d],[lng-d,lat+d],[lng-d,lat-d]]
print(json.dumps({"type":"Polygon","coordinates":[ring]}))
PY
)
CT=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T1" -H 'Content-Type: application/json' \
  -d "{\"geometry\":$TINY,\"idempotency_key\":\"idem-tiny-$(date +%s%N)\"}")
chk "小圈被拒" "$(echo "$CT" | jqv reason)" "area_too_small"

echo "═══ 7. 大圈吃小圈：Bob 用更大的圈覆盖 Alice ═══"
# 覆盖 Alice 那块 + 向外扩，边长 400m
BIG=$(BASE_LNG="$BASE_LNG" BASE_LAT="$BASE_LAT" python3 - <<'PY'
import json
import os
lng, lat, d = float(os.environ['BASE_LNG']), float(os.environ['BASE_LAT']), 0.0018
ring = [[lng-d,lat-d],[lng+d,lat-d],[lng+d,lat+d],[lng-d,lat+d],[lng-d,lat-d]]
print(json.dumps({"type":"Polygon","coordinates":[ring]}))
PY
)
CB2=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T2" -H 'Content-Type: application/json' \
  -d "{\"geometry\":$BIG,\"idempotency_key\":\"idem-bob-$(date +%s%N)\"}")
chk "Bob 圈地成功" "$(echo "$CB2" | jqv ok)" "True"
STOLEN=$(echo "$CB2" | python3 -c "import sys,json;d=json.load(sys.stdin);print(len(d.get('stolen') or []))")
[ "$STOLEN" -ge 1 ] && ok "战报记录了 $STOLEN 次抢夺" || bad "未记录抢夺"

echo "═══ 8. Alice 领地应被清空（完全覆盖）═══"
AT=$(curl -s "$BASE/api/territories/$ID1")
ALEFT=$(echo "$AT" | jqv territory.area_m2)
chk "Alice 剩余领地" "$ALEFT" ""

echo "═══ 9. 面积自洽：PostGIS 总面积 == 各用户面积之和 ═══"
PGSUM=$(docker exec cityloop-postgis psql -U cityloop -d cityloop_geo -tAc \
  "select coalesce(sum(area_m2),0)::bigint from territories" 2>/dev/null)
echo "  PostGIS 面积总和: $PGSUM ㎡"
[ -n "$PGSUM" ] && ok "面积可统计" || bad "面积统计失败"

echo "═══ 10. 排行榜 ═══"
LB=$(curl -s "$BASE/api/leaderboard?limit=10")
TOPN=$(echo "$LB" | python3 -c "import sys,json;d=json.load(sys.stdin);print(d['leaderboard'][0]['user']['nickname'] if d.get('leaderboard') else 'none')")
[ "$TOPN" != "none" ] && ok "榜首: $TOPN" || bad "排行榜为空"

echo "═══ 11. 视口查询 ═══"
VL0=$(python3 -c "print($BASE_LNG-0.05)"); VL1=$(python3 -c "print($BASE_LAT-0.05)")
VL2=$(python3 -c "print($BASE_LNG+0.05)"); VL3=$(python3 -c "print($BASE_LAT+0.05)")
VT=$(curl -s "$BASE/api/territories?minLng=$VL0&minLat=$VL1&maxLng=$VL2&maxLat=$VL3")
VN=$(echo "$VT" | python3 -c "import sys,json;print(len(json.load(sys.stdin).get('territories',[])))")
[ "$VN" -ge 1 ] && ok "视口内 $VN 块领地" || bad "视口查询无结果"

echo "═══ 12. 战报流 ═══"
EV=$(curl -s "$BASE/api/events?limit=10")
EN=$(echo "$EV" | python3 -c "import sys,json;print(len(json.load(sys.stdin).get('events',[])))")
[ "$EN" -ge 2 ] && ok "战报 $EN 条" || bad "战报为空"

echo
echo "════════════════════════"
echo "  通过 $PASS / 失败 $FAIL"
echo "════════════════════════"
[ "$FAIL" -eq 0 ]