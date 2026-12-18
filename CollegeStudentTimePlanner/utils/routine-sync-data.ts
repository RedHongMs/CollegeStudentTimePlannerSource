import type { ActivityEvent, EventCategory } from './events'
import { pickerTimestamp, shanghaiParts } from './events'

const DAY_MS = 86_400_000
const MINUTE_MS = 60_000

export interface RoutineSyncDay {
  date: string
  coverageMinutes: number
  minutesByCategory: Partial<Record<EventCategory, number>>
}
export interface RoutineSyncSegment { date: string; category: EventCategory; startAt: number; endAt: number }

export function routineSyncSegments(events: readonly ActivityEvent[], now = Date.now(), from = -Infinity): RoutineSyncSegment[] {
  type Change = { at: number; category: EventCategory; delta: number }
  const days = new Map<number, Change[]>()

  for (const event of events) {
    if (event.status !== 'completed' || !event.actual.endAt) continue
    const start = Math.max(from, Date.parse(event.actual.startAt))
    const end = Math.min(now, Date.parse(event.actual.endAt))
    if (!(start < end)) continue
    const firstDay = Date.parse(pickerTimestamp(shanghaiParts(start).date, '00:00'))

    for (let day = firstDay; day < end; day += DAY_MS) {
      const changes = days.get(day) ?? []
      changes.push(
        { at: Math.max(day, start), category: event.category, delta: 1 },
        { at: Math.min(day + DAY_MS, end), category: event.category, delta: -1 }
      )
      days.set(day, changes)
    }
  }

  const segments: RoutineSyncSegment[] = []
  for (const [start, changes] of Array.from(days).sort(([a], [b]) => a - b)) {
    changes.sort((a, b) => a.at - b.at)

    const active = new Map<EventCategory, number>()
    let previous = start
    for (const { at, category, delta } of changes) {
      if (at > previous && active.size === 1) {
        const [current] = active.keys()
        const date = shanghaiParts(start).date
        const last = segments[segments.length - 1]
        if (last && last.date === date && last.category === current && last.endAt === previous) last.endAt = at
        else segments.push({ date, category: current, startAt: previous, endAt: at })
      }
      const count = (active.get(category) ?? 0) + delta
      if (count) active.set(category, count)
      else active.delete(category)
      previous = at
    }

  }
  return segments
}

export function routineSyncDays(events: readonly ActivityEvent[], now = Date.now(), from = -Infinity): RoutineSyncDay[] {
  const days = new Map<string, Map<EventCategory, number>>()
  for (const segment of routineSyncSegments(events, now, from)) {
    const durations = days.get(segment.date) ?? new Map<EventCategory, number>()
    durations.set(segment.category, (durations.get(segment.category) ?? 0) + segment.endAt - segment.startAt)
    days.set(segment.date, durations)
  }
  const snapshot: RoutineSyncDay[] = []
  for (const [date, durations] of days) {
    let coverage = 0
    const minutesByCategory: RoutineSyncDay['minutesByCategory'] = {}
    for (const [category, duration] of durations) {
      const hundredths = Math.floor(duration * 100 / MINUTE_MS)
      if (!hundredths) continue
      coverage += hundredths
      minutesByCategory[category] = hundredths / 100
    }
    if (coverage) snapshot.push({ date, coverageMinutes: coverage / 100, minutesByCategory })
  }
  return snapshot
}
