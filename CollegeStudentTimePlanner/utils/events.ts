import { EVENT_ACTIVITY_CATEGORIES } from './activity-categories'
import { ensureLocalWritesAllowed, notifyLocalChange } from './local-changes'

export const EVENT_CATEGORIES = EVENT_ACTIVITY_CATEGORIES.map(({ id, label }) => ({ value: id, label }))

export type EventCategory = typeof EVENT_CATEGORIES[number]['value']
export interface ActivityEvent {
  schemaVersion: 1
  eventId: string
  title: string
  category: EventCategory
  source: 'manual' | 'timer'
  status: 'in_progress' | 'completed'
  timeZone: 'Asia/Shanghai'
  actual: { mode: 'interval'; startAt: string; endAt: string | null }
  note?: string
  createdAt: string
  updatedAt: string
}
export interface EventDraft { title: string; category: EventCategory; note: string }
// Device-local namespace is independent of verified account IDs and is never a cloud credential.
export const LOCAL_EVENT_SCOPE = 'device-local'
const DEVELOPMENT_EVENT_SCOPE = 'development-samples'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const FIELDS = ['schemaVersion', 'eventId', 'title', 'category', 'source', 'status',
  'timeZone', 'actual', 'note', 'createdAt', 'updatedAt']
const SHIFT = 8 * 3600000

// 严格检查日期，避免 JS 将 2 月 30 日等值自动进位。
export function timestampMillis(value: unknown): number {
  if (typeof value !== 'string') throw new Error('时间格式无效')
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(Z|\+08:00)$/.exec(value)
  const millis = Date.parse(value)
  if (!match || Number(value.slice(0, 4)) < 1 || !Number.isFinite(millis)) throw new Error('请输入完整有效的日期时间')
  const normalized = new Date(millis + (match[3] === 'Z' ? 0 : SHIFT)).toISOString()
  if (normalized !== `${match[1]}.${((match[2] || '') + '000').slice(0, 3)}Z`) {
    throw new Error('请输入真实存在的日期时间')
  }
  return millis
}

export function shanghaiParts(millis: number): { date: string; time: string } {
  const text = new Date(millis + SHIFT).toISOString()
  return { date: text.slice(0, 10), time: text.slice(11, 16) }
}

