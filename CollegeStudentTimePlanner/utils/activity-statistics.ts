import type { ActivityEvent, EventCategory } from './events'
import { durationLabel, EVENT_CATEGORIES, pickerTimestamp, shanghaiParts } from './events'

const DAY_MS = 24 * 60 * 60 * 1000
export type StatisticsPeriod = 'today' | 'week'
const CATEGORY_COLORS: Record<EventCategory, string> = {
  leisure: '#b96846', personal: '#b38b30', sleep: '#617a99', other: '#85698e',
  meals: '#c08234', education: '#528662', work: '#42677e', household: '#987548',
  exercise: '#4d8c80', travel: '#648db5', health: '#a96376', social: '#7e669e',
  unpaid_work: '#727f46'
}

function studyAndSleep(days: { categoryTimes: Map<EventCategory, number> }[]) {
  // 日期缺少任一类记录时，不能把缺失时间当作零。
  const pairs = days.map(({ categoryTimes }) => ({
    sleep: categoryTimes.get('sleep') ?? 0,
    study: categoryTimes.get('education') ?? 0
  })).filter(pair => pair.sleep > 0 && pair.study > 0)
  if (pairs.length < 5) {
    return '睡眠与学习有 ' + pairs.length + ' 天同时有记录，至少需要 5 天才计算相关性。'
  }

  const meanSleep = pairs.reduce((sum, pair) => sum + pair.sleep, 0) / pairs.length
  const meanStudy = pairs.reduce((sum, pair) => sum + pair.study, 0) / pairs.length
  let sleepVariance = 0
  let studyVariance = 0
  let covariance = 0
  for (const pair of pairs) {
    const sleep = pair.sleep - meanSleep
    const study = pair.study - meanStudy
    sleepVariance += sleep ** 2
    studyVariance += study ** 2
    covariance += sleep * study
  }
  if (!sleepVariance || !studyVariance) {
    return '睡眠与学习有 ' + pairs.length + ' 天同时有记录，其中一项时长没有变化，无法计算相关性。'
  }

  const coefficient = Math.max(-1, Math.min(1, covariance / Math.sqrt(sleepVariance * studyVariance)))
  const trend = coefficient >= 0.3 ? '两项时长倾向同向变化'
    : coefficient <= -0.3 ? '两项时长倾向反向变化' : '线性关系较弱'
  return '在同时记录睡眠与学习的 ' + pairs.length + ' 天中，同日时长的相关系数为 ' +
    coefficient.toFixed(2) + '，' + trend + '。'
}

export function summarizeActivity(events: ActivityEvent[], period: StatisticsPeriod, now = Date.now()) {
  const today = Date.parse(pickerTimestamp(shanghaiParts(now).date, '00:00'))
  const dayCount = period === 'week' ? 7 : 1
  const startAt = today - (dayCount - 1) * DAY_MS
  const days = Array.from({ length: dayCount }, (_, index) => ({
    startAt: startAt + index * DAY_MS,
    milliseconds: 0,
    categoryTimes: new Map<EventCategory, number>()
  }))
  const categoryTotals = new Map<EventCategory, number>()
  const categoryCounts = new Map<EventCategory, number>()
  let total = 0
  let recordCount = 0

  for (const event of events) {
    if (event.status !== 'completed' || !event.actual.endAt) continue
    const start = Math.max(startAt, Date.parse(event.actual.startAt))
    const end = Math.min(now, Date.parse(event.actual.endAt))
    if (end <= start) continue

    const milliseconds = end - start
    total += milliseconds
    recordCount++
    categoryTotals.set(event.category, (categoryTotals.get(event.category) ?? 0) + milliseconds)
    categoryCounts.set(event.category, (categoryCounts.get(event.category) ?? 0) + 1)
    for (const day of days) {
      const duration = Math.min(end, day.startAt + DAY_MS) - Math.max(start, day.startAt)
      if (duration <= 0) continue
      day.milliseconds += duration
      day.categoryTimes.set(event.category, (day.categoryTimes.get(event.category) ?? 0) + duration)
    }
  }

  const longestDay = Math.max(...days.map(day => day.milliseconds))
  const ranked = EVENT_CATEGORIES.map(category => ({
    ...category,
    milliseconds: categoryTotals.get(category.value) ?? 0,
    count: categoryCounts.get(category.value) ?? 0
  })).filter(category => category.milliseconds > 0)
    .sort((left, right) => right.milliseconds - left.milliseconds)
  const categories = ranked.map(category => {
    const share = category.milliseconds / total * 100
    return {
      key: category.value,
      label: category.label,
      color: CATEGORY_COLORS[category.value],
      duration: durationLabel(category.milliseconds),
      share,
      percent: share < 0.05 ? '<0.1%' : Number(share.toFixed(1)) + '%'
    }
  })
  const summary: string[] = []
  if (ranked.length) {
    const top = ranked[0]
    const mostTime = ranked.filter(category => category.milliseconds === top.milliseconds)
      .map(category => category.label)
    const topCount = Math.max(...ranked.map(category => category.count))
    const mostRecords = ranked.filter(category => category.count === topCount)
      .map(category => category.label)
    summary.push('耗时最多：' + mostTime.join('、') + '，' +
      (mostTime.length > 1 ? '各 ' : '') + durationLabel(top.milliseconds) + '。')
    summary.push('记录最多：' + mostRecords.join('、') + '，' +
      (mostRecords.length > 1 ? '各 ' : '') + topCount + ' 条。')

    const study = categoryTotals.get('education') ?? 0
    const leisure = categoryTotals.get('leisure') ?? 0
    if (study && leisure) {
      summary.push('学习累计 ' + durationLabel(study) + '，休闲累计 ' + durationLabel(leisure) + '。')
    }
    if (period === 'week') {
      summary.push(studyAndSleep(days.slice(0, -1)))
    }
  }

  const firstDate = shanghaiParts(startAt).date
  const lastDate = shanghaiParts(today).date
  return {
    dateRange: dayCount === 1 ? lastDate : firstDate + ' 至 ' + lastDate,
    recordCount,
    totalDuration: durationLabel(total),
    categories,
    summary,
    days: days.map(day => ({
      fullDate: shanghaiParts(day.startAt).date,
      date: shanghaiParts(day.startAt).date.slice(5),
      duration: day.milliseconds ? durationLabel(day.milliseconds) : '无记录',
      width: longestDay ? day.milliseconds / longestDay * 100 : 0
    }))
  }
}
