import { ACTIVITY_CATEGORIES, SURVEY_ACTIVITY_CATEGORIES } from './activity-categories'
import type { ActivityCategoryId } from './activity-categories'
import { REFERENCE_DATA } from '../data/time-use-reference'
import type { ReferenceSource } from '../data/time-use-reference'

export const REFERENCE_SOURCES = [
  {
    id: 'hetus2020',
    age: '15–24 岁',
    label: '欧洲 15–24 岁 · 2020 轮次',
    publisher: 'Eurostat · 欧洲协调时间使用调查（HETUS）',
    url: 'https://ec.europa.eu/eurostat/databrowser/view/tus_20age/default/table?lang=en',
    scope: '15–24 岁人群，男女合计。2020 是调查轮次，各国实际调查年份可能不同。学习、上课、作业等指标存在包含关系。'
  },
  {
    id: 'china',
    age: '6 岁及以上',
    label: '中国 6 岁及以上 · 日常活动',
    publisher: '中国国家统计局 · 第三次全国时间利用调查',
    url: 'https://www.stats.gov.cn/zwfwck/sjfb/202410/t20241031_1957216.html',
    scope: '2024 年 6 岁及以上居民。采用第二号公报表 2 的居民每日平均时间，含未参与该项活动者。'
  }, {
    id: 'korea20',
    age: '20–29 岁',
    label: '韩国 20–29 岁 · 日常活动',
    publisher: '韩国统计厅 · 2024 生活时间调查',
    url: 'https://mods.go.kr/boardDownload.es?bid=220&list_no=437764&seq=9',
    scope: '原表 2-1，20–29 岁人群的全周日均值，按全体、男、女分列。睡眠类活动包括入睡困难，学习和休闲总项包含细项。'
  }, {
    id: 'korea10',
    age: '10 岁及以上',
    label: '韩国 10 岁及以上 · 日常活动',
    publisher: '韩国统计厅 · 2024 生活时间调查',
    url: 'https://mods.go.kr/boardDownload.es?bid=220&list_no=437764&seq=9',
    scope: '原表 1-2，10 岁及以上人群的全周日均值，按全体、男、女分列。睡眠类活动包括入睡困难，学习和休闲总项包含细项。'
  }, {
    id: 'hetus',
    age: '20–24 岁',
    label: '欧洲 20–24 岁 · 历史轮次',
    publisher: 'Eurostat · 欧洲协调时间使用调查（HETUS）',
    url: 'https://ec.europa.eu/eurostat/databrowser/view/tus_00age/default/table?lang=en',
    scope: '20–24 岁人群，男女合计，覆盖在校与非在校人群。年份表示调查轮次，各地实际调查年份可能不同。学习、上课和作业等指标存在包含关系。'
  }, {
    id: 'oecd',
    age: '15–64 岁',
    label: 'OECD 15–64 岁 · 近年调查',
    publisher: 'OECD · Time Use Database',
    url: 'https://www.oecd.org/en/data/datasets/time-use-database.html',
    scope: '15–64 岁，按全体、男性和女性分列。有偿工作与学习作为一项合计。对比各国时请留意调查年份与口径。'
  }, {
    id: 'ons',
    age: '16 岁及以上',
    label: '英国 16 岁及以上 · 日常活动',
    publisher: '英国国家统计局（ONS）· 在线时间使用调查',
    url: 'https://www.ons.gov.uk/peoplepopulationandcommunity/personalandhouseholdfinances/incomeandwealth/datasets/timeuseintheuk',
    scope: '原表 1a 的 2025 年和 2026 年 3 月轮次。英国 16 岁及以上全体调查人群，含未参与该项活动者。这些数值反映对应调查期间。'
  }, {
    id: 'abs15',
    age: '15 岁及以上',
    label: '澳大利亚 15 岁及以上 · 日常活动',
    publisher: '澳大利亚统计局（ABS）· 2024 时间使用调查',
    url: 'https://www.abs.gov.au/statistics/people/people-and-communities/how-australians-use-their-time/2024',
    scope: '原表 1 的 15 岁及以上全人群均值，按全体、男性和女性分列。自由时间与运动、娱乐等细项有包含关系。'
  }, {
    id: 'abs',
    age: '15–24 岁',
    label: '澳大利亚 15–24 岁 · 日常活动',
    publisher: '澳大利亚统计局（ABS）· 2024 时间使用调查',
    url: 'https://www.abs.gov.au/statistics/people/people-and-communities/how-australians-use-their-time/2024',
    scope: '原表 3.5 的 15–24 岁全人群均值，含未参与该活动者。自由时间与运动、娱乐等细项有包含关系。'
  }, {
    id: 'destatis',
    age: '18–29 岁',
    label: '德国 18–29 岁 · 日常活动',
    publisher: '德国联邦统计局（Destatis）· 2022 时间使用调查',
    url: 'https://www.destatis.de/EN/Themes/Society-Environment/Income-Consumption-Living-Conditions/Time-Use/Tables/time-use-age-zve.html',
    scope: '18–29 岁人群。2022 年调查，2025 年 6 月按新的人口基准修订。个人生活与生理恢复包含睡眠和其他个人活动。'
  }, {
    id: 'leisure',
    age: '15–64 岁',
    label: '15–64 岁 · 休闲时间',
    publisher: 'OECD · Our World in Data 整理',
    url: 'https://ourworldindata.org/grapher/time-women-and-men-spend-on-leisure',
    scope: '15–64 岁人群，按性别分列。休闲包括运动、社交、看电视等活动，日均值包含工作日和周末。'
  }, {
    id: 'care',
    age: '原表未注明年龄',
    label: '城乡 · 家务与照料',
    publisher: '联合国统计司与联合国妇女署 · Our World in Data 整理',
    url: 'https://ourworldindata.org/grapher/time-spent-on-unpaid-care-and-domestic-work',
    scope: '按城乡和性别分列。各地的人群年龄范围请参阅原调查说明。'
  }
] as const

