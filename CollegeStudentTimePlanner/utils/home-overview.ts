import { durationLabel, pickerTimestamp, shanghaiParts } from './events'
import type { ActivityEvent } from './events'

const DAY = 86400000
export interface CalendarDay {
  key: string; date: string; label: string; today: boolean; future: boolean; level: number; recordCount: number; duration: string
}

export function shiftCalendarMonth(month: string, delta: number): string {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('日历月份无效')
  const [year, value] = month.split('-').map(Number)
  const shifted = year * 12 + value - 1 + delta
  const nextYear = Math.floor(shifted / 12), nextMonth = shifted % 12 + 1
  if (nextYear < 1 || nextYear > 9999 || value < 1 || value > 12) throw new Error('日历月份超出范围')
  return ('0000' + nextYear).slice(-4) + '-' + ('0' + nextMonth).slice(-2)
}

function level(milliseconds: number): number {
  return milliseconds <= 0 ? 0 : milliseconds < 3600000 ? 1 : milliseconds < 3 * 3600000 ? 2 : milliseconds < 6 * 3600000 ? 3 : 4
}

export function homeOverview(events: ActivityEvent[], month = shanghaiParts(Date.now()).date.slice(0, 7), now = Date.now()) {
  const first = Date.parse(pickerTimestamp(month + '-01', '00:00'))
  const endDate = new Date(first + 8 * 3600000)
  endDate.setUTCMonth(endDate.getUTCMonth() + 1)
  const monthEnd = endDate.getTime() - 8 * 3600000
  const daysInMonth = Math.round((monthEnd - first) / DAY)
  const leading = (new Date(first + 8 * 3600000).getUTCDay() + 6) % 7
  const today = shanghaiParts(now).date
  const days = Array.from({ length: daysInMonth }, (_, index) => ({ start: first + index * DAY, milliseconds: 0, recordCount: 0 }))
  let totalMilliseconds = 0, totalRecords = 0
  for (const event of events) {
    if (event.status !== 'completed' || !event.actual.endAt) continue
    const start = Date.parse(event.actual.startAt), finish = Math.min(now, Date.parse(event.actual.endAt))
    if (finish <= start) continue
    totalRecords++; totalMilliseconds += finish - start
    if (start >= monthEnd || finish <= first) continue
    for (const day of days) {
      const milliseconds = Math.min(finish, day.start + DAY) - Math.max(start, day.start)
      if (milliseconds > 0) { day.milliseconds += milliseconds; day.recordCount++ }
    }
  }
  const blanks: CalendarDay[] = Array.from({ length: leading }, (_, index) => ({ key: 'blank-' + index, date: '', label: '',
    today: false, future: false, level: 0, recordCount: 0, duration: '' }))
  const calendar = blanks.concat(days.map((day, index) => {
    const date = month + '-' + ('0' + (index + 1)).slice(-2)
    return { key: date, date, label: String(index + 1), today: date === today, future: date > today,
      level: level(day.milliseconds), recordCount: day.recordCount, duration: day.milliseconds ? durationLabel(day.milliseconds) : '无记录' }
  }))
  return { totalRecords, totalDuration: durationLabel(totalMilliseconds), totalMilliseconds, month,
    monthLabel: Number(month.slice(0, 4)) + '年' + Number(month.slice(5)) + '月', calendar,
    monthRecords: days.reduce((sum, day) => sum + (day.recordCount > 0 ? 1 : 0), 0),
    canPrevious: month > '0001-01', canNext: month < today.slice(0, 7) }
}
