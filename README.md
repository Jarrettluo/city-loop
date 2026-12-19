# 城市跑图圈地 · city-loop

跑步圈地的 Web 应用：GPS 轨迹形成闭合环 → 自动圈占领地 → 面积大的圈吃掉面积小的。

**线上地址**：https://vibecoding.nav4agents.com/runmap/

---

## 界面预览

| 领地地图 | 开跑准备 | 跑动中 |
|---|---|---|
| ![领地地图](docs/screenshots/01-home-map.png) | ![开跑准备](docs/screenshots/02-ready.png) | ![跑动中](docs/screenshots/03-running.png) |

| 圈地成功 | 战报 | 排行榜 |
|---|---|---|
| ![圈地成功](docs/screenshots/04-claim-success.png) | ![战报](docs/screenshots/05-feed.png) | ![排行榜](docs/screenshots/06-ranking.png) |

| 跑团榜 | 好友 · 跑团 | 我的（含禁地） |
|---|---|---|
| ![跑团榜](docs/screenshots/07-clan-rank.png) | ![好友跑团](docs/screenshots/08-friends.png) | ![我的](docs/screenshots/09-me.png) |

**领地色块（点击可看归属）**

![领地块](docs/screenshots/10-territory-popup.png)

> 手机截图 390×844 @2x，由真实数据渲染（上海徐汇虹梅路一带）。

---

## 当前状态

| 模块 | 状态 |
|---|---|
| 阶段 1（MVP） | ✅ 已完成并上线 |
| 阶段 2（社交：多用户/抢地/排行榜/跑团/好友） | ✅ 已完成 |
| 阶段 3（衰减 / 反作弊 / 隐私区 / WS 认证 / 备份） | ✅ 已完成 |
| 赛季重置、付费围栏、头像上传 | ⬜ 未实现（详见「待办」） |

**验证现状**
- `scripts/smoke.sh`：23 项端到端（含反作弊、幂等隔离、面积精度、大圈吃小圈）
- `scripts/test-privacy.sh`：15 项（越权、上限、隐私区切割、区内圈地被拒）
- `scripts/test-decay.sh`：19 项（宽限期、10%/天、幂等、阈值删除）
- `tests/e2e/`：浏览器端到端（圈地全流程、离线补传、隐私区 UI、WS 认证）

---

## 目录结构

```
city-loop/
├── docker-compose.yml            # 仅 PostGIS（MySQL/Redis 复用现有容器）
├── db/
│   ├── postgis/01_schema.sql     # 领地 / 圈地记录 / 隐私区 / 幂等表
│   ├── postgis/02_functions.sql  # claim_territory 结算（核心）
│   ├── postgis/03_idem_per_user.sql  # 幂等键按用户隔离（迁移）
│   ├── postgis/04_decay.sql      # 领地衰减
│   └── mysql/                    # 业务表（用户/跑步/战报/跑团/好友）
├── server/                       # Fastify + TypeScript
│   ├── src/routes/               # auth / claims / territories / runs / ranking / privacy
│   ├── src/geo/                  # 速度闸、几何-轨迹一致性、haversine
│   ├── src/db/                   # pg / mysql / redis
│   └── src/ws.ts                 # WebSocket（强制认证 + 心跳 + 节流）
├── web/                          # React 18 + Vite + 高德 JSAPI
│   ├── src/lib/tsmaps/           # vendor 的闭环检测算法（MIT）
│   ├── src/services/             # gpsTracker / loopEngine / claimQueue / hexGrid
│   └── src/components/           # MapView / RankingPage / MePage / FriendsPage
├── scripts/
│   ├── smoke.sh                  # 后端端到端 23 项
│   ├── test-privacy.sh           # 隐私区 15 项
│   ├── test-decay.sh             # 衰减 19 项
│   ├── backup.sh                 # 每日备份（含完整性校验）
│   ├── run-decay.sh              # 每日衰减 + MySQL 面积镜像同步
│   └── healthcheck.sh            # 健康巡检
└── tests/e2e/                    # 浏览器端到端脚本
```

---

## 依赖的中间件

| 组件 | 地址 | 说明 |
|---|---|---|
| PostGIS | `127.0.0.1:5434`（容器 `cityloop-postgis`） | 独立容器，PG16 + PostGIS 3.4 |
| MySQL | `127.0.0.1:3306`（复用 `alldocs-mysql`） | 独立库 `cityloop` |
| Redis | `127.0.0.1:6380`（复用 `alldocs-redis`） | ⚠️ 是 **6380**，6379 被 quickbox-redis 占用 |
| 高德 JSAPI | 浏览器端 | key 在 `web/.env`，需在控制台设域名白名单 |

> **PostGIS 为什么独立容器**：`alldocs-pg` 是 `postgres:16-alpine` 官方镜像，
> PG 装在 `/usr/local`，而 Alpine 的 postgis 包链接发行版 PG，ABI 不兼容无法建扩展（已实测）。

---

## 核心规则

### 闭环检测（前端 `web/src/lib/tsmaps/loop.ts`）

1. **自交检测**：新线段与历史线段求交（crossing）—— 证据最确凿
2. **回到起点**：终点落在历史点 `snapDistance`（28m）内（proximity）
3. 拒绝：面积 < 200㎡、周长 < 120m、点数 < 4
4. **拒绝 8 字形**：拆分后非最大块仍占 ≥5% 面积 → `figure_eight_not_allowed`

### 领地结算（`db/postgis/02_functions.sql`）

