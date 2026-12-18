import { currentEventScope, loadEvents, LOCAL_EVENT_SCOPE } from '../../utils/events'
import { referenceMatchingSurveys, referenceOptions } from '../../utils/time-use-browse'
import { compareRoutine } from '../../utils/routine-comparison'
import {
  loadRoutineComparisonSelection, resolveRoutineComparisonSurvey, saveRoutineComparisonSelection
} from '../../utils/routine-comparison-selection'
import type { RoutineComparisonSelection } from '../../utils/routine-comparison-selection'

type SelectionEvent = WechatMiniprogram.CustomEvent<{ value: string | number }>
type Report = ReturnType<typeof compareRoutine>
type Row = Report['rows'][number] & {
  personalLabel: string
  personalWidth: number
  surveyWidth: number
  differenceLabel: string
}

const SURVEYS = referenceMatchingSurveys()
const COUNTRIES = referenceOptions('country')
const formatMinutes = (value: number) => String(Number(value.toFixed(1)))

Component({
  properties: {
    initialSurveyKey: { type: String, value: '' },
    compact: { type: Boolean, value: false },
    revision: { type: Number, value: 0 }
  },
  data: {
    countries: COUNTRIES,
    countryIndex: 0,
    ages: [] as ReturnType<typeof referenceOptions>,
    ageIndex: 0,
    surveyOptions: [] as string[],
    surveyIndex: 0,
    surveyKey: '',
    selectionError: '',
    recordError: '',
    report: null as Report | null,
    rows: [] as Row[],
    coverageLabel: '',
    usingSamples: false
  },
  lifetimes: {
    attached() {
      this.restoreComparison()
    }
  },
  observers: {
    revision() {
      if (this.data.surveyKey) this.refreshComparison()
    }
  },
  pageLifetimes: {
    show() {
      if (this.data.compact) this.restoreComparison()
      else if (this.data.surveyKey) this.refreshComparison()
    }
  },
  methods: {
    restoreComparison() {
      let saved: RoutineComparisonSelection | null = null
      try {
        saved = loadRoutineComparisonSelection()
        this.setData({ selectionError: '' })
      } catch {
        this.setData({ selectionError: '无法读取上次选择。' })
      }
      const fallback = SURVEYS.find(survey => survey.key === (this.data.surveyKey || this.data.initialSurveyKey))
      const initial = resolveRoutineComparisonSurvey(saved, fallback)
      if (initial) this.selectSurvey({
        country: initial.country, age: initial.source.age, surveyKey: initial.key
      }, false)
    },
    selectSurvey(preferred: RoutineComparisonSelection, persist: boolean) {
      const countryIndex = Math.max(0, COUNTRIES.findIndex(item => item.key === preferred.country))
      const country = COUNTRIES[countryIndex]?.key
      if (!country) return
      const ages = referenceOptions('age', { country: [country] })
      const ageIndex = Math.max(0, ages.findIndex(item => item.key === preferred.age))
      const age = ages[ageIndex]?.key
      if (!age) return
      const surveys = referenceMatchingSurveys({ country: [country], age: [age] })
      const surveyIndex = Math.max(0, surveys.findIndex(survey => survey.key === preferred.surveyKey))
      const survey = surveys[surveyIndex]
      if (!survey) return
      this.setData({
        countryIndex, ages, ageIndex, surveyIndex, surveyKey: survey.key,
        surveyOptions: surveys.map(item => item.yearLabel + ' · ' + item.source.publisher)
      })
      if (persist) {
        try {
          saveRoutineComparisonSelection({ country, age, surveyKey: survey.key })
          this.setData({ selectionError: '' })
        } catch {
          this.setData({ selectionError: '无法保存选择，下次打开时可能需要重新选择。' })
        }
      }
      this.refreshComparison()
    },
    changeCountry(event: SelectionEvent) {
      const option = COUNTRIES[Number(event.detail.value)]
      if (option) this.selectSurvey({ country: option.key, age: this.data.ages[this.data.ageIndex]?.key ?? '', surveyKey: '' }, true)
    },
    changeAge(event: SelectionEvent) {
      const option = this.data.ages[Number(event.detail.value)]
      if (option) this.selectSurvey({ country: COUNTRIES[this.data.countryIndex].key, age: option.key, surveyKey: '' }, true)
    },
    changeSurvey(event: SelectionEvent) {
      const country = COUNTRIES[this.data.countryIndex].key
      const age = this.data.ages[this.data.ageIndex].key
      const survey = referenceMatchingSurveys({ country: [country], age: [age] })[Number(event.detail.value)]
      if (survey) this.selectSurvey({ country, age, surveyKey: survey.key }, true)
    },
    refreshComparison() {
      const survey = SURVEYS.find(item => item.key === this.data.surveyKey)
      if (!survey) return
      try {
        const scope = currentEventScope()
        const report = compareRoutine(loadEvents(scope), survey)
        const maximum = Math.max(1, ...report.rows.map(row => Math.max(row.recordedMinutes ?? 0, row.referenceMinutes)))
        const rows = report.rows.map(row => {
          const delta = row.difference === null ? null : Number(row.difference.toFixed(1))
          return {
            ...row,
            personalLabel: row.recordedMinutes === null ? '缺少记录' : formatMinutes(row.recordedMinutes),
            personalWidth: (row.recordedMinutes ?? 0) / maximum * 100,
            surveyWidth: row.referenceMinutes / maximum * 100,
            differenceLabel: delta === null ? '' : (delta > 0 ? '+' : '') + delta + ' 分钟'
          }
        })
        const coverageLabel = formatMinutes(report.coveragePercent) + '%'
        this.setData({ report, rows, coverageLabel, usingSamples: scope !== LOCAL_EVENT_SCOPE, recordError: '' })
      } catch (error: unknown) {
        this.setData({
          report: null, rows: [], coverageLabel: '',
          recordError: error instanceof Error ? error.message : '读取本机作息失败。'
        })
      }
    },
    copySource() {
      const url = this.data.report?.reference.url
      if (url) wx.setClipboardData({ data: url })
    }
  }
})
