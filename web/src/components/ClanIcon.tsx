/**
 * 跑团标识 —— 自绘 SVG 图标集（替代 emoji）
 *
 * 为什么不用 emoji：
 *  1. emoji 在不同系统上字形完全不同（iOS/Android/Windows 各画一套），
 *     跑团标识是品牌感的一部分，不能长得像别人的手机
 *  2. emoji 是彩色位图字体，无法跟随主题色，在浅色卡片上显得花
 *  3. 尺寸/基线不可控，和 24px 的 UI 图标混排会参差不齐
 *
 * 设计约定：
 *  - 24×24 网格，1.9 描边（与 Icon.tsx 一致），跟随 currentColor
 *  - 造型统一为「线性 + 单点实心」的语言，避免有的实心有的线框
 *  - 每个图标都能在 18px 下辨认（跑团标识最小出现在列表行里）
 *
 * 兼容：数据库里可能还存着历史 emoji，normalizeClanIcon 会做映射，
 * 不用先迁移数据也能正常显示。
 */

export const CLAN_ICONS = [
  'run',
  'moon',
  'city',
  'laptop',
  'leaf',
  'bolt',
  'panda',
  'sun',
  'flame',
  'wave',
  'mountain',
  'star',
] as const

export type ClanIconId = (typeof CLAN_ICONS)[number]

/** 中文标签，用于「建跑团」时的选择器 */
export const CLAN_ICON_LABELS: Record<ClanIconId, string> = {
  run: '跑步',
  moon: '夜跑',
  city: '城市',
  laptop: '上班族',
  leaf: '公园',
  bolt: '速度',
  panda: '熊猫',
  sun: '晨跑',
  flame: '热血',
  wave: '江边',
  mountain: '越野',
  star: '新星',
}

/** 历史 emoji → 图标 id（兼容未迁移的数据） */
const LEGACY_EMOJI: Record<string, ClanIconId> = {
  '🏃': 'run',
  '🌙': 'moon',
  '🌃': 'city',
  '💻': 'laptop',
  '🍃': 'leaf',
  '⚡': 'bolt',
  '🐼': 'panda',
  '☀️': 'sun',
  '🔥': 'flame',
  '🌊': 'wave',
  '⛰️': 'mountain',
  '⭐': 'star',
}

/** 任意输入（icon id 或历史 emoji）→ 合法 icon id，兜底 run */
export function normalizeClanIcon(raw?: string | null): ClanIconId {
  if (!raw) return 'run'
  const v = String(raw).trim()
  if ((CLAN_ICONS as readonly string[]).includes(v)) return v as ClanIconId
  if (LEGACY_EMOJI[v]) return LEGACY_EMOJI[v]
  return 'run'
}

const PATHS: Record<ClanIconId, JSX.Element> = {
  /** 跑者：头 + 摆臂 + 迈步（与 Icon.Run 同几何，线框版） */
  run: (
    <>
      <circle cx="14.2" cy="4.6" r="2.1" />
      <path d="M9.6 21l1.5-5.2 2.4 2.2V21" />
      <path d="M13.5 15.8l.8-3.4c1.4 1.5 3.2 2.3 5.1 2.4" />
      <path d="M11.4 12.4 8.1 14l-2.4-.6" />
      <path d="M11.9 12.4l1.2-2.6 2.2-.5" />
      <path d="M6.1 21h4.1M15.1 21h3.4" />
    </>
  ),
  /** 月亮 + 星 */
  moon: (
    <>
      <path d="M20 14.4A8.2 8.2 0 0 1 9.6 4a8.3 8.3 0 1 0 10.4 10.4Z" />
      <path d="M17.4 4.2v2.6M16.1 5.5h2.6" />
    </>
  ),
  /** 城市天际线 */
  city: (
    <>
      <path d="M3 21h18" />
      <path d="M5.5 21V9.5h4.2V21" />
      <path d="M9.7 21V5.2h4.6V21" />
      <path d="M14.3 21v-7.4h4.2V21" />
      <path d="M7 12.6h1.2M7 16.2h1.2M11.4 8.6h1.2M11.4 12.4h1.2" />
    </>
  ),
  /** 笔记本 */
  laptop: (
    <>
      <rect x="4.4" y="6.2" width="15.2" height="9.4" rx="1.6" />
      <path d="M2.4 18.4h19.2" />
      <path d="M9.6 18.4h4.8" />
    </>
  ),
  /** 叶子 */
  leaf: (
    <>
      <path d="M20.2 4.2C10.8 4.6 4.6 8.6 4.6 15.2c0 2.4 1.4 4.2 3.6 4.2 6.4 0 11-5.2 12-15.2Z" />
      <path d="M4.2 20.4C6.6 15 11 11.2 17 8.6" />
    </>
  ),
  /** 闪电 */
  bolt: <path d="M13.4 2.6 4.8 13.4h5.2l-1.4 8 8.6-10.8h-5.2l1.4-8Z" />,
  /** 熊猫 */
  panda: (
    <>
      <circle cx="12" cy="12.6" r="7.2" />
      <circle cx="7.4" cy="6.4" r="2.5" />
      <circle cx="16.6" cy="6.4" r="2.5" />
      <circle cx="9.3" cy="11.4" r="1.5" fill="currentColor" />
      <circle cx="14.7" cy="11.4" r="1.5" fill="currentColor" />
      <path d="M12 14.4v1.4M10.6 16.6c.9.8 1.9.8 2.8 0" />
    </>
  ),
  /** 太阳 */
  sun: (
    <>
      <circle cx="12" cy="12" r="4.3" />
      <path d="M12 2.4v2.2M12 19.4v2.2M2.4 12h2.2M19.4 12h2.2M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6" />
    </>
  ),
  /** 火焰 */
  flame: (
    <>
      <path d="M12 2.6c3.4 3.4 5.4 5.9 5.4 9a5.4 5.4 0 0 1-10.8 0c0-1.5.6-2.9 1.8-4.3 0 1.8.8 3 1.8 3.4.2-3 .6-5.2 1.8-8.1Z" />
    </>
  ),
  /** 水波 */
  wave: (
    <>
      <path d="M2.6 9.4c1.9-2 3.8-2 5.7 0s3.8 2 5.7 0 3.8-2 5.4 0" />
      <path d="M2.6 14.6c1.9-2 3.8-2 5.7 0s3.8 2 5.7 0 3.8-2 5.4 0" />
      <path d="M2.6 19.8c1.9-2 3.8-2 5.7 0s3.8 2 5.7 0 3.8-2 5.4 0" />
    </>
  ),
  /** 山 */
  mountain: (
    <>
      <path d="M2.4 19.6 9 7.6l4.2 7.2 2.4-3.6 6 8.4H2.4Z" />
      <path d="M7.2 11.2 9 14l1.8-2.8" />
    </>
  ),
  /** 星 */
  star: <path d="m12 3.2 2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17l-5.4 2.9 1.1-6.1L3.2 9.6l6.1-.8L12 3.2Z" />,
}

interface Props {
  /** 图标 id 或历史 emoji，内部会自动归一 */
  id?: string | null
  size?: number
  /** 描边宽度，小尺寸时可调粗 */
  strokeWidth?: number
  className?: string
  style?: React.CSSProperties
}

/**
 * 跑团标识图标。
 * 未选中/常规态用线性描边，跟随 currentColor。
 */
export function ClanIcon({ id, size = 20, strokeWidth = 1.9, className, style }: Props) {
  const key = normalizeClanIcon(id)
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      style={style}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[key]}
    </svg>
  )
}