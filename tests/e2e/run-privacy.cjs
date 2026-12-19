/**
 * 隐私区前端闭环验证（MePage「禁地」）
 *  1. 注册 → 进「我的」
 *  2. 看到「禁地」区块，半径 chip 可切换
 *  3. 点「把当前位置设为禁地」→ 出现成功 toast + 列表多一条
 *  4. 刷新页面后仍在（真正落库，不是纯前端状态）
 *  5. 点「取消」→ 列表清空
 */
const puppeteer = require('/root/.openclaw/workspace/trainning-dev-verify/node_modules/puppeteer-core')
const fs = require('fs')
const OUT = process.env.OUT || '/tmp/runmap-privacy-shots'
fs.mkdirSync(OUT, { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const URL = process.env.URL || 'https://vibecoding.nav4agents.com/runmap/'

let PASS = 0, FAIL = 0
const ok = m => { console.log(`  ✓ ${m}`); PASS++ }
const bad = m => { console.log(`  ✗ ${m}`); FAIL++ }
const chk = (m, c, x = '') => (c ? ok(m) : bad(`${m} ${x}`))

;(async () => {
  const browser = await puppeteer.launch({
    executablePath: '/opt/chrome-full/chrome-linux64/chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1')

  const errors = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))

  const ctx = browser.defaultBrowserContext()
  await ctx.overridePermissions('https://vibecoding.nav4agents.com', ['geolocation'])
  await page.setGeolocation({ latitude: 31.19, longitude: 121.44, accuracy: 8 })

  await page.goto(URL, { waitUntil: 'networkidle2', timeout: 45000 })
  await sleep(1200)

  const uname = 'pv' + Date.now().toString(36)
  await page.click('button.switch')
  await sleep(400)
  const inputs = await page.$$('input')
  await inputs[0].type(uname)
  await inputs[1].type('禁地测试')
  await inputs[2].type('pass1234')
  await page.click('button.primary[type="submit"]')
  await sleep(2500)
  chk('注册成功', (await page.$('.app')) !== null)

  // 进「我的」
  const wentMe = await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find(x => (x.textContent || '').includes('我的') && x.closest('.dock, .tabbar, nav'))
    if (b) { b.click(); return true }
    const b2 = Array.from(document.querySelectorAll('button')).find(x => (x.textContent || '').trim() === '我的')
    if (b2) { b2.click(); return true }
    return false
  })
  chk('进入「我的」页', wentMe)
  await sleep(1500)

  const hasZoneSec = await page.evaluate(() =>
    Array.from(document.querySelectorAll('h2')).some(h => (h.textContent || '').includes('禁地')))
  chk('看到「禁地」区块', hasZoneSec)

  // 切半径
  const chipOk = await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('.zone-chip')).find(x => (x.textContent || '').includes('200'))
    if (!b) return false
    b.click()
    return true
  })
  chk('切换到 200m 半径', chipOk)
  await sleep(300)
  const addLabel = await page.evaluate(() => {
    const b = document.querySelector('.zone-add')
    return b ? b.textContent : null
  })
  chk('按钮文案跟随半径', !!addLabel && addLabel.includes('200m'), addLabel || '')

  // 添加
  await page.evaluate(() => document.querySelector('.zone-add')?.click())
  await sleep(4000)

  const toasts1 = await page.evaluate(() => Array.from(document.querySelectorAll('.toast')).map(t => t.textContent || ''))
  console.log('  toasts:', JSON.stringify(toasts1))
  chk('出现设置成功提示', toasts1.some(t => t.includes('禁地设好了')))

  const zoneRows1 = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.flat-row')).filter(r => (r.textContent || '').includes('禁地')).length)
  chk('列表出现 1 条禁地', zoneRows1 === 1, `实际=${zoneRows1}`)
  await page.screenshot({ path: `${OUT}/01-zone-added.png` })

  // 刷新验证持久化
  await page.reload({ waitUntil: 'networkidle2' })
  await sleep(1800)
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find(x => (x.textContent || '').trim() === '我的')
    if (b) b.click()
  })
  await sleep(2000)
  const zoneRows2 = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.flat-row')).filter(r => (r.textContent || '').includes('禁地')).length)
  chk('刷新后仍在（已落库）', zoneRows2 === 1, `实际=${zoneRows2}`)

  // 取消
  await page.evaluate(() => {
    const row = Array.from(document.querySelectorAll('.flat-row')).find(r => (r.textContent || '').includes('禁地'))
    const b = row?.querySelector('button')
    if (b) b.click()
  })
  await sleep(2500)
  const zoneRows3 = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.flat-row')).filter(r => (r.textContent || '').includes('禁地')).length)
  chk('取消后列表清空', zoneRows3 === 0, `实际=${zoneRows3}`)

  chk('无 JS 报错', errors.length === 0, errors.slice(0, 3).join(' | '))

  console.log(`\n通过 ${PASS} / 失败 ${FAIL}`)
  await browser.close()
  process.exit(FAIL === 0 ? 0 : 1)
})()