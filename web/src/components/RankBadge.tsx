/**
 * 名次徽章（替代 🥇🥈🥉 emoji）
 *
 * 为什么不用 emoji 奖牌：
 *  - 三块牌在 iOS/Android 上造型完全不同，且无法跟随主题
 *  - emoji 是位图字形，缩小到 16px 会糊
 *  - 前十名的数字与前三名的奖牌混排时基线对不齐
 *
 * 设计：实心圆 + 描边 + 数字，用金属色区分名次。
 * 比画「奖牌+绶带」更克制——列表行里 20px 的尺寸画绶带只会变成一团色块。
 */
import type { CSSProperties } from 'react'

/** 金 / 银 / 铜：与页面薄荷绿主题不冲突，且深浅拉开 */
const METAL: Record<1 | 2 | 3, { fill: string; ring: string; text: string }> = {
  1: { fill: '#FFD666', ring: '#E0A800', text: '#5C3D00' },
  2: { fill: '#DCE3E8', ring: '#A9B4BC', text: '#37474F' },
  3: { fill: '#E8C39E', ring: '#C08552', text: '#5A3212' },
}

interface Props {
  rank: number
  size?: number
  className?: string
  style?: CSSProperties
}

/**
 * 前三名显示金属徽章，其余返回纯数字（由调用方决定排版）。
 * 这里只负责「奖牌」，超过 3 名请直接用数字。
 */
export default function RankBadge({ rank, size = 22, className, style }: Props) {
  if (rank > 3 || rank < 1) {
    return <span className={className} style={style}>{rank}</span>
  }

  const m = METAL[rank as 1 | 2 | 3]
  const r = 10
  const fontSize = size * 0.52

  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      style={style}
      aria-label={`第 ${rank} 名`}
      role="img"
    >
      <circle cx="12" cy="12" r={r} fill={m.fill} stroke={m.ring} strokeWidth="1.4" />
      <text
        x="12"
        y="12"
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={fontSize}
        fontWeight="800"
        fill={m.text}
        fontFamily="inherit"
      >
        {rank}
      </text>
    </svg>
  )
}