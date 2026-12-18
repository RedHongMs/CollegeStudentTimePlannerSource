import type { ActivityEvent, EventCategory } from './events'
import { EVENT_CATEGORIES, pickerTimestamp, shanghaiParts } from './events'
import { routineSyncDays, routineSyncSegments } from './routine-sync-data'

const DAY = 86400000
const MINUTE = 60000
const CIRCLE = 1440
const STEP = 30

export interface RoutinePattern {
  category: EventCategory
  activeDays: number
  segmentCount: number
  meanMinutesPerActiveDay: number
  durationStdDevMinutes: number
  typicalStartMinute: number | null
  startSpreadMinutes: number | null
}
export interface RoutinePatterns { windowDays: 7; items: RoutinePattern[] }

function circularStart(minutes: number[]): { typicalStartMinute: number | null; startSpreadMinutes: number | null } {
  const unavailable = { typicalStartMinute: null, startSpreadMinutes: null }
  if (minutes.length < 3) return unavailable
  const angles = minutes.map(value => value * 2 * Math.PI / CIRCLE)
  const x = angles.reduce((sum, angle) => sum + Math.cos(angle), 0) / angles.length
  const y = angles.reduce((sum, angle) => sum + Math.sin(angle), 0) / angles.length
  // An almost cancelling direction does not define a useful typical time.
  if (Math.sqrt(x * x + y * y) < 0.5) return unavailable
  const mean = (Math.atan2(y, x) * CIRCLE / (2 * Math.PI) + CIRCLE) % CIRCLE
  const variance = minutes.reduce((sum, value) => {
    const distance = Math.abs(value - mean)
    return sum + Math.min(distance, CIRCLE - distance) ** 2
  }, 0) / minutes.length
  return { typicalStartMinute: Math.round(mean / STEP) * STEP % CIRCLE,
    startSpreadMinutes: Math.min(720, Math.round(Math.sqrt(variance) / STEP) * STEP) }
}

/** Same normalized daily allocation as AI personal statistics, with one main segment per day. */
export function routinePatterns(events: readonly ActivityEvent[], now = Date.now()): RoutinePatterns {
  const end = Date.parse(pickerTimestamp(shanghaiParts(now).date, '00:00'))
  const start = end - 7 * DAY
  const days = routineSyncDays(events, end, start)
  const segments = routineSyncSegments(events, end, start)
  const items: RoutinePattern[] = []
  for (const { value: category } of EVENT_CATEGORIES) {
    const activeDays = days.filter(day => (day.minutesByCategory[category] ?? 0) > 0)
    if (!activeDays.length) continue
    const dates = new Set(activeDays.map(day => day.date))
    const matching = segments.filter(segment => segment.category === category && dates.has(segment.date))
    const main = new Map<string, { start: number; duration: number }>()
    for (const segment of matching) {
      const duration = segment.endAt - segment.startAt
      const current = main.get(segment.date)
      if (!current || current.duration < duration) main.set(segment.date, { start: segment.startAt, duration })
    }
    const durations = activeDays.map(day => day.minutesByCategory[category]!)
    const mean = durations.reduce((sum, value) => sum + value, 0) / durations.length
    const variance = durations.reduce((sum, value) => sum + (value - mean) ** 2, 0) / durations.length
    const starts = Array.from(main.values(), record => ((record.start - start) % DAY) / MINUTE)
    items.push({ category, activeDays: activeDays.length, segmentCount: matching.length,
      meanMinutesPerActiveDay: Math.round(mean * 100) / 100,
      durationStdDevMinutes: Math.round(Math.sqrt(variance) * 100) / 100, ...circularStart(starts) })
  }
  return { windowDays: 7, items }
}
