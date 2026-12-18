import type { ActivityEvent, EventCategory } from './events'
import { pickerTimestamp, shanghaiParts } from './events'
import type { referenceMatchingSurveys } from './time-use-browse'
import { referenceChart, referenceChartLabels } from './time-use-summary'

type Survey = ReturnType<typeof referenceMatchingSurveys>[number]
type Interval = { start: number; end: number }
type Assessment = 'above' | 'below' | 'same' | 'incomplete' | 'missing' | 'overlap'

const DAY_MS = 86_400_000
const MINUTE_MS = 60_000
const DAYS = 7

// Chart categories also contain narrower and broader activities. Use only selected
// original indicators with a reasonably close scope and keep their original labels.
const COMPARABLE_CODES: Partial<Record<Survey['source']['id'], readonly string[]>> = {
  china: ['CN_SLEEP', 'CN_MEALS', 'CN_TRAVEL', 'CN_WORK', 'CN_STUDY', 'CN_EXERCISE'],
  korea10: ['KR_SLEEP', 'KR_MEALS', 'KR_WORK', 'KR_STUDY', 'KR_TRAVEL', 'KR_SPORTS'],
  korea20: ['KR_SLEEP', 'KR_MEALS', 'KR_WORK', 'KR_STUDY', 'KR_TRAVEL', 'KR_SPORTS'],
  hetus: ['AC01', 'AC02', 'AC2', 'AC3'],
  hetus2020: ['AC01', 'AC021', 'AC1', 'AC2'],
  abs: ['ABS_SLEEP', 'ABS_MEALS', 'ABS_EDUCATION', 'ABS_WORK', 'ABS_EXERCISE'],
  abs15: ['ABS_SLEEP', 'ABS_MEALS', 'ABS_EDUCATION', 'ABS_WORK', 'ABS_EXERCISE'],
  ons: ['ONS_SLEEP', 'ONS_TRAVEL', 'ONS_EDUCATION'],
  destatis: ['DE_WORK', 'DE_EDUCATION', 'DE_HOUSEHOLD'],
  oecd: ['PAW']
}

export function comparableSurveyActivities(survey: Survey) {
  const codes = new Set(COMPARABLE_CODES[survey.source.id] ?? [])
  return referenceChart(survey).bars.filter(bar => codes.has(bar.key))
}

function unionDuration(intervals: readonly Interval[]): number {
  let end = -Infinity
  let total = 0
  for (const interval of intervals) {
    total += Math.max(0, interval.end - Math.max(interval.start, end))
    end = Math.max(end, interval.end)
  }
  return total
}

const minutesPerDay = (milliseconds: number) => milliseconds / MINUTE_MS / DAYS

function describe(label: string, assessment: Assessment, difference: number | null, unrecordedMinutes: number) {
  if (assessment === 'missing') return label + '缺少记录。'
  if (assessment === 'overlap') return label + '的差值仅供查看，本周记录存在跨类别重叠。'
  if (assessment === 'incomplete') return label + '记录未覆盖部分时段，暂无法判断高低。'
  if (assessment === 'same') return label + '与调查日均接近。'
  const amount = Math.abs(difference!)
  if (assessment === 'below' && unrecordedMinutes > 0) {
    const lowerDifference = Math.floor((amount - unrecordedMinutes) * 10) / 10
    return label + '即使计入全部未记录时段，日均仍至少少 ' + lowerDifference + ' 分钟。'
  }
  const minutes = amount < 1 ? '不到 1' : String(Math.round(amount))
  if (assessment === 'above') return label + '已记日均多 ' + minutes + ' 分钟。'
  return label + '日均少 ' + minutes + ' 分钟。'
}

/** Compare recorded daily minutes across the previous seven complete Shanghai calendar days. */
export function compareRoutine(events: readonly ActivityEvent[], survey: Survey, now = Date.now()) {
  const end = Date.parse(pickerTimestamp(shanghaiParts(now).date, '00:00'))
  const start = end - DAYS * DAY_MS
  const intervals = events
    .filter(event => event.status === 'completed' && event.actual.endAt)
    .map(event => ({
      category: event.category,
      start: Math.max(start, Date.parse(event.actual.startAt)),
      end: Math.min(end, Date.parse(event.actual.endAt!))
    }))
    .filter(interval => interval.start < interval.end)
    .sort((a, b) => a.start - b.start)
  const recordedDays = new Set<number>()
  const byCategory = new Map<EventCategory, Interval[]>()
  for (const interval of intervals) {
    const category = byCategory.get(interval.category)
    if (category) category.push(interval)
    else byCategory.set(interval.category, [interval])

    const first = Math.floor((interval.start - start) / DAY_MS)
    for (let day = first; start + day * DAY_MS < interval.end; day++) recordedDays.add(day)
  }
  const covered = unionDuration(intervals)
  const missing = DAYS * DAY_MS - covered
  const unrecordedMinutesPerDay = minutesPerDay(missing)
  const groupedTime = Array.from(byCategory.values()).reduce((total, category) => total + unionDuration(category), 0)
  const overlap = groupedTime > covered
  const rows = comparableSurveyActivities(survey).map(bar => {
    const matching = bar.category === 'work_study'
      ? intervals.filter(interval => interval.category === 'work' || interval.category === 'education')
      : byCategory.get(bar.category) ?? []
    const duration = unionDuration(matching)
    const observed = duration > 0 || missing === 0
    const recordedMinutes = observed ? minutesPerDay(duration) : null
    const possibleUpperMinutes = overlap ? null : minutesPerDay(duration + missing)
    const difference = recordedMinutes === null ? null : recordedMinutes - bar.minutes
    let assessment: Assessment = 'incomplete'
    if (difference === null) assessment = 'missing'
    else if (overlap) assessment = 'overlap'
    else if (difference >= 0.5) assessment = 'above'
    else if (possibleUpperMinutes !== null && possibleUpperMinutes <= bar.minutes - 0.5) assessment = 'below'
    else if (missing === 0) assessment = 'same'
    return {
      key: bar.key, category: bar.category, label: bar.categoryLabel,
      referenceLabel: bar.label, referenceMinutes: bar.minutes, flag: bar.flag,
      recordedMinutes, possibleUpperMinutes, difference, assessment,
      text: describe(bar.categoryLabel, assessment, difference, unrecordedMinutesPerDay)
    }
  })
  const highlights = rows.filter(row => row.assessment === 'above' || row.assessment === 'below')
    .sort((a, b) => Math.abs(b.difference!) - Math.abs(a.difference!)).slice(0, 2).map(row => row.text)
  if (!rows.length) highlights.push('所选调查没有已核对口径的活动指标。')
  else if (!recordedDays.size) highlights.push('近七个完整日没有已结束的活动记录。')
  else if (overlap) highlights.push('记录存在跨类别时间重叠，请核对同一时段的分类。')
  else if (!highlights.length && missing > 0) highlights.push('仍有未记录时段，当前差值不足以判断高低。')
  else if (!highlights.length) highlights.push('已对照的分类日均与所选调查接近。')

  return {
    firstDate: shanghaiParts(start).date, lastDate: shanghaiParts(end - 1).date, windowDays: DAYS,
    recordedDays: recordedDays.size, coveragePercent: 100 * covered / (DAYS * DAY_MS),
    unrecordedMinutesPerDay, hasCrossCategoryOverlap: overlap,
    reference: {
      ...referenceChartLabels(survey), source: survey.source.publisher, url: survey.source.url, scope: survey.source.scope
    },
    rows, highlights
  }
}
