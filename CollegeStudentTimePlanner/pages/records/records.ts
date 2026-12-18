import { bindAppearanceTheme, unbindAppearanceTheme } from '../../utils/appearance'
import { syncPrimaryTab } from '../../utils/navigation'
import type { ActivityEvent } from '../../utils/events'
import { LOCAL_EVENT_SCOPE, EVENT_CATEGORIES, createEvent, currentEventScope, deleteEvent, durationLabel,
  editEvent, finishEvent, loadEvents, pickerTimestamp, shanghaiParts } from '../../utils/events'

interface RecordRow { eventId: string; title: string; category: string; source: string;
  start: string; end: string; duration: string; note: string }
type FieldEvent = WechatMiniprogram.CustomEvent<{ value: string }>

const DEFAULT_CATEGORY_INDEX = EVENT_CATEGORIES.findIndex(item => item.value === 'education')

Page({
  data: {
    storageScope: '', usingSamples: false, loading: false, saving: false, error: '',
    mode: 'manual', editingId: '', originalStart: '', originalEnd: '', title: '', note: '',
    categoryIndex: DEFAULT_CATEGORY_INDEX, categories: EVENT_CATEGORIES.map(item => item.label),
    startDate: '', startTime: '', endDate: '', endTime: '',
    activeId: '', activeTitle: '', activeStart: '', activeElapsed: '',
    rows: [] as RecordRow[]
  },
  clock: null as ReturnType<typeof setInterval> | null,
  onShow() {
    bindAppearanceTheme(this)
    syncPrimaryTab()
    void this.initialize()
    this.stopClock()
    this.clock = setInterval(() => this.updateElapsed(), 1000)
  },
  onHide() { this.stopClock() },
  onUnload() { unbindAppearanceTheme(this); this.stopClock() },
  stopClock() {
    if (this.clock !== null) clearInterval(this.clock)
    this.clock = null
  },
  async initialize() {
    if (this.data.loading) return
    this.setData({ loading: true, error: '' })
    try {
      const storageScope = currentEventScope()
      // 在显示数据之前先校验本机缓存，异常时禁止覆盖。
      loadEvents(storageScope)
      const scopeChanged = storageScope !== this.data.storageScope
      this.setData({ storageScope, usingSamples: storageScope !== LOCAL_EVENT_SCOPE })
      if (scopeChanged || !this.data.startDate) this.resetDraft()
      this.refreshRecords()
    } catch (error: unknown) {
      this.setData({ storageScope: '', usingSamples: false, rows: [], activeId: '', activeTitle: '', activeStart: '', activeElapsed: '' })
      this.reportError(error)
    } finally { this.setData({ loading: false }) }
  },
  reportError(error: unknown) {
    this.setData({ error: error instanceof Error ? error.message : '操作失败，请稍后重试' })
  },
  resetDraft() {
    const now = Date.now()
    const start = shanghaiParts(now - 3600000)
    const end = shanghaiParts(now)
    this.setData({ editingId: '', originalStart: '', originalEnd: '', title: '', note: '',
      categoryIndex: DEFAULT_CATEGORY_INDEX,
      startDate: start.date, startTime: start.time, endDate: end.date, endTime: end.time })
  },
  refreshRecords() {
    const events = loadEvents(this.data.storageScope)
    const active = events.find(item => item.status === 'in_progress')
    this.setData({
      activeId: active ? active.eventId : '', activeTitle: active ? active.title : '',
      activeStart: active ? active.actual.startAt : '',
      rows: events.filter(item => item.status === 'completed')
        .sort((a, b) => Date.parse(b.actual.startAt) - Date.parse(a.actual.startAt))
        .map(item => this.recordRow(item))
    })
    this.updateElapsed()
  },
  recordRow(event: ActivityEvent): RecordRow {
    const start = shanghaiParts(Date.parse(event.actual.startAt))
    const end = shanghaiParts(Date.parse(event.actual.endAt!))
    return { eventId: event.eventId, title: event.title,
      category: EVENT_CATEGORIES.find(item => item.value === event.category)!.label,
      source: event.source === 'timer' ? '按钮计时' : '手动补记',
      start: `${start.date} ${start.time}`, end: `${end.date} ${end.time}`,
      duration: durationLabel(Date.parse(event.actual.endAt!) - Date.parse(event.actual.startAt)),
      note: event.note || '' }
  },
  updateElapsed() {
    this.setData({ activeElapsed: this.data.activeStart
      ? durationLabel(Date.now() - Date.parse(this.data.activeStart)) : '' })
  },
  setMode(event: WechatMiniprogram.CustomEvent) {
    if (this.data.saving) return
    const mode = event.currentTarget.dataset.mode as string
    if (mode !== 'manual' && mode !== 'timer') return
    this.setData({ mode, error: '' })
    this.resetDraft()
  },
  setField(event: FieldEvent) {
    const field = event.currentTarget.dataset.field as string
    if (['title', 'note', 'startDate', 'startTime', 'endDate', 'endTime'].includes(field)) {
      this.setData({ [field]: event.detail.value })
    }
  },
  setCategory(event: FieldEvent) {
    const categoryIndex = Number(event.detail.value)
    if (Number.isInteger(categoryIndex) && EVENT_CATEGORIES[categoryIndex]) this.setData({ categoryIndex })
  },
  async submitRecord(event: WechatMiniprogram.CustomEvent<{ value: { title: string; note: string } }>) {
    if (this.data.saving || !this.data.storageScope) return
    this.setData({ saving: true, error: '' })
    try {
      const draft = { title: event.detail.value.title, note: event.detail.value.note,
        category: EVENT_CATEGORIES[this.data.categoryIndex].value }
      if (this.data.mode === 'manual' || this.data.editingId) {
        const originalStart = this.data.originalStart && shanghaiParts(Date.parse(this.data.originalStart))
        const originalEnd = this.data.originalEnd && shanghaiParts(Date.parse(this.data.originalEnd))
        // 编辑器按分钟选择；未更改的起止保留原始秒/毫秒，改名字不改变计时结果。
        const startAt = originalStart && originalStart.date === this.data.startDate && originalStart.time === this.data.startTime
          ? this.data.originalStart : pickerTimestamp(this.data.startDate, this.data.startTime)
        const endAt = originalEnd && originalEnd.date === this.data.endDate && originalEnd.time === this.data.endTime
          ? this.data.originalEnd : pickerTimestamp(this.data.endDate, this.data.endTime)
        if (this.data.editingId) editEvent(this.data.storageScope, this.data.editingId, draft, startAt, endAt)
        else await createEvent(this.data.storageScope, draft, { startAt, endAt })
      } else {
        await createEvent(this.data.storageScope, draft)
      }
      this.refreshRecords()
      this.resetDraft()
      wx.showToast({ title: this.data.mode === 'timer' ? '计时已开始' : '记录已保存', icon: 'success' })
    } catch (error: unknown) { this.reportError(error) }
    finally { this.setData({ saving: false }) }
  },
  finishTimer() {
    if (this.data.saving || !this.data.storageScope || !this.data.activeId) return
    this.setData({ saving: true, error: '' })
    try {
      finishEvent(this.data.storageScope, this.data.activeId)
      this.refreshRecords()
      wx.showToast({ title: '计时已结束', icon: 'success' })
    } catch (error: unknown) { this.reportError(error) }
    finally { this.setData({ saving: false }) }
  },
  editRecord(event: WechatMiniprogram.CustomEvent) {
    if (this.data.saving) return
    try {
      const record = loadEvents(this.data.storageScope).find(item => item.eventId === event.currentTarget.dataset.id)
      if (!record || record.status !== 'completed') throw new Error('找不到已结束的记录')
      const start = shanghaiParts(Date.parse(record.actual.startAt))
      const end = shanghaiParts(Date.parse(record.actual.endAt!))
      this.setData({ mode: 'manual', editingId: record.eventId, title: record.title,
        originalStart: record.actual.startAt, originalEnd: record.actual.endAt!,
        note: record.note || '', categoryIndex: EVENT_CATEGORIES.findIndex(item => item.value === record.category),
        startDate: start.date, startTime: start.time, endDate: end.date, endTime: end.time, error: '' })
      wx.pageScrollTo({ scrollTop: 0 })
    } catch (error: unknown) { this.reportError(error) }
  },
  cancelEdit() { if (!this.data.saving) { this.resetDraft(); this.setData({ error: '' }) } },
  deleteRecord(event: WechatMiniprogram.CustomEvent) {
    if (this.data.saving || !this.data.storageScope) return
    const eventId = event.currentTarget.dataset.id as string
    wx.showModal({ title: '删除这条本地记录？', content: '删除后无法撤销，其他记录保持不变。',
      success: result => {
        if (!result.confirm || this.data.saving) return
        try {
          deleteEvent(this.data.storageScope, eventId)
          if (this.data.editingId === eventId) this.resetDraft()
          this.refreshRecords()
          this.setData({ error: '' })
        } catch (error: unknown) { this.reportError(error) }
      }
    })
  }
})
