#!/usr/bin/env bash
# 隐私区专项测试
# 覆盖：
#  1. 创建隐私区（正常）
#  2. 半径越界被拒（<50 / >500）
#  3. 不能指定别人的 user_id / 不能建全局区（接口不接受该字段）
#  4. 别人读不到我的隐私区
#  5. 别人删不掉我的隐私区
#  6. 别人圈地时我的隐私区确实被切掉（关键：隐私保护）
#  7. 圈在隐私区内 → 全被切 → 拒绝
set -uo pipefail
BASE="${BASE:-http://127.0.0.1:7400}"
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
ring = [[lng-d,lat-d],[lng+d,lat-d],[lng+d,lat+d],[lng-d,lat+d],[lng-d,lat-d]]
m_lat = 111132.95; m_lng = 111320*math.cos(math.radians(lat))
track=[]; now=1_700_000_000_000; cum=0.0
corners=ring
prev=None
for i in range(4):
    a,b=corners[i],corners[i+1]
    seg=math.hypot((b[0]-a[0])*m_lng,(b[1]-a[1])*m_lat)
    steps=max(2,int(seg/5))
    for s in range(steps):
        t=s/steps
        p={"lng":a[0]+(b[0]-a[0])*t,"lat":a[1]+(b[1]-a[1])*t}
        if prev: cum+=math.hypot((p["lng"]-prev[0])*m_lng,(p["lat"]-prev[1])*m_lat)
        p["t"]=int(now+cum/2.8*1000); prev=(p["lng"],p["lat"]); track.append(p)
track.append({"lng":corners[0][0],"lat":corners[0][1],"t":int(now+(cum+seg)/2.8*1000)})
print(json.dumps({"geometry":{"type":"Polygon","coordinates":[ring]},"idempotency_key":idem,"track":track}))
PY
}

LNG=$(python3 -c "import random;print(round(104.0+random.uniform(-0.3,0.3),6))")
LAT=$(python3 -c "import random;print(round(30.5+random.uniform(-0.3,0.3),6))")
echo "测试中心: $LNG, $LAT"

# 注册三人：owner（设隐私区）/ thief（来圈地）/ other（越权尝试）
reg() { curl -s -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
  -d "{\"username\":\"$1\",\"password\":\"pass1234\",\"nickname\":\"$2\"}"; }
R_O=$(reg "po$(date +%s)$RANDOM" Owner); T_O=$(echo "$R_O" | jqv token); ID_O=$(echo "$R_O" | jqv user.id)
R_T=$(reg "pt$(date +%s)$RANDOM" Thief); T_T=$(echo "$R_T" | jqv token)
R_X=$(reg "px$(date +%s)$RANDOM" Other); T_X=$(echo "$R_X" | jqv token)
[ -n "$T_O" ] && [ -n "$T_T" ] && [ -n "$T_X" ] && ok "三个用户注册成功" || bad "注册失败"

echo "═══ 1. 半径越界应被拒 ═══"
for R in 10 900; do
  C=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/privacy-zones" \
    -H "Authorization: Bearer $T_O" -H 'Content-Type: application/json' \
    -d "{\"lng\":$LNG,\"lat\":$LAT,\"radius_m\":$R}")
  chk "半径 ${R}m 被拒" "$C" "400"
done

echo "═══ 2. 试图指定 user_id 建全局区（应被忽略，仍归自己）═══"
Z=$(curl -s -X POST "$BASE/api/privacy-zones" -H "Authorization: Bearer $T_O" -H 'Content-Type: application/json' \
  -d "{\"lng\":$LNG,\"lat\":$LAT,\"radius_m\":150,\"user_id\":null}")
ZID=$(echo "$Z" | jqv zone.id)
[ -n "$ZID" ] && ok "隐私区创建成功 ($ZID)" || bad "创建失败: $Z"
OWNER_CHECK=$(docker exec cityloop-postgis psql -U cityloop -d cityloop_geo -tAc \
  "select coalesce(user_id::text,'GLOBAL') from privacy_zones where id='$ZID'" 2>/dev/null | tr -d ' ')
chk "归属仍是创建者本人" "$OWNER_CHECK" "$ID_O"

echo "═══ 3. 别人读不到我的隐私区 ═══"
LIST_X=$(curl -s "$BASE/api/privacy-zones" -H "Authorization: Bearer $T_X")
N_X=$(echo "$LIST_X" | python3 -c "import sys,json;print(len(json.load(sys.stdin).get('zones') or []))")
chk "Other 看到 0 个隐私区" "$N_X" "0"
LIST_O=$(curl -s "$BASE/api/privacy-zones" -H "Authorization: Bearer $T_O")
N_O=$(echo "$LIST_O" | python3 -c "import sys,json;print(len(json.load(sys.stdin).get('zones') or []))")
chk "Owner 看到自己的 1 个" "$N_O" "1"

echo "═══ 4. 别人删不掉我的隐私区 ═══"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X DELETE "$BASE/api/privacy-zones/$ZID" -H "Authorization: Bearer $T_X")
chk "Other 删除被拒" "$CODE" "404"
STILL=$(docker exec cityloop-postgis psql -U cityloop -d cityloop_geo -tAc "select count(*) from privacy_zones where id='$ZID'" 2>/dev/null | tr -d ' ')
chk "隐私区仍在" "$STILL" "1"

