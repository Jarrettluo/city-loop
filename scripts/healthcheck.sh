#!/usr/bin/env bash
# city-loop 健康巡检（供 systemd timer 每 5 分钟执行）
#
# 检查项：
#   1. 三个依赖（PostGIS / MySQL / Redis）连通性 —— 走 /api/healthz
#   2. systemd 关键单元是否 active
#   3. 磁盘余量
#   4. 备份是否在 26 小时内生成过（防止「定时器静默失效」）
#
# 只在异常时输出 + 记日志（正常静默，避免刷屏）
set -uo pipefail

API=http://127.0.0.1:7400/api/healthz
LOG_TAG=cityloop-health
ALERT=0

fail() {
  ALERT=1
  logger -t "$LOG_TAG" "ALERT: $1"
  echo "[$(date -Is)] ALERT: $1"
}

# ── 1. 依赖健康 ────────────────────────────────────────────
H=$(curl -s --max-time 8 "$API" 2>/dev/null)
if [ -z "$H" ]; then
  fail "healthz 无响应（服务可能已挂）"
else
  for k in postgis mysql redis; do
    v=$(echo "$H" | python3 -c "import sys,json;print(json.load(sys.stdin).get('$k'))" 2>/dev/null)
    [ "$v" = "True" ] || fail "依赖异常: $k=$v"
  done
fi

# ── 2. systemd 单元 ────────────────────────────────────────
for u in cityloop-server cityloop-backup.timer cityloop-decay.timer; do
  st=$(systemctl is-active "$u" 2>/dev/null)
  [ "$st" = "active" ] || fail "单元异常: $u=$st"
done

# ── 3. 磁盘 ────────────────────────────────────────────────
USE=$(df / | awk 'NR==2 {gsub("%","",$5); print $5}')
if [ "${USE:-0}" -ge 90 ]; then
  fail "磁盘使用率 ${USE}%（≥90%）"
fi

# ── 4. 备份新鲜度（最多允许 26 小时，留 2 小时容差）────────
BACKUP_DIR=/home/ubuntu/backups/city-loop
LATEST=$(find "$BACKUP_DIR" -maxdepth 1 -name 'postgis-*.dump' -mmin -1560 2>/dev/null | head -1)
[ -n "$LATEST" ] || fail "26 小时内没有新的 PostGIS 备份（备份定时器可能失效）"

[ "$ALERT" -eq 0 ] && exit 0
exit 1