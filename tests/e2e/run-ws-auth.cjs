const WebSocket = require('/home/ubuntu/github/city-loop/server/node_modules/ws')

async function tryConnect(url, label) {
  return new Promise(resolve => {
    let closed = null
    let hello = null
    const ws = new WebSocket(url, { handshakeTimeout: 5000 })
    const t = setTimeout(() => { try { ws.terminate() } catch {} ; resolve({ label, closed, hello, timeout: true }) }, 6000)
    ws.on('message', d => { try { const m = JSON.parse(d); if (m.type === 'hello') hello = m } catch {} })
    ws.on('close', (code, reason) => { closed = { code, reason: reason.toString() }; clearTimeout(t); resolve({ label, closed, hello }) })
    ws.on('error', () => {})
  })
}

;(async () => {
  const base = 'ws://127.0.0.1:7400/ws'

  const anon = await tryConnect(base, '匿名连接')
  console.log('匿名:', JSON.stringify(anon))

  const bad = await tryConnect(base + '?token=invalid.token.here', '伪造 token')
  console.log('伪造token:', JSON.stringify(bad))

  // 拿一个真实 token
  const r = await fetch('http://127.0.0.1:7400/api/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'ws' + Date.now(), password: 'pass1234', nickname: 'WS测试' }),
  }).then(x => x.json())

  const good = await tryConnect(base + '?token=' + encodeURIComponent(r.token), '有效 token')
  console.log('有效token:', JSON.stringify(good))

  const pass = (!anon.hello && anon.closed && anon.closed.code === 4401)
    && (!bad.hello && bad.closed && bad.closed.code === 4401)
    && (good.hello && good.hello.user_id === r.user.id)
  console.log('\n结果:', pass ? '✓ 全部符合预期' : '✗ 有不符合项')
  console.log('测试用户ID:', r.user.id)
  process.exit(pass ? 0 : 1)
})()
