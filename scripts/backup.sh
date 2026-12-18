#!/usr/bin/env bash
# city-loop 每日备份
#
# 备份内容：
#   1. PostGIS cityloop_geo（领地几何、圈地记录、幂等表、隐私区）—— 权威数据
#   2. MySQL cityloop（用户、跑步记录、战报、跑团、好友）—— 业务数据
#
# 设计要点：
#  - 自定义格式（-Fc）压缩备份，支持 pg_restore 选择性恢复
#  - 保留 14 天，自动清理更早的
#  - 备份后做完整性校验（pg_restore --list / mysql 表数），
#    防止「文件生成了但内容是空的」这种最危险的假成功
#  - 任何一步失败都以非 0 退出，并写入日志，供监控发现
set -uo pipefail

BACKUP_DIR="${BACKUP_DIR:-/home/ubuntu/backups/city-loop}"
KEEP_DAYS="${KEEP_DAYS:-14}"
ENV_FILE=/home/ubuntu/github/city-loop/server/.env
STAMP=$(date +%Y%m%d-%H%M%S)
LOG_TAG=cityloop-backup

mkdir -p "$BACKUP_DIR"

log() { echo "[$(date -Is)] $*"; logger -t "$LOG_TAG" "$*"; }

# ── 1. PostGIS 备份 ─────────────────────────────────────────
PG_FILE="$BACKUP_DIR/postgis-$STAMP.dump"
log "开始备份 PostGIS → $PG_FILE"
if ! docker exec cityloop-postgis pg_dump -U cityloop -d cityloop_geo -Fc > "$PG_FILE" 2>/tmp/pgdump.err; then
  log "ERROR: pg_dump 失败: $(head -3 /tmp/pgdump.err)"
  rm -f "$PG_FILE"
  exit 1
fi

# 完整性校验：能被 pg_restore 列出，且包含核心表
if ! docker exec -i cityloop-postgis pg_restore --list < "$PG_FILE" 2>/dev/null | grep -q "TABLE DATA public territories"; then
  log "ERROR: PostGIS 备份校验失败（缺 territories 表数据）"
  rm -f "$PG_FILE"
  exit 1
fi
PG_SIZE=$(du -h "$PG_FILE" | cut -f1)
log "PostGIS 备份完成 ($PG_SIZE)"

# ── 2. MySQL 备份 ───────────────────────────────────────────
MY_FILE="$BACKUP_DIR/mysql-$STAMP.sql.gz"
log "开始备份 MySQL → $MY_FILE"
PW=$(grep '^MYSQL_PASSWORD=' "$ENV_FILE" | cut -d= -f2-)
if ! docker exec -i alldocs-mysql mysqldump -uroot -p"$PW" \
      --single-transaction --quick --routines --triggers cityloop 2>/tmp/mydump.err | gzip > "$MY_FILE"; then
  log "ERROR: mysqldump 失败: $(head -3 /tmp/mydump.err)"
  rm -f "$MY_FILE"
  exit 1
fi

# 完整性校验：gzip 能解压，且含 users 表结构
if ! gzip -t "$MY_FILE" 2>/dev/null; then
  log "ERROR: MySQL 备份 gzip 校验失败"
  rm -f "$MY_FILE"
  exit 1
fi
if ! zcat "$MY_FILE" | grep -q "CREATE TABLE \`users\`"; then
  log "ERROR: MySQL 备份校验失败（缺 users 表）"
  rm -f "$MY_FILE"
  exit 1
fi
MY_SIZE=$(du -h "$MY_FILE" | cut -f1)
log "MySQL 备份完成 ($MY_SIZE)"

# ── 3. 清理过期备份 ─────────────────────────────────────────
DELETED=$(find "$BACKUP_DIR" -maxdepth 1 -type f \
  \( -name 'postgis-*.dump' -o -name 'mysql-*.sql.gz' \) \
  -mtime +"$KEEP_DAYS" -print -delete | wc -l)
[ "$DELETED" -gt 0 ] && log "清理了 $DELETED 个超过 ${KEEP_DAYS} 天的旧备份"

TOTAL=$(du -sh "$BACKUP_DIR" | cut -f1)
COUNT=$(find "$BACKUP_DIR" -maxdepth 1 -type f | wc -l)
log "完成：共 $COUNT 个备份文件，占用 $TOTAL"