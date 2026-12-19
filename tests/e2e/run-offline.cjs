/**
 * 离线补传队列验证
 *
 * 流程：
 *  1. 注册新用户
 *  2. 拦截 /api/claims → 模拟断网
 *  3. 打开「关于」抽屉 → 点「试跑一圈（模拟轨迹）」
 *  4. 断言：出现「已存本地」toast + 待补传徽标 + IndexedDB 里有 1 条
 *  5. 解除拦截 → 断言：自动补传成功 + 徽标消失 + IndexedDB 清空
 */
const puppeteer = require('/root/.openclaw/workspace/trainning-dev-verify/node_modules/puppeteer-core')
const fs = require('fs')

const OUT = process.env.OUT || '/tmp/runmap-offline-shots'
fs.mkdirSync(OUT, { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const URL = process.env.URL || 'https://vibecoding.nav4agents.com/runmap/'

let PASS = 0
let FAIL = 0
const ok = m => { console.log(`  ✓ ${m}`); PASS++ }
const bad = m => { console.log(`  ✗ ${m}`); FAIL++ }
const chk = (m, cond, extra = '') => (cond ? ok(m) : bad(`${m} ${extra}`))

;(async () => {
  const browser = await puppeteer.launch({
    executablePath: '/opt/chrome-full/chrome-linux64/chrome',
    headless: 'new',
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
    ],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  // 高德必须真实移动端 UA，否则降级成 2D 栅格
  await page.setUserAgent(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  )

  const errors = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))

  const ctx = browser.defaultBrowserContext()
  await ctx.overridePermissions('https://vibecoding.nav4agents.com', ['geolocation'])
  const GLAT = 31.16 + Math.random() * 0.1
  const GLNG = 121.38 + Math.random() * 0.1
  await page.setGeolocation({ latitude: GLAT, longitude: GLNG, accuracy: 10 })

  console.log('→ 打开', URL)
  await page.goto(URL, { waitUntil: 'networkidle2', timeout: 45000 })
  await sleep(1500)

  // ── 注册
  const uname = 'off' + Date.now().toString(36)
  await page.click('button.switch')
  await sleep(400)
  const inputs = await page.$$('input')
  await inputs[0].type(uname)
  await inputs[1].type('断网测试')
  await inputs[2].type('pass1234')
  const btns = await page.$$('form button, .auth-card button')
  // ⚠️ 不能用「最后一个按钮」：表单里最后一个 button 是「切换登录/注册」，
  // 点它会切回登录态（历史踩坑）。提交按钮是 .primary[type=submit]。
  const submitBtn = await page.$('button.primary[type="submit"]')
  await submitBtn.click()
  await sleep(2500)

  const loggedIn = await page.$('.app') !== null
  chk('注册并进入主界面', loggedIn)
  if (!loggedIn) {
    await page.screenshot({ path: `${OUT}/fail-auth.png` })
    console.log(errors.join('\n'))
    await browser.close()
    process.exit(1)
  }

  // ── 拦截圈地接口
  await page.setRequestInterception(true)
  let blockClaims = true
  page.on('request', req => {
    if (blockClaims && req.url().includes('/api/claims')) {
      req.abort('failed')
    } else {
      req.continue()
    }
  })

  // ── 打开「关于」抽屉
  // ── 打开「说明」抽屉（右侧第一个图标钮，aria-label="说明"）
  const openedInfo = await page.evaluate(() => {
    const b = document.querySelector('.map-right .map-icon-btn[aria-label="说明"]')
    if (!b) return false
    b.click()
    return true
  })
  chk('打开说明抽屉', openedInfo)
  await sleep(700)

  // 找模拟按钮
  const clicked = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'))
    const b = btns.find(x => x.textContent && x.textContent.includes('试跑一圈'))
    if (!b) return false
    b.click()
    return true
  })
  chk('找到并点击「试跑一圈」', clicked)

  // 等待模拟跑完（64 点 × 90ms ≈ 6s）+ 提交失败入队
  await sleep(9000)

  const toastTexts = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.toast')).map(e => e.textContent || ''),
  )
  console.log('  toasts:', JSON.stringify(toastTexts))
  const hasQueuedToast = toastTexts.some(t => t.includes('已存本地'))
  chk('出现「已存本地」提示', hasQueuedToast)

  const badge = await page.evaluate(() => {
    const el = document.querySelector('.pending-badge')
    return el ? el.textContent.trim() : null
  })
  chk('地图信息栏出现待补传徽标', !!badge, badge || '(none)')

  const idbCount = await page.evaluate(() => new Promise(resolve => {
    const req = indexedDB.open('cityloop-offline', 1)
    req.onsuccess = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('pending_claims')) return resolve(-1)
      const tx = db.transaction('pending_claims', 'readonly')
      const r = tx.objectStore('pending_claims').getAll()
      r.onsuccess = () => resolve(r.result.length)
      r.onerror = () => resolve(-1)
    }
    req.onerror = () => resolve(-1)
  }))
  chk('IndexedDB 里有 1 条待补传', idbCount === 1, `实际=${idbCount}`)

  await page.screenshot({ path: `${OUT}/01-queued.png` })

  // ── 恢复网络，触发补传
  // ⚠️ toast 只在屏幕待 4.2s，不能等太久再查；这里边轮询边收
  blockClaims = false
  const seenToasts = []
  await page.evaluate(() => {
    window.__seenToasts = []
    const obs = new MutationObserver(() => {
      document.querySelectorAll('.toast').forEach(t => {
        const s = t.textContent || ''
        if (s && !window.__seenToasts.includes(s)) window.__seenToasts.push(s)
      })
    })
    obs.observe(document.body, { childList: true, subtree: true })
    window.dispatchEvent(new Event('online'))
  })
  await sleep(5000)
  seenToasts.push(...(await page.evaluate(() => window.__seenToasts || [])))

  const idbAfter = await page.evaluate(() => new Promise(resolve => {
    const req = indexedDB.open('cityloop-offline', 1)
    req.onsuccess = () => {
      const db = req.result
      const tx = db.transaction('pending_claims', 'readonly')
      const r = tx.objectStore('pending_claims').getAll()
      r.onsuccess = () => resolve(r.result.length)
      r.onerror = () => resolve(-1)
    }
    req.onerror = () => resolve(-1)
  }))
  chk('联网后队列已清空', idbAfter === 0, `实际=${idbAfter}`)

  console.log('  toasts after:', JSON.stringify(seenToasts))
  chk('出现补传成功提示', seenToasts.some(t => t.includes('补传成功')))

  // 服务端应真的有这块地
  const apiTerritory = await page.evaluate(async () => {
    const token = localStorage.getItem('cl_token')
    const me = await fetch('/runmap/api/auth/me', { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json())
    const t = await fetch(`/runmap/api/territories/${me.user.id}`).then(r => r.json())
    return t.territory ? t.territory.area_m2 : 0
  })
  chk('服务端已落库领地', apiTerritory > 0, `${apiTerritory} ㎡`)

  await page.screenshot({ path: `${OUT}/02-flushed.png` })

  chk('无 JS 报错', errors.filter(e => !e.includes('ERR_FAILED')).length === 0,
    errors.filter(e => !e.includes('ERR_FAILED')).slice(0, 3).join(' | '))

  console.log(`\n通过 ${PASS} / 失败 ${FAIL}`)
  await browser.close()
  process.exit(FAIL === 0 ? 0 : 1)
})()