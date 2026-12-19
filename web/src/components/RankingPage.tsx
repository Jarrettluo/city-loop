import { useCallback, useEffect, useState } from 'react'
import { api, ApiError, type User } from '../api'
import { formatArea } from '../services/loopEngine'
import { userColorStyle, tint, INK_DARK } from '../services/color'
import { Icon } from './Icon'
import RankBadge from './RankBadge'
import { ClanIcon, CLAN_ICONS, CLAN_ICON_LABELS, type ClanIconId } from './ClanIcon'

type Scope = 'city' | 'friends' | 'clan'

interface Props {
  me: User
  onToast: (t: string, k?: 'ok' | 'err') => void
  onOpenUser: (id: string) => void
}

interface RankRow {
  rank: number
  user_id: string
  area_m2: number
  nickname: string
  color: string
  clan_name?: string | null
  clan_emoji?: string | null
}

interface ClanRow {
  rank: number
  clan_id: string
  name: string
  emoji: string
  area_m2: number
  member_count: number
  avg_m2: number
}

/** 榜单周期文案。
 * ⚠️ 原来硬编码「12 月赛季」，到 1 月就会显示错的月份。
 * 而赛季重置尚未实现，所以不能说「本季」——榜单实际算的是历史累计面积。
 */
function seasonLabel(now = new Date()): string {
  return `${now.getMonth() + 1} 月`
}

/** 领奖台：左2 中1 右3 */
function podiumOrder<T>(list: T[]): (T | null)[] {
  return [list[1] ?? null, list[0] ?? null, list[2] ?? null]
}

