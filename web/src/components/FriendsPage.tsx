import { useCallback, useEffect, useState } from 'react'
import { api, ApiError, type User } from '../api'
import { formatArea } from '../services/loopEngine'
import { userColorStyle } from '../services/color'
import { Icon } from './Icon'
import { ClanIcon, CLAN_ICONS, CLAN_ICON_LABELS, type ClanIconId } from './ClanIcon'

interface Props {
  me: User
  onToast: (t: string, k?: 'ok' | 'err') => void
  onOpenUser: (id: string) => void
}

/** 好友 · 跑团（独立页面，不再是上拉抽屉） */
export default function FriendsPage({ me, onToast, onOpenUser }: Props) {
  const [loading, setLoading] = useState(true)
  const [myClan, setMyClan] = useState<any>(null)
  const [clans, setClans] = useState<any[]>([])
  const [friends, setFriends] = useState<any[]>([])

  const [showAdd, setShowAdd] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<any[]>([])

  const [showForm, setShowForm] = useState(false)
  const [clanName, setClanName] = useState('')
  const [clanIntro, setClanIntro] = useState('')
  /** 跑团标识：自绘 SVG（与排行榜页保持一致，不用 emoji） */
  const [clanIcon, setClanIcon] = useState<ClanIconId>('run')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [mine, list, fr] = await Promise.all([api.myClan(), api.clans(), api.friends()])
      setMyClan(mine.clan ?? null)
      setClans(list.clans ?? [])
      setFriends(fr.friends ?? [])
    } catch {
      onToast('加载失败', 'err')
    } finally {
      setLoading(false)
    }
  }, [onToast])

  useEffect(() => {
    load()
  }, [load])

  // 跑团面积从排行榜接口取（含 member_count / avg）
  const [clanRank, setClanRank] = useState<Record<string, any>>({})
  useEffect(() => {
    api
      .ranking('clan', 100)
      .then(r => {
        const map: Record<string, any> = {}
        for (const c of r.clans ?? []) map[c.clan_id] = c
        setClanRank(map)
      })
      .catch(() => {})
  }, [])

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
      load()
    } catch {
      onToast('关注失败', 'err')
    }
  }

  async function createClan() {
    const n = clanName.trim()
    if (n.length < 2) return onToast('跑团名至少俩字儿', 'err')
    try {
      await api.createClan(n, clanIcon, clanIntro.trim() || undefined)
      onToast('跑团建好了，喊人来吧', 'ok')
      setShowForm(false)
      setClanName('')
      setClanIntro('')
      load()
    } catch (e) {
      onToast(e instanceof ApiError && e.message === 'name_taken' ? '这个名字已被占用' : '创建失败', 'err')
    }
  }

  async function joinClan(id: string) {
    try {
      await api.joinClan(id)
      onToast('入队成功，一起圈地', 'ok')
      load()
    } catch (e) {
      onToast(e instanceof ApiError && e.message === 'already_in_clan' ? '你已经在队里了' : '入队失败', 'err')
    }
  }

  async function leaveClan() {
    try {
      await api.leaveClan()
      onToast('已退队', 'ok')
      load()
    } catch {
      onToast('退出失败', 'err')
    }
  }

  return (
    <div className="pg">
      <header className="pg-head">
        <h1>好友 · 跑团</h1>
        <p>一个人圈得慢，一队人圈得大</p>
      </header>

      {loading && <div className="pg-note">加载中…</div>}

      {/* 我的跑团 */}
      <section className="pg-sec">
        <div className="pg-sec-head">
          <h2>我的跑团</h2>
          {!myClan && (
            <button className="pg-link" onClick={() => setShowForm(v => !v)}>
              {showForm ? '收起' : '+ 建跑团'}
            </button>
          )}
        </div>

        {myClan ? (
          <div className="flat-card clan-card">
            <span className="clan-badge"><ClanIcon id={myClan.emoji} size={22} /></span>
            <div className="clan-main">
              <div className="clan-name">{myClan.name}</div>
              <div className="clan-sub">
                {myClan.member_count} 人
                {clanRank[myClan.id] && ` · ${formatArea(clanRank[myClan.id].area_m2)}`}
              </div>
            </div>
            <button className="btn-ghost" onClick={leaveClan}>
              退出
            </button>
          </div>
        ) : (
          !showForm && <div className="pg-empty">你还没有加入跑团</div>
        )}

        {showForm && !myClan && (
          <div className="flat-card form-card">
            <input placeholder="跑团名称（2-32 字）" value={clanName} onChange={e => setClanName(e.target.value)} />
            <input placeholder="简介（可选）" value={clanIntro} onChange={e => setClanIntro(e.target.value)} />

            {/* 与排行榜页统一的图标选择器 */}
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
      </section>

      {/* 好友 */}
      <section className="pg-sec">
        <div className="pg-sec-head">
          <h2>好友</h2>
          <button className="pg-link" onClick={() => setShowAdd(v => !v)}>
            {showAdd ? '收起' : '+ 加好友'}
          </button>
        </div>

        {showAdd && (
          <div className="flat-card form-card">
            <div className="search-row">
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
              <div className="list-row" key={u.id}>
                <span className="dot" style={userColorStyle(u.color)}>
                  {(u.nickname || '?').slice(0, 1)}
                </span>
                <span className="nm">{u.nickname}</span>
                <button className="btn-mini" disabled={Boolean(u.is_friend)} onClick={() => addFriend(u.id)}>
                  {u.is_friend ? '已关注' : '关注'}
                </button>
              </div>
            ))}
          </div>
        )}

        {friends.length === 0 && !loading && <div className="pg-empty">还没有好友，点上面「+ 加好友」</div>}
        {friends.map(f => (
          <button className="flat-row" key={f.id} onClick={() => onOpenUser(f.id)}>
            <span className="dot" style={{ background: f.color }}>
              {(f.nickname || '?').slice(0, 1)}
            </span>
            <span className="nm">{f.nickname}</span>
            <span className="arrow">›</span>
          </button>
        ))}
      </section>

      {/* 全部跑团 */}
      <section className="pg-sec">
        <div className="pg-sec-head">
          <h2>全部跑团</h2>
        </div>
        {clans.length === 0 && !loading && <div className="pg-empty">还没有跑团</div>}
        {clans.map(c => {
          const rank = clanRank[c.id]
          const joined = myClan?.id === c.id
          return (
            <div className="flat-row static" key={c.id}>
              <span className="dot clan"><ClanIcon id={c.emoji} size={17} strokeWidth={2} /></span>
              <span className="nm">
                {c.name}
                <span className="sub">
                  {c.member_count} 人
                  {rank && ` · ${formatArea(rank.area_m2)}`}
                </span>
              </span>
              {joined ? (
                <span className="tag">已入队</span>
              ) : myClan ? (
                <span className="tag muted">你已在队</span>
              ) : (
                <button className="btn-mini" onClick={() => joinClan(c.id)}>
                  加入
                </button>
              )}
            </div>
          )
        })}
      </section>
    </div>
  )
}