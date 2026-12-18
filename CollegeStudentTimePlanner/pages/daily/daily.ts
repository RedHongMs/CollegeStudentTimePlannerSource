import { bindAppearanceTheme, unbindAppearanceTheme } from '../../utils/appearance'
import { compareDays, summarizeDay } from '../../utils/daily-activity'
import { currentEventScope, loadEvents, LOCAL_EVENT_SCOPE, pickerTimestamp, shanghaiParts } from '../../utils/events'

const DAY_MS = 86400000

Page({
  onUnload() { unbindAppearanceTheme(this) },
  data: {
    date: '',
    today: '',
    usingSamples: false,
    error: '',
    day: null as ReturnType<typeof summarizeDay> | null,
    comparison: null as ReturnType<typeof compareDays> | null,
    comparisonDate: '',
    comparisonStep: -1,
    comparisonView: 'category' as 'category' | 'activity'
  },
  onLoad(options) {
    const today = shanghaiParts(Date.now()).date
    let date = today
    if (options?.date && options.date <= today) {
      try {
        pickerTimestamp(options.date, '00:00')
        date = options.date
      } catch {
        date = today
      }
    }
    this.setData({ date, today })
  },
  onShow() {
    bindAppearanceTheme(this)
    this.reload()
  },
  pickDate(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const date = event.detail.value
    if (date <= this.data.today) this.loadDay(date)
  },
  stepDate(event: WechatMiniprogram.CustomEvent) {
    const step = Number(event.currentTarget.dataset.step)
    if (step !== -1 && step !== 1) return
    const start = Date.parse(pickerTimestamp(this.data.date, '00:00'))
    const date = shanghaiParts(start + step * DAY_MS).date
    if (date <= this.data.today && date >= '0001-01-01') this.loadDay(date)
  },
  setComparisonStep(event: WechatMiniprogram.CustomEvent) {
    const step = Number(event.currentTarget.dataset.step)
    if (step !== -1 && step !== 1) return
    if (step === 1 && this.data.date >= this.data.today) return
    this.setData({ comparisonStep: step })
    this.loadDay(this.data.date)
  },
  setComparisonView(event: WechatMiniprogram.CustomEvent) {
    const view: unknown = event.currentTarget.dataset.view
    if (view === 'category' || view === 'activity') this.setData({ comparisonView: view })
  },
  reload() {
    const today = shanghaiParts(Date.now()).date
    this.setData({ today })
    this.loadDay(this.data.date || today)
  },
  loadDay(date: string) {
    try {
      const scope = currentEventScope()
      const records = loadEvents(scope)
      const now = Date.now()
      const day = summarizeDay(records, date, now)
      const comparisonStep = date >= this.data.today ? -1 : this.data.comparisonStep
      const start = Date.parse(pickerTimestamp(date, '00:00'))
      const comparisonDate = shanghaiParts(start + comparisonStep * DAY_MS).date
      const comparison = comparisonDate >= '0001-01-01'
        ? compareDays(day, summarizeDay(records, comparisonDate, now)) : null
      this.setData({ date, day, comparisonStep, comparisonDate, comparison, usingSamples: scope !== LOCAL_EVENT_SCOPE, error: '' })
    } catch (error: unknown) {
      this.setData({ day: null, comparison: null, error: error instanceof Error ? error.message : '读取当日记录失败。' })
    }
  }
})