export const ACTIVITY_LABELS: Record<string, string> = {
  AC01: '睡眠',
  AC02: '用餐',
  AC021: '用餐',
  AC1: '就业活动',
  AC2: '学习（合计）',
  AC212: '作业',
  AC21A: '在校学习（作业除外）',
  AC21_X_212: '在校学习（作业除外）',
  AC22: '课外学习',
  AC221: '课外学习',
  AC3: '家务与家庭照料',
  AC3_713: '家务、家庭照料与手工制作',
  'AC4-8': '休闲、社交与社团活动',
  'AC4-8_998_X_713': '休闲、社交与社团活动（不含手工制作）',
  AC52: '娱乐与文化活动',
  AC611: '散步与徒步',
  AC6A: '运动与户外活动（散步和徒步除外）',
  AC6_X_611: '运动与户外活动（散步和徒步除外）',
  AC913: '通勤',
  AC910: '通勤',
  AC9B: '学习相关出行',
  AC920: '学习相关出行',
  leisure: '休闲',
  care: '无偿家务与照料',
  ONS_SLEEP: '睡眠与休息',
  ONS_PERSONAL: '个人护理（含饮食）',
  ONS_TRAVEL: '出行',
  ONS_WORK_AWAY: '在家外工作',
  ONS_WORK_HOME: '在家工作',
  ONS_EDUCATION: '教育与学习',
  ONS_CHILDCARE: '无偿儿童照料',
  ONS_ADULT_CARE: '无偿成人照料',
  ONS_HOUSEHOLD: '无偿家务',
  ONS_DIY: '动手维修与园艺',
  ONS_VOLUNTEER: '团体志愿活动',
  ONS_LEISURE: '娱乐、社交及其他休闲',
  ONS_EXERCISE: '运动与身心健康活动',
  ONS_DEVICE: '使用电脑或电子设备',
  ONS_OTHER: '其他活动',
  ABS_SLEEP: '睡眠',
  ABS_MEALS: '饮食',
  ABS_EDUCATION: '教育与学习',
  ABS_WORK: '有偿工作',
  ABS_UNPAID: '无偿劳动',
  ABS_FREE: '自由时间（合计）',
  ABS_EXERCISE: '锻炼与体育',
  ABS_GAMING: '电子游戏',
  DE_PERSONAL: '个人生活与生理恢复',
  DE_WORK: '经济活动',
  DE_EDUCATION: '培训与教育',
  DE_HOUSEHOLD: '家务与家庭照料',
  DE_COMMUNITY: '志愿与社区活动',
  DE_LEISURE: '社交与娱乐',
  DE_SPORT: '体育、爱好与游戏',
  DE_MEDIA: '媒体使用',
  DE_TRAVEL: '其他出行',
  LEI: '休闲',
  OTH: '其他',
  PAW: '有偿工作与学习',
  PCA: '个人护理',
  UPW: '无偿劳动',
  CN_SLEEP: '睡觉休息',
  CN_HYGIENE: '个人卫生护理',
  CN_MEALS: '用餐或其他饮食',
  CN_TRAVEL: '交通出行',
  CN_WORK: '劳动就业',
  CN_STUDY: '学习培训',
  CN_HOUSEHOLD: '家务劳动',
  CN_CARE: '陪伴照料家人',
  CN_SHOP: '购买商品或服务',
  CN_HEALTH: '看病就医',
  CN_EXERCISE: '运动健身',
  CN_LEISURE: '文化休闲娱乐',
  CN_SOCIAL: '社会交往',
  KR_SLEEP: '睡眠类活动',
  KR_MEALS: '用餐与零食',
  KR_HEALTH: '个人健康管理',
  KR_HYGIENE: '个人卫生与仪容',
  KR_WORK: '工作及相关活动',
  KR_STUDY: '学习（合计）',
  KR_SCHOOL: '学校活动',
  KR_STUDY_OUTSIDE: '学校活动以外的学习',
  KR_HOUSEHOLD: '家庭事务管理',
  KR_CARE: '照料家人及同住成员',
  KR_TRAVEL: '出行',
  KR_LEISURE: '休闲（合计）',
  KR_SOCIAL: '社交与参与活动',
  KR_CULTURE: '文化与旅游',
  KR_MEDIA: '休闲媒体使用',
  KR_SPORTS: '体育与休闲运动',
  KR_GAMES: '游戏与玩乐'
}

