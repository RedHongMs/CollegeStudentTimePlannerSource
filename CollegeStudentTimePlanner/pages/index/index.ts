import { bindAppearanceTheme, unbindAppearanceTheme } from '../../utils/appearance'
import { syncPrimaryTab } from '../../utils/navigation'
import type { PlannerApp } from '../../app'
import { EMPTY_PROFILE, loadUserProfile } from '../../utils/user-profile'
import { currentEventScope, isDevelopmentVersion, loadEvents, LOCAL_EVENT_SCOPE, setDevelopmentSamples } from '../../utils/events'
import { homeOverview, shiftCalendarMonth } from '../../utils/home-overview'

Component({
  data: {
    userId: '',
    profile: { ...EMPTY_PROFILE },
    profileError: '',
    showDeveloperTools: false,
    usingSamples: false,
    developerError: '',
    overview: homeOverview([]), overviewError: '', weekdays: ['一', '二', '三', '四', '五', '六', '日']
  },
  lifetimes: { detached() { unbindAppearanceTheme(this) } },
  pageLifetimes: {
    show() {
      bindAppearanceTheme(this)
      syncPrimaryTab()
      const activeUser = getApp<PlannerApp>().globalData.userId || ''
      if (activeUser) {
        try { this.setData({ userId: activeUser, profile: loadUserProfile(activeUser), profileError: '' }) } catch {
          this.setData({ profileError: '本地资料读取失败，请稍后重试' })
        }
      } else if (this.data.userId) {
        this.setData({ userId: '', profile: { ...EMPTY_PROFILE }, profileError: '' })
      }
      const showDeveloperTools = isDevelopmentVersion()
      try {
        this.setData({ showDeveloperTools, usingSamples: currentEventScope() !== LOCAL_EVENT_SCOPE, developerError: '' })
      } catch {
        this.setData({ showDeveloperTools, developerError: '读取样例状态失败，请返回首页重试。' })
      }
      this.reloadOverview()
    }
  },
  methods: {
    reloadOverview(month?: string) {
      try {
        const scope = currentEventScope()
        this.setData({ overview: homeOverview(loadEvents(scope), month || this.data.overview.month), overviewError: '', usingSamples: scope !== LOCAL_EVENT_SCOPE })
      } catch { this.setData({ overviewError: '记录概览读取失败，请稍后重试' }) }
    },
    changeCalendarMonth(event: WechatMiniprogram.CustomEvent) {
      const delta = Number(event.currentTarget.dataset.delta)
      if (delta !== -1 && delta !== 1 || delta === -1 && !this.data.overview.canPrevious || delta === 1 && !this.data.overview.canNext) return
      this.reloadOverview(shiftCalendarMonth(this.data.overview.month, delta))
    },
    openCalendarDay(event: WechatMiniprogram.CustomEvent) {
      const date = event.currentTarget.dataset.date
      if (!this.data.overview.calendar.some(day => day.date === date && !day.future)) return
      wx.navigateTo({ url: '/pages/daily/daily?date=' + date })
    },
    toggleDevelopmentSamples() {
      if (!isDevelopmentVersion()) return
      try {
        const enableSamples = currentEventScope() === LOCAL_EVENT_SCOPE
        setDevelopmentSamples(enableSamples)
        this.setData({ usingSamples: enableSamples, developerError: '' })
        this.reloadOverview()
        wx.showToast({ title: enableSamples ? '已填充样例' : '已切回本机记录', icon: 'success' })
      } catch {
        this.setData({ developerError: '切换样例失败，请重试。' })
      }
    },
    openAccountSettings() {
      wx.navigateTo({ url: '/pages/account-cloud/account-cloud?section=account' })
    }
  }
})
