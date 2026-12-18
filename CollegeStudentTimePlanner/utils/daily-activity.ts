import type { ActivityEvent } from './events'
import { durationLabel, EVENT_CATEGORIES, pickerTimestamp, shanghaiParts } from './events'

const DAY_MS = 86400000

function localDateTime(milliseconds: number): string {
  const { date, time } = shanghaiParts(milliseconds)
  return date + ' ' + time
}

export function summarizeDay(events: ActivityEvent[], date: string, now = Date.now()) {
  const dayStart = Date.parse(pickerTimestamp(date, '00:00'))
  const dayEnd = dayStart + DAY_MS
  const intervals = []
  for (const event of events) {
    if (event.status !== 'completed' || !event.actual.endAt) continue
    const originalStart = Date.parse(event.actual.startAt)
    const originalEnd = Date.parse(event.actual.endAt)
    const start = Math.max(dayStart, originalStart)
    const end = Math.min(dayEnd, originalEnd, now)
    if (start >= end) continue
    intervals.push({ event, start, end, originalStart, originalEnd, overlaps: false })
  }
  intervals.sort((left, right) => left.start - right.start || left.end - right.end)

  let total = 0
  let covered = 0
  let coverageEnd = dayStart
  let latestEnding = -1
  for (const [index, interval] of intervals.entries()) {
    total += interval.end - interval.start
    if (interval.start < coverageEnd) {
      interval.overlaps = true
      intervals[latestEnding].overlaps = true
    }
    covered += Math.max(0, interval.end - Math.max(interval.start, coverageEnd))
    if (interval.end > coverageEnd) {
      coverageEnd = interval.end
      latestEnding = index
    }
  }

  const rows = intervals.map(({ event, start, end, originalStart, originalEnd, overlaps }) => ({
    id: event.eventId,
    title: event.title,
    categoryKey: event.category,
    category: EVENT_CATEGORIES.find(category => category.value === event.category)!.label,
    milliseconds: end - start,
    duration: durationLabel(end - start),
    start: shanghaiParts(start).time,
    end: end === dayEnd ? '24:00' : shanghaiParts(end).time,
    originalRange: start === originalStart && end === originalEnd ? ''
      : localDateTime(originalStart) + ' → ' + localDateTime(originalEnd),
    note: event.note || '',
    overlaps
  }))
  return {
    totalDuration: durationLabel(total),
    coveredDuration: durationLabel(covered),
    overlapCount: rows.filter(row => row.overlaps).length,
    rows
  }
}

type Day = ReturnType<typeof summarizeDay>
type ComparisonRow = { key: string; label: string; current: string; other: string; difference: string; direction: string }

function compareTotals(current: Day, other: Day, byActivity: boolean): ComparisonRow[] {
  type Total = { label: string; milliseconds: number }
  const collect = (day: Day) => {
    const totals = new Map<string, Total>()
    for (const row of day.rows) {
      const key = byActivity ? JSON.stringify([row.title, row.categoryKey]) : row.categoryKey
      const total = totals.get(key)
      if (total) total.milliseconds += row.milliseconds
      else totals.set(key, {
        label: byActivity ? row.title + ' · ' + row.category : row.category,
        milliseconds: row.milliseconds
      })
    }
    return totals
  }
  const a = collect(current)
  const b = collect(other)
  const keys = byActivity ? Array.from(a.keys()).filter(key => b.has(key))
    : EVENT_CATEGORIES.map(category => category.value).filter(key => a.has(key) || b.has(key))

  return keys.map(key => {
    const left = a.get(key)
    const right = b.get(key)
    const leftTime = left?.milliseconds ?? 0
    const rightTime = right?.milliseconds ?? 0
    const delta = leftTime - rightTime
    const distance = Math.abs(delta)
    return {
      key,
      label: (left ?? right)!.label,
      current: left ? durationLabel(leftTime) : '无记录',
      other: right ? durationLabel(rightTime) : '无记录',
      difference: distance ? (delta > 0 ? '多 ' : '少 ') +
        (distance < 1000 ? '不到 1 秒' : durationLabel(distance)) : '持平',
      direction: delta === 0 ? 'same' : delta > 0 ? 'more' : 'less',
      distance
    }
  }).sort((left, right) => right.distance - left.distance)
}

export function compareDays(current: Day, other: Day) {
  return {
    categories: compareTotals(current, other, false),
    activities: compareTotals(current, other, true)
  }
}
