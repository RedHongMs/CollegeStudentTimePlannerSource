import { bindAppearanceTheme, unbindAppearanceTheme } from '../../utils/appearance'

Page({
  onShow() { bindAppearanceTheme(this) },
  onUnload() { unbindAppearanceTheme(this) }
})
