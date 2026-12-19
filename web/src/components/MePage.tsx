import { useCallback, useEffect, useState } from 'react'
import { api, ApiError, type User } from '../api'
import { formatArea } from '../services/loopEngine'
import { polygonToHexCells } from '../services/hexGrid'
import { districtAt } from '../services/geocode'
import { userColorStyle } from '../services/color'
import TrackPreview from './TrackPreview'
import { Icon } from './Icon'

interface Props {
  me: User
  center: [number, number]
  onToast: (t: string, k?: 'ok' | 'err') => void
  onLogout: () => void
}

function fmtTime(s: string | number | Date) {
  const d = new Date(s)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 我的（独立页面，不再是上拉抽屉） */
export default function MePage({ me, center, onToast, onLogout }: Props) {
  const [loading, setLoading] = useState(true)
  const [data, setData] = useState<any>(null)
  const [runs, setRuns] = useState<any[]>([])
  const [cells, setCells] = useState(0)
  const [zones, setZones] = useState<any[]>([])
  const [radius, setRadius] = useState(100)
  const [zoneBusy, setZoneBusy] = useState(false)
  /** 当前展开的那次跑步（点一下看轨迹） */
  const [openRun, setOpenRun] = useState<string | null>(null)
  const [openTrack, setOpenTrack] = useState<any>(null)
  const [trackLoading, setTrackLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [t, r, z] = await Promise.all([
        api.userTerritory(me.id),
        api.runs(20),
        api.privacyZones().catch(() => ({ ok: false, zones: [] as any[] })),
      ])
      setData(t)
      setRuns(r.runs ?? [])
      setZones(z.zones ?? [])
      if (t.territory?.geometry) {
        setCells(polygonToHexCells(t.territory.geometry, t.territory.area_m2, `me:${me.id}:${t.territory.area_m2}`).length)
      } else {
        setCells(0)
      }
    } catch {
      onToast('加载失败', 'err')
    } finally {
      setLoading(false)
    }
  }, [me.id, onToast])

  /** 把当前位置设为隐私区（家/公司） */
  async function addZoneAt(radiusM: number) {
    setZoneBusy(true)
    try {
      const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 10000,
        }),
      )
      const r = await api.addPrivacyZone(pos.coords.longitude, pos.coords.latitude, radiusM)
      onToast(
        r.trimmed > 0 ? '禁地设好了，有块地已被切掉' : '禁地设好了，这块谁都圈不走',
        'ok',
      )
      const z = await api.privacyZones()
      setZones(z.zones ?? [])
    } catch (e: any) {
      const code = e?.code
      onToast(
        code === 1 ? '需要定位权限才能设禁地' : '没拿到位置，到空旷处再试',
        'err',
      )
    } finally {
      setZoneBusy(false)
    }
  }

  async function removeZone(id: string) {
    try {
      await api.deletePrivacyZone(id)
      setZones(zs => zs.filter(z => z.id !== id))
      onToast('禁地已取消', 'ok')
    } catch {
      onToast('取消失败', 'err')
    }
  }

  /** 点一次展开轨迹，再点收起（按需拉，不预加载全部） */
  async function toggleRun(id: string) {
    if (openRun === id) {
      setOpenRun(null)
      setOpenTrack(null)
      return
    }

    setOpenRun(id)
    setOpenTrack(null)
    setTrackLoading(true)
    try {
      const r = await api.runDetail(id)
      setOpenTrack(r.run?.track ?? null)
    } catch (e) {
      onToast(
        e instanceof ApiError && e.status === 404 ? '找不到这次记录' : '轨迹加载失败',
        'err',
      )
      setOpenRun(null)
    } finally {
      setTrackLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [load])

  const areaM2 = data?.territory?.area_m2 ?? 0
  const claims = data?.claims ?? []
  const district = districtAt(center[0], center[1])
  const totalKm = runs.reduce((s, r) => s + (r.distance_m ?? 0), 0)

  return (
    <div className="pg">
      {/* 个人信息头 */}
      <header className="pg-profile">
        <div className="pf-avatar" style={userColorStyle(me.color, 2.5)}>
          {(me.nickname || '?').slice(0, 1)}
        </div>
        <div className="pf-main">
          <div className="pf-name">{me.nickname}</div>
          <div className="pf-sub">
            @{me.username}
            {district && ` · ${district}`}
          </div>
        </div>
        <button className="btn-ghost" onClick={onLogout}>
          退出
        </button>
      </header>

      {/* 数据概览 */}
      <section className="pg-stats">
        <div className="st">
          <div className="st-v">{formatArea(areaM2)}</div>
          <div className="st-k">地盘大小</div>
        </div>
        <div className="st">
          <div className="st-v">{cells.toLocaleString()}</div>
          <div className="st-k">地盘块数</div>
        </div>
        <div className="st">
          <div className="st-v">{claims.length}</div>
          <div className="st-k">圈地次数</div>
        </div>
      </section>

      <section className="pg-stats">
        <div className="st">
          <div className="st-v">{runs.length}</div>
          <div className="st-k">出门次数</div>
        </div>
        <div className="st">
          <div className="st-v">{(totalKm / 1000).toFixed(1)}</div>
          <div className="st-k">累计里程</div>
        </div>
      </section>

      {loading && <div className="pg-note">加载中…</div>}

      {/* 隐私区（禁地）：家/公司不能被人圈走 */}
      <section className="pg-sec">
        <div className="pg-sec-head">
          <h2>禁地</h2>
          <span className="pg-count">{zones.length} / 10</span>
        </div>
        <p className="pg-note" style={{ margin: '0 0 10px' }}>
          把家或公司设成禁地，任何人的圈都切不掉它。半径 50–500 米。
        </p>
        <div className="zone-radius">
          {[50, 100, 200, 500].map(r => (
            <button
              key={r}
              className={`zone-chip ${radius === r ? 'on' : ''}`}
              onClick={() => setRadius(r)}
            >
              {r}m
            </button>
          ))}
        </div>
        <button
          className="btn-ghost zone-add"
          disabled={zoneBusy || zones.length >= 10}
          onClick={() => addZoneAt(radius)}
        >
          {zoneBusy ? '正在取位置…' : `把当前位置设为禁地（半径 ${radius}m）`}
        </button>
        {zones.length === 0 && !loading && <div className="pg-empty">还没设禁地</div>}
        {zones.map(z => (
          <div className="flat-row static" key={z.id}>
            <span className="nm">
              禁地
              <span className="sub">半径 {Math.round(z.radius_m)}m · {fmtTime(z.created_at)}</span>
            </span>
            <button className="btn-ghost" onClick={() => removeZone(z.id)}>
              取消
            </button>
          </div>
        ))}
      </section>

      {/* 圈地历史 */}
      <section className="pg-sec">
        <div className="pg-sec-head">
          <h2>圈地战报</h2>
          <span className="pg-count">{claims.length} 次</span>
        </div>
        {claims.length === 0 && !loading && <div className="pg-empty">还没有圈过地，去跑一圈吧</div>}
        {claims.map((c: any, i: number) => (
          <div className="flat-row static" key={c.id}>
            <span className="idx">{i + 1}</span>
            <span className="nm">
              {fmtTime(c.created_at)}
              <span className="sub">净增 {formatArea(c.gained_m2)}</span>
            </span>
            <span className="amt">{formatArea(c.area_m2)}</span>
          </div>
        ))}
      </section>

      {/* 跑步记录 */}
      <section className="pg-sec">
        <div className="pg-sec-head">
          <h2>出门记录</h2>
          <span className="pg-count">{runs.length} 次</span>
        </div>
        {runs.length === 0 && !loading && <div className="pg-empty">还没有跑步记录</div>}
        {runs.length > 0 && !loading && (
          <div className="pg-note" style={{ margin: '0 0 8px' }}>
            点一条看这次的轨迹
          </div>
        )}
        {runs.map((r: any) => {
          const open = openRun === r.id
          return (
            <div key={r.id} className={`run-item ${open ? 'open' : ''}`}>
              <button className="flat-row static run-row" onClick={() => toggleRun(r.id)}>
                <span className="nm">
                  {fmtTime(r.started_at)}
                  <span className="sub">
                    {Math.floor((r.duration_s ?? 0) / 60)} 分钟 · {r.point_count ?? 0} 个点
                  </span>
                </span>
                <span className="amt">{((r.distance_m ?? 0) / 1000).toFixed(2)} km</span>
                <span className={`run-caret ${open ? 'up' : ''}`} aria-hidden>
                  ⌄
                </span>
              </button>
              {open && (
                <div className="run-track">
                  {trackLoading ? (
                    <div className="run-track-loading">轨迹加载中…</div>
                  ) : (
                    <TrackPreview track={openTrack} height={190} />
                  )}
                </div>
              )}
            </div>
          )
        })}
      </section>
    </div>
  )
}