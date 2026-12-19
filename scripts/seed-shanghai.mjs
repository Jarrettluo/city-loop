/**
 * 灌入「上海徐汇 · 虹梅路地铁站」附近的数据。
 * 中心点取佳瑞实际位置：汉庭酒店（虹梅路地铁站店）附近，约 31.1620N, 121.3835E
 *
 * 纯追加，不清理任何已有数据。
 */
const BASE = 'http://127.0.0.1:7400'

const j = async (path, opts = {}) => {
  const r = await fetch(BASE + path, opts)
  const data = await r.json().catch(() => ({}))
  return { status: r.status, data }
}

/* 虹梅路 / 漕河泾 / 徐汇 一带的真实点位 */
const SPOTS = [
  { name: '虹梅路地铁站', lat: 31.1666, lng: 121.3830 },
  { name: '汉庭酒店虹梅路店', lat: 31.1620, lng: 121.3835 },
  { name: '平南路', lat: 31.1595, lng: 121.3810 },
  { name: '漕河泾开发区', lat: 31.1730, lng: 121.3970 },
  { name: '虹漕路', lat: 31.1667, lng: 121.3970 },
  { name: '桂林公园', lat: 31.1650, lng: 121.4100 },
  { name: '田林新村', lat: 31.1780, lng: 121.4150 },
  { name: '宜山路', lat: 31.1800, lng: 121.4260 },
  { name: '徐家汇', lat: 31.1955, lng: 121.4365 },
  { name: '上海南站', lat: 31.1545, lng: 121.4290 },
  { name: '锦江乐园', lat: 31.1550, lng: 121.4030 },
  { name: '漕宝路', lat: 31.1620, lng: 121.4180 },
  { name: '古美路', lat: 31.1560, lng: 121.3870 },
  { name: '东兰路', lat: 31.1700, lng: 121.3700 },
  { name: '康健园', lat: 31.1600, lng: 121.4250 },
  { name: '漕河泾港', lat: 31.1608, lng: 121.3900 },
]

function makeRing(lat, lng, radiusM, seedPhase = 0) {
  const pts = 44
  const mPerDegLat = 111132.95
  const mPerDegLng = 111320 * Math.cos((lat * Math.PI) / 180)
  const ring = []
  for (let i = 0; i < pts; i++) {
    const a = (i / pts) * Math.PI * 2
    const wobble =
      1 +
      0.14 * Math.sin(a * 3 + seedPhase) +
      0.07 * Math.sin(a * 5 + seedPhase * 1.7) +
      0.04 * Math.sin(a * 8 + seedPhase * 2.3)
    const r = radiusM * wobble
    ring.push([
      lng + (Math.cos(a) * r) / mPerDegLng,
      lat + (Math.sin(a) * r) / mPerDegLat,
    ])
  }
  ring.push(ring[0])
  return ring
}

const USERS = [
  { username: 'xh_runner', nickname: '徐汇跑步侠', home: 0 },
  { username: 'caohejing_dev', nickname: '漕河泾搬砖人', home: 3 },
  { username: 'hongmei_night', nickname: '虹梅路夜跑', home: 1 },
  { username: 'tianlin_wang', nickname: '田林老王', home: 6 },
  { username: 'guilin_morning', nickname: '桂林公园晨跑', home: 5 },
  { username: 'xjh_runner', nickname: '徐家汇跑者', home: 8 },
  { username: 'shnan_fast', nickname: '上海南站快跑', home: 9 },
  { username: 'jinjiang_walker', nickname: '锦江乐园遛弯', home: 10 },
  { username: 'gumei_jog', nickname: '古美路慢跑', home: 12 },
  { username: 'caobao_zhang', nickname: '漕宝路小张', home: 11 },
  { username: 'kangjian_fan', nickname: '康健园常客', home: 14 },
  { username: 'zhonghuan_wind', nickname: '中环夜风', home: 7 },
]

const CLANS = [
  { name: '徐汇夜跑联盟', emoji: '🌃', intro: '晚上九点，虹梅路站集合', ownerIdx: 0, members: [0, 2, 11] },
  { name: '漕河泾跑步社', emoji: '💻', intro: '下班先跑五公里再回家', ownerIdx: 1, members: [1, 3, 9] },
  { name: '虹梅路慢跑团', emoji: '🍃', intro: '不追配速，沿着漕河泾港走', ownerIdx: 4, members: [4, 5, 8, 10] },
]

const PASS = 'pao12345'

async function register(u) {
  const r = await j('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u.username, password: PASS, nickname: u.nickname }),
  })
  if (r.status === 200 && r.data.token) {
    return { ...u, id: r.data.user.id, token: r.data.token }
  }
  const l = await j('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u.username, password: PASS }),
  })
  if (l.data.token) return { ...u, id: l.data.user.id, token: l.data.token }
  console.error('注册失败', u.username, r.status, r.data, l.data)
  return null
}

/**
 * 由环生成配套轨迹（带时间戳）。
 *
 * ⚠️ 反作弊上线后轨迹是必填项：缺 track 会 400，缺时间戳会 422。
 * 时间戳按真实跑步配速（约 2.8 m/s ≈ 10km/h）沿环推进，
 * 否则会被服务端速度闸正确判为超速（这是早期灌数据脚本失效的原因）。
 */
