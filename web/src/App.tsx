import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import MapView, { type TerritoryShape } from './components/MapView'
import Auth from './components/Auth'
import Sheet from './components/Sheet'
import { Icon } from './components/Icon'
import { api, getToken, clearToken, ApiError, type User } from './api'
import { GpsTracker, checkGeolocationPermission, haversineM, type GpsPoint, type GpsErrorKind } from './services/gpsTracker'
import { LoopEngine, loopToPolygon, loopArea, formatArea, formatDistance } from './services/loopEngine'
import { generateLoop, generateFigure8, replay } from './services/simulator'
import { useGameSocket } from './services/useGameSocket'
import { polygonToHexCells } from './services/hexGrid'
import { districtAt } from './services/geocode'
import RankingPage from './components/RankingPage'
import { preloadCues, playCue } from './services/audio'
import { enqueue, installAutoFlush, pendingCount } from './services/claimQueue'
import { ScreenWakeLock, type WakeLockStatus } from './services/wakeLock'
import { shouldShowInstallHint, dismissInstallHint } from './services/pwa'
import FriendsPage from './components/FriendsPage'
import MePage from './components/MePage'
import { isRunRoute, pushRunRoute, replaceHomeRoute, onRouteChange } from './services/route'
import {
  saveRunSession,
  loadRunSession,
  clearRunSession,
  type PersistedRun,
} from './services/runSession'

type Phase = 'idle' | 'ready' | 'running' | 'simulating'
type View = 'map' | 'feed' | 'ranking' | 'friends' | 'me'

interface Toast {
  id: number
  text: string
  kind?: 'ok' | 'err' | 'invade'
}

interface FeedEvent {
  id: number
  type: string
  actor_id: string
  target_id: string | null
  area_m2: number
  created_at: string
  actor_nick: string | null
  actor_color: string | null
  target_nick: string | null
}

const DEFAULT_CENTER: [number, number] = [30.6598, 104.0633] // 成都天府广场

