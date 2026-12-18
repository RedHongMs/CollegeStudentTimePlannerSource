import { bindAppearanceTheme, unbindAppearanceTheme } from '../../utils/appearance'
import { currentEventScope, loadEvents, LOCAL_EVENT_SCOPE } from '../../utils/events'
import { importBackupFromChat } from '../../utils/event-backup'

Page({
  data: { busy: false, error: '', jsonCount: 0, exportCount: 0, usingSamples: false },
  onShow() { bindAppearanceTheme(this); this.refreshCounts() },
  onUnload() { unbindAppearanceTheme(this) },
  refreshCounts() {
    try {
      const scope = currentEventScope()
      this.setData({ jsonCount: loadEvents(LOCAL_EVENT_SCOPE).length,
        exportCount: loadEvents(scope).filter(event => event.status === 'completed').length,
        usingSamples: scope !== LOCAL_EVENT_SCOPE, error: '' })
    } catch (error: unknown) {
      this.setData({ jsonCount: 0, exportCount: 0, error: error instanceof Error ? error.message : '读取本机记录失败' })
    }
  },
  openExport(event: WechatMiniprogram.CustomEvent) {
    const format = event.currentTarget.dataset.format
    if (this.data.busy || (format !== 'json' && format !== 'excel') ||
      !(format === 'json' ? this.data.jsonCount : this.data.exportCount)) return
    wx.navigateTo({ url: '/pages/export-selection/export-selection?format=' + format })
  },
  async importFile(event: WechatMiniprogram.CustomEvent) {
    const format = event.currentTarget.dataset.format
    if (this.data.busy || (format !== 'json' && format !== 'xlsx')) return
    this.setData({ busy: true, error: '' })
    try {
      if (await importBackupFromChat(format)) {
        this.refreshCounts()
        wx.showToast({ title: '已导入本机记录', icon: 'success' })
      }
    } catch (error: unknown) {
      this.setData({ error: error instanceof Error ? error.message : '导入失败，请重试。' })
    } finally { this.setData({ busy: false }) }
  }
})
