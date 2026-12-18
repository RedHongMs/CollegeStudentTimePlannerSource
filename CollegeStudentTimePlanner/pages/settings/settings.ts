import { bindAppearanceTheme, unbindAppearanceTheme } from '../../utils/appearance'
import { syncPrimaryTab } from '../../utils/navigation'

Page({
  onShow() { bindAppearanceTheme(this); syncPrimaryTab() },
  onUnload() { unbindAppearanceTheme(this) }
})
