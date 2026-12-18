#!/usr/bin/env bash
# 领地衰减测试
#  1. 新圈地 → last_active_at=now, decayed_days=0
#  2. 6 天不活跃 → 不衰减（7 天宽限）
#  3. 8 天不活跃 → 衰减 1 天（10%）
#  4. 重复调用 → 不二次衰减（幂等，关键）
#  5. 10 天不活跃 → 累计衰减 3 天（27.1%）
#  6. 再圈一次地 → 计时归零、decayed_days 清 0
#  7. 衰减到阈值以下 → 删除
set -uo pipefail
BASE="${BASE:-http://127.0.0.1:7400}"
PG="docker exec -i cityloop-postgis psql -U cityloop -d cityloop_geo -tA"
PASS=0; FAIL=0
ok()  { echo "  ✓ $1"; PASS=$((PASS+1)); }
bad() { echo "  ✗ $1"; FAIL=$((FAIL+1)); }
chk() { if [ "$2" = "$3" ]; then ok "$1 ($3)"; else bad "$1 期望=$3 实际=$2"; fi; }
jqv() { python3 -c "import sys,json;d=json.load(sys.stdin)
p='$1'.split('.')
for k in p:
    if k=='': continue
    if isinstance(d,list): d=d[int(k)]
    else: d=d.get(k) if isinstance(d,dict) else None
print('' if d is None else d)" 2>/dev/null; }

mkclaim() {
  python3 - "$1" "$2" "$3" "$4" <<'PY'
import json, sys, math
lng, lat, d = float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3])
idem = sys.argv[4]
ring = [[lng-d,lat-d],[lng+d,lat-d],[lng+d,lat+d],[lng-d,lat+d],[lng-d,lat+d]]
ring = [[lng-d,lat-d],[lng+d,lat-d],[lng+d,lat+d],[lng-d,lat+d],[lng-d,lat-d]]
m_lat=111132.95; m_lng=111320*math.cos(math.radians(lat))
track=[]; now=1_700_000_000_000; cum=0.0; prev=None
for i in range(4):
    a,b=ring[i],ring[i+1]
    seg=math.hypot((b[0]-a[0])*m_lng,(b[1]-a[1])*m_lat)
    steps=max(2,int(seg/5))
    for s in range(steps):
        t=s/steps
        p={"lng":a[0]+(b[0]-a[0])*t,"lat":a[1]+(b[1]-a[1])*t}
        if prev: cum+=math.hypot((p["lng"]-prev[0])*m_lng,(p["lat"]-prev[1])*m_lat)
        p["t"]=int(now+cum/2.8*1000); prev=(p["lng"],p["lat"]); track.append(p)
track.append({"lng":ring[0][0],"lat":ring[0][1],"t":int(now+cum/2.8*1000)})
print(json.dumps({"geometry":{"type":"Polygon","coordinates":[ring]},"idempotency_key":idem,"track":track}))
PY
}

LNG=$(python3 -c "import random;print(round(105.0+random.uniform(-0.3,0.3),6))")
LAT=$(python3 -c "import random;print(round(29.0+random.uniform(-0.3,0.3),6))")
echo "测试中心: $LNG, $LAT"

R=$(curl -s -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
  -d "{\"username\":\"dc$(date +%s)$RANDOM\",\"password\":\"pass1234\",\"nickname\":\"衰减测试\"}")
T=$(echo "$R" | jqv token); UID_=$(echo "$R" | jqv user.id)
[ -n "$T" ] && ok "注册成功 ($UID_)" || { bad "注册失败"; exit 1; }

echo "═══ 1. 圈一块地 ═══"
BODY=$(mkclaim "$LNG" "$LAT" 0.0018 "idem-decay-$(date +%s%N)")
C=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T" -H 'Content-Type: application/json' -d "$BODY")
A0=$(echo "$C" | jqv area_claimed_m2)
chk "圈地成功" "$(echo "$C" | jqv ok)" "True"
DD=$($PG -c "select decayed_days from territories where user_id='$UID_'" | tr -d ' ')
chk "decayed_days 初始为 0" "$DD" "0"
LA_NOW=$($PG -c "select (now() - last_active_at) < interval '1 minute' from territories where user_id='$UID_'" | tr -d ' ')
chk "last_active_at 是现在" "$LA_NOW" "t"

echo "═══ 2. 模拟 6 天不活跃 → 不应衰减 ═══"
$PG -c "update territories set last_active_at = now() - interval '6 days' where user_id='$UID_'" > /dev/null
python3 - <<'PY' > /tmp/decay1.json
print("ok")
PY
DR=$($PG -c "select apply_territory_decay()::text" | tr -d ' ')
echo "  $DR"
A6=$($PG -c "select round(area_m2) from territories where user_id='$UID_'" | tr -d ' ')
chk "6 天不衰减（面积不变）" "$A6" "$(python3 -c "print(round($A0))")"
DD6=$($PG -c "select decayed_days from territories where user_id='$UID_'" | tr -d ' ')
chk "decayed_days 仍为 0" "$DD6" "0"

echo "═══ 3. 模拟 8 天不活跃 → 衰减 1 天（约 10%）═══"
$PG -c "update territories set last_active_at = now() - interval '8 days' where user_id='$UID_'" > /dev/null
$PG -c "select apply_territory_decay()::text" > /dev/null
A8=$($PG -c "select round(area_m2) from territories where user_id='$UID_'" | tr -d ' ')
DD8=$($PG -c "select decayed_days from territories where user_id='$UID_' " | tr -d ' ')
chk "已衰减天数为 1" "$DD8" "1"
python3 - "$A0" "$A8" <<'PY' && ok "面积减少约 10%（$A8 ㎡）" || bad "面积减少异常: $A8 (原 $A0)"
import sys
a0, a8 = float(sys.argv[1]), float(sys.argv[2])
ratio = a8 / a0
sys.exit(0 if 0.88 <= ratio <= 0.92 else 1)
PY

