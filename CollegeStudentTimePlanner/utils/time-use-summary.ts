import { REFERENCE_DATA } from '../data/time-use-reference'
import { ACTIVITY_CATEGORIES, SURVEY_ACTIVITY_CATEGORIES } from './activity-categories'
import { ACTIVITY_LABELS } from './time-use-reference'
import type { referenceMatchingSurveys } from './time-use-browse'

type Survey = ReturnType<typeof referenceMatchingSurveys>[number]
type Observation = typeof REFERENCE_DATA[number]

const MINUTES_PER_DAY = 1440
const CATEGORY_LABELS = new Map(ACTIVITY_CATEGORIES.map(({ id, label }) => [id, label]))
const SEX_LABELS: Record<string, string> = { All: '全体', Women: '女性', Men: '男性' }
const RESIDENCE_LABELS: Record<string, string> = { Urban: '城市', Rural: '农村' }

const OBSERVATIONS_BY_SURVEY = new Map<string, Observation[]>()
for (const row of REFERENCE_DATA) {
  const key = JSON.stringify(row.slice(0, 3))
  const rows = OBSERVATIONS_BY_SURVEY.get(key)
  if (rows) rows.push(row)
  else OBSERVATIONS_BY_SURVEY.set(key, [row])
}

// China NBS Communiqué No. 2, main activity domains. Korea Time Use Survey, Tables 1-2 and 2-1.
const CHINA_DAY = [
  { label: '个人生理必需活动', minutes: 747 },
  { label: '有酬劳动', minutes: 207 },
  { label: '无酬劳动', minutes: 125 },
  { label: '个人自由支配活动', minutes: 204 },
  { label: '学习培训', minutes: 107 },
  { label: '交通活动', minutes: 50 }
]
const KOREA_DAY = [
  { label: '必要活动', national: 692, youngAdults: 694 },
  { label: '义务活动', national: 440, youngAdults: 450 },
  { label: '休闲活动', national: 308, youngAdults: 296 }
]
const ABS_DAY_CODES = ['ABS_SLEEP', 'ABS_MEALS', 'ABS_WORK', 'ABS_EDUCATION', 'ABS_UNPAID', 'ABS_FREE']

// Select disjoint activities within each source. For example, HETUS leisure includes
// sport and ABS free time includes games. Those subitems remain visible in the bars and details.
const PIE_CODES: Partial<Record<Survey['source']['id'], readonly string[]>> = {
  hetus: ['AC01', 'AC02', 'AC2', 'AC3', 'AC4-8', 'AC913', 'AC9B'],
  hetus2020: ['AC01', 'AC021', 'AC1', 'AC2', 'AC3_713', 'AC4-8_998_X_713', 'AC910', 'AC920'],
  oecd: ['PCA', 'PAW', 'UPW', 'LEI', 'OTH'],
  ons: [
    'ONS_SLEEP', 'ONS_PERSONAL', 'ONS_TRAVEL', 'ONS_WORK_AWAY', 'ONS_WORK_HOME',
    'ONS_EDUCATION', 'ONS_CHILDCARE', 'ONS_ADULT_CARE', 'ONS_HOUSEHOLD', 'ONS_DIY',
    'ONS_VOLUNTEER', 'ONS_LEISURE', 'ONS_EXERCISE', 'ONS_DEVICE', 'ONS_OTHER'
  ],
  abs: ABS_DAY_CODES,
  abs15: ABS_DAY_CODES,
  destatis: [
    'DE_PERSONAL', 'DE_WORK', 'DE_EDUCATION', 'DE_HOUSEHOLD', 'DE_COMMUNITY',
    'DE_LEISURE', 'DE_SPORT', 'DE_MEDIA', 'DE_TRAVEL'
  ],
  leisure: ['leisure'],
  care: ['care']
}

interface PiePart {
  key: string
  label: string
  minutes: number
  flag: string
  kind: 'observed' | 'uncovered'
}

