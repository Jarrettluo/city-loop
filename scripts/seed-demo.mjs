/**
 * 灌入"像真实用户"的演示数据：
 *   - 14 个跑者（昵称/颜色都像真人）
 *   - 4 个跑团（成员分散在成都各区）
 *   - 每人 3~6 块领地，位置落在真实地标附近，形状是跑出来的不规则环
 *   - 部分领地刻意重叠，制造"大圈吃小圈"的战报
 *   - 每人若干次跑步记录 + 好友关系
 *
 * 注意：不清空任何已有数据，纯追加。
 */
const BASE = 'http://127.0.0.1:7400'

const j = async (path, opts = {}) => {
  const r = await fetch(BASE + path, opts)
  const data = await r.json().catch(() => ({}))
  return { status: r.status, data }
}

/* ── 成都真实地标，用来放领地 ── */
const SPOTS = [
  { name: '天府广场', lat: 30.6598, lng: 104.0633 },
  { name: '春熙路', lat: 30.6571, lng: 104.0806 },
  { name: '人民公园', lat: 30.6582, lng: 104.0571 },
  { name: '宽窄巷子', lat: 30.6699, lng: 104.0543 },
  { name: '锦里', lat: 30.6421, lng: 104.0432 },
  { name: '九眼桥', lat: 30.6385, lng: 104.0902 },
  { name: '东郊记忆', lat: 30.6652, lng: 104.1205 },
  { name: '环球中心', lat: 30.5725, lng: 104.0664 },
  { name: '天府三街', lat: 30.5483, lng: 104.0631 },
  { name: '浣花溪公园', lat: 30.6543, lng: 104.0312 },
  { name: '望江楼公园', lat: 30.6301, lng: 104.0938 },
  { name: '青龙湖', lat: 30.6791, lng: 104.2043 },
  { name: '桂溪生态公园', lat: 30.5610, lng: 104.0702 },
  { name: '凤凰山公园', lat: 30.7280, lng: 104.0650 },
]

/** 生成一个"跑出来的"不规则环（半径米，带抖动） */
function makeRing(lat, lng, radiusM, seedPhase = 0) {
  const pts = 44
  const mPerDegLat = 111132.95
  const mPerDegLng = 111320 * Math.cos((lat * Math.PI) / 180)
  const ring = []
  for (let i = 0; i < pts; i++) {
    const t = i / pts
    const a = t * Math.PI * 2
    // 让形状像真实跑圈：不是正圆，带 2~3 个起伏
    const wobble =
      1 +
      0.14 * Math.sin(a * 3 + seedPhase) +
      0.07 * Math.sin(a * 5 + seedPhase * 1.7) +
      0.04 * Math.sin(a * 8 + seedPhase * 2.3)
    const r = radiusM * wobble
    const dx = Math.cos(a) * r
    const dy = Math.sin(a) * r
    ring.push([lng + dx / mPerDegLng, lat + dy / mPerDegLat])
  }
  ring.push(ring[0])
  return ring
}

const USERS = [
  { username: 'laowang_run', nickname: '老王爱跑步', color: '#22d3ee', home: 0 },
  { username: 'running_cat', nickname: '跑步的猫', color: '#f472b6', home: 1 },
  { username: 'shandian_li', nickname: '闪电小李', color: '#a3e635', home: 2 },
  { username: 'night_runner', nickname: '夜跑达人', color: '#fbbf24', home: 3 },
  { username: 'manman_pao', nickname: '慢慢跑', color: '#818cf8', home: 4 },
  { username: 'zhuifeng', nickname: '追风少年', color: '#fb7185', home: 5 },
  { username: 'chenpao_may', nickname: '晨跑阿May', color: '#34d399', home: 6 },
  { username: 'banma_xuan', nickname: '半马选手', color: '#f97316', home: 7 },
  { username: 'tieren_san', nickname: '铁人三项老陈', color: '#38bdf8', home: 8 },
  { username: 'gongyuan_pao', nickname: '公园跑者', color: '#c084fc', home: 9 },
  { username: 'xiong_er', nickname: '熊二跑步', color: '#facc15', home: 10 },
  { username: 'yilu_xiangbei', nickname: '一路向北', color: '#2dd4bf', home: 11 },
  { username: 'mama_pao', nickname: '带娃跑步的妈', color: '#fda4af', home: 12 },
  { username: 'laoli_60', nickname: '老李六十', color: '#94a3b8', home: 13 },
]

