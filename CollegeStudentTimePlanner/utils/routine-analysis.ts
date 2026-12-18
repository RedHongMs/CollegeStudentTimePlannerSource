import type { PlannerApp } from '../app'
import { developmentSampleEvents, EVENT_CATEGORIES, loadEvents, LOCAL_EVENT_SCOPE, pickerTimestamp, shanghaiParts } from './events'
import { comparableSurveyActivities } from './routine-comparison'
import { loadRoutineComparisonSelection, resolveRoutineComparisonSurvey } from './routine-comparison-selection'
import { referenceChartLabels } from './time-use-summary'
import { routineSyncDays } from './routine-sync-data'
import { routineSyncConnection } from './routine-sync'
import type { PrivacyNotice } from './privacy-notice'
import { fetchPrivacyNotice } from './privacy-notice'
import { networkErrorMessage } from './network-error'
import { routinePatterns } from './routine-patterns'
import type { RoutinePatterns } from './routine-patterns'

const PURPOSE = 'routine_analysis'
export const ROUTINE_ANALYSIS_NOTICE_VERSION = '2026-12-18'
const DAY_MS = 86_400_000

export interface RoutineAnalysisInputs {
  personal: {
    recordedDays: number
    coverageMinutesPerDay: number
    minutesByCategory: Record<string, number>
  }
  survey?: { label: string; minutesByCategory: Record<string, number> }
  includeGroup: boolean
  patterns: RoutinePatterns
}

export interface RoutineAnalysisReport {
  schemaVersion: 2
  summary: string
  observations: string[]
  suggestions: string[]
  limitations: string[]
  categoryAnalysis: { category: string; observation: string; suggestion: string }[]
  regularityAnalysis: { category: string; observation: string }[]
  referenceAnalysis: { reference: 'survey' | 'group'; observation: string }[]
}

export async function fetchRoutineAnalysisNotice(): Promise<PrivacyNotice> {
  const notice = await fetchPrivacyNotice(routineSyncConnection().baseUrl, PURPOSE)
  if (notice.version !== ROUTINE_ANALYSIS_NOTICE_VERSION) throw new Error('AI 分析说明版本尚未就绪，请稍后重试。')
  return notice
}

export function prepareRoutineAnalysis(includeSurvey: boolean, includeGroup: boolean, now = Date.now()): RoutineAnalysisInputs {
  const { sampleMode } = routineSyncConnection()
  const today = Date.parse(pickerTimestamp(shanghaiParts(now).date, '00:00'))
  const start = today - 7 * DAY_MS
  const events = sampleMode ? developmentSampleEvents(today - 1, 7) : loadEvents(LOCAL_EVENT_SCOPE)
  const days = routineSyncDays(events, today, start)
  if (!days.length) throw new Error('近七个完整日缺少可用于分析的作息记录。')

  const minutesByCategory: Record<string, number> = {}
  const coveredHundredths = days.reduce((sum, day) => sum + Math.round(day.coverageMinutes * 100), 0)
  for (const { value: category } of EVENT_CATEGORIES) {
    const total = days.reduce((sum, day) => sum + Math.round((day.minutesByCategory[category] ?? 0) * 100), 0)
    const value = Math.round(total / days.length)
    if (!value) continue
    minutesByCategory[category] = value / 100
  }
  if (!Object.keys(minutesByCategory).length) throw new Error('已记录时长太短，请补充记录后再分析。')
  const inputs: RoutineAnalysisInputs = {
    personal: {
      recordedDays: days.length,
      coverageMinutesPerDay: Math.round(coveredHundredths / days.length) / 100,
      minutesByCategory
    },
    includeGroup, patterns: { windowDays: 7, items: routinePatterns(events, now).items.filter(item => minutesByCategory[item.category] > 0) }
  }
  if (includeSurvey) {
    const survey = resolveRoutineComparisonSurvey(loadRoutineComparisonSelection())
    if (survey) {
      const metrics = comparableSurveyActivities(survey)
      if (metrics.length) {
        const minutesByCategory: Record<string, number> = {}
        for (const metric of metrics) minutesByCategory[metric.category] = metric.minutes
        inputs.survey = { label: referenceChartLabels(survey).chartLabel, minutesByCategory }
      }
    }
  }
  return inputs
}