```
pg_advisory_xact_lock          ← 全局串行化
  ↓ 幂等键命中？→ 返回上次结果（按 user_id + idem_key）
  ↓ ST_MakeValid → ST_CollectionExtract(3)
  ↓ 8 字形拦截
  ↓ 面积/周长阈值（球面 ST_Area(::geography)）
  ↓ 隐私区切除（所有隐私区，不只是自己的）
  ↓ 逐块比对：本圈更大 → 吞并对方；否则被切
  ↓ 碎片清理（<30㎡ 丢弃）
  ↓ ST_Union 并入本人 + 重置衰减计时
  ↓ 落圈记录 + 幂等表
```

### 反作弊（`server/src/geo/speedGate.ts`）

| 规则 | 阈值 | 说明 |
|---|---|---|
| 轨迹必填 | — | 缺 `track` 直接 400；缺时间戳无法判定 → 拒绝 |
| 全段平均速度 | 20 km/h | 最能代表「是不是跑出来的」 |
| 10 秒滑动窗口 | 20 km/h | 防「跑一段开一段」 |
| GPS 跳点 | >60 km/h | 孤立跳点剔除；占比 >20% 判可疑 |
| 几何-轨迹一致性 | 周长 ≤ 轨迹长 ×1.3+50m | 防伪造巨大多边形 |

### 领地衰减（`db/postgis/04_decay.sql`）

- 7 天宽限，之后 **10%/天**（按面积，几何缩放因子取 √0.9）
- 衰减至 <1000㎡ 直接清空
- **幂等**：`decayed_days` 记录已结算天数，只补差额，重复触发不会多扣
- 圈地成功 → `last_active_at` 重置、`decayed_days` 归零

---

## 生产运维

### systemd 单元

| 单元 | 作用 | 时间 |
|---|---|---|
| `cityloop-server.service` | Fastify 服务（127.0.0.1:7400） | 常驻，Restart=always |
| `cityloop-backup.timer` | PostGIS + MySQL 备份 | 每天 03:30 |
| `cityloop-decay.timer` | 领地衰减 + MySQL 镜像同步 | 每天 04:20 |
| `cityloop-healthcheck.timer` | 健康巡检 | 每 5 分钟 |

### 环境变量（`server/.env`）

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | 7400 | 仅监听 127.0.0.1 |
| `JWT_SECRET` | — | **必须改**，泄露等于所有人可冒充 |
| `MYSQL_*` / `PG_*` | — | 见 `.env.example` |
| `REDIS_PORT` | 6380 | ⚠️ 不是 6379 |
| `CORS_ORIGINS` | 门户域名 | 逗号分隔白名单 |
| `RATE_LIMIT_MAX` | 120/min | 全局每 IP |
| `RATE_LIMIT_AUTH_MAX` | 10/min | 登录注册单独限流 |
| `CLAIM_MIN_AREA_M2` | 200 | 低于此面积视为 GPS 噪声 |
| `MAX_SPEED_KMH` | 20 | 反作弊速度上限 |

前端 `web/.env`（不进仓库，参考 `.env.example`）：
`VITE_AMAP_KEY` / `VITE_AMAP_SECURITY` / `VITE_AMAP_MAPSTYLE`

### 备份与恢复

```bash
# 手动备份（保留 14 天）
bash scripts/backup.sh

# 恢复 PostGIS
docker exec cityloop-postgis psql -U cityloop -d postgres -c "create database restore_x;"
docker exec cityloop-postgis psql -U cityloop -d restore_x -c "create extension postgis;"
docker exec -i cityloop-postgis pg_restore -U cityloop -d restore_x --no-owner < postgis-XXX.dump

# 恢复 MySQL
zcat mysql-XXX.sql.gz | docker exec -i alldocs-mysql mysql -uroot -p"$PW" cityloop
```

> 备份脚本自带完整性校验（`pg_restore --list` 查表数据、`gzip -t`、grep 建表语句），
> 避免「文件生成了但内容是空的」这种最危险的假成功。

### 部署

```bash
# 后端
cd server && npm install && npx tsc --noEmit
systemctl restart cityloop-server && curl -s localhost:7400/api/healthz

# 前端（必须带 .env，否则地图加载失败）
cd web && npm install && npm run build
rsync -a --delete dist/ /var/www/runmap/
```

---

## 已知限制 / 待办

1. **底图合规**：高德需商用授权 + 审图号；GCJ-02 转换已实现（`web/src/services/coord.ts`）
2. **GPS 隐私合规**：上线前需隐私政策、位置权限明示、用户协议
3. **对象存储未接**：头像/分享图仍走 URL 字段，MinIO 上传接口未实现
4. **赛季未实现**：排行榜是「累计榜」，无重置逻辑（UI 文案已如实说明）
5. **付费围栏未实现**：无相关字段与逻辑
6. **WS 未按视口分流**：领地变更仍是全域通知（已按用户节流位置推送）
7. **多实例**：advisory lock 只在单 PG 实例内有效，横向扩展需改分布式锁
8. **后台定位**：浏览器 `watchPosition`，锁屏即停。真机路跑需 Capacitor 打包

---

## 许可证与第三方

- 本项目代码：内部使用
- `web/src/lib/tsmaps/`：vendored from [ts-maps](https://github.com/stacksjs/ts-maps) v0.7.3，MIT
- 参考玩法：[Territory-Jogger](https://github.com/ihyaabrar/Territory-Jogger)（MIT）
- 地图：© 高德地图