/**
 * 跑步语音提示（MOSS 合成，已预生成为静态 mp3）
 *
 * 为什么用静态文件而不是实时调 MOSS：
 *  - 开跑/结束这两个提示每次都要即时响，MOSS 单次合成约 3 秒，会有明显延迟
 *  - 文案固定，预生成后浏览器缓存，几乎零延迟
 *  - 也不依赖 TTS 服务在线（服务挂了照样能出声）
 *
 * 文件：/runmap/audio/start.mp3、/runmap/audio/end.mp3
 */

const cache = new Map<string, HTMLAudioElement>()

/** 预加载，进页面时调一次，避免首次播放有加载延迟 */
export function preloadCues() {
  for (const name of ['start', 'end'] as const) {
    if (cache.has(name)) continue
    try {
      const a = new Audio(`/runmap/audio/${name}.mp3`)
      a.preload = 'auto'
      a.volume = 0.85
      cache.set(name, a)
    } catch {
      /* 忽略 */
    }
  }
}

/**
 * 播放提示音。
 * 必须在用户手势（点击）里调用，否则 iOS 会拒绝自动播放。
 */
export function playCue(name: 'start' | 'end') {
  try {
    let audio = cache.get(name)
    if (!audio) {
      audio = new Audio(`/runmap/audio/${name}.mp3`)
      audio.volume = 0.85
      cache.set(name, audio)
    }
    // 重播时回到开头（连点两次也能响）
    audio.currentTime = 0
    const p = audio.play()
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        /* iOS 未解锁音频等情况，静默失败，不打断跑步流程 */
      })
    }
  } catch {
    /* 忽略 */
  }
}