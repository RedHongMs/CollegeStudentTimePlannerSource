import { bindAppearanceTheme, unbindAppearanceTheme } from '../../utils/appearance'
import { syncPrimaryTab } from '../../utils/navigation'
import { currentEventScope, loadEvents, LOCAL_EVENT_SCOPE } from '../../utils/events'
import type { StatisticsPeriod } from '../../utils/activity-statistics'
import { summarizeActivity } from '../../utils/activity-statistics'
import {
  loadRoutineComparisonEnabled, loadRoutineGroupComparisonEnabled,
  saveRoutineComparisonEnabled, saveRoutineGroupComparisonEnabled
} from '../../utils/routine-comparison-selection'

Page({
  onUnload() { unbindAppearanceTheme(this) },
  data: {
    period: 'today' as StatisticsPeriod,
    chart: 'pie' as 'pie' | 'bar',
    stats: null as ReturnType<typeof summarizeActivity> | null,
    usingSamples: false,
    error: '',
    comparisonEnabled: false,
    surveyExpanded: false,
    groupComparisonEnabled: false,
    groupExpanded: false,
    comparisonPreferenceError: '',
    comparisonRevision: 0
  },
  onShow() {
    bindAppearanceTheme(this)
    syncPrimaryTab()
    try {
      this.setData({
        comparisonEnabled: loadRoutineComparisonEnabled(),
        groupComparisonEnabled: loadRoutineGroupComparisonEnabled(),
        comparisonPreferenceError: ''
      })
    } catch {
      this.setData({ comparisonPreferenceError: '无法读取对比开关设置。' })
    }
    this.refreshStatistics()
  },
  toggleComparison(event: WechatMiniprogram.CustomEvent<{ value: boolean }>) {
    const comparisonEnabled = event.detail.value
    let comparisonPreferenceError = ''
    try {
      saveRoutineComparisonEnabled(comparisonEnabled)
    } catch {
      comparisonPreferenceError = '开关已切换，但这次设置未能保存。'
    }
    this.setData({ comparisonEnabled, comparisonPreferenceError })
  },
  toggleSurveyExpanded() { this.setData({ surveyExpanded: !this.data.surveyExpanded }) },
  toggleGroupExpanded() { this.setData({ groupExpanded: !this.data.groupExpanded }) },
  toggleGroupComparison(event: WechatMiniprogram.CustomEvent<{ value: boolean }>) {
    const groupComparisonEnabled = event.detail.value
    let comparisonPreferenceError = ''
    try {
      saveRoutineGroupComparisonEnabled(groupComparisonEnabled)
    } catch {
      comparisonPreferenceError = '群体对比开关已切换，但这次设置未能保存。'
    }
    this.setData({ groupComparisonEnabled, comparisonPreferenceError })
  },
  onResize() {
    this.drawPie()
  },
  setPeriod(event: WechatMiniprogram.CustomEvent) {
    const period: unknown = event.currentTarget.dataset.period
    if (period !== 'today' && period !== 'week') return
    this.setData({ period })
    this.refreshStatistics()
  },
  setChart(event: WechatMiniprogram.CustomEvent) {
    const chart: unknown = event.currentTarget.dataset.chart
    if (chart !== 'pie' && chart !== 'bar') return
    this.setData({ chart }, () => this.drawPie())
  },
  refreshStatistics() {
    try {
      const scope = currentEventScope()
      const events = loadEvents(scope)
      const stats = summarizeActivity(events, this.data.period)
      this.setData({
        stats, usingSamples: scope !== LOCAL_EVENT_SCOPE, error: '',
        comparisonRevision: this.data.comparisonRevision + 1
      }, () => this.drawPie())
    } catch (error: unknown) {
      this.setData({ stats: null, error: error instanceof Error ? error.message : '读取本机记录失败' })
    }
  },
  drawPie() {
    if (this.data.chart !== 'pie' || !this.data.stats?.recordCount) return
    wx.createSelectorQuery().select('#activity-pie').fields({ node: true, size: true }).exec(([area]) => {
      const categories = this.data.stats?.categories
      if (this.data.chart !== 'pie' || !categories?.length || !area?.node || !area.width || !area.height) return

      const canvas = area.node as WechatMiniprogram.Canvas
      const ratio = wx.getWindowInfo().pixelRatio
      const width: number = area.width
      const height: number = area.height
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.scale(ratio, ratio)
      const radius = Math.min(width, height) / 2 - 3
      if (radius <= 0) return
      let angle = -Math.PI / 2
      for (const category of categories) {
        const end = angle + category.share / 100 * Math.PI * 2
        ctx.beginPath()
        ctx.moveTo(width / 2, height / 2)
        ctx.arc(width / 2, height / 2, radius, angle, end)
        ctx.closePath()
        ctx.fillStyle = category.color
        ctx.fill()
        angle = end
      }
    })
  }
})