export default function RankingPage({ me, onToast, onOpenUser }: Props) {
  const [scope, setScope] = useState<Scope>('city')
  const [loading, setLoading] = useState(true)
  const [ranking, setRanking] = useState<RankRow[]>([])
  const [clans, setClans] = useState<ClanRow[]>([])
  const [myRow, setMyRow] = useState<any>(null)

  // 加好友
  const [showAdd, setShowAdd] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<any[]>([])

  // 建跑团
  const [showClanForm, setShowClanForm] = useState(false)
  const [clanName, setClanName] = useState('')
  const [clanIntro, setClanIntro] = useState('')
  /** 跑团标识：用自绘 SVG，不用 emoji */
  const [clanIcon, setClanIcon] = useState<ClanIconId>('run')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await api.ranking(scope, 50)
      if (scope === 'clan') {
        setClans((r.clans ?? []) as ClanRow[])
        setRanking([])
      } else {
        setRanking((r.ranking ?? []) as RankRow[])
        setClans([])
      }
      setMyRow(r.me ?? null)
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onToast('请先登录', 'err')
      else onToast('榜单加载失败', 'err')
    } finally {
      setLoading(false)
    }
  }, [scope, onToast])

  useEffect(() => {
    load()
  }, [load])

  async function doSearch() {
    const q = query.trim()
    if (!q) return
    try {
      const r = await api.searchUsers(q)
      setResults(r.users)
      if (r.users.length === 0) onToast('没找到这个跑者', 'err')
    } catch {
      onToast('搜索失败', 'err')
    }
  }

  async function addFriend(id: string) {
    try {
      await api.follow(id)
      onToast('已关注', 'ok')
      setResults(prev => prev.map(u => (u.id === id ? { ...u, is_friend: 1 } : u)))
      if (scope === 'friends') load()
    } catch {
      onToast('关注失败', 'err')
    }
  }

  async function createClan() {
    const n = clanName.trim()
    if (n.length < 2) {
      onToast('跑团名至少 2 个字', 'err')
      return
    }
    try {
      await api.createClan(n, clanIcon, clanIntro.trim() || undefined)
      onToast('跑团创建成功', 'ok')
      setShowClanForm(false)
      setClanName('')
      setClanIntro('')
      load()
    } catch (e) {
      const msg = e instanceof ApiError && e.message === 'name_taken' ? '这个名字已被占用' : '创建失败'
      onToast(msg, 'err')
    }
  }

  async function joinClan(id: string) {
    try {
      await api.joinClan(id)
      onToast('已加入跑团', 'ok')
      load()
    } catch (e) {
      const msg = e instanceof ApiError && e.message === 'already_in_clan' ? '你已经在跑团里了' : '加入失败'
      onToast(msg, 'err')
    }
  }

  const top3Users = podiumOrder(ranking.slice(0, 3))
  /** 跑团领奖台：不足 3 支时按名次从左到右等宽排列，不摆成缺角的三列 */
  const topClans =
    clans.length <= 2 ? clans.slice(0, 2) : [clans[1], clans[0], clans[2]]
  const clanPodiumEven = clans.length <= 2
  const listTitle = scope === 'city' ? '城里谁最能圈' : scope === 'friends' ? '我圈友的排名' : '跑团地盘榜'

  return (
    <div className="rk">
      {/* 榜单标题（原「地标竞速」是照参考图抄的占位，无任何实现，已移除） */}
      <div className="rk-season">{seasonLabel()}累计榜</div>

      {/* 城市 / 好友 / 跑团 */}
      <div className="rk-scope">
        {(['city', 'friends', 'clan'] as Scope[]).map(s => (
          <button
            key={s}
            className={`rk-scope-btn ${scope === s ? 'active' : ''}`}
            onClick={() => setScope(s)}
          >
            {s === 'city' ? '城市' : s === 'friends' ? '好友' : '跑团'}
          </button>
        ))}
      </div>

      {/* 筛选行 */}
      <div className="rk-filters">
        <button className="rk-filter">
          <span>占领面积</span>
          <span className="rk-caret">
            <Icon.Chevron />
          </span>
        </button>
        <span className="rk-grow" />
        <button className="rk-filter">
          <span className="rk-pin">
            <Icon.Pin />
          </span>
          <span>全国</span>
          <span className="rk-caret">
            <Icon.Chevron />
          </span>
        </button>
      </div>

      {/* 领奖台 */}
      {scope === 'clan' ? (
        <div className={`rk-podium ${clanPodiumEven ? 'even' : ''}`}>
          {topClans.map(c => (
            <div className={`rk-pod ${c.rank === 1 ? 'first' : ''}`} key={c.clan_id}>
              <div className="rk-avatar clan" style={{ borderColor: c.rank === 1 ? '#e8a33d' : '#8fb3c7' }}>
                <ClanIcon id={c.emoji} size={30} strokeWidth={1.7} />
              </div>
              <div className="rk-name">{c.name}</div>
              <div className="rk-area">{formatArea(c.area_m2)}</div>
              <div className={`rk-bar ${c.rank === 1 ? 'bar1' : 'bar2'}`}>{c.rank}</div>
            </div>
          ))}
          {topClans.length === 0 && <div className="rk-pod-empty">还没有跑团</div>}
        </div>
      ) : (
        <div className="rk-podium">
          {top3Users.map((u, i) => (
            <div className={`rk-pod ${i === 1 ? 'first' : ''}`} key={u?.user_id ?? `empty${i}`}>
              {u ? (
                <>
                  <button
                    className="rk-avatar"
                    style={{
                      borderColor: u.color || '#8fb3c7',
                      background: tint(u.color || '#8ba09c', 0.72),
                      color: INK_DARK,
                    }}
                    onClick={() => onOpenUser(u.user_id)}
                  >
                    {(u.nickname || '?').slice(0, 1)}
                  </button>
                  <div className="rk-name">{u.user_id === me.id ? '你' : u.nickname}</div>
                  <div className="rk-area">{formatArea(u.area_m2)}</div>
                  <div className={`rk-bar ${u.rank === 1 ? 'bar1' : u.rank === 2 ? 'bar2' : 'bar3'}`}>
                    {u.rank}
                  </div>
                </>
              ) : (
                <div className="rk-pod-empty">虚位以待</div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* 我的排名 */}
      <div className="rk-mine-label">{scope === 'clan' ? '我的跑团' : '我的排名'}</div>
      <div className="rk-row me">
        {myRow ? (
          <>
            <span className="rk-rank">{myRow.rank}</span>
            <span className="rk-dot" style={userColorStyle(myRow.color)}>
              {scope === 'clan' ? (
                <ClanIcon id={myRow.emoji} size={17} strokeWidth={2} />
              ) : (
                (myRow.nickname || '?').slice(0, 1)
              )}
            </span>
            <span className="rk-nm">
              {scope === 'clan' ? myRow.name : `你`}
              {scope !== 'clan' && myRow.clan_name && (
                <span className="rk-clan-tag">{myRow.clan_name}</span>
              )}
              {scope === 'clan' && myRow.member_count != null && (
                <span className="rk-sub">
                  {myRow.member_count} 人 · 人均 {formatArea(myRow.avg_m2 ?? 0)}
                </span>
              )}
            </span>
            <span className="rk-amt">{formatArea(myRow.area_m2)}</span>
          </>
        ) : (
          <span className="rk-empty-hint">
            {scope === 'clan' ? '你还单干呢，拉个队来' : '榜上还没你，跑一圈就上来了'}
          </span>
        )}
      </div>

      <div className="rk-note">榜单按累计圈地面积排名（赛季重置开发中）。</div>

      {/* 列表标题 + 操作 */}
      <div className="rk-list-head">
        <span>{listTitle}</span>
        {scope === 'friends' && (
          <button className="rk-link" onClick={() => setShowAdd(v => !v)}>
            {showAdd ? '收起' : '+ 加好友'}
          </button>
        )}
        {scope === 'clan' && (
          <button className="rk-link" onClick={() => setShowClanForm(v => !v)}>
            {showClanForm ? '收起' : '+ 建跑团'}
          </button>
        )}
      </div>

      {/* 加好友面板 */}
      {scope === 'friends' && showAdd && (
        <div className="rk-panel">
          <div className="rk-search">
            <input
              placeholder="搜用户名或昵称"
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && doSearch()}
            />
            <button className="primary" onClick={doSearch}>
              搜索
            </button>
          </div>
          {results.map(u => (
            <div className="rk-row" key={u.id}>
              <span className="rk-dot" style={userColorStyle(u.color)}>
                {(u.nickname || '?').slice(0, 1)}
              </span>
              <span className="rk-nm">{u.nickname}</span>
              <button
                className="rk-mini"
                disabled={Boolean(u.is_friend)}
                onClick={() => addFriend(u.id)}
              >
                {u.is_friend ? '已关注' : '关注'}
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 建跑团面板 */}
      {scope === 'clan' && showClanForm && (
        <div className="rk-panel">
          <input placeholder="跑团名称（2-32 字）" value={clanName} onChange={e => setClanName(e.target.value)} />
          <input placeholder="简介（可选）" value={clanIntro} onChange={e => setClanIntro(e.target.value)} />

          {/* 标识选择：自绘 SVG，不用 emoji */}
          <div className="clan-icon-label">选个标识</div>
          <div className="clan-icon-grid">
            {CLAN_ICONS.map(id => (
              <button
                key={id}
                type="button"
                className={`clan-icon-opt ${clanIcon === id ? 'on' : ''}`}
                onClick={() => setClanIcon(id)}
                aria-label={CLAN_ICON_LABELS[id]}
                title={CLAN_ICON_LABELS[id]}
              >
                <ClanIcon id={id} size={20} />
              </button>
            ))}
          </div>

          <button className="primary" onClick={createClan}>
            创建
          </button>
        </div>
      )}

      {loading && <div className="rk-note">加载中…</div>}

      {/* 列表 */}
      {scope === 'clan'
        ? clans.length === 0
          ? !loading && <div className="rk-note">还没有跑团，点上面「+ 建跑团」创建第一个</div>
          : clans.map(c => (
              <div className={`rk-row ${myRow?.clan_id === c.clan_id ? 'me' : ''}`} key={c.clan_id}>
                <span className="rk-rank">
                  <RankBadge rank={c.rank} size={22} />
                </span>
                <span className="rk-dot clan">
                  <ClanIcon id={c.emoji} size={17} strokeWidth={2} />
                </span>
                <span className="rk-nm">
                  {c.name}
                  <span className="rk-sub">
                    {c.member_count} 人
                    {c.member_count > 1 && ` · 人均 ${formatArea(c.avg_m2)}`}
                  </span>
                </span>
                {/* 右侧操作区独立成列，避免面积与按钮贴在一起 */}
                <span className="rk-right">
                  <span className="rk-amt">{formatArea(c.area_m2)}</span>
                  {myRow?.clan_id !== c.clan_id && (
                    <button className="rk-mini" onClick={() => joinClan(c.clan_id)}>
                      加入
                    </button>
                  )}
                </span>
              </div>
            ))
        : ranking.map(u => (
            <button
              className={`rk-row ${u.user_id === me.id ? 'me' : ''}`}
              key={u.user_id}
              onClick={() => onOpenUser(u.user_id)}
            >
              <span className="rk-rank">
                <RankBadge rank={u.rank} size={22} />
              </span>
              <span className="rk-dot" style={userColorStyle(u.color)}>
                {(u.nickname || '?').slice(0, 1)}
              </span>
              <span className="rk-nm">
                {u.user_id === me.id ? '你' : u.nickname}
                {u.clan_name && <span className="rk-clan-tag">{u.clan_name}</span>}
              </span>
              <span className="rk-amt">{formatArea(u.area_m2)}</span>
            </button>
          ))}

      <div className="rk-report">举报或屏蔽</div>
    </div>
  )
}