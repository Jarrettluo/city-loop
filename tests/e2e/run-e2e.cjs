/**
 * city-loop 端到端 UI 验证（对齐当前实现：高德 JSAPI + Canvas + 新文案）
 *
 * 旧脚本的失败原因（勿重复踩）：
 *  - 用 `.leaflet-overlay-pane path` 计数：地图早已换成高德 Canvas，
 *    开 preferCanvas 后 DOM 里本来就没有 path
 *  - 找 toast "圈地成功"：文案已改为「圈到啦！+X 归你了」
 *  - 判 `.map-card .leaflet-container`：应查高德容器
 */
const puppeteer = require('/root/.openclaw/workspace/trainning-dev-verify/node_modules/puppeteer-core')
const fs = require('fs')

const OUT = process.env.OUT || '/tmp/runmap-e2e-shots'
fs.mkdirSync(OUT, { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const URL = process.env.URL || 'https://vibecoding.nav4agents.com/runmap/'

let PASS = 0, FAIL = 0
const ok = m => { console.log(`  ✓ ${m}`); PASS++ }
const bad = m => { console.log(`  ✗ ${m}`); FAIL++ }
const chk = (m, c, x = '') => (c ? ok(m) : bad(`${m}${x ? ' → ' + x : ''}`))

;(async () => {
  const browser = await puppeteer.launch({
    executablePath: '/opt/chrome-full/chrome-linux64/chrome',
    headless: 'new',
    args: [
      '--no-sandbox', '--disable-dev-shm-usage',
      '--use-gl=angle', '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    ],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  // 高德必须真实移动端 UA，否则降级成 2D 栅格瓦片
  await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1')

  const errors = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))

  const ctx = browser.defaultBrowserContext()
  await ctx.overridePermissions('https://vibecoding.nav4agents.com', ['geolocation'])
  const GLAT = 31.19 + Math.random() * 0.06
  const GLNG = 121.43 + Math.random() * 0.06
  await page.setGeolocation({ latitude: GLAT, longitude: GLNG, accuracy: 8 })

  console.log('→ 打开', URL)
  await page.goto(URL, { waitUntil: 'networkidle2', timeout: 45000 })
  await sleep(1500)

  // ── 1. 注册
  const uname = 'e2e' + Date.now().toString(36)
  await page.click('button.switch')
  await sleep(400)
  const inputs = await page.$$('input')
  await inputs[0].type(uname)
  await inputs[1].type('端到端')
  await inputs[2].type('pass1234')
  await page.click('button.primary[type="submit"]')
  await sleep(3000)

  chk('注册并进入主界面', (await page.$('.app')) !== null)
  await page.screenshot({ path: `${OUT}/01-home.png` })

  // ── 2. 地图真的渲染出来（高德容器 + canvas）
  const mapState = await page.evaluate(() => {
    const box = document.querySelector('.amap-container, .map-card')
    const canvases = document.querySelectorAll('canvas')
    let painted = 0
    canvases.forEach(c => { if (c.width > 50 && c.height > 50) painted++ })
    return { hasBox: !!box, canvases: canvases.length, painted }
  })
  chk('地图容器存在', mapState.hasBox, JSON.stringify(mapState))
  chk('Canvas 已渲染', mapState.painted > 0, `canvas=${mapState.canvases} painted=${mapState.painted}`)

  // ── 3. 抽屉 → 试跑一圈
  const openedInfo = await page.evaluate(() => {
    const b = document.querySelector('.map-right .map-icon-btn[aria-label="说明"]')
    if (!b) return false
    b.click(); return true
  })
  chk('打开说明抽屉', openedInfo)
  await sleep(800)

  const clicked = await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find(x => (x.textContent || '').includes('试跑一圈'))
    if (!b) return false
    b.click(); return true
  })
  chk('触发模拟跑圈', clicked)

  // ── 4. 等待圈地成功（新文案）
  let toasts = []
  for (let i = 0; i < 60; i++) {
    await sleep(500)
    toasts = await page.evaluate(() => Array.from(document.querySelectorAll('.toast')).map(t => t.textContent || ''))
    if (toasts.some(t => t.includes('圈到啦') || t.includes('反杀') || t.includes('没圈成') || t.includes('不算'))) break
  }
  console.log('  toasts:', JSON.stringify(toasts))
  chk('出现圈地结果提示', toasts.some(t => t.includes('圈到啦') || t.includes('反杀')), toasts.join('|'))

  await sleep(2500)
  await page.screenshot({ path: `${OUT}/02-claimed.png` })

  // ── 5. 地图上出现领地头像标记（Canvas 下用 DOM 标记判断最可靠）
  const avatars = await page.evaluate(() => document.querySelectorAll('.terr-av').length)
  chk('地图出现领地头像', avatars > 0, `count=${avatars}`)

  // ── 6. 服务端确实落库
  const serverArea = await page.evaluate(async () => {
    const token = localStorage.getItem('cl_token')
    const me = await fetch('/runmap/api/auth/me', { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json())
    const t = await fetch(`/runmap/api/territories/${me.user.id}`).then(r => r.json())
    return { id: me.user.id, area: t.territory ? Math.round(t.territory.area_m2) : 0, claims: (t.claims || []).length }
  })
  chk('服务端已落库领地', serverArea.area > 0, `${serverArea.area} ㎡ / ${serverArea.claims} 次圈地`)

  // ── 7. 战报页
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('.seg')).find(x => (x.textContent || '').includes('战报'))
    if (b) b.click()
  })
  await sleep(1500)
  const feedCards = await page.evaluate(() => document.querySelectorAll('.feed-card').length)
  chk('战报页有内容', feedCards > 0, `cards=${feedCards}`)
  await page.screenshot({ path: `${OUT}/03-feed.png` })

  // ── 8. 排行榜（city 榜应能拉到数据，验证后端新排序）
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find(x => (x.textContent || '').includes('排行榜'))
    if (b) b.click()
  })
  await sleep(2200)
  const rankRows = await page.evaluate(() => document.querySelectorAll('.rk-row').length)
  chk('排行榜有榜单条目', rankRows > 0, `rows=${rankRows}`)
  await page.screenshot({ path: `${OUT}/04-ranking.png` })

  // ── 9. 我的页（含新加的禁地区块）
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find(x => (x.textContent || '').trim() === '我的')
    if (b) b.click()
  })
  await sleep(2000)
  const hasZone = await page.evaluate(() =>
    Array.from(document.querySelectorAll('h2')).some(h => (h.textContent || '').includes('禁地')))
  chk('「我的」页有禁地区块', hasZone)
  await page.screenshot({ path: `${OUT}/05-me.png` })

  // ── 10. 无 JS 报错
  const realErrors = errors.filter(e => !e.includes('ERR_FAILED') && !e.includes('422'))
  chk('无 JS 报错', realErrors.length === 0, realErrors.slice(0, 3).join(' | '))

  console.log(`\n通过 ${PASS} / 失败 ${FAIL}`)
  await browser.close()
  process.exit(FAIL === 0 ? 0 : 1)
})().catch(e => { console.error('FATAL', e); process.exit(1) })