const CLANS = [
  { name: '锦江夜跑团', emoji: '🌙', intro: '晚上八点，锦江边见', ownerIdx: 0, members: [0, 3, 6] },
  { name: '天府乐跑', emoji: '🏃', intro: '天府新区，周末拉练', ownerIdx: 7, members: [7, 8, 11] },
  { name: '蓉城飞毛腿', emoji: '⚡', intro: '配速五分以内才收', ownerIdx: 2, members: [2, 5, 9] },
  { name: '熊猫慢跑团', emoji: '🐼', intro: '不追配速，只求开心', ownerIdx: 4, members: [4, 10, 12, 13] },
]

const PASS = 'pao12345'

async function register(u) {
  const r = await j('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u.username, password: PASS, nickname: u.nickname }),
  })
  if (r.status === 200 && r.data.token) {
    return { ...u, id: r.data.user.id, token: r.data.token, color: r.data.user.color }
  }
  // 已存在则登录
  const l = await j('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u.username, password: PASS }),
  })
  if (l.data.token) {
    return { ...u, id: l.data.user.id, token: l.data.token, color: l.data.user.color ?? u.color }
  }
  console.error('注册/登录失败', u.username, r.status, r.data, l.data)
  return null
}

async function claim(user, lat, lng, radiusM, phase, idx) {
  const ring = makeRing(lat, lng, radiusM, phase)
  return j('/api/claims', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
    body: JSON.stringify({
      geometry: { type: 'Polygon', coordinates: [ring] },
      idempotency_key: `seed-${user.username}-${idx}-${Date.now()}`,
    }),
  })
}

