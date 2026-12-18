import { PRIMARY_TABS, tabIndexForRoute } from '../../utils/navigation'

Component({
  data: { selected: 0, items: PRIMARY_TABS.map(tab => ({ ...tab })) },
  lifetimes: { attached() { this.syncRoute() } },
  pageLifetimes: { show() { this.syncRoute() } },
  methods: {
    syncRoute() {
      const pages = getCurrentPages()
      const page = pages[pages.length - 1]
      const selected = page ? tabIndexForRoute(page.route) : -1
      if (selected >= 0) this.setData({ selected })
    },
    switchTab(event: WechatMiniprogram.CustomEvent) {
      const index = Number(event.currentTarget.dataset.index)
      if (!Number.isInteger(index) || !PRIMARY_TABS[index]) return
      wx.switchTab({
        url: '/' + PRIMARY_TABS[index].pagePath,
        success: () => this.setData({ selected: index }),
        fail: () => wx.showToast({ title: '页面切换失败', icon: 'none' })
      })
    }
  }
})
