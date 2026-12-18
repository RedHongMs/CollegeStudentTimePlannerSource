const { test } = require('node:test')
const assert = require('node:assert/strict')
const { navigationLayout } = require('../utils/navigation-layout')

test('导航避开状态栏和硬件安全区，标题/返回区域包住微信胶囊高度', () => {
  for (const { info, menu } of [
    { info: { platform: 'ios', windowWidth: 375, statusBarHeight: 20, safeArea: { top: 20 } }, menu: { top: 24, bottom: 56, height: 32, left: 278 } },
    { info: { platform: 'ios', windowWidth: 393, statusBarHeight: 54, safeArea: { top: 59 } }, menu: { top: 65, bottom: 97, height: 32, left: 296 } },
    { info: { platform: 'android', windowWidth: 360, statusBarHeight: 32, safeArea: { top: 36 } }, menu: { top: 44, bottom: 76, height: 32, left: 265 } }
  ]) {
    const layout = navigationLayout(info, menu)
    assert.ok(layout.safeTop >= Math.max(info.statusBarHeight, info.safeArea.top))
    assert.ok(layout.totalHeight >= menu.bottom + 4)
    assert.ok(layout.contentHeight >= 44)
    assert.ok(info.windowWidth - layout.sideWidth < menu.left)
    const centerY = layout.safeTop + layout.contentHeight / 2
    assert.ok(Math.abs(centerY - (menu.top + menu.height / 2)) <= 2)
  }
})

test('安全区/胶囊缺失和窗口宽度变化仍有有限安全布局', () => {
  const fallback = navigationLayout({})
  assert.ok(fallback.safeTop >= 20)
  assert.ok(fallback.contentHeight >= 44)
  assert.ok(Number.isFinite(fallback.totalHeight))
  const invalidMenu = navigationLayout({ windowWidth: 320, statusBarHeight: 44 }, { top: 0, height: 0, left: 0, bottom: 0 })
  assert.equal(invalidMenu.safeTop, 44)
  assert.ok(invalidMenu.sideWidth < 320 / 2)
  const resized = navigationLayout({ windowWidth: 768, statusBarHeight: 24 }, { top: 32, bottom: 64, height: 32, left: 670 })
  assert.equal(resized.sideWidth, 106)
  assert.equal(resized.safeTop, 24)
})
