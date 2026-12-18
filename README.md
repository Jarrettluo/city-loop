# 城市跑图圈地 · city-loop

跑步圈地的 Web 应用：GPS 轨迹形成闭合环 → 自动圈占领地 → 面积大的圈吃掉面积小的。

**线上地址**：https://vibecoding.nav4agents.com/runmap/

---

## 当前进度

**阶段 1（MVP）已完成并上线** ✅
- Leaflet 开源地图（OSM France 瓦片 + CSS 暗色滤镜，无需 API Key）
- GPS 采点 + 闭合环检测（ts-maps `LoopDetector`：自交 + 回到起点两种闭环）
- 单用户跑一圈 → 彩色多边形 + 面积统计 + 平滑高亮
- 落库：MySQL 存业务，PostGIS 存领地几何
- 附带"模拟跑圈 / 模拟8字"按钮，无需 GPS 也能完整验收

**阶段 2（社交）已完成** ✅
- 多用户不同颜色领地、重叠"大圈吃小圈"、幂等键 + advisory lock 并发串行化
- 点击领地看创建者/时间/面积；底部圈形用户列表；点击用户看历史圈地 + 跑步记录
- Redis 排行榜 + WebSocket "领地被入侵"推送

**阶段 3（竞技/商业化）部分完成**
- ✅ 反作弊：服务端确定性速度闸（20km/h）+ 客户端 10 秒滑窗；ML 部分标 TODO
- ✅ 隐私区表结构 + `ST_Difference` 切除逻辑（接口就绪，前端 UI 未做）
- ⬜ 领地衰减（函数未实现，参考 Territory-Jogger 的 `apply_territory_decay`）
- ⬜ 赛季、付费围栏

---

## 目录结构

```
city-loop/
├── docker-compose.yml          # 只含 PostGIS（MySQL/Redis 复用现有容器）
├── db/
│   ├── postgis/01_schema.sql   # 领地表 / 圈地记录 / 隐私区 / 幂等表
│   ├── postgis/02_functions.sql# claim_territory 结算函数（核心）
│   └── mysql/01_schema.sql     # 业务表
├── server/                     # Fastify + TypeScript
│   ├── src/routes/             # auth / claims / territories / runs
│   ├── src/geo/                # 速度闸、haversine
│   ├── src/db/                 # pg / mysql / redis 连接
│   └── src/ws.ts               # WebSocket 推送
├── web/                        # React 18 + Vite + Leaflet
│   ├── src/lib/tsmaps/         # vendor 的 ts-maps v0.7.3 算法（MIT）
│   ├── src/services/           # gpsTracker / loopEngine / simulator
│   └── src/components/         # MapView / Sheet / Auth
└── scripts/smoke.sh            # 端到端冒烟测试（17 项）
```

---

## 依赖的中间件

| 组件 | 地址 | 说明 |
|---|---|---|
| PostGIS | `127.0.0.1:5434`（容器 `cityloop-postgis`） | 本项目独立新建，PG16 + PostGIS 3.4 |
| MySQL | `127.0.0.1:3306`（复用 `alldocs-mysql`） | 独立库 `cityloop` |
| Redis | `127.0.0.1:6380`（复用 `alldocs-redis`） | ⚠️ 注意是 **6380**，6379 被 quickbox-redis 占用 |
| 对象存储 | MinIO（阶段2未用，头像上传留接口） | — |

> **为什么 PostGIS 要独立容器**：现有 `alldocs-pg` 是官方 `postgres:16-alpine` 镜像，
> PostgreSQL 装在 `/usr/local`，而 Alpine 的 `postgis` 包链接的是发行版 PostgreSQL，
> ABI 不兼容无法 `CREATE EXTENSION postgis`。已实测确认。

---

## 启动步骤

### 1. 起 PostGIS

```bash
cd /home/ubuntu/github/city-loop
docker compose up -d
```

### 2. 初始化数据库

```bash
# PostGIS 表结构 + 结算函数
docker exec -i cityloop-postgis psql -U cityloop -d cityloop_geo -v ON_ERROR_STOP=1 < db/postgis/01_schema.sql
docker exec -i cityloop-postgis psql -U cityloop -d cityloop_geo -v ON_ERROR_STOP=1 < db/postgis/02_functions.sql

# MySQL 业务表
docker exec -i alldocs-mysql mysql -uroot -p"$MYSQL_ROOT_PASSWORD" < db/mysql/01_schema.sql
```

### 3. 后端

```bash
cd server
cp .env.example .env
# 编辑 .env：改 JWT_SECRET，确认 MySQL/Redis 密码
npm install
npm run start          # 或 systemctl start cityloop-server
```

### 4. 前端

```bash
cd web
npm install
npm run build
cp -r dist/* /var/www/runmap/
```

开发模式：`npm run dev`（Vite 已配好 `/runmap/api` → `127.0.0.1:7400` 的代理）

---

## 环境变量

见 `server/.env.example`，关键项：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | 7400 | 后端端口（仅监听 127.0.0.1） |
| `JWT_SECRET` | — | **必须改** |
| `MYSQL_*` | 127.0.0.1:3306 / root | 复用 alldocs-mysql |
| `PG_*` | 127.0.0.1:5434 / cityloop | 独立 PostGIS 容器 |
| `REDIS_PORT` | 6380 | ⚠️ 不是 6379 |
| `CLAIM_MIN_AREA_M2` | 200 | 低于此面积视为 GPS 噪声 |
| `CLAIM_MIN_PERIMETER_M` | 120 | 防原地抖动误判 |
| `MAX_SPEED_KMH` | 20 | 反作弊速度上限 |

