import { REFERENCE_DATA } from '../data/time-use-reference'
import { ACTIVITY_CATEGORIES } from './activity-categories'
import type { ActivityCategoryId } from './activity-categories'
import { COUNTRY_LABELS, REFERENCE_SOURCES, referenceActivityGroups } from './time-use-reference'

export const REFERENCE_DIMENSIONS = [
  { id: 'survey', label: '调查' },
  { id: 'country', label: '国家或地区' },
  { id: 'year', label: '年份或轮次' },
  { id: 'age', label: '年龄' }
] as const

export type ReferenceDimension = typeof REFERENCE_DIMENSIONS[number]['id']
export type ReferenceFilters = Partial<Record<ReferenceDimension, readonly string[]>>

export const REFERENCE_BROWSE_PRESETS = [
  { id: 'survey', label: '按调查' },
  { id: 'country', label: '按国家' },
  { id: 'year', label: '按年份' },
  { id: 'age', label: '按年龄' }
] as const

interface ReferenceOption {
  key: string
  label: string
}

interface ReferenceSurvey {
  key: string
  source: typeof REFERENCE_SOURCES[number]
  country: string
  countryLabel: string
  year: number
  yearLabel: string
  selections: Record<ReferenceDimension, string>
}

const SOURCE_BY_ID = new Map(REFERENCE_SOURCES.map(source => [source.id, source]))
const SURVEY_ORDER: readonly string[] = Array.from(new Set(REFERENCE_SOURCES.map(source => source.publisher)))
const UNKNOWN_AGE = SOURCE_BY_ID.get('care')!.age
const SURVEY_INDEX = new Map<string, ReferenceSurvey>()

for (const [id, country, year] of REFERENCE_DATA) {
  const identity = JSON.stringify([id, country, year])
  if (SURVEY_INDEX.has(identity)) continue

  const source = SOURCE_BY_ID.get(id)!
  const round = id === 'hetus' || id === 'hetus2020'
  const yearLabel = round ? year + ' 调查轮次' : year + ' 年'
  SURVEY_INDEX.set(identity, {
    key: identity,
    source,
    country,
    countryLabel: COUNTRY_LABELS[country] || country,
    year,
    yearLabel: id === 'ons' && year === 2026 ? yearLabel + ' 3 月' : yearLabel,
    selections: {
      survey: source.publisher,
      country,
      year: round ? year + '-round' : String(year),
      age: source.age
    }
  })
}

export function referenceMatchingSurveys(filters: ReferenceFilters = {}): ReferenceSurvey[] {
  const constraints = REFERENCE_DIMENSIONS.filter(({ id }) => filters[id]?.length)
  return Array.from(SURVEY_INDEX.values())
    .filter(survey => constraints.every(({ id }) => filters[id]!.includes(survey.selections[id])))
    .sort((a, b) => b.year - a.year || a.countryLabel.localeCompare(b.countryLabel, 'zh-CN'))
}

export function referenceOptions(dimension: ReferenceDimension, filters: ReferenceFilters = {}): ReferenceOption[] {
  const options = new Map<string, ReferenceOption>()
  for (const survey of referenceMatchingSurveys({ ...filters, [dimension]: undefined })) {
    const key = survey.selections[dimension]
    let label = key
    if (dimension === 'country') label = survey.countryLabel
    if (dimension === 'year') label = survey.year + (key.endsWith('-round') ? ' 调查轮次' : ' 年')
    options.set(key, { key, label })
  }

  return Array.from(options.values()).sort((a, b) => {
    if (dimension === 'survey') return SURVEY_ORDER.indexOf(a.key) - SURVEY_ORDER.indexOf(b.key)
    if (dimension === 'year') return b.key.localeCompare(a.key, 'zh-CN', { numeric: true })
    if (dimension === 'age' && (a.key === UNKNOWN_AGE || b.key === UNKNOWN_AGE)) {
      return Number(a.key === UNKNOWN_AGE) - Number(b.key === UNKNOWN_AGE)
    }
    return a.label.localeCompare(b.label, 'zh-CN', { numeric: true })
  })
}

type ReferenceActivity = ReturnType<typeof referenceActivityGroups>[number]['activities'][number]

interface ReferenceBrowseActivity extends ReferenceActivity {
  source: ReferenceSurvey['source']
  country: string
  countryLabel: string
  year: number
  yearLabel: string
}

export function referenceBrowseGroups(surveys: readonly ReferenceSurvey[]) {
  const activitiesByGroup = new Map<ActivityCategoryId, ReferenceBrowseActivity[]>()
  for (const survey of surveys) {
    const { source, country, countryLabel, year, yearLabel } = survey
    for (const group of referenceActivityGroups(source.id, country, year)) {
      let activities = activitiesByGroup.get(group.id)
      if (!activities) {
        activities = []
        activitiesByGroup.set(group.id, activities)
      }
      for (const activity of group.activities) {
        activities.push({
          ...activity, key: JSON.stringify([survey.key, activity.key]),
          source, country, countryLabel, year, yearLabel
        })
      }
    }
  }
  return ACTIVITY_CATEGORIES.map(({ id, label }) => ({
    id, label, activities: activitiesByGroup.get(id) || []
  })).filter(group => group.activities.length)
}