function ulidish() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function fmtWhen(s: string) {
  const d = new Date(s)
  const p = (n: number) => String(n).padStart(2, '0')
  const now = Date.now()
  const diff = now - d.getTime()
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return `${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 由面积换算格子数（H3 res 12 平均一格≈307㎡），战报里没有几何只能估算 */
const AVG_CELL_AREA_M2 = 307
function cellsFromArea(areaM2: number): number {
  return Math.max(1, Math.round(areaM2 / AVG_CELL_AREA_M2))
}

export default function App() {
  const [me, setMe] = useState<User | null>(null)
  const [booting, setBooting] = useState(true)
  /** 当前是否在独立跑步路由（/runmap/run）。主页与跑步页是两条真实 URL，刷新不丢 */
  const [routeRun, setRouteRun] = useState(() => isRunRoute())

  const [view, setView] = useState<View>('map')
  const [center, setCenter] = useState<[number, number]>(DEFAULT_CENTER)
  const [zoom, setZoom] = useState(16)
  const [territories, setTerritories] = useState<TerritoryShape[]>([])
  const [trail, setTrail] = useState<[number, number][][]>([])
  const [preview, setPreview] = useState<any | null>(null)

  const [phase, setPhase] = useState<Phase>('idle')
  const [expanded, setExpanded] = useState(false)
  const [gpsFixed, setGpsFixed] = useState(false)
  /** 是否已拿到真实定位坐标（决定是否在地图上画"我在这里"的圆点） */
  const [hasFix, setHasFix] = useState(false)
  const [gpsState, setGpsState] = useState<'unknown' | 'prompt' | 'granted' | 'denied' | 'unsupported'>('unknown')
  const [focusSeq, setFocusSeq] = useState(0)
  /** 点定位时自增，让地图平滑飞过去 */
  const [flyToSeq, setFlyToSeq] = useState(0)
  const [distance, setDistance] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  const [claimCount, setClaimCount] = useState(0)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [events, setEvents] = useState<FeedEvent[]>([])
  const [unread, setUnread] = useState(false)
  /** 当前所在区县名，用于「你在XX区」；拿不到就退化成 null */
  const [district, setDistrict] = useState<string | null>(null)
  /** 本地待补传的圈数（断网时先存本地） */
  const [pending, setPending] = useState(0)
  /** iOS Safari 下提示「添加到主屏幕」（iOS 不会自动弹，必须手把手告诉用户） */
  const [showInstallHint, setShowInstallHint] = useState(false)

  const refreshPending = useCallback(() => {
    pendingCount()
      .then(setPending)
      .catch(() => {})
  }, [])
  /** 我的跑团地盘（成员领地并集），画在地图上表示"我们队占的这一片" */
  const [clanTerritory, setClanTerritory] = useState<null | {
    name: string
    emoji: string
    area_m2: number
    geometry: any
  }>(null)
  /**
   * 本轮跑完的成绩。结束跑步后留在准备页展示，
   * 一旦切到别的页面就清空（"切换以后就没了"）。
   */
  const [lastRun, setLastRun] = useState<null | {
    distanceM: number
    durationS: number
    pace: string
    claims: number
    areaGained: number
  }>(null)
  const [sheet, setSheet] = useState<null | {
    kind: 'territory' | 'user' | 'leaderboard' | 'events' | 'me' | 'friends' | 'about'
    id?: string
  }>(null)

  const gps = useRef(new GpsTracker())
  const engine = useRef(new LoopEngine())
  /** 上一个定位点，用于判断是否发生断点/跳变 */
  const lastPoint = useRef<{ lng: number; lat: number; t: number } | null>(null)
  /** 本次跑步发生了几次定位中断（结束时提示用） */
  const [gapCount, setGapCount] = useState(0)
  /** 屏幕常亮句柄（跑动中防止锁屏导致 GPS 停报） */
  const wakeLock = useRef(new ScreenWakeLock())
  /** 常亮状态：granted=已生效，unsupported/denied=需要用户手动别锁屏 */
  const [wakeState, setWakeState] = useState<WakeLockStatus>('released')
  const runId = useRef<string | null>(null)
  const startedAt = useRef<number>(0)
  const timer = useRef<number | null>(null)
  const stopSim = useRef(false)
  /** 是否在记录轨迹（ready 阶段只取定位，不算轨迹） */
  const recording = useRef(false)
  const bbox = useRef({ minLng: -180, minLat: -85, maxLng: 180, maxLat: 85 })
  const lastFetch = useRef(0)
  /** 视口查询的末尾防抖定时器 */
  const fetchDebounce = useRef<number | null>(null)
  /** 跑步中会话落盘节流（每 5 秒一次，避免每个 GPS 点都写 localStorage） */
  const persistTs = useRef(0)
  /**
   * persistSession 的 ref 代理。
   * handlePoint 定义在 persistSession 之前（且被 useCallback 缓存），
   * 直接引用会有「先定义后使用」的循环依赖问题；用 ref 就能既保持依赖链干净，
   * 又保证调到的永远是最新那个闭包（否则 claimCount/gapCount 会写在旧值上）。
   */
  const persistSessionRef = useRef<(p: 'ready' | 'running') => void>(() => {})

  const inRun = phase === 'running' || phase === 'simulating'
  /** 跑步页是全屏的（独立路由） */
  const fullMap = routeRun
  const running = inRun

  /** 配速：分'秒"/km；距离太短不显示 */
  const paceText =
    distance > 30 && elapsed > 0
      ? (() => {
          const secPerKm = elapsed / (distance / 1000)
          const m = Math.floor(secPerKm / 60)
          const s = Math.round(secPerKm % 60)
          return `${m}'${String(s).padStart(2, '0')}"`
        })()
      : `--'--"`

  const toast = useCallback((text: string, kind?: Toast['kind']) => {
    const id = Date.now() + Math.random()
    setToasts(t => [...t, { id, text, kind }])
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 4200)
  }, [])

  // ── 启动：恢复登录态
  useEffect(() => {
    ;(async () => {
      if (!getToken()) {
        setBooting(false)
        return
      }
      try {
        const r = await api.me()
        setMe(r.user)
      } catch {
        clearToken()
      } finally {
        setBooting(false)
      }
    })()
  }, [])

  // ── 预加载跑步提示音（开跑/结束），避免首次播放有加载延迟
  useEffect(() => {
    if (me) preloadCues()
  }, [me])

  /* ── 路由监听：浏览器前进/后退要同步页面状态 ──
   *
   * 典型场景：用户在跑步页点浏览器「后退」回到主页，
   * 此时必须停掉 GPS 并退出跑步状态，否则地图会继续在后台记录。
   */
  useEffect(() => {
    return onRouteChange(onRun => {
      if (onRun) return
      // 路由变回主页 → 退出跑步页（保留已圈的地，不提交本次跑步）
      setRouteRun(false)
      gps.current.stop()
      recording.current = false
      setPhase('idle')
      clearRunSession()
      void wakeLock.current.release()
    })
  }, [])

  /* ── 刷新恢复：直接打开 /runmap/run 或刷新时，把上次会话接上 ──
   *
   * ⚠️ 只在确实有未结束的会话时恢复，且不自动开始新一轮跑步。
   *    如果恢复后以为是「正在跑」但 GPS 已经断了很久，
   *    会凭空多算一大段距离；所以恢复后一律回到 ready，让用户确认再开跑。
   */
  useEffect(() => {
    if (!me) return
    if (!isRunRoute()) return

    const s = loadRunSession()
    setRouteRun(true)

    if (s && s.segments.length > 0) {
      // 接上轨迹（用于画线和里程），但不自动继续记录
      engine.current.restore(
        s.segments.map(seg => seg.map(p => ({ lng: p.lng, lat: p.lat, t: p.t }))),
      )
      setTrail(
        engine.current.trailSegments.map(seg =>
          seg.map(q => [q.lat, q.lng] as [number, number]),
        ),
      )
      setDistance(engine.current.totalLength)
      setClaimCount(s.claimCount ?? 0)
      setGapCount(s.gapCount ?? 0)
      startedAt.current = s.startedAt
      runId.current = s.runId
      toast('已恢复上次的跑步记录，点「开跑」继续', 'ok')
    }

    // 无论是新进入还是恢复，都先停到 ready 阶段搜星
    setPhase('ready')
    setFocusSeq(n => n + 1)

    const tracker = gps.current
    let firstFix = true
    tracker.onPoint = (p: GpsPoint) => {
      setGpsFixed(true)
      setHasFix(true)
      if (firstFix) {
        firstFix = false
        setCenter([p.lat, p.lng])
        setFlyToSeq(n => n + 1)
      }
      if (recording.current) handlePoint({ lng: p.lng, lat: p.lat, t: p.t })
    }
    tracker.onError = (kind: GpsErrorKind, msg: string) => {
      if (kind === 'denied') setGpsState('denied')
      toast(msg, 'err')
    }
    tracker.onSpeedViolation = () => toast('速度超过 20km/h，这一圈不算数', 'err')
    tracker.start()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me])

  // ── iOS Safari：提示「添加到主屏幕」
  //    iOS 不会自动弹安装框，只能在「分享」里手动添加，不提示用户根本不知道
  useEffect(() => {
    if (!me) return
    // 略延迟，避免和首屏渲染/定位抢注意力
    const t = window.setTimeout(() => setShowInstallHint(shouldShowInstallHint()), 2600)
    return () => window.clearTimeout(t)
  }, [me])

  // ── 定位：进入页面就把地图移到当前位置
  //     ⚠️ 不能只在 permission === 'granted' 时才请求：首次进入/微信 webview 里
  //     状态是 'prompt'，那样就永远不会发起定位，地图会一直停在默认中心点。
  //     正确做法是无条件调一次 getCurrentPosition（这本身就会弹出授权），
  //     只在明确 'denied' / 'unsupported' 时跳过。
  useEffect(() => {
    if (!me) return
    let dead = false

    checkGeolocationPermission().then(p => {
      if (dead) return
      setGpsState(p === 'unsupported' ? 'unsupported' : (p as any))
      if (p === 'unsupported' || p === 'denied') return

      // prompt 或 granted：都主动请求一次，把视野移到真实位置
      navigator.geolocation.getCurrentPosition(
        pos => {
          if (dead) return
          setGpsState('granted')
          setCenter([pos.coords.latitude, pos.coords.longitude])
          setHasFix(true)
          setFocusSeq(s => s + 1)
        },
        err => {
          if (dead) return
          if (err.code === err.PERMISSION_DENIED) {
            setGpsState('denied')
            toast('定位权限被拒绝，可在浏览器设置里允许后刷新', 'err')
          }
          // 超时/暂不可用：保持默认中心，不打扰用户（可点地图上的定位按钮重试）
        },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 },
      )
    })

    return () => {
      dead = true
    }
    // toast 是 useCallback 稳定引用，不会重复触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me])

  // ── 拉视口领地
  const loadTerritories = useCallback(async () => {
    try {
      const r = await api.territories(bbox.current)
      setTerritories(
        r.territories.map(t => ({
          user_id: t.user_id,
          color: t.user?.color ?? '#6fa8a0',
          nickname: t.user?.nickname ?? '未知',
          area_m2: t.area_m2,
          geometry: t.geometry,
          firstClaimedAt: t.first_claimed_at ?? null,
          updatedAt: t.updated_at ?? null,
          avatarUrl: t.user?.avatar_url ?? null,
        })),
      )
    } catch {
      /* 静默：拉取失败不打断跑步 */
    }
  }, [])

  // ── 拉战报
  const loadEvents = useCallback(async () => {
    try {
      const r = await api.events(30)
      setEvents(r.events as FeedEvent[])
    } catch {
      /* 静默 */
    }
  }, [])

  // ── 拉我的跑团地盘（团队势力范围）
  const loadClanTerritory = useCallback(async () => {
    try {
      const mine = await api.myClan()
      if (!mine.clan) {
        setClanTerritory(null)
        return
      }
      const t = await api.clanTerritory(mine.clan.id)
      if (!t.geometry) {
        setClanTerritory(null)
        return
      }
      setClanTerritory({
        name: t.clan.name,
        emoji: t.clan.emoji,
        area_m2: t.area_m2,
        geometry: t.geometry,
      })
    } catch {
      /* 静默：拿不到就不画 */
    }
  }, [])

  /**
   * 视口变化 → 拉当前视野内的领地。
   *
   * ⚠️ 这里必须是「末尾防抖」而不是「节流」：
   *    节流会因为 800ms 内的后续事件被丢弃而漏掉最后一次，
   *    实测表现是地图已经飞到上海了，页面上还是成都的领地
   *    （头像全在屏幕外，看起来像"没有头像"）。
   *    末尾防抖保证「最后一次移动结束一定查一次」。
   */
  const onMapMove = useCallback(
    (b: typeof bbox.current, z: number) => {
      bbox.current = b
      setZoom(z)
      if (fetchDebounce.current) window.clearTimeout(fetchDebounce.current)
      fetchDebounce.current = window.setTimeout(() => {
        fetchDebounce.current = null
        lastFetch.current = Date.now()
        loadTerritories()
      }, 220)
    },
    [loadTerritories],
  )

  useEffect(() => {
    if (!me) return
    loadTerritories()
    loadEvents()
    loadClanTerritory()
  }, [me, loadTerritories, loadEvents, loadClanTerritory])

  // ── 离线补传：上线、回到前台、定时都试一次
  useEffect(() => {
    if (!me) return
    refreshPending()
    const stop = installAutoFlush(o => {
      if (o.kind === 'success') {
        const gained = o.result.area_gained_m2 ?? 0
        toast(`补传成功，+${formatArea(gained)} 归你了`, 'ok')
        loadTerritories()
        loadEvents()
        loadClanTerritory()
      } else if (o.kind === 'rejected') {
        const reasons: Record<string, string> = {
          area_too_small: '存下的这一圈太小，没能圈成',
          loop_too_short: '存下的这一圈太短，没能圈成',
          fully_covered_by_bigger_territory: '来晚一步，存下的地被更大的圈吞了',
          only_fragments: '存下的圈太碎，没能圈成',
          idempotency_key_conflict: '这一圈重复了，已忽略',
        }
        toast(reasons[o.reason] ?? '有一条存下的圈没能生效', 'err')
      } else if (o.kind === 'dropped') {
        toast('有一条存太久的圈已失效（领地讲时效）', 'err')
      }
      refreshPending()
    })
    return stop
  }, [me, toast, refreshPending, loadTerritories, loadEvents, loadClanTerritory])

  // 卸载时清掉防抖定时器
  useEffect(() => {
    return () => {
      if (fetchDebounce.current) window.clearTimeout(fetchDebounce.current)
    }
  }, [])

  // ── 区县名：内置离线表按 bbox 匹配，零网络依赖
  useEffect(() => {
    if (!me) return
    const [lat, lng] = center
    if (!lat && !lng) return
    setDistrict(districtAt(lat, lng))
  }, [me, center])

  // ── WebSocket：领地被入侵推送 + 领地变更刷新
  const reloadRef = useRef<() => void>(() => {})
  const reloadEventsRef = useRef<() => void>(() => {})
  useGameSocket(
    {
      onInvaded: p => {
        toast(`你的地盘被入侵，被抢走 ${formatArea(p.area_m2)}`, 'invade')
        reloadRef.current()
        reloadEventsRef.current()
      },
      onTerritoryChanged: () => {
        reloadRef.current()
        reloadEventsRef.current()
        setUnread(true)
      },
      onUnauthorized: () => {
        // token 过期/失效：WS 不会自动恢复，提示重新登录
        // （HTTP 请求会返回 401，但 WS 是长连接，没这条用户会「悄悄收不到入侵提醒」）
        toast('登录已过期，重新登录后才能收到地盘被抢的提醒', 'err')
      },
    },
    Boolean(me),
  )
  reloadRef.current = loadTerritories
  reloadEventsRef.current = loadEvents

  // 切到战报页时清掉红点
  useEffect(() => {
    if (view === 'feed') setUnread(false)
  }, [view])

  // ── 计时器
  useEffect(() => {
    if (!running) {
      if (timer.current) window.clearInterval(timer.current)
      timer.current = null
      return
    }
    timer.current = window.setInterval(() => {
      if (startedAt.current) setElapsed(Math.floor((Date.now() - startedAt.current) / 1000))
    }, 1000)
    return () => {
      if (timer.current) window.clearInterval(timer.current)
    }
  }, [running])

  // ── 处理一个定位点
  const handlePoint = useCallback(
    async (p: { lng: number; lat: number; t: number }) => {
      /* ── 定位断点检测 ──
         
         锁屏 / 切后台 / 进隧道时，浏览器会停报 GPS。如果不管，
         断点会被当成一条真实线段：轻则画面出现一条笔直的假轨迹，
         重则「断点+回程」被当成闭合环，圈出根本没跑过的地。
         （例：从家跑到公司、坐地铁回来，断点一连就是一大片假领地）
         
         判定：与上一个点间隔 > 45 秒，或距离跳变超过物理可能（>30km/h）。 */
      const last = lastPoint.current
      if (last) {
        const dt = (p.t - last.t) / 1000
        const d = haversineM(last.lng, last.lat, p.lng, p.lat)
        const plausible = dt > 0 ? (d / dt) * 3.6 <= 30 : true
        if (dt > 45 || !plausible) {
          engine.current.markGap()
          setGapCount(c => c + 1)
          toast(
            dt > 45
              ? '定位中断了一段，已断开轨迹（不会把断点连成直线）'
              : '定位跳变太大，这一段已丢弃',
            'err',
          )
        }
      }
      lastPoint.current = p

      const loop = engine.current.push(p.lng, p.lat, p.t)
      setTrail(
        engine.current.trailSegments.map(seg =>
          seg.map(q => [q.lat, q.lng] as [number, number]),
        ),
      )
      // ⚠️ 用 totalLength 而不是 length：length 在每圈闭合后会裁剪，只代表本圈
      setDistance(engine.current.totalLength)

      if (runId.current) {
        api.ping(runId.current, { lng: p.lng, lat: p.lat, t: p.t }).catch(() => {})
      }

      /* 定期落盘会话（5 秒一次）：刷新 / 进程被杀后能恢复轨迹。
         不在每个点都写：1Hz 的 GPS 下每秒写一次 localStorage 会掉帧。 */
      const nowMs = Date.now()
      if (nowMs - persistTs.current > 5000) {
        persistTs.current = nowMs
        persistSessionRef.current('running')
      }

      if (!loop) return

      const feature = loopToPolygon(loop)
      if (!feature) {
        toast('这一圈形状有问题，再跑一圈试试', 'err')
        return
      }
      setPreview(feature)

      const idem = ulidish()
      try {
        const res = await api.claim(
          feature.geometry,
          idem,
          // 只发「这一圈」的轨迹（带 t）——发全量会被上一圈的点稀释，
          // 而且圈与圈之间的等待时间会拉低平均速度、让速度闸漏判
          engine.current.lastLoopTrack,
        )
        if (!res.ok) {
          const reasons: Record<string, string> = {
            area_too_small: '就圈这么点？再跑大一圈试试',
            loop_too_short: '腿还没迈开呢，至少跑 120 米',
            fully_inside_privacy_zone: '这片是禁地，谁都圈不了',
            fully_covered_by_bigger_territory: '来晚一步，这儿被更大的圈吞了',
            only_fragments: '圈得太碎，跑条完整点的路线再来',
          }
          toast(reasons[res.reason ?? res.error ?? ''] ?? '这圈没圈成，再来一把', 'err')
          return
        }
        setClaimCount(c => c + 1)
        const gained = res.area_gained_m2 ?? 0
        const stolen = res.stolen ?? []
        if (stolen.length > 0) {
          const total = stolen.reduce((s, x) => s + x.area_m2, 0)
          toast(`反杀！从对手手里抢了 ${formatArea(total)}`, 'invade')
        } else {
          toast(`圈到啦！+${formatArea(gained)} 归你了`, 'ok')
        }
        loadTerritories()
        loadEvents()
        loadClanTerritory()
      } catch (e) {
        if (e instanceof ApiError && e.status === 422) {
          toast('这一圈没通过服务端校验', 'err')
        } else if (e instanceof ApiError && (e.status === 400 || e.status === 409)) {
          toast('这一圈没通过校验', 'err')
        } else {
          // 网络问题：先落本地，联网后自动补传。
          // 幂等键在这里固定 → 即使上次请求其实已写入，补传也不会重复计面积。
          try {
            await enqueue({
              geometry: feature.geometry,
              track: engine.current.lastLoopTrack,
              idempotencyKey: idem,
            })
            refreshPending()
            toast('网络不稳，这圈已存本地，联网后自动补上', 'err')
          } catch {
            toast('网络不稳，这一圈没保存成功', 'err')
          }
        }
      } finally {
        setTimeout(() => setPreview(null), 2600)
      }
    },
    [loadTerritories, loadEvents, loadClanTerritory, toast, refreshPending],
  )

  /** 把当前跑步会话写进 localStorage（刷新/被杀后能恢复） */
  const persistSession = useCallback(
    (p: 'ready' | 'running') => {
      const segments = engine.current.allTimedSegments.map(seg =>
        seg.map(q => ({ lng: q.lng, lat: q.lat, t: q.t })),
      )
      saveRunSession({
        v: 1,
        runId: runId.current,
        phase: p,
        startedAt: startedAt.current || Date.now(),
        distance: engine.current.totalLength,
        claimCount,
        gapCount,
        segments,
        savedAt: Date.now(),
      })
    },
    [claimCount, gapCount],
  )

  // 每次渲染同步一次，确保 handlePoint 里调到的是带最新计数的版本
  persistSessionRef.current = persistSession

  // ── 进入跑步页（独立路由 /runmap/run，先搜星、不记录轨迹）
  function enterReady() {
    engine.current.reset()
    setTrail([])
    setDistance(0)
    setElapsed(0)
    setClaimCount(0)
    setGapCount(0)
    setLastRun(null)
    setGpsFixed(false)
    recording.current = false
    lastPoint.current = null
    setPhase('ready')
    setRouteRun(true)
    pushRunRoute()
    setFocusSeq(s => s + 1)

    // 先落一份 ready 会话：刷新后能回到这个页面（而不是去主页）
    persistSession('ready')

    const tracker = gps.current
    let firstFix = true
    tracker.onPoint = (p: GpsPoint) => {
      setGpsFixed(true)
      setHasFix(true)
      // ⚠️ 只在首次定位时移动地图；之后每个点都居中会导致
      // 定位点在地图上"跳来跳去"，而且用户没法拖地图看周边
      if (firstFix) {
        firstFix = false
        setCenter([p.lat, p.lng])
        setFlyToSeq(s => s + 1)
      }
      if (recording.current) {
        handlePoint({ lng: p.lng, lat: p.lat, t: p.t })
      }
    }
    tracker.onError = (kind: GpsErrorKind, msg: string) => {
      if (kind === 'denied') {
        setGpsState('denied')
        toast(msg, 'err')
      } else {
        toast(msg, 'err')
      }
    }
    tracker.onSpeedViolation = () => toast('速度超过 20km/h，这一圈不算数', 'err')
    tracker.start()
  }

  // ── 正式开跑（开始记录轨迹）
  async function beginRecording() {
    try {
      const r = await api.startRun()
      runId.current = r.run_id
    } catch {
      runId.current = null
    }
    engine.current.reset()
    setTrail([])
    setDistance(0)
    setElapsed(0)
    setClaimCount(0)
    setGapCount(0)
    lastPoint.current = null
    startedAt.current = Date.now()
    recording.current = true
    setPhase('running')
    setFocusSeq(s => s + 1)

    // 跑步页仍是独立路由（刷新后能恢复到「正在跑」）
    setRouteRun(true)
    pushRunRoute()
    persistSession('running')

    /* ── 申请屏幕常亮 ──
       浏览器没有真后台定位，锁屏就会停报 GPS。
       保持屏幕不灭是 Web 端唯一能做的保命手段。
       必须在点击手势内调用，否则可能被浏览器拒绝。 */
    void acquireWakeLock()
    // 语音提示（必须在点击手势内触发，否则 iOS 拒绝播放）
    playCue('start')
    // GPS 可能还没起来（比如直接点开跑），保险起见再启动一次
    gps.current.start()
  }

  /** 申请屏幕常亮；不支持/被拒时给出明确提示（不能静默失败） */
  async function acquireWakeLock() {
    // 状态变化同步到 UI（切后台被系统释放、回到前台重取，都能反映）
    wakeLock.current.onStatus = s => setWakeState(s)
    const status = await wakeLock.current.acquire()
    if (status === 'unsupported') {
      toast('这个浏览器不支持屏幕常亮，请别锁屏，否则会停止记录', 'err')
    } else if (status === 'denied') {
      toast('屏幕常亮被系统拒绝，请别锁屏（可能在省电模式）', 'err')
    } else if (status === 'granted') {
      toast('已开启屏幕常亮，锁屏会中断记录', 'ok')
    }
  }

  // ── 开始真实跑步（保留旧入口，直接进入记录状态）
  async function startRun() {
    enterReady()
  }

  // ── 模拟跑（无 GPS 环境验收用）
  async function startSim(kind: 'loop' | 'figure8') {
    setSheet(null)
    engine.current.reset()
    setTrail([])
    setDistance(0)
    setElapsed(0)
    setClaimCount(0)
    startedAt.current = Date.now()
    setPhase('simulating')
    setFocusSeq(s => s + 1)
    recording.current = true
    stopSim.current = false

    const base = center
    const pts =
      kind === 'loop'
        ? generateLoop(base[1], base[0], 95, { points: 64, jitterM: 5 })
        : generateFigure8(base[1], base[0], 90)

    await replay(
      pts,
      p => handlePoint({ lng: p.lng, lat: p.lat, t: p.t }),
      90,
      () => stopSim.current,
    )
    setPhase('idle')
  }

  function stopRun(finish = true) {
    gps.current.stop()
    stopSim.current = true
    recording.current = false

    // 结束语音（取消则不播）
    if (finish) playCue('end')

    // 多段轨迹：定位中断处不连成直线
    const segments = engine.current.allTimedSegments.map(seg =>
      seg.map(p => ({ lng: p.lng, lat: p.lat, t: p.t })),
    )
    const totalPts = segments.reduce((s, x) => s + x.length, 0)
    const distM = Math.round(distance)
    const durS = elapsed
    const pace =
      distM > 30 && durS > 0
        ? (() => {
            const secPerKm = durS / (distM / 1000)
            return `${Math.floor(secPerKm / 60)}'${String(Math.round(secPerKm % 60)).padStart(2, '0')}"`
          })()
        : `--'--"`
    const claims = claimCount

    if (finish && runId.current && segments.length > 0) {
      api.finishRun(runId.current, segments, durS).catch(() => {})
    }
    runId.current = null

    // 结束跑步就释放常亮，别一直耗电
    void wakeLock.current.release()
    lastPoint.current = null

    if (finish && gapCount > 0) {
      toast(`本次有 ${gapCount} 次定位中断，已自动断开轨迹`, 'err')
    }

    if (finish) {
      // 留在跑步页，把本轮成绩挂上去（顶部有退出按钮，看完再走）
      setLastRun({ distanceM: distM, durationS: durS, pace, claims, areaGained: distM })
      setPhase('ready')
      setDistance(0)
      setElapsed(0)
      setClaimCount(0)
      clearRunSession()
    } else {
      /* 取消：直接回主页。
         ⚠️ 不能只把 phase 设为 idle——现在跑步页是独立路由，
         只改 phase 会停在一个「既不是跑步页也不是主页」的空白页。 */
      clearRunSession()
      setPhase('idle')
      setLastRun(null)
      setRouteRun(false)
      replaceHomeRoute()
      setView('map')
      setExpanded(false)
    }
    setTimeout(() => loadTerritories(), 300)
  }

  /**
   * 跑步页左上角退出。
   *
   * 两种形态：
   *  - 正在跑（recording）→ 按「结束」处理：保存轨迹、提交结算，再回主页
   *  - 还在准备页 → 直接退出，当前还没产生任何轨迹
   */
  function exitRunPage() {
    const wasRunning = recording.current
    const km = (engine.current.totalLength / 1000).toFixed(2)
    const claims = claimCount

    if (wasRunning) {
      stopRun(true)
      toast(`本次跑了 ${km} km，圈下 ${claims} 块地`, 'ok')
    } else {
      gps.current.stop()
      recording.current = false
    }

    // 离开跑步页：清会话、路由回主页（replace 避免后退又回到跑步页）
    clearRunSession()
    setPhase('idle')
    setLastRun(null)
    setRouteRun(false)
    replaceHomeRoute()
    setView('map')
    setExpanded(false)
    void wakeLock.current.release()

    setTimeout(() => {
      loadTerritories()
      loadEvents()
      loadClanTerritory()
    }, 300)
  }

  /** 卡片右上角「我的领地」→ 回首页并把地图全屏 */
  function goMyTerritory() {
    setLastRun(null)
    setPhase('idle')
    setView('map')
    setExpanded(true)
  }

  /** 任何导航切换都要清掉本轮成绩 */
  function clearLastRun() {
    if (lastRun) setLastRun(null)
  }

  /**
   * 切换到某个 tab。
   * ⚠️ 必须同时把 phase 拉回 idle —— 否则准备页的全屏地图（z-index 300）
   * 会盖住下方的排行榜/跑团/我的页面，表现为"点了按钮不生效"。
   */
  function goTab(next: View) {
    clearLastRun()
    if (phase === 'ready') {
      gps.current.stop()
      recording.current = false
      setPhase('idle')
    }
    setView(next)
  }

  /** 点定位：拉到当前位置并平滑飞过去（flyTo，不是瞬间跳） */
  function locateMe() {
    navigator.geolocation.getCurrentPosition(
      pos => {
        setCenter([pos.coords.latitude, pos.coords.longitude])
        setHasFix(true)
        setGpsFixed(true)
        setFlyToSeq(s => s + 1)
      },
      () => toast('拿不到定位，请检查权限', 'err'),
      { enableHighAccuracy: true, timeout: 8000 },
    )
  }

  // 我的地盘统计（面积 + 格子数）
  const myStats = useMemo(() => {
    const mine = territories.find(t => t.user_id === me?.id)
    if (!mine || !me) return { areaM2: 0, cells: 0 }
    const cells = polygonToHexCells(mine.geometry, mine.area_m2, `self:${me.id}:${mine.area_m2}`).length
    return { areaM2: mine.area_m2, cells }
  }, [territories, me])

  if (booting) return <div className="hint">加载中…</div>

  if (!me) {
    return <Auth onAuthed={u => setMe(u)} />
  }

  const feedPreview = events.slice(0, 3)

  const renderFeedCard = (e: FeedEvent) => {
    const isSteal = e.type === 'steal'
    // 战报里只有面积没有几何，格子数只能按单格均值估算 → 加「约」避免与信息栏不一致
    const cells = cellsFromArea(e.area_m2)
    const isMe = e.actor_id === me.id
    const where = district ? `在${district}` : '附近'

    return (
      <div className="feed-card" key={e.id}>
        <div className="title">
          {isSteal ? (
            <>
              <b>{isMe ? '你' : (e.actor_nick ?? '有人')}</b> {where}吞了{' '}
              <b>{e.target_nick ?? '对手'}</b> 的地盘
            </>
          ) : (
            <>
              <b>{isMe ? '你' : (e.actor_nick ?? '有人')}</b> {where}，圈下
              <b>{cells.toLocaleString()} 块</b>
            </>
          )}
        </div>
        <div className="row">
          {isSteal ? '抢来的地' : '净增'}{' '}
          <b>{formatArea(e.area_m2)}</b>
        </div>
        <div className="time">{fmtWhen(e.created_at)}</div>
      </div>
    )
  }

  return (
    <div
      className={`app ${fullMap ? 'fullmap' : ''} ${running ? 'running' : ''} ${phase === 'ready' ? 'ready' : ''} ${expanded ? 'map-expanded' : ''}`}
    >
      {/* 顶部分段标签（仅首页地图/战报） */}
      {phase === 'idle' && (view === 'map' || view === 'feed') && (
        <div className="seg-header">
          <div className="segments">
            <button
              className={`seg ${view === 'map' ? 'active' : ''}`}
              onClick={() => { clearLastRun(); setView('map') }}
            >
              领地地图
            </button>
            <button
              className={`seg ${view === 'feed' ? 'active' : ''}`}
              onClick={() => { clearLastRun(); setView('feed') }}
            >
              战报
              {unread && <span className="dot" />}
            </button>
          </div>
          <button className="run-fab hot" onClick={startRun} aria-label="开始跑步">
            跑
          </button>
        </div>
      )}

      <div className="scroll">
        {/* ── 地图视图 ── */}
        <div
          className={`map-card ${expanded ? 'expanded' : ''}`}
          style={view !== 'map' && phase === 'idle' ? { display: 'none' } : undefined}
        >
          <MapView
            center={center}
            zoom={zoom}
            territories={territories}
            trail={trail}
            preview={preview}
            selfId={me.id}
            follow={running}
            focusSeq={focusSeq}
            flyToSeq={flyToSeq}
            expanded={expanded}
            onToggleExpand={() => setExpanded(v => !v)}
            onTerritoryClick={id => setSheet({ kind: 'territory', id })}
            onMapMove={onMapMove}
            onLocate={locateMe}
            onInfo={() => setSheet({ kind: 'about' })}
            running={fullMap}
            district={district}
            selfLocation={hasFix ? center : null}
            clanTerritory={clanTerritory}
            territoriesInteractive={phase !== 'ready'}
            focusOffsetY={phase === 'ready' || running ? 0.17 : 0}
          />
          {phase === 'idle' && (
            <div className="map-info">
              <span>
                <span className="k">本季</span>
              </span>
              <span>
                <span className="k">我的地盘</span>{' '}
                <span className="v">
                  {(myStats.areaM2 / 1_000_000).toFixed(2)} <small>km²</small>
                </span>
                <span className="sep">·</span>
                <span className="v">{myStats.cells.toLocaleString()} 块</span>
              </span>
              {pending > 0 && (
                <span className="pending-badge" title="断网时存下的圈，联网后会自动补传">
                  待补传 {pending} 圈
                </span>
              )}
            </div>
          )}
        </div>

        {/* ── 战报：仅首页显示 ── */}
        {phase === 'idle' && (view === 'map' || view === 'feed') &&
          (view === 'map' ? (
            <div className="section">
              <div className="section-head">
                <h2>圈地战报</h2>
                <button onClick={() => setView('feed')}>全部</button>
              </div>
              <div className="feed">
                {feedPreview.length === 0 && (
                  <div className="empty">
                    这一带风平浪静
                    <br />
                    去跑一圈，圈块地插个旗
                  </div>
                )}
                {feedPreview.map(renderFeedCard)}
              </div>
            </div>
          ) : (
            <div className="section">
              <div className="section-head">
                <h2>全部战报</h2>
                <button onClick={loadEvents}>刷新</button>
              </div>
              <div className="feed">
                {events.length === 0 && <div className="empty">还没有人圈地</div>}
                {events.map(renderFeedCard)}
              </div>
            </div>
          ))}

        {/* ── 排行榜页 ── */}
        {phase === 'idle' && view === 'ranking' && (
          <RankingPage
            me={me}
            onToast={toast}
            onOpenUser={id => setSheet({ kind: 'user', id })}
          />
        )}

        {/* ── 好友 · 跑团 页 ── */}
        {phase === 'idle' && view === 'friends' && (
          <FriendsPage me={me} onToast={toast} onOpenUser={id => setSheet({ kind: 'user', id })} />
        )}

        {/* ── 我的 页 ── */}
        {phase === 'idle' && view === 'me' && (
          <MePage
            me={me}
            center={center}
            onToast={toast}
            onLogout={() => {
              clearToken()
              setMe(null)
            }}
          />
        )}
      </div>

      {/* ── 底部 dock：四格带文字 + 中间纯图标 ──
          跑步页是独立路由，不显示底部导航（靠左上角退出） */}
      {!routeRun && phase !== 'running' && phase !== 'simulating' && (
        <nav className="tabbar">
          <button
            className={`tab ${view === 'map' && phase === 'idle' ? 'active' : ''}`}
            onClick={() => goTab('map')}
          >
            <span className="tab-ico">
              {view === 'map' && phase === 'idle' ? <Icon.MapSolid /> : <Icon.Map />}
            </span>
            <span className="tab-label">首页</span>
          </button>

          <button
            className={`tab ${view === 'ranking' ? 'active' : ''}`}
            onClick={() => goTab('ranking')}
          >
            <span className="tab-ico">
              {view === 'ranking' ? <Icon.TrophySolid /> : <Icon.Trophy />}
            </span>
            <span className="tab-label">排行榜</span>
          </button>

          {/* 中间：只有圆钮，没有文字 */}
          <button
            className={`tab center ${phase === 'ready' ? 'active' : ''}`}
            onClick={() => { clearLastRun(); enterReady() }}
            aria-label="去跑步"
          >
            <span className="circ">
              <Icon.Run />
            </span>
          </button>

          <button
            className={`tab ${view === 'friends' ? 'active' : ''}`}
            onClick={() => goTab('friends')}
          >
            <span className="tab-ico">
              {view === 'friends' ? <Icon.UsersSolid /> : <Icon.Users />}
            </span>
            <span className="tab-label">好友·跑团</span>
          </button>

          <button
            className={`tab ${view === 'me' ? 'active' : ''}`}
            onClick={() => goTab('me')}
          >
            <span className="tab-ico">
              {view === 'me' ? <Icon.MeSolid /> : <Icon.Me />}
            </span>
            <span className="tab-label">我的</span>
          </button>
        </nav>
      )}

      {/* ── 跑步页左上角退出 ──
          分两种放置方式（叠加会撞车，截图里实测过）：
          - 跑动中：左上角是空的，用固定定位单独浮着
          - 准备页：左上角已经有 GPS 胶囊，必须并进 ready-top 行内，
            否则绝对定位会直接盖在「GPS 已定位」上面（真踩过） */}
      {routeRun && (phase === 'running' || phase === 'simulating') && (
        <button
          className="run-exit"
          onClick={() => exitRunPage()}
          aria-label="结束跑步并返回"
        >
          <Icon.ChevronLeft />
          <span>结束</span>
        </button>
      )}

      {/* ── 准备页：开跑圈地（也承接「刚跑完」的成绩展示） ── */}
      {phase === 'ready' && (
        <div className="ready-layer">
          {/* 顶部：左「退出」+ GPS 状态，右 定位按钮 */}
          <div className="ready-top">
            <button
              className="run-exit inline"
              onClick={() => exitRunPage()}
              aria-label="返回主页"
            >
              <Icon.ChevronLeft />
              <span>退出</span>
            </button>
            <span className={`gps-chip ${gpsFixed ? 'on' : ''}`}>
              <i className="gps-dot" />
              {gpsFixed ? 'GPS 已定位' : 'GPS 搜星中'}
            </span>
            <button className="ready-locate" onClick={locateMe} aria-label="定位到当前位置">
              <Icon.Locate />
            </button>
          </div>

          {/* 弹性占位：把下方的成绩卡与圆钮压到底部 */}
          <div className="ready-spacer" />

          {/* 只有「刚跑完」才显示成绩卡；刚进页面什么都不显示 */}
          {lastRun && (
            <div className="ready-stats done">
              <button className="rd-mine-btn" onClick={goMyTerritory}>
                我的领地
              </button>

              <div className="rd-distance">
                <div className="rd-k">距离</div>
                <div className="rd-v">
                  {(lastRun.distanceM / 1000).toFixed(2)}
                  <span className="rd-unit">km</span>
                </div>
              </div>

              <div className="rd-row">
                <div className="rd-cell">
                  <div className="rd-k">配速</div>
                  <div className="rd-mid">{lastRun.pace}</div>
                </div>
                <div className="rd-cell">
                  <div className="rd-k">耗时</div>
                  <div className="rd-mid">
                    {String(Math.floor(lastRun.durationS / 60)).padStart(2, '0')}:
                    {String(lastRun.durationS % 60).padStart(2, '0')}
                  </div>
                </div>
                <div className="rd-cell">
                  <div className="rd-k">圈下</div>
                  <div className="rd-mid">{lastRun.claims} 块</div>
                </div>
              </div>
            </div>
          )}

          <div className="ready-start-wrap">
            <button className="ready-start" onClick={beginRecording}>
              {lastRun ? '再跑一次' : '开跑'}
            </button>
          </div>
        </div>
      )}

      {/* ── 跑动中 HUD ── */}
      {running && (
        <>
          <div className="run-hud">
            <div className="rd-distance">
              <div className="rd-k">距离</div>
              <div className="rd-v">
                {(distance / 1000).toFixed(2)}
                <span className="rd-unit">km</span>
              </div>
            </div>
            {/* 屏幕常亮状态：浏览器没有真后台定位，这是唯一能保命的手段。
                ⚠️ 必须区分三种情况，不能把「没开成」说成「已释放」：
                  granted     → 常亮生效中
                  denied      → 申请就被拒（省电模式/浏览器策略），从头就没生效过
                  unsupported → 浏览器不支持 API
                  released    → 曾开启但被系统收回（切后台/来电） */}
            <div className={`wake-chip ${wakeState === 'granted' ? 'on' : 'warn'}`}>
              <i className="wake-dot" />
              {wakeState === 'granted'
                ? '屏幕常亮中'
                : wakeState === 'unsupported'
                  ? '不支持常亮，请别锁屏'
                  : wakeState === 'denied'
                    ? '常亮未开启，请保持屏幕亮着'
                    : '常亮已中断，请保持屏幕亮着'}
            </div>
            <div className="rd-row">
              <div className="rd-cell">
                <div className="rd-k">配速</div>
                <div className="rd-mid">{paceText}</div>
              </div>
              <div className="rd-cell">
                <div className="rd-k">耗时</div>
                <div className="rd-mid">
                  {String(Math.floor(elapsed / 60)).padStart(2, '0')}:
                  {String(elapsed % 60).padStart(2, '0')}
                </div>
              </div>
              <div className="rd-cell">
                <div className="rd-k">圈下</div>
                <div className="rd-mid">{claimCount}</div>
              </div>
            </div>
          </div>
          {/* 底部只留「作废」：结束跑步的唯一入口是左上角（避免两个「结束」重复）
              作废 = 不保存这条轨迹直接回主页 */}
          <div className="run-actions secondary">
            <button onClick={() => stopRun(false)}>作废本次</button>
          </div>
        </>
      )}

      {/* ── Toast ── */}
      <div className="toasts">
        {toasts.map(t => (
          <div key={t.id} className={`toast ${t.kind ?? ''}`}>
            {t.text}
          </div>
        ))}
      </div>

      {/* ── iOS 安装引导 ──
          iOS 不会自动弹安装框，必须在 Safari 里手动「分享 → 添加到主屏幕」。
          不提示的话用户根本不知道能装。

          ⚠️ 只在「首页地图」且没有弹窗/跑动时显示：
             它固定在底部，会盖住排行榜的建跑团表单、列表底部等内容（实测踩过）。 */}
      {showInstallHint && view === 'map' && phase === 'idle' && !sheet && (
        <div className="pwa-hint">
          <button
            className="pwa-hint-close"
            onClick={() => {
              dismissInstallHint()
              setShowInstallHint(false)
            }}
            aria-label="关闭"
          >
            ×
          </button>
          <div className="pwa-hint-title">装到桌面，跑起来更顺</div>
          <div className="pwa-hint-body">
            点底部 <b>分享</b> 按钮 → <b>添加到主屏幕</b>，就有独立图标、全屏无地址栏。
            <br />
            <span className="pwa-hint-warn">
              <span className="pwa-warn-icon"><Icon.Warn /></span>
              锁屏后系统会暂停定位（iOS 限制，非 App 问题），跑步时请保持屏幕亮着。
            </span>
          </div>
        </div>
      )}

      {/* ── 抽屉 ── */}
      {sheet && (
        <Sheet
          sheet={sheet}
          me={me}
          onClose={() => setSheet(null)}
          onToast={toast}
          onSim={startSim}
          onOpenUser={id => setSheet({ kind: 'user', id })}
        />
      )}
    </div>
  )
}