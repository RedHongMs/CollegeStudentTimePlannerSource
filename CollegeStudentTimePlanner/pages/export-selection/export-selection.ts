import { bindAppearanceTheme, unbindAppearanceTheme } from '../../utils/appearance'
import type { ActivityEvent } from '../../utils/events'
import { currentEventScope, EVENT_CATEGORIES, loadEvents, LOCAL_EVENT_SCOPE, pickerTimestamp, shanghaiParts } from '../../utils/events'
import { getApiBaseUrl } from '../../config/api'
import { EXCEL_EXPORT_PURPOSE, openExcel, requestExcel } from '../../utils/excel-export'
import type { PrivacyNotice } from '../../utils/privacy-notice'
import { fetchPrivacyNotice } from '../../utils/privacy-notice'
import { shareBackup } from '../../utils/event-backup'

const PAGE_SIZE = 30
const DAY_MS = 86400000

interface ExportRow {
  id: string
  title: string
  category: string
  interval: string
  checked: boolean
}

function dateLabel(value: string): string {
  const { date, time } = shanghaiParts(Date.parse(value))
  return date + ' ' + time
}

Page({
  onShow() { bindAppearanceTheme(this) },
  data: {
    format: 'excel' as 'excel' | 'json',
    usingSamples: false,
    startDate: '',
    endDate: '',
    today: '',
    pageNumber: 1,
    pageCount: 1,
    matchCount: 0,
    selectedCount: 0,
    rows: [] as ExportRow[],
    busy: false,
    notice: null as PrivacyNotice | null,
    noticeRecipient: '',
    rangeError: '',
    error: ''
  },
  records: [] as ActivityEvent[],
  matches: [] as ActivityEvent[],
  unchecked: new Set<string>(),
  pendingExport: null as { events: ActivityEvent[]; baseUrl: string; notice: PrivacyNotice } | null,
  unloaded: false,
  onLoad(options) {
    this.unloaded = false
    const format = options?.format === 'json' ? 'json' : 'excel'
    this.unchecked = new Set<string>()
    this.setData({ format, today: shanghaiParts(Date.now()).date })
    try {
      const scope = format === 'json' ? LOCAL_EVENT_SCOPE : currentEventScope()
      this.records = loadEvents(scope).filter(event => format === 'json' || event.status === 'completed')
        .sort((a, b) => Date.parse(b.actual.startAt) - Date.parse(a.actual.startAt))
      this.setData({ usingSamples: scope !== LOCAL_EVENT_SCOPE })
      this.filterRecords()
    } catch (error: unknown) {
      this.setData({ error: error instanceof Error ? error.message : '无法读取本机记录。' })
    }
  },
  onUnload() { unbindAppearanceTheme(this);
    this.unloaded = true
    this.pendingExport = null
  },
  changeDate(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    if (this.data.busy) return
    const value = event.detail.value
    const field = event.currentTarget.dataset.field
    if (field === 'start') this.setData({ startDate: value, error: '' })
    else if (field === 'end') this.setData({ endDate: value, error: '' })
    else return
    this.filterRecords()
  },
  clearDates() {
    if (this.data.busy) return
    this.setData({ startDate: '', endDate: '', error: '' })
    this.filterRecords()
  },
  filterRecords() {
    const { startDate, endDate } = this.data
    try {
      const start = startDate ? Date.parse(pickerTimestamp(startDate, '00:00')) : -Infinity
      const end = endDate ? Date.parse(pickerTimestamp(endDate, '00:00')) + DAY_MS : Infinity
      if (start >= end) throw new Error('开始日期不能晚于结束日期。')
      const now = Date.now()
      this.matches = this.records.filter(event => {
        const eventStart = Date.parse(event.actual.startAt)
        const eventEnd = event.actual.endAt ? Date.parse(event.actual.endAt) : Math.max(now, eventStart + 1)
        return eventStart < end && eventEnd > start
      })
      this.setData({ rangeError: '' })
    } catch (error: unknown) {
      this.matches = []
      this.setData({ rangeError: error instanceof Error ? error.message : '日期范围有误。' })
    }
    this.showPage(1)
  },
  showPage(pageNumber: number) {
    const pageCount = Math.max(1, Math.ceil(this.matches.length / PAGE_SIZE))
    const offset = (pageNumber - 1) * PAGE_SIZE
    const rows = this.matches.slice(offset, offset + PAGE_SIZE).map(event => ({
      id: event.eventId,
      title: event.title,
      category: EVENT_CATEGORIES.find(category => category.value === event.category)!.label,
      interval: dateLabel(event.actual.startAt) + ' → ' +
        (event.actual.endAt ? dateLabel(event.actual.endAt) : '计时中'),
      checked: !this.unchecked.has(event.eventId)
    }))
    this.setData({
      pageNumber, pageCount, rows, matchCount: this.matches.length,
      selectedCount: this.matches.filter(event => !this.unchecked.has(event.eventId)).length
    })
  },
  changePage(event: WechatMiniprogram.CustomEvent) {
    if (this.data.busy) return
    const delta = Number(event.currentTarget.dataset.delta)
    const pageNumber = this.data.pageNumber + delta
    if ((delta === 1 || delta === -1) && pageNumber >= 1 && pageNumber <= this.data.pageCount) {
      this.showPage(pageNumber)
    }
  },
  changeChecked(event: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
    if (this.data.busy) return
    const checked = new Set(event.detail.value)
    for (const row of this.data.rows) {
      if (checked.has(row.id)) this.unchecked.delete(row.id)
      else this.unchecked.add(row.id)
    }
    this.showPage(this.data.pageNumber)
  },
  changeAll(event: WechatMiniprogram.CustomEvent) {
    if (this.data.busy) return
    const selectAll = event.currentTarget.dataset.action === 'select'
    for (const record of this.matches) {
      if (selectAll) this.unchecked.delete(record.eventId)
      else this.unchecked.add(record.eventId)
    }
    this.showPage(this.data.pageNumber)
  },
  async exportSelected() {
    if (this.data.busy || this.pendingExport || !this.data.selectedCount) return
    const events = this.matches.filter(event => !this.unchecked.has(event.eventId))
    this.setData({ busy: true, error: '' })
    try {
      if (this.data.format === 'json') {
        if (await shareBackup(events)) wx.showToast({ title: '备份文件已发送', icon: 'success' })
        return
      }

      const baseUrl = getApiBaseUrl()
      if (!baseUrl.startsWith('https://') && !this.data.usingSamples) {
        throw new Error('当前 HTTP 调试入口可导出开发样例。本机记录请使用 HTTPS 接口导出。')
      }
      const notice = await fetchPrivacyNotice(baseUrl, EXCEL_EXPORT_PURPOSE)
      if (this.unloaded) return
      this.pendingExport = { events, baseUrl, notice }
      this.setData({ notice, noticeRecipient: baseUrl })
    } catch (error: unknown) {
      if (!this.unloaded) this.setData({ error: error instanceof Error ? error.message : '导出失败，请稍后重试。' })
    } finally {
      if (!this.unloaded) this.setData({ busy: false })
    }
  },
  cancelExcelNotice() {
    if (this.data.busy) return
    this.pendingExport = null
    this.setData({ notice: null, noticeRecipient: '' })
  },
  async confirmExcelNotice() {
    const pending = this.pendingExport
    if (!pending || this.data.busy || this.unloaded) return
    this.pendingExport = null
    this.setData({ busy: true, notice: null, noticeRecipient: '', error: '' })
    try {
      const { baseUrl, events, notice } = pending
      const file = await requestExcel(baseUrl, events, { purpose: notice.purpose, version: notice.version, accepted: true })
      if (!this.unloaded) await openExcel(file)
    } catch (error: unknown) {
      if (!this.unloaded) this.setData({ error: error instanceof Error ? error.message : '导出失败，请稍后重试。' })
    } finally {
      if (!this.unloaded) this.setData({ busy: false })
    }
  }
})
