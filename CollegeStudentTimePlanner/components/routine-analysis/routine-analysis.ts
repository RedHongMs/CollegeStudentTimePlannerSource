import type { PrivacyNotice } from '../../utils/privacy-notice'
import {
  fetchRoutineAnalysisNotice, prepareRoutineAnalysis, requestRoutineAnalysis
} from '../../utils/routine-analysis'
import type { RoutineAnalysisInputs, RoutineAnalysisReport } from '../../utils/routine-analysis'
import { routineSyncConnection } from '../../utils/routine-sync'
import { EVENT_CATEGORIES, pickerTimestamp, shanghaiParts } from '../../utils/events'

type ReportSection = { id: string; label: string; items: { id: number; text: string }[] }
const categoryLabel = (category: string) => EVENT_CATEGORIES.find(item => item.value === category)?.label || category
const minuteLabel = (minutes: number) => String(Number(minutes.toFixed(2)))
const clockLabel = (minutes: number) => ('0' + Math.floor(minutes / 60)).slice(-2) + ':' + ('0' + minutes % 60).slice(-2)

Component({
  properties: {
    includeSurvey: { type: Boolean, value: true },
    includeGroup: { type: Boolean, value: true }
  },
  data: {
    busy: false,
    error: '',
    notice: null as PrivacyNotice | null,
    inputs: null as RoutineAnalysisInputs | null,
    recordedDays: 0,
    surveyLabel: '',
    usesGroup: false,
    sampleAddress: '',
    summary: '',
    sections: [] as ReportSection[],
    categoryRows: [] as (RoutineAnalysisReport['categoryAnalysis'][number] & { label: string })[],
    regularityRows: [] as (RoutineAnalysisReport['regularityAnalysis'][number] & { label: string })[],
    referenceRows: [] as (RoutineAnalysisReport['referenceAnalysis'][number] & { label: string })[],
    evidenceExpanded: false, periodLabel: '', reportPeriod: '', coverageLabel: '', windowCoverage: '', reportContext: '', reportSurveyLabel: '',
    patternRows: [] as { category: string; label: string; activeDays: number; segmentCount: number; mean: string; deviation: string; timing: string; feature: string }[]
  },
  methods: {
    async openAnalysisNotice() {
      if (this.data.busy) return
      this.setData({ busy: true, error: '', notice: null, inputs: null })
      try {
        const { baseUrl, sampleMode } = routineSyncConnection()
        const now = Date.now()
        const inputs = prepareRoutineAnalysis(this.data.includeSurvey, this.data.includeGroup, now)
        const notice = await fetchRoutineAnalysisNotice()
        const end = Date.parse(pickerTimestamp(shanghaiParts(now).date, '00:00'))
        const patternRows = inputs.patterns.items.map(item => ({
          category: item.category, label: categoryLabel(item.category), activeDays: item.activeDays, segmentCount: item.segmentCount,
          mean: minuteLabel(item.meanMinutesPerActiveDay), deviation: minuteLabel(item.durationStdDevMinutes),
          timing: item.typicalStartMinute === null ? '时段样本不足或较分散'
            : '主要有效片段约 ' + clockLabel(item.typicalStartMinute) + ' 开始，离散约 ' + item.startSpreadMinutes + ' 分钟',
          feature: item.activeDays >= 3 ? (item.startSpreadMinutes !== null && item.startSpreadMinutes <= 60 ? '多日出现 · 主时段较集中' : '多日出现') : '有效日较少'
        }))
        this.setData({
          notice, inputs, recordedDays: inputs.personal.recordedDays,
          surveyLabel: inputs.survey?.label ?? '', usesGroup: inputs.includeGroup,
          sampleAddress: sampleMode ? baseUrl : '', evidenceExpanded: false, patternRows,
          periodLabel: shanghaiParts(end - 7 * 86400000).date + ' 至 ' + shanghaiParts(end - 1).date,
          coverageLabel: minuteLabel(inputs.personal.coverageMinutesPerDay),
          windowCoverage: (inputs.personal.coverageMinutesPerDay * inputs.personal.recordedDays / (7 * 1440) * 100).toFixed(1) + '%'
        })
      } catch (error: unknown) {
        this.setData({ error: error instanceof Error ? error.message : '无法准备 AI 分析。' })
      } finally {
        this.setData({ busy: false })
      }
    },
    cancelAnalysis() {
      if (this.data.busy) return
      this.setData({ notice: null, inputs: null, error: '' })
    },
    toggleEvidence() { this.setData({ evidenceExpanded: !this.data.evidenceExpanded }) },
    async confirmAnalysis() {
      const { busy, notice, inputs } = this.data
      if (busy || !notice || !inputs) return
      this.setData({ busy: true, error: '', notice: null, inputs: null })
      try {
        const report = await requestRoutineAnalysis(notice, inputs)
        this.showReport(report)
      } catch (error: unknown) {
        this.setData({ error: error instanceof Error ? error.message : 'AI 分析失败，请重试。' })
      } finally {
        this.setData({ busy: false })
      }
    },
    showReport(report: RoutineAnalysisReport) {
      const sections = [
        { id: 'observations', label: '作息观察', items: report.observations },
        { id: 'suggestions', label: '调整建议', items: report.suggestions },
        { id: 'limitations', label: '数据局限', items: report.limitations }
      ].filter(section => section.items.length && (section.id !== 'observations' || !report.categoryAnalysis.length)).map(section => ({
        ...section, items: section.items.map((text, id) => ({ id, text }))
      }))
      this.setData({ summary: report.summary, sections, reportPeriod: this.data.periodLabel,
        reportContext: this.data.recordedDays + ' 个有效记录日 · 有效日平均覆盖 ' + this.data.coverageLabel + ' 分钟 · 七日覆盖约 ' + this.data.windowCoverage,
        reportSurveyLabel: this.data.surveyLabel,
        categoryRows: report.categoryAnalysis.map(row => ({ ...row, label: categoryLabel(row.category) })),
        regularityRows: report.regularityAnalysis.map(row => ({ ...row, label: categoryLabel(row.category) })),
        referenceRows: report.referenceAnalysis.map(row => ({ ...row, label: row.reference === 'survey' ? '选定公开调查' : '小程序群体' })) })
    }
  }
})
