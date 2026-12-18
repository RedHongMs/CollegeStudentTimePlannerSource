import { referenceMatchingSurveys, referenceOptions } from './time-use-browse'
import { ensureLocalWritesAllowed, notifyLocalChange } from './local-changes'

const STORAGE_KEY = 'routine-comparison:selection:v1'
const ENABLED_KEY = 'routine-comparison:enabled:v1'
const GROUP_ENABLED_KEY = 'routine-comparison:group-enabled:v1'
type Survey = ReturnType<typeof referenceMatchingSurveys>[number]

export interface RoutineComparisonSelection {
  country: string
  age: string
  surveyKey: string
}

export function loadRoutineComparisonSelection(): RoutineComparisonSelection | null {
  const saved: unknown = wx.getStorageSync(STORAGE_KEY)
  if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return null

  const { country, age, surveyKey } = saved as Record<string, unknown>
  if (typeof country !== 'string' || !country || typeof age !== 'string' || !age ||
      typeof surveyKey !== 'string' || !surveyKey) return null
  return { country, age, surveyKey }
}

export function saveRoutineComparisonSelection({ country, age, surveyKey }: RoutineComparisonSelection): void {
  ensureLocalWritesAllowed()
  wx.setStorageSync(STORAGE_KEY, { country, age, surveyKey })
  notifyLocalChange('preferences')
}

export function loadRoutineComparisonEnabled(): boolean {
  return wx.getStorageSync(ENABLED_KEY) === true
}

export function saveRoutineComparisonEnabled(enabled: boolean): void {
  ensureLocalWritesAllowed()
  wx.setStorageSync(ENABLED_KEY, enabled)
  notifyLocalChange('preferences')
}

export function loadRoutineGroupComparisonEnabled(): boolean {
  return wx.getStorageSync(GROUP_ENABLED_KEY) === true
}

export function saveRoutineGroupComparisonEnabled(enabled: boolean): void {
  ensureLocalWritesAllowed()
  wx.setStorageSync(GROUP_ENABLED_KEY, enabled)
  notifyLocalChange('preferences')
}

export function resolveRoutineComparisonSurvey(
  preferred: RoutineComparisonSelection | null,
  fallback?: Survey
): Survey | undefined {
  if (preferred) {
    const country = [preferred.country]
    const ages = referenceOptions('age', { country })
    const age = ages.find(option => option.key === preferred.age) ?? ages[0]
    if (age) {
      const surveys = referenceMatchingSurveys({ country, age: [age.key] })
      return surveys.find(survey => survey.key === preferred.surveyKey) ?? surveys[0]
    }
  }

  if (fallback) return fallback
  const surveys = referenceMatchingSurveys()
  return surveys.find(survey => survey.source.id === 'china') ?? surveys[0]
}