function ringToTrack(ring, speedMps = 2.8) {
  const mPerDegLat = 111132.95
  const start = Date.now() - 3600_000
  let cum = 0
  const out = []
  for (let i = 0; i < ring.length; i++) {
    const [lng, lat] = ring[i]
    if (i > 0) {
      const [plng, plat] = ring[i - 1]
      const mPerDegLng = 111320 * Math.cos((lat * Math.PI) / 180)
      cum += Math.hypot((lng - plng) * mPerDegLng, (lat - plat) * mPerDegLat)
    }
    out.push({ lng, lat, t: Math.round(start + (cum / speedMps) * 1000) })
  }
  return out
}

async function claim(user, lat, lng, radiusM, phase, idx) {
  const ring = makeRing(lat, lng, radiusM, phase)
  return j('/api/claims', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
    body: JSON.stringify({
      geometry: { type: 'Polygon', coordinates: [ring] },
      idempotency_key: `sh-${user.username}-${idx}-${Date.now()}`,
      track: ringToTrack(ring),
    }),
  })
}

async function makeRun(user, distKm, mins, spot) {
  const s = await j('/api/runs/start', {
    method: 'POST',
    headers: { Authorization: `Bearer ${user.token}` },
  })
  const runId = s.data.run_id
  if (!runId) return
  const track = []
  const n = 30
  const r = (distKm * 1000) / (Math.PI * 2)
  const mPerDegLat = 111132.95
  const mPerDegLng = 111320 * Math.cos((spot.lat * Math.PI) / 180)
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2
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
  console.log('=== 上海徐汇跑者 ===')
  const users = []
  for (const u of USERS) {
    const r = await register(u)
    if (r) {
      users.push(r)
      console.log(`  ✓ ${r.nickname}`)
    }
  }

  console.log('\n=== 圈地（虹梅路 / 漕河泾一带）===')
  let ok = 0
  let bad = 0
  for (let i = 0; i < users.length; i++) {
    const u = users[i]
    const home = USERS[i].home
    const spots = [home, (home + 2) % SPOTS.length, (home + 6) % SPOTS.length, (home + 11) % SPOTS.length]
    for (let k = 0; k < spots.length; k++) {
      const sp = SPOTS[spots[k]]
      const radius = 65 + Math.random() * 130
      const lat = sp.lat + (Math.random() - 0.5) * 0.0009
      const lng = sp.lng + (Math.random() - 0.5) * 0.0009
      const r = await claim(u, lat, lng, radius, i * 0.9 + k * 1.4, k)
      if (r.data?.ok) {
        ok++
        console.log(
          `  ✓ ${u.nickname} @ ${sp.name} ${Math.round(radius)}m → ${Math.round(r.data.area_gained_m2)}㎡` +
            ((r.data.stolen ?? []).length ? ` (抢了${r.data.stolen.length}人)` : ''),
        )
      } else {
        bad++
        console.log(`  · ${u.nickname} @ ${sp.name}: ${r.data?.reason ?? r.status}`)
      }
    }
  }
  console.log(`  成功 ${ok} / 未成 ${bad}`)

  console.log('\n=== 建跑团 ===')
  for (const c of CLANS) {
    const owner = users[c.ownerIdx]
    if (!owner) continue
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
      console.log(`  · ${c.name} 失败`)
      continue
    }
    console.log(`  ✓ ${c.emoji} ${c.name}`)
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

  console.log('\n=== 好友关系 ===')
  let fc = 0
  for (let i = 0; i < users.length; i++) {
    for (let k = 1; k <= 3; k++) {
      const t = users[(i + k) % users.length]
      if (!t) continue
      const r = await j(`/api/friends/${t.id}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${users[i].token}` },
      })
      if (r.data?.ok) fc++
    }
  }
  console.log(`  共 ${fc} 条`)

  console.log('\n=== 跑步记录 ===')
  for (const u of users) {
    const n = 1 + Math.floor(Math.random() * 3)
    for (let i = 0; i < n; i++) {
      const distKm = 2 + Math.random() * 6
      const spot = SPOTS[Math.floor(Math.random() * 6)] // 集中在虹梅路周边
      await makeRun(u, distKm, Math.round(distKm * (5.5 + Math.random() * 2.5)), spot)
    }
  }
  console.log('  完成')

  console.log('\n=== 虹梅路附近领地统计 ===')
  // (unused)
  const n2 = await j('/api/territories?minLng=121.360&minLat=31.140&maxLng=121.410&maxLat=31.185')
  console.log('  虹梅路周边领地数:', (n2.data.territories ?? []).length)
  for (const t of (n2.data.territories ?? []).slice(0, 8)) {
    console.log(`    ${t.user?.nickname ?? '?'}  ${(t.area_m2 / 10000).toFixed(2)} 万㎡`)
  }

  const cl = await j('/api/ranking?scope=clan&limit=10')
  console.log('\n跑团榜（含成都的）:')
  for (const c of cl.data.clans ?? []) {
    console.log(`  #${c.rank} ${c.emoji} ${c.name}  ${c.member_count}人  ${(c.area_m2 / 10000).toFixed(2)}万㎡`)
  }
})().catch(e => {
  console.error('FATAL', e)
  process.exit(1)
})