echo "═══ 5. 别人圈地时隐私区被切掉（核心保护）═══"
# Thief 圈一个 400m 见方，完全包住 Owner 的 150m 半径隐私区
BODY=$(mkclaim "$LNG" "$LAT" 0.0018 "idem-thief-$(date +%s%N)")
R_CLAIM=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T_T" -H 'Content-Type: application/json' -d "$BODY")
chk "Thief 圈地成功" "$(echo "$R_CLAIM" | jqv ok)" "True"
CLAIMED=$(echo "$R_CLAIM" | jqv area_claimed_m2)
# 400m 见方约 16 万㎡；隐私区 π*150² ≈ 7.07 万㎡ 应被切掉
python3 - "$CLAIMED" <<'PY' && ok "面积已被扣掉隐私区 ($CLAIMED ㎡，理论 ≈9万)" || bad "面积未扣除隐私区: $CLAIMED"
import sys
a=float(sys.argv[1]); sys.exit(0 if 60000 <= a <= 110000 else 1)
PY
# 几何必须与隐私区不相交
OVERLAP=$(docker exec cityloop-postgis psql -U cityloop -d cityloop_geo -tAc \
  "select coalesce(ST_Area(ST_Intersection(t.geom, z.geom)::geography),0)::bigint
     from territories t, privacy_zones z
    where z.id='$ZID' and ST_Intersects(t.geom, z.geom)" 2>/dev/null | tr -d ' ')
chk "领地与隐私区交集面积为 0" "${OVERLAP:-0}" "0"

echo "═══ 6. 圈在隐私区内部 → 应被完全拒绝 ═══"
BODY2=$(mkclaim "$LNG" "$LAT" 0.0004 "idem-inside-$(date +%s%N)")
R2=$(curl -s -X POST "$BASE/api/claims" -H "Authorization: Bearer $T_X" -H 'Content-Type: application/json' -d "$BODY2")
REASON=$(echo "$R2" | jqv reason)
case "$REASON" in
  fully_inside_privacy_zone|area_too_small) ok "隐私区内部圈地未成功（$REASON）" ;;
  *) bad "居然圈成功了: $R2" ;;
esac

echo "═══ 7. 上限保护（10 个）═══"
# Other 已有 0 个；先建满 10 个，第 11 个才应被拒
for i in $(seq 1 10); do
  curl -s -o /dev/null -X POST "$BASE/api/privacy-zones" -H "Authorization: Bearer $T_X" \
    -H 'Content-Type: application/json' \
    -d "{\"lng\":$(python3 -c "print($LNG+0.0002*$i)"),\"lat\":$LAT,\"radius_m\":60}"
done
NOWN=$(curl -s "$BASE/api/privacy-zones" -H "Authorization: Bearer $T_X" | python3 -c "import sys,json;print(len(json.load(sys.stdin).get('zones') or []))")
chk "已建满 10 个" "$NOWN" "10"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/privacy-zones" -H "Authorization: Bearer $T_X" \
  -H 'Content-Type: application/json' -d "{\"lng\":$LNG,\"lat\":$LAT,\"radius_m\":60}")
chk "第 11 个被拒" "$CODE" "409"

echo "═══ 8. 清理测试数据 ═══"
# 隐私区、领地、圈地记录、用户全部按测试用户名前缀清掉，避免污染生产数据
python3 - "$BASE" "$R_O" "$R_T" "$R_X" <<'PY'
import json, sys, urllib.request, subprocess
base, *regs = sys.argv[1:]
ids = []
for r in regs:
    try: ids.append(json.loads(r)['user']['id'])
    except Exception: pass
if not ids: sys.exit(0)
q = "','".join(ids)
sql = f"""
delete from claim_requests where user_id in ('{q}');
delete from claims where user_id in ('{q}');
delete from territories where user_id in ('{q}');
delete from privacy_zones where user_id in ('{q}');
"""
p = subprocess.run(['docker','exec','-i','cityloop-postgis','psql','-U','cityloop','-d','cityloop_geo'],
                   input=sql, text=True, capture_output=True)
print('  PostGIS 清理:', 'ok' if p.returncode==0 else p.stderr[:200])
mysql_sql = f"delete from territory_events where actor_id in ('{q}') or target_id in ('{q}'); delete from territory_meta where user_id in ('{q}'); delete from clan_members where user_id in ('{q}'); delete from friends where user_id in ('{q}') or friend_id in ('{q}'); delete from runs where user_id in ('{q}'); delete from users where id in ('{q}');"
import os
pw = ''
try:
    pw = os.environ.get('MYSQL_PASSWORD','')
    if not pw:
        env = open('/home/ubuntu/github/city-loop/server/.env').read()
        for line in env.splitlines():
            if line.startswith('MYSQL_PASSWORD='): pw = line.split('=',1)[1].strip()
except Exception: pass
p2 = subprocess.run(['docker','exec','-i','alldocs-mysql','mysql','-uroot',f'-p{pw}','cityloop'],
                    input=mysql_sql, text=True, capture_output=True)
print('  MySQL 清理:', 'ok' if p2.returncode==0 else p2.stderr[:200])
PY

echo
echo "════════════════════════"
echo "  通过 $PASS / 失败 $FAIL"
echo "════════════════════════"
[ "$FAIL" -eq 0 ]