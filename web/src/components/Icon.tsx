/**
 * 轻量内联图标（24×24 网格，跟随 currentColor）
 *
 * 底部 dock 的五个图标各有两态：
 *   - 线框（Outline）：未选中，1.9 描边
 *   - 实心（Solid）：选中，整块填充（不是把线框填满，避免细节糊掉）
 */
export const Icon = {
  /* ────────── 顶部工具栏 / 地图按钮 ────────── */
  Expand: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
    </svg>
  ),
  Collapse: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 3v6H3M15 3v6h6M9 21v-6H3M15 21v-6h6" />
    </svg>
  ),
  /** 定位图标：外环 + 中心实心点 + 四向刻度，三层同心分明 */
  Locate: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <circle cx="12" cy="12" r="7.4" />
      <circle cx="12" cy="12" r="2.7" fill="currentColor" stroke="none" />
      <path d="M12 1.6v2.4M12 20v2.4M1.6 12h2.4M20 12h2.4" />
    </svg>
  ),
  Info: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="8.8" />
      <path d="M12 11.2v5.4" />
      <circle cx="12" cy="7.9" r="1.05" fill="currentColor" stroke="none" />
    </svg>
  ),
  Pin: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11Z" />
      <circle cx="12" cy="10" r="2.6" />
    </svg>
  ),
  Chevron: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 9 6 6 6-6" />
    </svg>
  ),
  /** 左箭头：跑步页左上角「退出」用 */
  ChevronLeft: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m14.5 5.5-7 6.5 7 6.5" />
    </svg>
  ),
  Close: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  ),
  /** 警告（三角形 + 感叹号）：替代文案里的 ⚠️ emoji */
  Warn: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10.6 3.9 2.5 18a1.6 1.6 0 0 0 1.4 2.4h16.2a1.6 1.6 0 0 0 1.4-2.4L13.4 3.9a1.6 1.6 0 0 0-2.8 0Z" />
      <path d="M12 9.2v4.4" />
      <circle cx="12" cy="17" r="1.05" fill="currentColor" stroke="none" />
    </svg>
  ),

  /* ────────── 首页 ────────── */
  /** 折叠地图（线框） */
  Map: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 3.9 3.7 6.1a.9.9 0 0 0-.6.85v11.9a.9.9 0 0 0 1.23.84L9 17.6l6 2.4 5.07-2.03a.9.9 0 0 0 .6-.85V5.2a.9.9 0 0 0-1.23-.84L15 6.6 9 3.9Z" />
      <path d="M9 3.9v13.7M15 6.6v13.4" />
    </svg>
  ),
  /** 折叠地图（实心，选中态） */
  MapSolid: () => (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <path d="M8.75 3.3 3.35 5.45a.95.95 0 0 0-.6.9v11.95a.95.95 0 0 0 1.28.9l4.72-1.77V3.3Z" />
      <path d="M9.75 3.9v13.1l4.5 1.8V5.7L9.75 3.9Z" />
      <path d="M15.25 5.85 19.7 3.5a.95.95 0 0 1 1.3.87v11.9a.95.95 0 0 1-.63.9l-5.12 1.92V5.85Z" />
    </svg>
  ),

  /* ────────── 排行榜 ────────── */
  Trophy: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8.2 3.6h7.6v5.1a3.8 3.8 0 0 1-7.6 0V3.6Z" />
      <path d="M8.2 5.3H5.7a2.1 2.1 0 0 0 0 4.2h2.5M15.8 5.3h2.5a2.1 2.1 0 0 1 0 4.2h-2.5" />
      <path d="M12 12.5v3.9" />
      <path d="M9.1 20.8h5.8a2.9 2.9 0 0 0-5.8 0Z" />
    </svg>
  ),
  TrophySolid: () => (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <path d="M8 3h8v6.2a4 4 0 0 1-8 0V3Z" />
      <path d="M7.1 4.7H5.2a2.15 2.15 0 0 0 0 4.3h1.9V4.7Z" />
      <path d="M16.9 4.7h1.9a2.15 2.15 0 0 1 0 4.3h-1.9V4.7Z" />
      <path d="M10.9 12.9h2.2v3.4h-2.2z" />
      <path d="M8.2 20.7h7.6a3.8 3.8 0 0 0-7.6 0Z" />
    </svg>
  ),

  /* ────────── 去跑步（Material Directions Run） ──────────
   * 只用实心版：它放在彩色圆钮里，线框版在 22px 下细节会糊。
   * 路径为 Material Icons 标准几何，肩/肘/膝均为圆角过渡。
   */
  Run: () => (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <path d="M13.49 5.48a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm-3.6 13.9 1-4.4 2.1 2v6h2v-7.5l-2.1-2 .6-3c1.3 1.5 3.3 2.5 5.5 2.5v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6c-.4-.6-1-1-1.7-1-.3 0-.5.1-.8.1l-5.2 2.2v4.7h2v-3.4l1.8-.7-1.6 8.1-4.9-1-.4 2 7 1.4Z" />
    </svg>
  ),

  /* ────────── 好友 · 跑团 ────────── */
  /** 双人（后排只画被遮挡的轮廓弧） */
  Users: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="9.4" cy="8" r="3.4" />
      <path d="M4 20.4v-.6a5.4 5.4 0 0 1 10.8 0v.6" />
      <path d="M15.3 4.9a3.5 3.5 0 0 1 2.3 3.3 3.5 3.5 0 0 1-2.3 3.3" />
      <path d="M16.3 14.1a5.7 5.7 0 0 1 4.3 6v.3" />
    </svg>
  ),
  UsersSolid: () => (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <circle cx="9" cy="8.1" r="3.6" />
      <path d="M2.7 20.5v-.4a6.3 6.3 0 0 1 12.6 0v.4H2.7Z" />
      <path d="M16.5 4.8a3.4 3.4 0 0 1 0 6.5V4.8Z" />
      <path d="M16.4 13.3c2.8.4 5 2.7 5.3 5.6h-3.5a7.4 7.4 0 0 0-1.8-5.6Z" />
    </svg>
  ),

  /* ────────── 我的 ────────── */
  Me: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="8" r="3.55" />
      <path d="M5 20.2a7 7 0 0 1 14 0" />
    </svg>
  ),
  MeSolid: () => (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <circle cx="12" cy="7.9" r="3.7" />
      <path d="M4.6 20.6v-.5a7.4 7.4 0 0 1 14.8 0v.5H4.6Z" />
    </svg>
  ),
}