echo "═══ 4. 幂等：再调一次不应二次衰减 ═══"
$PG -c "select apply_territory_decay()::text" > /dev/null
$PG -c "select apply_territory_decay()::text" > /dev/null
A8B=$($PG -c "select round(area_m2) from territories where user_id='$UID_'" | tr -d ' ')
chk "重复调用面积不变（关键）" "$A8B" "$A8"

echo "═══ 5. 模拟 10 天不活跃 → 累计衰减 3 天 ═══"
$PG -c "update territories set last_active_at = now() - interval '10 days' where user_id='$UID_'" > /dev/null
$PG -c "select apply_territory_decay()::text" > /dev/null
DD10=$($PG -c "select decayed_days from territories where user_id='$UID_'" | tr -d ' ')
A10=$($PG -c "select round(area_m2) from territories where user_id='$UID_'" | tr -d ' ')
chk "已衰减天数为 3" "$DD10" "3"
python3 - "$A0" "$A10" <<'PY' && ok "累计衰减约 27.1%（$A10 ㎡）" || bad "累计衰减异常: $A10 (原 $A0)"
import sys
a0, a10 = float(sys.argv[1]), float(sys.argv[2])
ratio = a10 / a0
sys.exit(0 if 0.70 <= ratio <= 0.76 else 1)
PY

echo "═══ 6. 再圈一次地 → 计时归零 ═══"
BODY2=$(mkclaim "$LNG" "$LAT" 0.0018 "idem-decay2-$(date +%s%N)")
C2=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T" -H 'Content-Type: application/json' -d "$BODY2")
chk "再次圈地成功" "$(echo "$C2" | jqv ok)" "True"
DD_R=$($PG -c "select decayed_days from territories where user_id='$UID_'" | tr -d ' ')
chk "decayed_days 重置为 0" "$DD_R" "0"
LA_R=$($PG -c "select (now() - last_active_at) < interval '1 minute' from territories where user_id='$UID_'" | tr -d ' ')
chk "last_active_at 刷新" "$LA_R" "t"
A_R=$($PG -c "select round(area_m2) from territories where user_id='$UID_'" | tr -d ' ')
python3 - "$A0" "$A_R" <<'PY' && ok "面积恢复（$A_R ㎡）" || bad "面积未恢复: $A_R (原 $A0)"
import sys
a0, ar = float(sys.argv[1]), float(sys.argv[2])
sys.exit(0 if ar >= a0 * 0.95 else 1)
PY

echo "═══ 7. 衰减到阈值以下 → 删除 ═══"
# ⚠️ 必须用新用户并且换个位置：同一位置会落在前面用户的大地里，
#    被「大圈吃小圈」规则切掉（fully_covered_by_bigger_territory），
#    那样永远测不到「衰减到阈值以下」这条分支（实际踩过）
R_S2=$(curl -s -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
  -d "{\"username\":\"ds$(date +%s)$RANDOM\",\"password\":\"pass1234\",\"nickname\":\"阈值测试\"}")
T2=$(echo "$R_S2" | jqv token); UID2=$(echo "$R_S2" | jqv user.id)
chk "阈值测试用户注册成功" "$(echo "$R_S2" | jqv ok)" "True"

# 移位 0.02 度（约 2km）避开已占区域
S_LNG=$(python3 -c "print($LNG+0.02)")
S_LAT=$(python3 -c "print($LAT+0.02)")
# 约 4400 ㎡ 的小地；25 天不活跃 → 应衰减 18 天 → 0.9^18 ≈ 15% → 约 660 < 1000 → 删除
SMALL=$(mkclaim "$S_LNG" "$S_LAT" 0.00032 "idem-small-$(date +%s%N)")
R_S=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T2" -H 'Content-Type: application/json' -d "$SMALL")
SA=$(echo "$R_S" | jqv area_claimed_m2)
echo "  小地面积: $SA ㎡"
chk "小地圈地成功" "$(echo "$R_S" | jqv ok)" "True"

$PG -c "update territories set last_active_at = now() - interval '25 days' where user_id='$UID2'" > /dev/null
DEL=$($PG -c "select apply_territory_decay()::text" | tr -d ' ')
echo "  $DEL"
LEFT=$($PG -c "select count(*) from territories where user_id='$UID2'" | tr -d ' ')
chk "衰减到阈值以下被清除" "$LEFT" "0"
UID_="$UID_ $UID2"

echo "═══ 8. 清理 ═══"
for U in $UID_; do
  $PG -c "delete from claim_requests where user_id='$U'; delete from claims where user_id='$U'; delete from territories where user_id='$U'; delete from privacy_zones where user_id='$U';" > /dev/null
  PW=$(grep '^MYSQL_PASSWORD=' /home/ubuntu/github/city-loop/server/.env | cut -d= -f2-)
  docker exec -i alldocs-mysql mysql -uroot -p"$PW" cityloop -e \
    "delete from territory_events where actor_id='$U' or target_id='$U'; delete from territory_meta where user_id='$U'; delete from runs where user_id='$U'; delete from users where id='$U';" 2>/dev/null
done
ok "测试数据已清理"

echo
echo "════════════════════════"
echo "  通过 $PASS / 失败 $FAIL"
echo "════════════════════════"
[ "$FAIL" -eq 0 ]