前端可用 `VITE_TILE_URL` 覆盖底图瓦片地址。

---

## 核心算法

### 闭合检测（前端，`web/src/lib/tsmaps/loop.ts`）

来自 ts-maps v0.7.3（MIT，已 vendor）。每次 `push` 只检查新增线段：

1. **自交检测（crossing）**：新线段与历史所有线段求交，先判为闭环——证据最确凿
2. **回到起点（proximity）**：终点落在历史某点 `snapDistance`（默认 28m）内
3. 拒绝条件：面积 < `minArea`（200㎡）、周长 < `minLoopLength`（120m）、点数 < `minPoints`（4）

站定不动时的 GPS 漂移会被 `minArea` + `minLoopLength` 双重拦下。

### 几何清洗

- 前端 `prepareClaim()`：NaN 检查、自交拆分、跨 180° 经线处理
- 后端 `ST_MakeValid` + `ST_CollectionExtract(...,3)` 只保留 2D 多边形
- 蝴蝶结（bowtie）被 `ST_MakeValid` 分解，8 字形靠面积/周长阈值 + 几何退化拦截

### 领地结算（后端，`db/postgis/02_functions.sql`）

```
pg_advisory_xact_lock          ← 串行化，防并发抢地
  ↓
幂等键命中？→ 直接返回上次结果
  ↓
ST_MakeValid → ST_CollectionExtract(3)   ← 清洗
  ↓
面积/周长阈值检查（球面 ST_Area(::geography)）
  ↓
隐私区 ST_Difference
  ↓
逐块比对相交领地：
   本圈更大 → 对方 geom := ST_Difference(对方, 本圈)   ← 吞并
   对方更大 → 本圈 := ST_Difference(本圈, 对方)        ← 被切
  ↓
碎片清理（< 30㎡ 丢弃）
  ↓
ST_Union 并入本人领地
  ↓
落圈记录 + 写幂等表
```

**关键设计**：
- 面积一律 `ST_Area(geom::geography)` 球面计算，不用 Web Mercator 投影面积
  （否则 60° 纬度会虚高约 4 倍）
- 每个用户一行，`geom` 是多次圈地合并后的 MultiPolygon —— 排行榜面积天然自洽
- 幂等键与结算在同一事务，断网重试不会重复计面积

### 大圈吃小圈的判定

重叠区归**本次圈面积更大**的一方；面积相同时先提交者保有（由 advisory lock 顺序决定）。
先提交者的地被夺部分用 `ST_Difference` 扣掉，保证每平方米只归一人。

---

## 从 Territory-Jogger 移植了什么

| 模块 | 来源 | 改动 |
|---|---|---|
| 速度闸 | `gpsTracker.ts`（20km/h + 10s 滑窗） | 去掉 location 单例依赖，改纯回调；增加错误降级类型 |
| 闭合检测 | **改用 ts-maps**（TJ 只有自交检测，缺 proximity） | vendor 源码 |
| 几何清洗 | ts-maps `validate.ts` | 直接引用 |
| claim RPC | TJ 的 RPC 不在仓库里（在 Supabase 控制台） | 按前端调用契约自行实现 PostGIS 函数 |
| 数据层 | Supabase → 自建 | MySQL 业务 + PostGIS 几何 + Redis 缓存 + WS 推送 |

---

## 验收

### 后端冒烟测试（17 项）

```bash
bash scripts/smoke.sh
```

覆盖：健康检查、注册登录、密码校验、圈地、**面积精度**、幂等重放、
小圈拦截、**大圈吃小圈**、领地清空、面积自洽、排行榜、视口查询、战报流。

### 前端（浏览器，无需 GPS）

打开页面 → 注册 → 点「模拟跑圈」→ 应看到：
- 青色轨迹线
- 圈地成功的 toast（如 `圈地成功 +2.84 万㎡`）
- 地图上出现半透明彩色多边形
- 底部出现用户头像圆圈

点「模拟8字」→ 应被拒绝或圈出退化几何（验证检测器不误吃）。

---

## 已知限制 / 待办

1. **底图合规**：OSM France 无审图号，仅适合自用/演示。
   国内公网正式上线必须换天地图或高德商用授权瓦片（`VITE_TILE_URL` 可覆盖）。
2. **GCJ-02 坐标偏移**：换国内底图后需要把 WGS84 轨迹转 GCJ-02（否则显示偏移约 500m）。
3. **GPS 属敏感个人信息**：上线前需补隐私政策、位置权限明示、用户协议。
4. **对象存储未接**：头像/分享图仍走 URL 字段，MinIO 上传接口未实现。
5. **领地衰减未实现**：表结构和参数已定，函数待写。
6. **反作弊 ML 部分**：标 TODO，当前只有确定性速度闸。
7. **WebSocket 全量广播**：视口/用户级订阅分流待做。
8. **多实例部署**：advisory lock 只在单 PG 实例内有效，横向扩展需改 Redis 分布式锁。

---

## 许可证与第三方

- 本项目代码：内部使用
- `web/src/lib/tsmaps/`：vendored from [ts-maps](https://github.com/stacksjs/ts-maps) v0.7.3，MIT
- 参考玩法：[Territory-Jogger](https://github.com/ihyaabrar/Territory-Jogger)（MIT）
- 地图瓦片：© OpenStreetMap contributors, style by HOT, hosted by OSM France