import { useState } from 'react'
import { api, setToken, ApiError, type User } from '../api'

interface Props {
  onAuthed: (user: User) => void
}

export default function Auth({ onAuthed }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [nickname, setNickname] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setErr('')
    setBusy(true)
    try {
      const res =
        mode === 'login'
          ? await api.login(username.trim(), password)
          : await api.register(username.trim(), password, nickname.trim() || username.trim())
      setToken(res.token)
      onAuthed(res.user)
    } catch (e: any) {
      if (e instanceof ApiError) {
        const map: Record<string, string> = {
          bad_credentials: '用户名或密码不对',
          username_taken: '这个用户名已被占用',
          username_password_required: '用户名和密码都要填',
          too_short: '用户名至少 2 位、密码至少 4 位',
        }
        setErr(map[e.message] ?? e.message)
      } else {
        setErr('网络异常，请稍后再试')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="auth">
      <form className="auth-card" onSubmit={submit}>
        <h1>
          圈地为王<span className="dot">.</span>
        </h1>
        <p>
          跑一圈，圈里的地就归你。
          <br />
          看不爽谁的地盘？跑个更大的圈吞了他。
        </p>

        <input
          placeholder="用户名"
          value={username}
          onChange={e => setUsername(e.target.value)}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="username"
        />
        {mode === 'register' && (
          <input
            placeholder="昵称（可选）"
            value={nickname}
            onChange={e => setNickname(e.target.value)}
            autoComplete="nickname"
          />
        )}
        <input
          type="password"
          placeholder="密码"
          value={password}
          onChange={e => setPassword(e.target.value)}
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
        />

        <div className="err">{err}</div>

        <button className="primary" type="submit" disabled={busy}>
          {busy ? '处理中…' : mode === 'login' ? '登录' : '注册并开始'}
        </button>
        <button
          className="switch"
          type="button"
          onClick={() => {
            setMode(mode === 'login' ? 'register' : 'login')
            setErr('')
          }}
        >
          {mode === 'login' ? '没有账号？注册一个' : '已有账号，去登录'}
        </button>
      </form>
    </div>
  )
}