export const COUNTRY_LABELS: Record<string, string> = {
  Argentina: '阿根廷', Armenia: '亚美尼亚', Australia: '澳大利亚', Austria: '奥地利',
  Bangladesh: '孟加拉国', Belgium: '比利时', Bolivia: '玻利维亚', Brazil: '巴西',
  Bulgaria: '保加利亚', Cameroon: '喀麦隆', Canada: '加拿大', Chile: '智利',
  China: '中国', Colombia: '哥伦比亚', 'Costa Rica': '哥斯达黎加', Croatia: '克罗地亚',
  'Dominican Republic': '多米尼加共和国', Ecuador: '厄瓜多尔', 'El Salvador': '萨尔瓦多',
  Estonia: '爱沙尼亚', Fiji: '斐济', Finland: '芬兰', France: '法国', Georgia: '格鲁吉亚',
  Germany: '德国', Greece: '希腊', Guatemala: '危地马拉', Honduras: '洪都拉斯',
  Hungary: '匈牙利', India: '印度', Iran: '伊朗', Italy: '意大利', Japan: '日本',
  Kazakhstan: '哈萨克斯坦', Kenya: '肯尼亚', Laos: '老挝', Latvia: '拉脱维亚',
  Liberia: '利比里亚', Lithuania: '立陶宛', Luxembourg: '卢森堡', Mexico: '墨西哥',
  Moldova: '摩尔多瓦', Mongolia: '蒙古国', Morocco: '摩洛哥', Netherlands: '荷兰',
  'New Zealand': '新西兰', Norway: '挪威', Oman: '阿曼', Palestine: '巴勒斯坦',
  Paraguay: '巴拉圭', Peru: '秘鲁', Poland: '波兰', Romania: '罗马尼亚', Serbia: '塞尔维亚',
  Slovenia: '斯洛文尼亚', 'South Africa': '南非', 'South Korea': '韩国', Spain: '西班牙',
  Sweden: '瑞典', Switzerland: '瑞士', 'Türkiye': '土耳其', Uganda: '乌干达',
  'United Kingdom': '英国', 'United States': '美国', Uruguay: '乌拉圭'
}

const SEX_LABELS: Record<string, string> = { All: '全体', Men: '男性', Women: '女性' }
const RESIDENCE_LABELS: Record<string, string> = { Rural: '农村', Urban: '城市' }

interface ReferenceActivity {
  key: string
  label: string
  residence: string
  values: { group: string; minutes: number; flag: string }[]
}

export function referenceActivityGroups(source: ReferenceSource, country: string, year: number) {
  const groups = new Map<ActivityCategoryId, Map<string, ReferenceActivity>>()
  for (const [sourceId, countryKey, surveyYear, code, sex, residence, minutes, flag] of REFERENCE_DATA) {
    if (sourceId !== source || countryKey !== country || surveyYear !== year) continue

    const category = SURVEY_ACTIVITY_CATEGORIES[code]
    let activities = groups.get(category)
    if (!activities) {
      activities = new Map()
      groups.set(category, activities)
    }
    const key = JSON.stringify([code, residence])
    let activity = activities.get(key)
    if (!activity) {
      activity = { key, label: ACTIVITY_LABELS[code] || code,
        residence: RESIDENCE_LABELS[residence] || residence, values: [] }
      activities.set(key, activity)
    }
    const value = { group: SEX_LABELS[sex] || sex || '调查人群', minutes, flag: flag || '' }
    if (sex === 'All') activity.values.unshift(value)
    else activity.values.push(value)
  }

  const result: { id: ActivityCategoryId; label: string; activities: ReferenceActivity[] }[] = []
  for (const { id, label } of ACTIVITY_CATEGORIES) {
    const activities = groups.get(id)
    if (activities) result.push({ id, label, activities: Array.from(activities.values()) })
  }
  return result
}