export function pickerTimestamp(date: string, time: string): string {
  const value = `${date}T${time}:00+08:00`
  timestampMillis(value)
  return new Date(Date.parse(value)).toISOString()
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function validateEvent(value: unknown): asserts value is ActivityEvent {
  if (!object(value) || Object.keys(value).some(key => !FIELDS.includes(key)) ||
      value.schemaVersion !== 1 || value.timeZone !== 'Asia/Shanghai' ||
      typeof value.eventId !== 'string' || !UUID.test(value.eventId) ||
      typeof value.title !== 'string' || !value.title.trim() || Array.from(value.title).length > 120 ||
      !EVENT_CATEGORIES.some(item => item.value === value.category) ||
      !['manual', 'timer'].includes(value.source as string) ||
      !['in_progress', 'completed'].includes(value.status as string) ||
      (value.note !== undefined && (typeof value.note !== 'string' || Array.from(value.note).length > 1000)) ||
      !object(value.actual) || Object.keys(value.actual).some(key => !['mode', 'startAt', 'endAt'].includes(key)) ||
      value.actual.mode !== 'interval') throw new Error('记录格式不符合 event-v1 协议')
  const start = timestampMillis(value.actual.startAt)
  if (value.status === 'in_progress') {
    if (value.source !== 'timer' || value.actual.endAt !== null) throw new Error('运行中计时格式无效')
  } else if (timestampMillis(value.actual.endAt) <= start) {
    throw new Error('结束时间必须晚于开始时间')
  }
  if (timestampMillis(value.updatedAt) < timestampMillis(value.createdAt)) throw new Error('记录修改时间无效')
}

function key(userId: string): string {
  if (!userId) throw new Error('本地记录存储位置无效')
  return `activity-events:v2:${userId}`
}

export function loadEvents(userId: string): ActivityEvent[] {
  const stored: unknown = wx.getStorageSync(key(userId))
  if (stored === '' || stored === undefined || stored === null) return []
  validateEventList(stored)
  return stored
}

export function validateEventList(value: unknown): asserts value is ActivityEvent[] {
  if (!Array.isArray(value)) throw new Error('记录列表格式异常')
  value.forEach(validateEvent)
  if (new Set(value.map(item => item.eventId)).size !== value.length ||
      value.filter(item => item.status === 'in_progress').length > 1) {
    throw new Error('本地记录存在重复 ID 或多个计时，已保留原数据')
  }
}

function persist(userId: string, events: ActivityEvent[]): void {
  ensureLocalWritesAllowed()
  validateEventList(events)
  try { wx.setStorageSync(key(userId), events) } catch {
    throw new Error('本地保存失败，原记录已保留，请检查存储空间后重试')
  }
  if (userId === LOCAL_EVENT_SCOPE) notifyLocalChange('records')
}

export function restoreLocalEvents(original: ActivityEvent[], additions: ActivityEvent[]): void {
  const current = loadEvents(LOCAL_EVENT_SCOPE)
  if (JSON.stringify(current) !== JSON.stringify(original)) {
    throw new Error('预览后本机记录发生了变化，请重新选择备份文件。')
  }
  if (additions.length) persist(LOCAL_EVENT_SCOPE, current.concat(additions))
}

export function isDevelopmentVersion(): boolean {
  return typeof wx.getAccountInfoSync === 'function' &&
    wx.getAccountInfoSync().miniProgram.envVersion === 'develop'
}

export function currentEventScope(): string {
  return isDevelopmentVersion() && wx.getStorageSync(key(DEVELOPMENT_EVENT_SCOPE))
    ? DEVELOPMENT_EVENT_SCOPE
    : LOCAL_EVENT_SCOPE
}

export function setDevelopmentSamples(enabled: boolean, now = Date.now()): void {
  if (!isDevelopmentVersion()) return

  if (!enabled) {
    wx.removeStorageSync(key(DEVELOPMENT_EVENT_SCOPE))
    return
  }

  persist(DEVELOPMENT_EVENT_SCOPE, developmentSampleEvents(now))
}

export function developmentSampleEvents(now: number, dayCount = 7): ActivityEvent[] {
  const hour = 3600000
  const today = Date.parse(pickerTimestamp(shanghaiParts(now).date, '00:00'))
  const samples = [
    { title: '睡眠', category: 'sleep', startHour: 0, hours: 7 },
    { title: '高数课', category: 'education', startHour: 9, hours: 1.5 },
    { title: '午饭', category: 'meals', startHour: 12, hours: 1 },
    { title: '图书馆自习', category: 'education', startHour: 14, hours: 2 },
    { title: '社团例会', category: 'social', startHour: 17, hours: 1 },
    { title: '散步', category: 'exercise', startHour: 19, hours: 0.5 }
  ] as const
  const events: ActivityEvent[] = []

  for (let daysAgo = dayCount - 1; daysAgo >= 0; daysAgo--) {
    const midnight = today - daysAgo * 24 * hour
    for (const sample of samples) {
      if (sample.category === 'social' && daysAgo % 2 === 0) continue
      const startMillis = midnight + sample.startHour * hour
      const endMillis = Math.min(now, startMillis + sample.hours * hour)
      if (endMillis <= startMillis) continue

      const startAt = new Date(startMillis).toISOString()
      const endAt = new Date(endMillis).toISOString()
      const idSuffix = ('000000000000' + (events.length + 1)).slice(-12)
      events.push({
        schemaVersion: 1,
        eventId: 'd8e2ea30-6ba7-40f1-bf29-' + idSuffix,
        title: sample.title,
        category: sample.category,
        source: 'manual',
        status: 'completed',
        timeZone: 'Asia/Shanghai',
        actual: { mode: 'interval', startAt, endAt },
        createdAt: endAt,
        updatedAt: endAt
      })
    }
  }
  return events
}

export function generateEventIds(count: number): Promise<string[]> {
  if (count === 0) return Promise.resolve([])
  return new Promise((resolve, reject) => {
    wx.getRandomValues({ length: count * 16, success: result => {
      const bytes = new Uint8Array(result.randomValues)
      if (bytes.length !== count * 16) { reject(new Error('无法生成记录 ID，请重试')); return }
      const ids = []
      for (let offset = 0; offset < bytes.length; offset += 16) {
        const chunk = bytes.subarray(offset, offset + 16)
        chunk[6] = (chunk[6] & 15) | 64
        chunk[8] = (chunk[8] & 63) | 128
        const hex = Array.from(chunk, byte => ('0' + byte.toString(16)).slice(-2)).join('')
        ids.push(`${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`)
      }
      resolve(ids)
    }, fail: () => reject(new Error('无法生成记录 ID，请重试')) })
  })
}

function details(draft: EventDraft): EventDraft {
  const title = draft.title.trim()
  const note = draft.note.trim()
  if (!title || Array.from(title).length > 120) throw new Error('事件名称需填写 1–120 个字')
  if (Array.from(note).length > 1000) throw new Error('备注最多填写 1000 个字')
  if (!EVENT_CATEGORIES.some(item => item.value === draft.category)) throw new Error('请选择有效分类')
  return { title, category: draft.category, note }
}

function completedInterval(startAt: string, endAt: string, now: number): void {
  if (timestampMillis(endAt) <= timestampMillis(startAt)) throw new Error('结束时间必须晚于开始时间')
  if (timestampMillis(endAt) > now) throw new Error('实际结束时间不能晚于现在')
}

export async function createEvent(userId: string, draft: EventDraft,
  interval?: { startAt: string; endAt: string }, now = Date.now()): Promise<ActivityEvent> {
  const clean = details(draft)
  if (interval) completedInterval(interval.startAt, interval.endAt, now)
  const [eventId] = await generateEventIds(1)
  // 随机 ID 异步生成后重读，避免覆盖同时保存的另一条记录。
  const events = loadEvents(userId)
  if (!interval && events.some(item => item.status === 'in_progress')) throw new Error('请先结束当前计时')
  if (events.some(item => item.eventId === eventId)) throw new Error('记录 ID 冲突，请重新保存')
  const timestamp = new Date(now).toISOString()
  const event: ActivityEvent = {
    schemaVersion: 1, eventId, ...clean, source: interval ? 'manual' : 'timer',
    status: interval ? 'completed' : 'in_progress', timeZone: 'Asia/Shanghai',
    actual: { mode: 'interval', startAt: interval ? interval.startAt : timestamp,
      endAt: interval ? interval.endAt : null }, createdAt: timestamp, updatedAt: timestamp
  }
  persist(userId, [...events, event])
  return event
}

export function finishEvent(userId: string, eventId: string, now = Date.now()): void {
  const events = loadEvents(userId)
  const event = events.find(item => item.eventId === eventId)
  if (!event || event.status !== 'in_progress') throw new Error('计时状态已变化，请刷新后重试')
  const endAt = new Date(now).toISOString()
  completedInterval(event.actual.startAt, endAt, now)
  const updated: ActivityEvent = { ...event, status: 'completed',
    actual: { ...event.actual, endAt },
    updatedAt: new Date(Math.max(now, timestampMillis(event.updatedAt))).toISOString() }
  persist(userId, events.map(item => item.eventId === eventId ? updated : item))
}

export function editEvent(userId: string, eventId: string, draft: EventDraft,
  startAt: string, endAt: string, now = Date.now()): void {
  const events = loadEvents(userId)
  const event = events.find(item => item.eventId === eventId)
  if (!event || event.status !== 'completed') throw new Error('请先结束计时，再修改记录')
  completedInterval(startAt, endAt, now)
  const updated: ActivityEvent = { ...event, ...details(draft),
    actual: { mode: 'interval', startAt, endAt },
    updatedAt: new Date(Math.max(now, timestampMillis(event.updatedAt))).toISOString() }
  persist(userId, events.map(item => item.eventId === eventId ? updated : item))
}

export function deleteEvent(userId: string, eventId: string): void {
  const events = loadEvents(userId)
  persist(userId, events.filter(item => item.eventId !== eventId))
}

export function durationLabel(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  return `${Math.floor(seconds / 3600)}小时${Math.floor(seconds / 60) % 60}分${seconds % 60}秒`
}
