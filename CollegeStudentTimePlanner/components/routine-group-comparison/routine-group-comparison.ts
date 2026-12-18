import { currentEventScope, EVENT_CATEGORIES, loadEvents, LOCAL_EVENT_SCOPE } from '../../utils/events'
import { ACTIVITY_CATEGORIES } from '../../utils/activity-categories'
import { comparableSurveyActivities } from '../../utils/routine-comparison'
import { loadRoutineComparisonSelection, resolveRoutineComparisonSurvey } from '../../utils/routine-comparison-selection'
import { fetchRoutineSyncSummary, routineSyncConnection } from '../../utils/routine-sync'
import type { RoutineSyncSummary } from '../../utils/routine-sync'
import { routineSyncDays } from '../../utils/routine-sync-data'
import { referenceChartLabels } from '../../utils/time-use-summary'

type SeriesKind = 'personal' | 'survey' | 'group'
type Series = { kind: SeriesKind; label: string; value: string; width: number }
type Surveys = ReturnType<typeof comparableSurveyActivities>

Component({
  properties: {
    showSurvey: { type: Boolean, value: false },
    showGroup: { type: Boolean, value: false },
    revision: { type: Number, value: 0 }
  },
  data: {
    loading: false,
    groupError: '',
    recordError: '',
    surveyError: '',
    surveyLabel: '',
    summary: null as RoutineSyncSummary | null,
    rows: [] as { category: string; label: string; original: string; series: Series[] }[],
    recordedDays: 0,
    usingSamples: false,
    developmentGroup: false
  },
  lifetimes: {
    attached() {
      this.refreshComparison()
    }
  },
  observers: {
    'showSurvey, showGroup, revision'() {
      this.refreshComparison()
    }
  },
  pageLifetimes: {
    show() {
      this.refreshComparison()
    }
  },
  methods: {
    refreshComparison() {
      this.updateRows()
      if (this.data.showGroup) void this.refreshGroup()
    },
    async refreshGroup() {
      if (this.data.loading || !this.data.showGroup) return
      this.setData({ loading: true, groupError: '' })
      try {
        const { sampleMode } = routineSyncConnection()
        const summary = await fetchRoutineSyncSummary()
        this.setData({ summary, developmentGroup: sampleMode })
      } catch (error: unknown) {
        this.setData({ summary: null, groupError: error instanceof Error ? error.message : '无法加载群体作息对比。' })
      } finally {
        this.setData({ loading: false })
        this.updateRows()
      }
    },
    updateRows() {
      const group = new Map(this.data.showGroup ? this.data.summary?.rows.map(row => [row.category, row.minutesPerDay]) : [])
      let surveyRows: Surveys = []
      let surveyLabel = ''
      let surveyError = ''
      if (this.data.showSurvey) {
        try {
          const survey = resolveRoutineComparisonSurvey(loadRoutineComparisonSelection())
          if (survey) {
            surveyRows = comparableSurveyActivities(survey)
            surveyLabel = referenceChartLabels(survey).chartLabel
          }
        } catch {
          surveyError = '无法读取公开调查的参照设置。'
        }
      }
      const surveyByCategory = new Map(surveyRows.map(row => [row.category, row]))
      let recordedDays = 0
      let usingSamples = false
      let recordError = ''
      const totals = new Map<string, number>()
      try {
        const scope = currentEventScope()
        usingSamples = scope !== LOCAL_EVENT_SCOPE
        const days = routineSyncDays(loadEvents(scope))
        recordedDays = days.length
        for (const day of days) {
          for (const { value } of EVENT_CATEGORIES) {
            totals.set(value, (totals.get(value) ?? 0) + (day.minutesByCategory[value] ?? 0))
          }
        }
        totals.set('work_study', (totals.get('work') ?? 0) + (totals.get('education') ?? 0))
      } catch (error: unknown) {
        recordError = error instanceof Error ? error.message : '无法读取本机记录。'
      }
      const values = ACTIVITY_CATEGORIES.filter(({ id }) => surveyByCategory.has(id) || group.has(id))
        .map(({ id, label }) => {
          const reference = surveyByCategory.get(id)
          const series: { kind: SeriesKind; label: string; minutes: number | null }[] = [
            { kind: 'personal', label: '我已记录', minutes: recordedDays ? (totals.get(id) ?? 0) / recordedDays : null }
          ]
          if (reference) series.push({ kind: 'survey', label: '公开调查', minutes: reference.minutes })
          const groupMinutes = group.get(id)
          if (groupMinutes !== undefined) series.push({
            kind: 'group', label: this.data.developmentGroup ? '开发样例' : '小程序群体', minutes: groupMinutes
          })
          const original = reference ? reference.label + (reference.flag ? ' · ' + reference.flag : '') : ''
          return { category: id, label, original, series }
        })
      let maximum = 1
      for (const row of values) {
        for (const item of row.series) maximum = Math.max(maximum, item.minutes ?? 0)
      }
      const rows = values.map(row => ({
        ...row,
        series: row.series.map(({ kind, label, minutes }) => ({
          kind, label, value: minutes === null ? '缺少记录' : String(Number(minutes.toFixed(1))),
          width: (minutes ?? 0) / maximum * 100
        }))
      }))
      this.setData({ rows, recordedDays, usingSamples, recordError, surveyError, surveyLabel })
    }
  }
})