function chartCohort(survey: Survey) {
  const rows = OBSERVATIONS_BY_SURVEY.get(survey.key) ?? []
  // Prefer the combined population. Series published by sex or residence use one explicit group.
  const sample = rows.find(row => row[4] === 'All' && !row[5]) ?? rows[0]
  const cohortRows = sample ? rows.filter(row => row[4] === sample[4] && row[5] === sample[5]) : []
  const cohortLabel = sample
    ? [survey.source.age, SEX_LABELS[sample[4]], RESIDENCE_LABELS[sample[5]]].filter(Boolean).join(' · ')
    : survey.source.age
  return { rows: cohortRows, cohortLabel }
}

export function referenceOverview(surveys: readonly Survey[]) {
  const years = surveys.map(survey => survey.year)
  return {
    surveyCount: surveys.length,
    countryCount: new Set(surveys.map(survey => survey.country)).size,
    minYear: years.length ? Math.min(...years) : null,
    maxYear: years.length ? Math.max(...years) : null
  }
}

export function referenceChartLabels(survey: Survey) {
  const { cohortLabel } = chartCohort(survey)
  const chartLabel = [survey.countryLabel, survey.yearLabel, cohortLabel, survey.source.publisher].join(' · ')
  return { cohortLabel, chartLabel }
}

function dailyParts(survey: Survey, rows: readonly Observation[]): PiePart[] {
  if (survey.source.id === 'china' && survey.year === 2024) {
    return CHINA_DAY.map((part, index) => ({ ...part, key: String(index), flag: '', kind: 'observed' }))
  }
  if (survey.year === 2024 && (survey.source.id === 'korea10' || survey.source.id === 'korea20')) {
    return KOREA_DAY.map(({ label, national, youngAdults }, index) => ({
      key: String(index), label, minutes: survey.source.id === 'korea10' ? national : youngAdults,
      flag: '', kind: 'observed'
    }))
  }

  const byCode = new Map(rows.map(row => [row[3], row]))
  const parts: PiePart[] = []
  for (const code of PIE_CODES[survey.source.id] ?? []) {
    const row = byCode.get(code)
    if (row) parts.push({ key: code, label: ACTIVITY_LABELS[code], minutes: row[6], flag: row[7] ?? '', kind: 'observed' })
  }
  return parts
}

export function referenceChart(survey: Survey) {
  const { rows } = chartCohort(survey)
  const bars = rows.map(([, , , key, , , minutes, flag]) => {
    const category = SURVEY_ACTIVITY_CATEGORIES[key]
    return {
      key, label: ACTIVITY_LABELS[key], minutes, category,
      categoryLabel: CATEGORY_LABELS.get(category)!, flag: flag ?? ''
    }
  }).sort((a, b) => b.minutes - a.minutes)

  const parts = dailyParts(survey, rows)
  const total = parts.reduce((sum, part) => sum + part.minutes, 0)
  const gap = Number((MINUTES_PER_DAY - total).toFixed(2))
  if (parts.length) {
    const included = new Set(parts.map(part => part.key))
    for (const bar of bars) {
      // Keep reported zeroes in the legend even if the item is a subcategory.
      if (bar.minutes === 0 && !included.has(bar.key)) {
        parts.push({ key: bar.key, label: bar.label, minutes: 0, flag: bar.flag, kind: 'observed' })
      }
    }
  }
  // Treat small differences in official full-day tables as rounding.
  const fullDay = ['china', 'korea10', 'korea20', 'oecd', 'ons', 'destatis'].includes(survey.source.id)
  const hasGap = parts.length > 0 && gap > (fullDay ? 2 : 0)
  if (hasGap) {
    parts.push({ key: 'uncovered', label: '未覆盖时段', minutes: gap, flag: '', kind: 'uncovered' })
  }
  const denominator = hasGap ? MINUTES_PER_DAY : total
  const pie = parts.length && denominator > 0 && gap >= -2
    ? parts.map(part => ({ ...part, share: 100 * part.minutes / denominator }))
    : []
  let pieNote = '按原表可相加的活动计算占比。分钟数可能有舍入差异。'
  if (hasGap) pieNote = '灰色表示已列活动以外的时段，占比按全天 1,440 分钟计算。'
  if (!pie.length) pieNote = '当前人群没有可绘制全天构成的记录。'
  return { bars, pie, pieNote }
}
