/**
 * @param {{ windowWidth?: number, statusBarHeight?: number, safeArea?: { top?: number }, platform?: string }} info
 * @param {{ top?: number, bottom?: number, left?: number, height?: number }} [menu]
 */
function navigationLayout(info, menu = {}) {
  /** @param {unknown} value */
  const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
  const width = positive(info.windowWidth) || 375
  const safeTop = Math.max(positive(info.statusBarHeight), positive(info.safeArea?.top)) || 24
  const menuHeight = positive(menu.height)
  const validMenu = menuHeight > 0 && positive(menu.top) >= safeTop && positive(menu.bottom) > safeTop &&
    positive(menu.left) > width / 2 && positive(menu.left) < width
  const contentHeight = Math.max(info.platform === 'android' ? 48 : 44,
    validMenu ? menuHeight + 2 * Math.max(4, positive(menu.top) - safeTop) : 0)
  const sideWidth = validMenu ? width - positive(menu.left) + 8 : Math.min(96, width / 3)
  return { safeTop, contentHeight, totalHeight: safeTop + contentHeight, sideWidth }
}

module.exports = { navigationLayout }
