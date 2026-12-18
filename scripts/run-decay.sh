#!/usr/bin/env bash
# 领地衰减日任务
#
# 为什么不用 pg_cron：cityloop-postgis 容器里没有该扩展
# （pg_available_extensions 查无 pg_cron），无法在库内调度。
# 改用宿主 systemd timer 每天调用一次。
#
# 幂等性由 SQL 保证（decayed_days 记录已结算天数），
# 所以偶发重复执行、手动补跑都不会多扣地。
set -uo pipefail

LOG_TAG="cityloop-decay"
DRY_RUN="${DRY_RUN:-0}"
ENV_FILE=/home/ubuntu/github/city-loop/server/.env

echo "[$(date -Is)] 开始"

# ── 1. 执行衰减（PostGIS 权威几何）────────────────────────
RESULT=$(docker exec -i cityloop-postgis psql -U cityloop -d cityloop_geo -tA \
  -c "select apply_territory_decay()::text" 2>&1)
RC=$?

if [ $RC -ne 0 ]; then
  logger -t "$LOG_TAG" "ERROR: $RESULT"
  echo "[$(date -Is)] ERROR: $RESULT" >&2
  exit 1
fi
logger -t "$LOG_TAG" "$RESULT"
echo "  衰减结果: $RESULT"

if [ "$DRY_RUN" = "1" ]; then
  echo "  DRY_RUN=1，跳过 MySQL 镜像同步"
  exit 0
fi

# ── 2. 同步 MySQL 面积镜像 ────────────────────────────────
# 衰减只改 PostGIS；不回写会让排行榜（读 PostGIS）与「我的」页
# （读 MySQL 镜像 users.total_area_m2 / territory_meta.area_m2）出现两套数字。
MAP=$(docker exec -i cityloop-postgis psql -U cityloop -d cityloop_geo -tA -F'|' -c \
  "select user_id, round(area_m2)::bigint from territories" 2>/dev/null)

SQL_FILE=$(mktemp)
trap 'rm -f "$SQL_FILE"' EXIT

{
  echo "START TRANSACTION;"
  # 有领地的用户：写入权威面积
  if [ -n "$MAP" ]; then
    while IFS='|' read -r uid area; do
      [ -z "$uid" ] && continue
      # 值均来自数据库本身，仍做一次格式校验防注入
      case "$uid"  in *[!0-9a-f-]*) continue ;; esac
      case "$area" in *[!0-9]*)     continue ;; esac
      echo "update users set total_area_m2=$area where id='$uid';"
      echo "update territory_meta set area_m2=$area where user_id='$uid';"
    done <<< "$MAP"
  fi
  # 领地已被衰减删除的用户：面积归零（否则会永远留着旧数字）
  if [ -n "$MAP" ]; then
    IDS=$(echo "$MAP" | cut -d'|' -f1 | tr -d ' ' | paste -sd, -)
    echo "update users set total_area_m2=0
           where total_area_m2 > 0 and id not in ('${IDS//,/\',\'}');"
    echo "update territory_meta set area_m2=0
           where area_m2 > 0 and user_id not in ('${IDS//,/\',\'}');"
  else
    echo "update users set total_area_m2=0 where total_area_m2 > 0;"
    echo "update territory_meta set area_m2=0 where area_m2 > 0;"
  fi
  echo "COMMIT;"
} > "$SQL_FILE"

PW=$(grep '^MYSQL_PASSWORD=' "$ENV_FILE" | cut -d= -f2-)
docker exec -i alldocs-mysql mysql -uroot -p"$PW" cityloop < "$SQL_FILE" 2>/dev/null
RC=$?

if [ $RC -ne 0 ]; then
  logger -t "$LOG_TAG" "MySQL 镜像同步失败"
  echo "  ⚠️ MySQL 镜像同步失败（PostGIS 已衰减，下次运行会补齐）" >&2
  exit 2
fi

echo "  MySQL 面积镜像已同步"
echo "[$(date -Is)] 完成"