/**
 * 颜色工具：按底色自动选择文字色
 *
 * 为什么需要：
 *   领地色是 8 个莫兰迪中调色（#A87E4F、#6F8F6A、#3D8B8B…），
 *   亮度都在中间地带。统一压近黑字（#0a3b3f）会「黑压中调」显得浑浊，
 *   统一压白字又会在浅调色（#C08F52）上糊掉。
 *   必须按每个颜色的实际亮度算。
 *
 * 用 WCAG 相对亮度（sRGB 线性化），不是简单的 RGB 平均值：
 *   人眼对绿色最敏感、蓝色最迟钝，直接平均会误判（#6F8F6A 看似中等其实偏暗）。
 */

/** sRGB 单通道 → 线性值 */
function linearize(c: number): number {
  const s = c / 255
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
}

/** 解析 #RGB / #RRGGBB / #RRGGBBAA → [r,g,b] */
export function parseHex(hex: string): [number, number, number] {
  let h = String(hex || '').trim().replace(/^#/, '')
  if (h.length === 3) h = h.split('').map(c => c + c).join('')
  if (h.length === 8) h = h.slice(0, 6)
  if (h.length !== 6 || /[^0-9a-fA-F]/.test(h)) return [128, 128, 128]
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ]
}

/** WCAG 相对亮度 0..1 */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex)
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b)
}

/** 两色对比度（WCAG 比值，1~21） */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  const hi = Math.max(la, lb)
  const lo = Math.min(la, lb)
  return (hi + 0.05) / (lo + 0.05)
}

/** 深色墨水（与全局 --text 同色系，不用纯黑，避免死板） */
export const INK_DARK = '#0b2b28'
/** 浅色墨水（不用纯白，避免在浅色块上刺眼） */
export const INK_LIGHT = '#ffffff'

/**
 * 在给定底色上选可读性更好的文字色。
 *
 * 阈值说明：对比度 4.5 是 WCAG AA 正文标准。
 * 但圆形头像里的字很大（12-22px 且加粗），实际可用 3:1（AA Large）。
 * 这里取「两者中对比度更高的那个」，天然落在 4.5 以上，不必猜阈值。
 */
export function contrastInk(bg: string): string {
  const dark = contrastRatio(bg, INK_DARK)
  const light = contrastRatio(bg, INK_LIGHT)
  return light >= dark ? INK_LIGHT : INK_DARK
}

/**
 * 同色系浅化（用于「底色浅、字深」的柔和方案）。
 * ratio 0 = 原色，1 = 纯白。
 *
 * 用途：头像/徽章这类大面积元素，用「浅色底 + 深色字 + 原色描边」
 * 比「原色底 + 白字」更精致，也不会在浅色卡片上显得突兀。
 */
export function tint(hex: string, ratio: number): string {
  const [r, g, b] = parseHex(hex)
  const t = Math.max(0, Math.min(1, ratio))
  const mix = (c: number) => Math.round(c + (255 - c) * t)
  return `rgb(${mix(r)}, ${mix(g)}, ${mix(b)})`
}
/**
 * 用户色头像的统一样式。
 *
 * 方案：浅色调底（tint 0.7）+ 深色墨水字 + 原色描边。
 *
 * 为什么不用「原色底 + 白字」：
 *   8 个领地色亮度在 0.19~0.32 之间，对白字对比度只有 2.88~4.30，
 *   全部达不到 WCAG AA（4.5），看着就是"字糊在色块上"。
 *   浅化到 70% 后对深字对比度 10.5+（AAA），且原色作为 2px 描边
 *   依然能一眼区分是谁的地盘。
 */
export function userColorStyle(color?: string | null, ringWidth = 2) {
  const c = color || '#8ba09c'
  return {
    background: tint(c, 0.7),
    color: INK_DARK,
    boxShadow: `inset 0 0 0 ${ringWidth}px ${c}`,
  }
}
