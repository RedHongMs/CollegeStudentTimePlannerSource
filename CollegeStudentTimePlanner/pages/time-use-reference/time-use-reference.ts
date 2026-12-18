import { bindAppearanceTheme, unbindAppearanceTheme } from '../../utils/appearance'
import {
  REFERENCE_BROWSE_PRESETS, REFERENCE_DIMENSIONS, referenceBrowseGroups, referenceMatchingSurveys, referenceOptions
} from '../../utils/time-use-browse'
import type { ReferenceDimension, ReferenceFilters } from '../../utils/time-use-browse'
import { referenceChart, referenceChartLabels, referenceOverview } from '../../utils/time-use-summary'

type SelectionEvent = WechatMiniprogram.CustomEvent<{ value: string | number }>
type CheckboxEvent = WechatMiniprogram.CustomEvent<{ value: string[] }>
type BrowseGroup = ReturnType<typeof referenceBrowseGroups>[number]
type Activity = BrowseGroup['activities'][number]
type Chart = ReturnType<typeof referenceChart>

const CUSTOM_MODE = REFERENCE_BROWSE_PRESETS.length
const ROWS_PER_GROUP = 8
const PIE_COLORS = ['#32735a', '#bd6751', '#426b92', '#957128', '#796094', '#518e88', '#975b7b',
  '#647b31', '#aa713f', '#596987', '#779b68', '#a15745', '#52666f', '#a28b56']
const UNCOVERED_COLOR = '#d2d7d4'

