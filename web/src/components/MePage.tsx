import { useCallback, useEffect, useState } from 'react'
import { api, type User } from '../api'
import { formatArea } from '../services/loopEngine'
import { polygonToHexCells } from '../services/hexGrid'
import { districtAt } from '../services/geocode'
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

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [t, r] = await Promise.all([api.userTerritory(me.id), api.runs(20)])
      setData(t)
      setRuns(r.runs ?? [])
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
        <div className="pf-avatar" style={{ background: me.color }}>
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
        {runs.map((r: any) => (
          <div className="flat-row static" key={r.id}>
            <span className="nm">
              {fmtTime(r.started_at)}
              <span className="sub">
                {Math.floor((r.duration_s ?? 0) / 60)} 分钟 · {r.point_count ?? 0} 个点
              </span>
            </span>
            <span className="amt">{((r.distance_m ?? 0) / 1000).toFixed(2)} km</span>
          </div>
        ))}
      </section>
    </div>
  )
}