export async function requestRoutineAnalysis(notice: PrivacyNotice, inputs: RoutineAnalysisInputs): Promise<RoutineAnalysisReport> {
  if (notice.purpose !== PURPOSE || notice.version !== ROUTINE_ANALYSIS_NOTICE_VERSION) throw new Error('请先查看新版 AI 分析的数据说明。')
  const { baseUrl, sampleMode } = routineSyncConnection()
  const app = getApp<PlannerApp>()
  const session = await app.ensureSession()
  const consent = { purpose: PURPOSE, version: notice.version, accepted: true }
  return new Promise((resolve, reject) => {
    wx.request({
      url: baseUrl + (sampleMode ? '/api/routine-analysis-dev' : '/api/routine-analysis'),
      method: 'POST', data: { consent, ...inputs }, timeout: 60_000,
      header: { Authorization: 'Bearer ' + session.accessToken, 'content-type': 'application/json' },
      success: ({ statusCode, data }) => {
        if (statusCode !== 200) {
          if (statusCode === 401) app.invalidateSession(session.accessToken)
          const message = statusCode === 401 ? '登录已失效，请重新发起分析。'
            : statusCode === 409 ? 'AI 分析的数据说明已更新，请重新查看。'
              : statusCode === 429 ? '分析请求较多，请稍后重试。'
                : statusCode === 504 ? '模型响应超时，请稍后重试。' : 'AI 分析暂不可用，请稍后重试。'
          reject(new Error(message))
          return
        }
        const result = data as Partial<RoutineAnalysisReport> | null
        if (!validReport(result, inputs)) {
          reject(new Error('服务器返回的分析报告格式有误。'))
          return
        }
        resolve(result)
      },
      fail: error => reject(new Error(networkErrorMessage(error)))
    })
  })
}

function text(value: unknown): value is string { return typeof value === 'string' && value.trim().length > 0 && value.length <= 2000 }
function validReport(value: Partial<RoutineAnalysisReport> | null, inputs: RoutineAnalysisInputs): value is RoutineAnalysisReport {
  if (!value || value.schemaVersion !== 2 || !text(value.summary) ||
    ![value.observations, value.suggestions, value.limitations].every(items =>
      Array.isArray(items) && items.length <= 5 && items.every(text))) return false
  const categories = new Set(Object.keys(inputs.personal.minutesByCategory))
  const patterns = new Set(inputs.patterns.items.map(item => item.category as string))
  if (!Array.isArray(value.categoryAnalysis) || value.categoryAnalysis.length !== categories.size ||
    !value.categoryAnalysis.every(row => row && categories.has(row.category) && text(row.observation) && text(row.suggestion)) ||
    new Set(value.categoryAnalysis.map(row => row.category)).size !== categories.size) return false
  if (!Array.isArray(value.regularityAnalysis) || value.regularityAnalysis.length !== patterns.size ||
    !value.regularityAnalysis.every(row => row && patterns.has(row.category) && text(row.observation)) ||
    new Set(value.regularityAnalysis.map(row => row.category)).size !== patterns.size) return false
  if (!Array.isArray(value.referenceAnalysis) || value.referenceAnalysis.length > 2 ||
    !value.referenceAnalysis.every(row => row && text(row.observation) &&
      ((row.reference === 'survey' && !!inputs.survey) || (row.reference === 'group' && inputs.includeGroup))) ||
    new Set(value.referenceAnalysis.map(row => row.reference)).size !== value.referenceAnalysis.length) return false
  return true
}