Page({
  onUnload() { unbindAppearanceTheme(this) },
  onShow() { bindAppearanceTheme(this) },
  data: {
    modeLabels: [...REFERENCE_BROWSE_PRESETS.map(preset => preset.label), '自定义'],
    modeIndex: 0,
    customMode: false,
    mainLabel: '',
    mainOptions: [] as ReturnType<typeof referenceOptions>,
    mainIndex: 0,
    facets: [] as { id: ReferenceDimension; label: string; count: number }[],
    activeFacet: '' as ReferenceDimension | '',
    activeOptions: [] as { key: string; label: string; checked: boolean }[],
    heading: '',
    surveyCount: 0,
    overview: null as ReturnType<typeof referenceOverview> | null,
    yearRange: '',
    chartOptions: [] as ReturnType<typeof referenceChartLabels>[],
    chartIndex: 0,
    chartMode: 'bar' as 'bar' | 'pie' | 'compare',
    chartSurveyKey: '',
    barCategories: [] as { key: string; label: string }[],
    barCategoryIndex: 0,
    bars: [] as (Chart['bars'][number] & { width: number })[],
    pie: [] as (Chart['pie'][number] & { color: string; percent: string })[],
    pieNote: '',
    chartScope: '',
    chartScopeOpen: false,
    groups: [] as { id: BrowseGroup['id']; label: string; activities: Activity[]; total: number }[],
    scopeKey: '',
    detailsOpen: false
  },
  mainSelections: {} as Partial<Record<ReferenceDimension, string>>,
  customFilters: {} as ReferenceFilters,
  matchedSurveys: [] as ReturnType<typeof referenceMatchingSurveys>,
  matchedGroups: [] as BrowseGroup[],
  charts: [] as Chart[],
  chartBars: [] as Chart['bars'],
  onLoad(options: { view?: string } = {}) {
    this.showMode(0)
    if (options.view === 'compare') this.setData({ chartMode: 'compare', chartSurveyKey: '' })
  },
  onResize() {
    this.drawPie()
  },
  changeMode(event: SelectionEvent) {
    this.showMode(Number(event.detail.value))
  },
  showMode(modeIndex: number) {
    if (modeIndex === CUSTOM_MODE) {
      this.setData({ modeIndex, customMode: true, activeFacet: '', activeOptions: [] })
      this.refreshCustom()
      return
    }
    const preset = REFERENCE_BROWSE_PRESETS[modeIndex]
    if (!preset) return
    const dimension = preset.id
    const mainOptions = referenceOptions(dimension)
    const mainLabel = REFERENCE_DIMENSIONS.find(item => item.id === dimension)!.label
    const mainIndex = Math.max(0, mainOptions.findIndex(option => option.key === this.mainSelections[dimension]))
    this.setData({ modeIndex, customMode: false, mainLabel, mainOptions, mainIndex })
    this.showMain(dimension, mainIndex)
  },
  changeMain(event: SelectionEvent) {
    const preset = REFERENCE_BROWSE_PRESETS[this.data.modeIndex]
    if (preset) this.showMain(preset.id, Number(event.detail.value))
  },
  showMain(dimension: ReferenceDimension, index: number) {
    const option = this.data.mainOptions[index]
    if (!option) return
    this.mainSelections = { ...this.mainSelections, [dimension]: option.key }
    this.setData({ mainIndex: index })
    this.showResults({ [dimension]: [option.key] }, option.label)
  },
  toggleFacet(event: WechatMiniprogram.CustomEvent) {
    if (!this.data.customMode) return
    const dimension = REFERENCE_DIMENSIONS.find(item => item.id === event.currentTarget.dataset.dimension)?.id
    if (!dimension) return
    this.setData({ activeFacet: this.data.activeFacet === dimension ? '' : dimension })
    this.showFacetOptions()
  },
  changeFacet(event: CheckboxEvent) {
    const dimension = this.data.activeFacet
    if (!dimension) return
    this.customFilters = { ...this.customFilters, [dimension]: event.detail.value }
    this.refreshCustom()
  },
  clearFilters() {
    this.customFilters = {}
    this.refreshCustom()
  },
  showFacetOptions() {
    const dimension = this.data.activeFacet
    const checked = new Set(dimension ? this.customFilters[dimension] : [])
    const activeOptions = dimension ? referenceOptions(dimension).map(option => ({
      ...option, checked: checked.has(option.key)
    })) : []
    this.setData({ activeOptions })
  },
  refreshCustom() {
    const facets = REFERENCE_DIMENSIONS.map(({ id, label }) => ({
      id, label, count: this.customFilters[id]?.length ?? 0
    }))
    this.setData({ facets })
    this.showFacetOptions()
    this.showResults(this.customFilters, facets.some(item => item.count) ? '筛选结果' : '全部调查')
  },
  showResults(filters: ReferenceFilters, heading: string) {
    const surveys = referenceMatchingSurveys(filters)
    const previousKey = this.matchedSurveys[this.data.chartIndex]?.key
    this.matchedSurveys = surveys
    this.matchedGroups = []
    this.charts = surveys.map(referenceChart)
    const overview = referenceOverview(surveys)
    const yearRange = overview.minYear === overview.maxYear
      ? String(overview.minYear) : overview.minYear + '–' + overview.maxYear
    const chartIndex = Math.max(0, surveys.findIndex(survey => survey.key === previousKey))
    const chartOptions = surveys.map((survey, index) => {
      const labels = referenceChartLabels(survey)
      const partial = this.charts[index].pie.some(slice => slice.key === 'uncovered')
      return { ...labels, chartLabel: labels.chartLabel + (partial ? ' · 部分时段' : '') }
    })
    this.setData({
      heading, surveyCount: surveys.length, overview, yearRange: yearRange + ' 年／轮次',
      chartOptions, groups: [], scopeKey: '', detailsOpen: false
    })
    this.showChart(chartIndex)
  },
  changeChartSurvey(event: SelectionEvent) {
    const index = Number(event.detail.value)
    if (this.matchedSurveys[index]) this.showChart(index)
  },
  changeChartMode(event: WechatMiniprogram.CustomEvent) {
    const chartMode = event.currentTarget.dataset.mode
    if (chartMode !== 'bar' && chartMode !== 'pie' && chartMode !== 'compare') return
    this.setData({ chartMode }, () => this.drawPie())
  },
  showChart(chartIndex: number) {
    const survey = this.matchedSurveys[chartIndex]
    const chart = this.charts[chartIndex]
    this.chartBars = chart?.bars ?? []
    const labels = new Map(this.chartBars.map(bar => [bar.category, bar.categoryLabel]))
    const barCategories = [{ key: '', label: '全部活动' }, ...Array.from(labels, ([key, label]) => ({ key, label }))]
    const currentKey = this.data.barCategories[this.data.barCategoryIndex]?.key
    const barCategoryIndex = Math.max(0, barCategories.findIndex(category => category.key === currentKey))
    const pie = (chart?.pie ?? []).map((slice, index) => ({
      ...slice,
      color: slice.key === 'uncovered' ? UNCOVERED_COLOR : PIE_COLORS[index % PIE_COLORS.length],
      percent: slice.share > 0 && slice.share < 0.05 ? '<0.1%' : Number(slice.share.toFixed(1)) + '%'
    }))
    this.setData({
      chartIndex, chartSurveyKey: survey?.key ?? '', barCategories, pie, pieNote: chart?.pieNote ?? '',
      chartScope: survey?.source.scope ?? '', chartScopeOpen: false
    }, () => this.drawPie())
    this.showBars(barCategoryIndex)
  },
  toggleChartScope() {
    this.setData({ chartScopeOpen: !this.data.chartScopeOpen })
  },
  copyChartSource() {
    const source = this.matchedSurveys[this.data.chartIndex]?.source
    if (source) wx.setClipboardData({ data: source.url })
  },
  changeBarCategory(event: SelectionEvent) {
    this.showBars(Number(event.detail.value))
  },
  showBars(barCategoryIndex: number) {
    const category = this.data.barCategories[barCategoryIndex]
    if (!category) return
    const bars = this.chartBars.filter(bar => !category.key || bar.category === category.key)
    const maximum = Math.max(1, ...bars.map(bar => bar.minutes))
    this.setData({ barCategoryIndex, bars: bars.map(bar => ({ ...bar, width: bar.minutes / maximum * 100 })) })
  },
  drawPie() {
    if (this.data.chartMode !== 'pie' || !this.data.pie.length) return
    wx.createSelectorQuery().select('#reference-pie').fields({ node: true, size: true }).exec(([area]) => {
      if (this.data.chartMode !== 'pie' || !this.data.pie.length || !area?.node || !area.width || !area.height) return
      const canvas = area.node as WechatMiniprogram.Canvas
      const ratio = wx.getWindowInfo().pixelRatio
      const width: number = area.width
      const height: number = area.height
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      const ctx = canvas.getContext('2d')
      const radius = Math.min(width, height) / 2
      if (!ctx || radius <= 0) return
      ctx.scale(ratio, ratio)
      let angle = -Math.PI / 2
      for (const slice of this.data.pie) {
        if (slice.share <= 0) continue
        const end = angle + slice.share / 100 * Math.PI * 2
        ctx.beginPath()
        ctx.moveTo(width / 2, height / 2)
        ctx.arc(width / 2, height / 2, radius, angle, end)
        ctx.closePath()
        ctx.fillStyle = slice.color
        ctx.fill()
        angle = end
      }
    })
  },
  toggleDetails() {
    const detailsOpen = !this.data.detailsOpen
    if (detailsOpen && !this.matchedGroups.length) this.matchedGroups = referenceBrowseGroups(this.matchedSurveys)
    const groups = detailsOpen ? this.matchedGroups.map(({ id, label, activities }) => ({
      id, label, activities: activities.slice(0, ROWS_PER_GROUP), total: activities.length
    })) : []
    this.setData({ detailsOpen, groups, scopeKey: '' })
  },
  showMore(event: WechatMiniprogram.CustomEvent) {
    const index = Number(event.currentTarget.dataset.group)
    const group = this.data.groups[index]
    if (!group) return
    const end = group.activities.length + ROWS_PER_GROUP
    this.setData({ [`groups[${index}].activities`]: this.matchedGroups[index].activities.slice(0, end) })
  },
  toggleScope(event: WechatMiniprogram.CustomEvent) {
    const key = event.currentTarget.dataset.key as string
    this.setData({ scopeKey: this.data.scopeKey === key ? '' : key })
  },
  copySource(event: WechatMiniprogram.CustomEvent) {
    const { group, activity } = event.currentTarget.dataset
    const source = this.data.groups[Number(group)]?.activities[Number(activity)]?.source
    if (source) wx.setClipboardData({ data: source.url })
  }
})
