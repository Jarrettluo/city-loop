import { useEffect, useState } from 'react'
import { api, type User } from '../api'
import { formatArea } from '../services/loopEngine'
import { Icon } from './Icon'
import RankBadge from './RankBadge'

type SheetKind = 'territory' | 'user' | 'leaderboard' | 'events' | 'me' | 'friends' | 'about'

interface Props {
  sheet: { kind: SheetKind; id?: string }
  me: User
  onClose: () => void
  onToast: (t: string, k?: 'ok' | 'err' | 'invade') => void
  onSim: (kind: 'loop' | 'figure8') => void
  onOpenUser: (id: string) => void
}

function fmtTime(s: string | number | Date) {
  const d = new Date(s)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export default function Sheet({ sheet, me, onClose, onToast, onSim, onOpenUser }: Props) {
  const [loading, setLoading] = useState(true)
  const [data, setData] = useState<any>(null)
  const [lb, setLb] = useState<any[]>([])
  const [events, setEvents] = useState<any[]>([])
  const [runs, setRuns] = useState<any[]>([])

  useEffect(() => {
    let dead = false
    ;(async () => {
      setLoading(true)
      try {
        if (sheet.kind === 'territory' || sheet.kind === 'user' || sheet.kind === 'me') {
          const targetId = sheet.kind === 'me' ? me.id : sheet.id!
          const r = await api.userTerritory(targetId)
          if (!dead) setData(r)
          if (targetId === me.id) {
            const rr = await api.runs(20)
            if (!dead) setRuns(rr.runs)
          }
        } else if (sheet.kind === 'leaderboard' || sheet.kind === 'friends') {
          const r = await api.leaderboard(30)
          if (!dead) setLb(r.leaderboard)
        } else if (sheet.kind === 'events') {
          const r = await api.events(40)
          if (!dead) setEvents(r.events)
        }
      } catch {
        onToast('没加载出来', 'err')
      } finally {
        if (!dead) setLoading(false)
      }
    })()
    return () => {
      dead = true
    }
  }, [sheet, me.id, onToast])

  const title =
    sheet.kind === 'leaderboard'
      ? '面积排行'
      : sheet.kind === 'events'
        ? '领地战报'
        : sheet.kind === 'territory'
          ? '这块地谁的'
          : sheet.kind === 'me'
            ? '我的地盘'
            : sheet.kind === 'friends'
              ? '跑友'
              : sheet.kind === 'about'
                ? '怎么玩'
                : '跑者档案'

  const sub =
    sheet.kind === 'leaderboard'
      ? '按占的地盘大小排'
      : sheet.kind === 'friends'
        ? '这一带的跑者，点开头像看底细'
        : sheet.kind === 'events'
          ? '最近的圈地与抢夺'
          : sheet.kind === 'territory'
            ? '点地盘看是谁圈的'
            : sheet.kind === 'about'
              ? '跑出个闭环，圈里的地就归你'
              : '圈地战报'

  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} />
      <div className="sheet">
        <button className="close" onClick={onClose} aria-label="关闭">
          <Icon.Close />
        </button>
        <h2>{title}</h2>
        <div className="sub">{sub}</div>

        {loading && <div className="sub">加载中…</div>}

        {/* ── 玩法说明 ── */}
        {sheet.kind === 'about' && (
          <>
            <div className="feed-card" style={{ marginBottom: 10 }}>
              <div className="title">怎么圈地</div>
              <div className="row">
                跑出一个闭合的环 —— 自己跑回起点，或者轨迹自己交叉 —— 圈住的地就是你的。
              </div>
            </div>
            <div className="feed-card" style={{ marginBottom: 10 }}>
              <div className="title">怎么抢地</div>
              <div className="row">
                跑到别人的地里，跑一个<b>更大</b>的圈，重叠部分就归你。反过来你的圈更小，就会被对方切掉。
              </div>
            </div>
            <div className="feed-card" style={{ marginBottom: 10 }}>
              <div className="title">什么圈不算</div>
              <div className="row">
                面积小于 200㎡、周长小于 120m 的圈不算（防 GPS 抖动）。速度超过 20km/h 也不算（防开车）。
              </div>
            </div>
            <div className="sheet-list">
              <button className="sheet-item" style={{ width: '100%', justifyContent: 'center' }} onClick={() => onSim('loop')}>
                试跑一圈（模拟轨迹）
              </button>
              <button className="sheet-item" style={{ width: '100%', justifyContent: 'center' }} onClick={() => onSim('figure8')}>
                试跑 8 字形（应被拒绝）
              </button>
            </div>
          </>
        )}

        {/* ── 领地 / 我的 / 跑者详情 ── */}
        {(sheet.kind === 'territory' || sheet.kind === 'user' || sheet.kind === 'me') && data && !loading && (
          <>
            {data.user && (
              <div className="kv">
                <div className="k">跑者</div>
                <div className="v" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span
                    className="swatch"
                    style={{ background: data.user.color, width: 14, height: 14 }}
                  />
                  {data.user.nickname}
                  {data.user.id === me.id && (
                    <span style={{ color: 'var(--muted)', fontWeight: 500 }}>（我）</span>
                  )}
                </div>
                <div className="k">总领地</div>
                <div className="v">{formatArea(data.territory?.area_m2 ?? data.user.total_area_m2 ?? 0)}</div>
                {data.territory && (
                  <>
                    <div className="k">首次圈下</div>
                    <div className="v">{fmtTime(data.territory.first_claimed_at)}</div>
                    <div className="k">最近更新</div>
                    <div className="v">{fmtTime(data.territory.updated_at)}</div>
                  </>
                )}
              </div>
            )}

            <div className="section-head" style={{ padding: '14px 0 4px' }}>
              <h2 style={{ fontSize: 14 }}>圈地历史</h2>
            </div>
            <div className="sheet-list">
              {(data.claims ?? []).length === 0 && <div className="sub">还没有圈过地</div>}
              {(data.claims ?? []).map((c: any, i: number) => (
                <div className="sheet-item" key={c.id}>
                  <span className="idx">{i + 1}</span>
                  <span className="nm">
                    {fmtTime(c.created_at)}
                    <span style={{ color: 'var(--muted)', marginLeft: 8 }}>
                      净增 {formatArea(c.gained_m2)}
                    </span>
                  </span>
                  <span className="amt">{formatArea(c.area_m2)}</span>
                </div>
              ))}
            </div>

            {runs.length > 0 && (
              <>
                <div className="section-head" style={{ padding: '18px 0 4px' }}>
                  <h2 style={{ fontSize: 14 }}>跑步记录</h2>
                </div>
                <div className="sheet-list">
                  {runs.map((r: any) => (
                    <div className="sheet-item" key={r.id}>
                      <span className="nm">{fmtTime(r.started_at)}</span>
                      <span className="amt">{(r.distance_m / 1000).toFixed(2)} km</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}

        {/* ── 排行榜 / 跑友 ── */}
        {(sheet.kind === 'leaderboard' || sheet.kind === 'friends') && !loading && (
          <table className="lb">
            <thead>
              <tr>
                <th style={{ width: 34 }}>#</th>
                <th>跑者</th>
                <th style={{ textAlign: 'right' }}>领地</th>
              </tr>
            </thead>
            <tbody>
              {lb.map(e => (
                <tr key={e.user.id} onClick={() => onOpenUser(e.user.id)} style={{ cursor: 'pointer' }}>
                  <td><RankBadge rank={e.rank} size={20} /></td>
                  <td>
                    <span
                      className="swatch"
                      style={{
                        background: e.user.color ?? '#8ba09c',
                        display: 'inline-block',
                        marginRight: 8,
                      }}
                    />
                    {e.user.nickname ?? '未知'}
                    {e.user.id === me.id && <span style={{ color: 'var(--muted)' }}>（我）</span>}
                  </td>
                  <td className="amt">{formatArea(e.area_m2)}</td>
                </tr>
              ))}
              {lb.length === 0 && (
                <tr>
                  <td colSpan={3} style={{ color: 'var(--muted)', padding: '18px 4px' }}>
                    还没有人圈地
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}

        {/* ── 战报 ── */}
        {sheet.kind === 'events' && !loading && (
          <div className="sheet-list">
            {events.map(e => (
              <div className="sheet-item" key={e.id}>
                <span className="swatch" style={{ background: e.actor_color ?? '#8ba09c' }} />
                <span className="nm">
                  {e.type === 'steal' ? (
                    <>
                      <b>{e.actor_nick}</b> 抢走 <b>{e.target_nick}</b> 的地
                    </>
                  ) : (
                    <>
                      <b>{e.actor_nick}</b> 圈下新地
                    </>
                  )}
                </span>
                <span className="amt">{formatArea(e.area_m2)}</span>
              </div>
            ))}
            {events.length === 0 && <div className="sub">还没有战报</div>}
          </div>
        )}
      </div>
    </>
  )
}