async function makeRun(user, distKm, mins) {
  const s = await j('/api/runs/start', {
    method: 'POST',
    headers: { Authorization: `Bearer ${user.token}` },
  })
  const runId = s.data.run_id
  if (!runId) return

  // 造一条轨迹（用真实点位拼）
  const spot = SPOTS[Math.floor(Math.random() * SPOTS.length)]
  const track = []
  const n = 30
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2
    const r = (distKm * 1000) / (Math.PI * 2)
    const mPerDegLat = 111132.95
    const mPerDegLng = 111320 * Math.cos((spot.lat * Math.PI) / 180)
    track.push({
      lng: spot.lng + (Math.cos(a) * r) / mPerDegLng,
      lat: spot.lat + (Math.sin(a) * r) / mPerDegLat,
      t: Date.now() - (n - i) * 6000,
    })
  }

  await j(`/api/runs/${runId}/finish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ track, duration_s: mins * 60 }),
  })
}

;(async () => {
  console.log('=== 1. 创建跑者 ===')
  const users = []
  for (const u of USERS) {
    const r = await register(u)
    if (r) {
      users.push(r)
      console.log(`  ✓ ${r.nickname} (${r.username})`)
    }
  }
  if (users.length === 0) {
    console.error('没有成功创建用户，退出')
    process.exit(1)
  }

  console.log('\n=== 2. 圈地（每个跑者在真实地标附近跑圈）===')
  let claimed = 0
  let rejected = 0
  for (let i = 0; i < users.length; i++) {
    const u = users[i]
    // 主场 + 附近 2~3 个点，每块半径不同 → 制造大小差异
    const homeIdx = USERS[i].home
    const spots = [
      homeIdx,
      (homeIdx + 1) % SPOTS.length,
      (homeIdx + 5) % SPOTS.length,
      (homeIdx + 9) % SPOTS.length,
    ]
    for (let k = 0; k < spots.length; k++) {
      const sp = SPOTS[spots[k]]
      // 半径 70~190m，配合轻微偏移避免完全重合
      const radius = 70 + Math.random() * 120
      const lat = sp.lat + (Math.random() - 0.5) * 0.0008
      const lng = sp.lng + (Math.random() - 0.5) * 0.0008
      const r = await claim(u, lat, lng, radius, i * 0.7 + k * 1.3, k)
      if (r.data?.ok) {
        claimed++
        const stolen = (r.data.stolen ?? []).length
        console.log(
          `  ✓ ${u.nickname} @ ${sp.name} ${Math.round(radius)}m → ${Math.round(r.data.area_gained_m2)}㎡` +
            (stolen ? ` (抢了 ${stolen} 人)` : ''),
        )
      } else {
        rejected++
        console.log(`  · ${u.nickname} @ ${sp.name} 未圈成: ${r.data?.reason ?? r.status}`)
      }
    }
  }
  console.log(`  合计：成功 ${claimed}，未成 ${rejected}`)

  console.log('\n=== 3. 建跑团 ===')
  const clanIds = []
  for (const c of CLANS) {
    const owner = users[c.ownerIdx]
    const r = await j('/api/clans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({ name: c.name, emoji: c.emoji, intro: c.intro }),
    })
    let cid = r.data?.clan?.id
    if (!cid) {
      const list = await j('/api/clans')
      cid = (list.data.clans ?? []).find(x => x.name === c.name)?.id
    }
    if (!cid) {
      console.log(`  · ${c.name} 创建失败: ${JSON.stringify(r.data)}`)
      continue
    }
    clanIds.push(cid)
    console.log(`  ✓ ${c.emoji} ${c.name}`)

    // 其余成员加入
    for (const mi of c.members) {
      if (mi === c.ownerIdx) continue
      const m = users[mi]
      if (!m) continue
      const jr = await j(`/api/clans/${cid}/join`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${m.token}` },
      })
      if (jr.data?.ok) console.log(`      + ${m.nickname}`)
    }
  }

  console.log('\n=== 4. 加好友 ===')
  let friendCount = 0
  for (let i = 0; i < users.length; i++) {
    // 每人关注后面 3 个人
    for (let k = 1; k <= 3; k++) {
      const t = users[(i + k) % users.length]
      if (!t || t.id === users[i].id) continue
      const r = await j(`/api/friends/${t.id}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${users[i].token}` },
      })
      if (r.data?.ok) friendCount++
    }
  }
  console.log(`  共 ${friendCount} 条关注关系`)

  console.log('\n=== 5. 跑步记录 ===')
  for (const u of users) {
    const n = 1 + Math.floor(Math.random() * 3)
    for (let i = 0; i < n; i++) {
      const distKm = 2 + Math.random() * 6
      const mins = Math.round(distKm * (5.5 + Math.random() * 2.5))
      await makeRun(u, distKm, mins)
    }
    console.log(`  ✓ ${u.nickname} ${n} 次`)
  }

  console.log('\n=== 完成 ===')
  const lb = await j('/api/ranking?scope=city&limit=10')
  console.log('城市榜前 5：')
  for (const r of (lb.data.ranking ?? []).slice(0, 5)) {
    console.log(`  #${r.rank} ${r.nickname}  ${(r.area_m2 / 10000).toFixed(2)} 万㎡  ${r.clan_name ?? ''}`)
  }
  const cl = await j('/api/ranking?scope=clan&limit=10')
  console.log('跑团榜：')
  for (const c of cl.data.clans ?? []) {
    console.log(`  #${c.rank} ${c.emoji} ${c.name}  ${c.member_count}人  ${(c.area_m2 / 10000).toFixed(2)} 万㎡`)
  }
})().catch(e => {
  console.error('FATAL', e)
  process.exit(1)
})