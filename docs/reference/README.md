# 参考项目 UI 截图

这些截图来自开源参考项目 **[Territory-Jogger](https://github.com/ihyaabrar/Territory-Jogger)**（MIT 协议，作者 ihyaabrar），
用于对照学习 UI/交互设计，**不是本项目的界面**。

## 截图方式（可复现）

参考项目依赖 Supabase 云服务，仓库里不包含后端凭据，
所以本地用一份 **mock 数据层**替换 `src/lib/supabase.ts` 渲染出界面：

- 覆盖 `profiles` / `run_sessions` / `leaderboard_cache` / `privacy_zones` / `invasion_notifications`
- 两个 RPC：`claim_territory` / `territories_in_viewport`
- Realtime channel 的空实现

数据为虚构（雅加达一带），仅供看界面结构。

## 截图过程中踩到的坑

1. **CARTO 底图已不可用**：`basemaps.cartocdn.com` 自 2026 年起返回
   「API KEY REQUIRED」水印 → 临时换成 OSM France HOT 瓦片
2. **`d.tile.openstreetmap.fr` 子域无法解析**，而参考项目里写的是
   `subdomains: 'abcd'` → 1/4 瓦片必然加载失败，整张地图看起来是空白
3. **headless Chrome 默认 UA 会被瓦片服务器拒绝**（图片 onerror），
   换真实浏览器 UA 后正常加载

## 文件

| 文件 | 页面 |
|---|---|
| `01-dashboard.png` | 首页 Dashboard（红色渐变 hero + 周活动柱状图） |
| `02-dashboard-summary.png` | 首页 Summary 视图 |
| `03-map.png` | 地图页（跑前准备卡 + 大号「Mulai Lari」按钮） |
| `04-history.png` | 跑步历史（筛选 chip + 汇总条 + 卡片列表） |
| `05-leaderboard.png` | 排行榜 · Kelurahan（社区）级 |
| `05b-leaderboard-kecamatan.png` | 排行榜 · Kecamatan（街道）级 |
| `05c-leaderboard-kota.png` | 排行榜 · Kota（城市）级 |
| `06-profile.png` | 我的（分组式设置项） |
| `07-notifications.png` | 入侵通知 |

## 协议

参考项目为 MIT，截图仅作学习对照使用，版权归原作者。