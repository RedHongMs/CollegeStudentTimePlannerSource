const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { spawnSync } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const xlsx = require('xlsx')
const xlsxRuntime = {}
vm.runInNewContext(fs.readFileSync(require.resolve('../utils/xlsx-runtime'), 'utf8'), {
  exports: xlsxRuntime, Uint8Array, ArrayBuffer,
  require: name => { throw new Error('小程序 Excel 工具不能加载 Node 模块：' + name) }
})

const output = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-events-'))
after(() => fs.rmSync(output, { recursive: true, force: true }))
const compiler = path.join(path.dirname(require.resolve('typescript/package.json')), 'bin/tsc')
const compiled = spawnSync(process.execPath, [compiler, '--project', 'tsconfig.events.json',
  '--noEmit', 'false', '--outDir', output], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' })
assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr)

const OWNER = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const START = '2026-11-17T23:50:00+08:00'
const END = '2026-11-18T07:30:00+08:00'
const NOW = Date.parse('2026-11-18T08:00:00+08:00')
const DRAFT = { title: '  睡觉  ', category: 'sleep', note: '' }
function runtime(storage = new Map()) {
  let page
  const flags = { writeFailure: false, randomFailure: false, environment: 'release' }
  const wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: flags.environment } }),
    login: () => { throw new Error('本地记录不能发起微信登录') },
    request: () => { throw new Error('本地记录不能请求网络') },
    getStorageSync: key => storage.has(key) ? structuredClone(storage.get(key)) : '',
    removeStorageSync: key => storage.delete(key),
    setStorageSync: (key, data) => {
      if (flags.writeFailure) throw new Error('full')
      storage.set(key, structuredClone(data))
    },
    getRandomValues: options => {
      if (flags.randomFailure) return options.fail({})
      const bytes = randomBytes(options.length)
      options.success({ randomValues: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) })
    },
    showToast: () => {}, pageScrollTo: () => {},
    showModal: options => options.success({ confirm: true })
  }
  const modules = new Map()
  function load(filename) {
    if (filename === path.join(output, 'utils/xlsx-runtime.js')) return xlsxRuntime
    if (filename === path.join(output, 'config/api-env.js')) {
      return { API_ENV: { developmentBaseUrl: 'http://127.0.0.1:3000', releaseBaseUrl: 'https://planner.example' } }
    }
    if (modules.has(filename)) return modules.get(filename).exports
    const module = { exports: {} }
    modules.set(filename, module)
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, wx, Promise, Error, Date, Uint8Array, ArrayBuffer, setInterval, clearInterval,
      getApp: () => { throw new Error('本地记录不依赖账号状态') },
      Page: options => {
        const instance = { ...options, data: structuredClone(options.data) }
        instance.setData = data => Object.assign(instance.data, data)
        page = instance
      },
      require: name => load(path.resolve(path.dirname(filename), `${name}.js`))
    }, { filename })
    return module.exports
  }
  const events = load(path.join(output, 'utils/events.js'))
  const backup = load(path.join(output, 'utils/event-backup.js'))
  load(path.join(output, 'pages/backup/backup.js'))
  const backupPage = page
  load(path.join(output, 'pages/statistics/statistics.js'))
  const statisticsPage = page
  load(path.join(output, 'pages/export-selection/export-selection.js'))
  const exportPage = page
  load(path.join(output, 'pages/data-transfer/data-transfer.js'))
  const transferPage = page
  const { summarizeActivity } = load(path.join(output, 'utils/activity-statistics.js'))
  const { compareDays, summarizeDay } = load(path.join(output, 'utils/daily-activity.js'))
  load(path.join(output, 'pages/records/records.js'))
  const { homeOverview, shiftCalendarMonth } = load(path.join(output, 'utils/home-overview.js'))
  const { routinePatterns } = load(path.join(output, 'utils/routine-patterns.js'))
  return { events, routinePatterns, homeOverview, shiftCalendarMonth, changes: load(path.join(output, 'utils/local-changes.js')), page, backup, backupPage, statisticsPage, transferPage, exportPage, flags, storage, summarizeActivity, summarizeDay, compareDays, wx }
}

function patternRecord(startAt, endAt, category = 'sleep', status = 'completed') {
  return { category, status, actual: { startAt, endAt }, title: '不应发送的原始标题', note: '不应发送的备注' }
}
const PATTERN_NOW = Date.parse('2026-12-18T12:00:00+08:00')

test('本机规律仅取七个完整北京时间日，跨夜拆日且不含原始文本或进行中记录', () => {
  const { routinePatterns } = runtime()
  const records = [
    patternRecord('2026-12-11T23:00:00+08:00', '2026-12-12T07:00:00+08:00'),
    patternRecord('2026-12-10T23:00:00+08:00', '2026-12-11T01:00:00+08:00'),
    patternRecord('2026-12-17T23:00:00+08:00', '2026-12-18T07:00:00+08:00'),
    patternRecord('2026-12-18T09:00:00+08:00', '2026-12-18T10:00:00+08:00'),
    patternRecord('2026-12-12T09:00:00+08:00', null, 'education', 'in_progress')
  ]
  const before = structuredClone(records)
  const result = routinePatterns(records, PATTERN_NOW)
  assert.equal(result.windowDays, 7)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].segmentCount, 4)
  assert.equal(result.items[0].activeDays, 3)
  assert.equal(result.items[0].meanMinutesPerActiveDay, 200)
  assert.doesNotMatch(JSON.stringify(result), /标题|备注|2026-|startAt|endAt/)
  assert.deepEqual(records, before)
})

test('跨午夜圆周平均得到午夜，三天时刻摘要按半小时量化', () => {
  const { routinePatterns } = runtime()
  const result = routinePatterns([
    patternRecord('2026-12-11T23:30:00+08:00', '2026-12-11T23:45:00+08:00'),
    patternRecord('2026-12-13T00:00:00+08:00', '2026-12-13T00:15:00+08:00'),
    patternRecord('2026-12-14T00:30:00+08:00', '2026-12-14T00:45:00+08:00')
  ], PATTERN_NOW).items[0]
  assert.equal(result.activeDays, 3)
  assert.equal(result.typicalStartMinute, 0)
  assert.equal(result.startSpreadMinutes, 30)
  assert.equal(result.meanMinutesPerActiveDay, 15)
  assert.equal(result.durationStdDevMinutes, 0)
})

test('每日主要完整记录独立贡献时刻样本，多次短打点不压倒其他日期', () => {
  const { routinePatterns } = runtime()
  const rows = [11, 12, 13].map(day => patternRecord(`2026-12-${day}T22:00:00+08:00`, `2026-12-${day}T23:00:00+08:00`))
  for (let index = 0; index < 15; index++) rows.push(patternRecord('2026-12-11T12:00:00+08:00', '2026-12-11T12:05:00+08:00'))
  const result = routinePatterns(rows, PATTERN_NOW).items[0]
  assert.equal(result.segmentCount, 4)
  assert.equal(result.activeDays, 3)
  assert.equal(result.typicalStartMinute, 22 * 60)
  assert.equal(result.startSpreadMinutes, 0)
  assert.equal(result.meanMinutesPerActiveDay, 61.67)
  assert.equal(result.durationStdDevMinutes, 2.36)
  const insufficient = routinePatterns(rows.filter(row => !row.actual.startAt.includes('12-13')), PATTERN_NOW).items[0]
  assert.equal(insufficient.typicalStartMinute, null)
})

test('起始方向分散时不生成虚假典型时刻，缺失日期不补零参与分类波动', () => {
  const { routinePatterns } = runtime()
  const rows = [0, 8, 16].map((hour, index) => patternRecord(`2026-12-${11 + index}T${String(hour).padStart(2, '0')}:00:00+08:00`,
    `2026-12-${11 + index}T${String(hour + 1).padStart(2, '0')}:00:00+08:00`, 'education'))
  rows.push(patternRecord('2026-12-15T09:00:00+08:00', '2026-12-15T09:30:01+08:00', 'work'))
  const items = routinePatterns(rows, PATTERN_NOW).items
  assert.equal(items.find(row => row.category === 'education').typicalStartMinute, null)
  assert.equal(items.find(row => row.category === 'education').startSpreadMinutes, null)
  assert.equal(items.find(row => row.category === 'work').meanMinutesPerActiveDay, 30.01)
  assert.equal(items.find(row => row.category === 'work').durationStdDevMinutes, 0)
})

test('规律与日均共用同类合并、跨类冲突排除的片段及分母', () => {
  const { routinePatterns } = runtime()
  const rows = [
    patternRecord('2026-12-11T09:00:00+08:00', '2026-12-11T11:00:00+08:00', 'education'),
    patternRecord('2026-12-11T10:00:00+08:00', '2026-12-11T12:00:00+08:00', 'education'),
    patternRecord('2026-12-11T10:30:00+08:00', '2026-12-11T11:00:00+08:00', 'work')
  ]
  const items = routinePatterns(rows, PATTERN_NOW).items
  assert.equal(items.length, 1)
  assert.equal(items[0].category, 'education')
  assert.equal(items[0].meanMinutesPerActiveDay, 150)
  assert.equal(items[0].segmentCount, 2)
  assert.equal(items[0].activeDays, 1)
  assert.equal(items[0].typicalStartMinute, null)
})

test('主页累计跨月份统计，跨夜按北京时间拆分，重叠累计且不含计时中记录', async () => {
  const { events, homeOverview } = runtime()
  const now = Date.parse('2026-12-18T12:00:00+08:00')
  const create = (startAt, endAt) => events.createEvent(OWNER, DRAFT, { startAt, endAt }, now)
  const records = await Promise.all([
    create('2026-11-30T23:30:00+08:00', '2026-12-01T01:00:00+08:00'),
    create('2026-12-01T00:30:00+08:00', '2026-12-01T01:30:00+08:00'),
    create('2026-12-02T23:00:00+08:00', '2026-12-03T00:00:00+08:00'),
    events.createEvent(OWNER, DRAFT, undefined, now)
  ])
  const overview = homeOverview(records, '2026-12', now)
  assert.equal(overview.totalRecords, 3)
  assert.equal(overview.totalMilliseconds, 3.5 * 3600000)
  assert.equal(overview.monthRecords, 2)
  const day = date => overview.calendar.find(item => item.date === date)
  assert.equal(day('2026-12-01').recordCount, 2)
  assert.equal(day('2026-12-01').duration, '2小时0分0秒')
  assert.equal(day('2026-12-02').duration, '1小时0分0秒')
  assert.equal(day('2026-12-03').recordCount, 0)
  const previous = homeOverview(records, '2026-11', now)
  assert.equal(previous.calendar.find(item => item.date === '2026-11-30').duration, '0小时30分0秒')
  assert.equal(previous.totalRecords, 3)
})

test('主页日历周一开头，支持闰年和跨年，未来日期无记录并标记', () => {
  const { homeOverview, shiftCalendarMonth } = runtime()
  const now = Date.parse('2024-02-15T16:01:00Z') // 北京已到16日。
  const overview = homeOverview([], '2024-02', now)
  assert.equal(overview.calendar.filter(item => !item.date).length, 3)
  assert.equal(overview.calendar.filter(item => item.date).length, 29)
  assert.equal(overview.calendar.find(item => item.today).date, '2024-02-16')
  assert.equal(overview.calendar.find(item => item.date === '2024-02-17').future, true)
  assert.equal(overview.totalRecords, 0)
  assert.equal(overview.totalMilliseconds, 0)
  assert.equal(overview.canNext, false)
  assert.equal(shiftCalendarMonth('2026-01', -1), '2025-12')
  assert.equal(shiftCalendarMonth('2026-12', 1), '2027-01')
  assert.equal(homeOverview([], '0001-01', now).canPrevious, false)
  assert.equal(homeOverview([], '9999-12', now).calendar.filter(item => item.date).length, 31)
  assert.throws(() => shiftCalendarMonth('2026-13', -1))
  assert.throws(() => shiftCalendarMonth('0001-01', -1))
})

test('主页日历用固定时长分级，并将未来结束时间裁剪到当前时间', () => {
  const { homeOverview } = runtime()
  const now = Date.parse('2026-12-18T12:00:00+08:00')
  const records = [0.5, 1, 3, 6].map((hours, index) => ({ status: 'completed', actual: {
    startAt: `2026-12-${10 + index}T00:00:00+08:00`,
    endAt: `2026-12-${10 + index}T${String(Math.floor(hours)).padStart(2, '0')}:${hours === 0.5 ? '30' : '00'}:00+08:00`
  }}))
  records.push({ status: 'completed', actual: { startAt: '2026-12-18T11:00:00+08:00', endAt: '2026-12-18T15:00:00+08:00' } })
  const overview = homeOverview(records, '2026-12', now)
  assert.deepEqual(Array.from(overview.calendar.filter(day => day.recordCount), day => day.level), [1, 2, 3, 4, 2])
  assert.equal(overview.totalMilliseconds, 11.5 * 3600000)
})

test('按天回看裁剪跨夜区间，将重叠覆盖只计一次，边界相接不算重叠', async () => {
  const { events, summarizeDay } = runtime()
  const first = await events.createEvent(OWNER, DRAFT, { startAt: START, endAt: END }, NOW)
  const second = await events.createEvent(OWNER, { ...DRAFT, title: '自习', category: 'education' }, {
    startAt: '2026-11-18T07:00:00+08:00', endAt: '2026-11-18T07:45:00+08:00'
  }, NOW)
  const third = await events.createEvent(OWNER, { ...DRAFT, title: '早饭', category: 'meals' }, {
    startAt: '2026-11-18T07:45:00+08:00', endAt: '2026-11-18T08:00:00+08:00'
  }, NOW)
  const running = await events.createEvent(OWNER, DRAFT, undefined, NOW)
  const day = summarizeDay([third, running, second, first], '2026-11-18', NOW)
  assert.equal(day.totalDuration, '8小时30分0秒')
  assert.equal(day.coveredDuration, '8小时0分0秒')
  assert.equal(day.overlapCount, 2)
  assert.deepEqual(Array.from(day.rows, row => row.overlaps), [true, true, false])
  assert.equal(day.rows[0].start, '00:00')
  assert.equal(day.rows[0].originalRange, '2026-11-17 23:50 → 2026-11-18 07:30')
  const previous = summarizeDay([first], '2026-11-17', NOW)
  assert.equal(previous.coveredDuration, '0小时10分0秒')
  assert.equal(previous.rows[0].end, '24:00')
})

test('相邻日期按同名同类汇总多次活动，分类时长可显示仅一侧有记录', async () => {
  const { events, summarizeDay, compareDays } = runtime()
  const rows = []
  const add = async (title, category, startAt, endAt) => {
    rows.push(await events.createEvent(OWNER, { title, category, note: '' }, { startAt, endAt }, NOW))
  }
  await add('复习', 'education', '2026-11-17T07:00:00+08:00', '2026-11-17T07:30:00+08:00')
  await add('复习', 'education', '2026-11-18T06:00:00+08:00', '2026-11-18T06:45:00+08:00')
  await add('复习', 'education', '2026-11-18T07:00:00+08:00', '2026-11-18T07:20:00+08:00')
  await add('实习', 'work', '2026-11-18T07:20:00+08:00', '2026-11-18T08:00:00+08:00')
  await add('散步', 'leisure', '2026-11-17T19:00:00+08:00', '2026-11-17T19:20:00+08:00')

  const current = summarizeDay(rows, '2026-11-18', NOW)
  const previous = summarizeDay(rows, '2026-11-17', NOW)
  const comparison = compareDays(current, previous)
  assert.deepEqual(Array.from(comparison.activities, item => item.label), ['复习 · 学习'])
  assert.equal(comparison.activities[0].difference, '多 0小时35分0秒')
  assert.equal(comparison.categories.find(item => item.key === 'work').other, '无记录')
  assert.equal(comparison.categories.find(item => item.key === 'leisure').difference, '少 0小时20分0秒')
  assert.equal(compareDays(previous, current).activities[0].difference, '少 0小时35分0秒')
})

test('统计按北京时间拆分跨夜记录，重叠各自累计，运行中的计时不计入', async () => {
  const { events, summarizeActivity } = runtime()
  const sleep = await events.createEvent(OWNER, DRAFT, { startAt: START, endAt: END }, NOW)
  const study = await events.createEvent(OWNER, { title: '自习', category: 'education', note: '' }, {
    startAt: '2026-11-18T07:00:00+08:00', endAt: '2026-11-18T08:00:00+08:00'
  }, NOW)
  const running = await events.createEvent(OWNER, DRAFT, undefined, NOW - 60000)

  const today = summarizeActivity([sleep, study, running], 'today', NOW)
  assert.equal(today.recordCount, 2)
  assert.equal(today.totalDuration, '8小时30分0秒')
  assert.equal(today.categories[0].key, 'sleep')
  assert.equal(today.categories[0].duration, '7小时30分0秒')
  assert.equal(today.categories[0].percent, '88.2%')
  assert.match(today.summary[0], /耗时最多：睡眠/)
  assert.match(today.summary[1], /记录最多：睡眠与休息、学习，各 1 条/)

  const week = summarizeActivity([sleep, study, running], 'week', NOW)
  assert.equal(week.dateRange, '2026-11-12 至 2026-11-18')
  assert.equal(week.recordCount, 2)
  assert.equal(week.totalDuration, '8小时40分0秒')
  assert.equal(week.days.find(day => day.date === '11-17').duration, '0小时10分0秒')
  assert.equal(week.days.find(day => day.date === '11-18').duration, '8小时30分0秒')
  assert.match(week.summary[week.summary.length - 1], /0 天同时有记录/)
})

test('每周总结按已结束日期配对睡眠和学习，不将漏记的日期补成零', async () => {
  const { events, summarizeActivity } = runtime()
  const midday = Date.parse('2026-11-18T15:00:00+08:00')
  const rows = []

  for (let day = 12; day <= 18; day++) {
    const date = '2026-11-' + day
    const range = (start, end) => ({
      startAt: date + 'T' + start + ':00+08:00',
      endAt: date + 'T' + end + ':00+08:00'
    })
    rows.push(await events.createEvent(OWNER, DRAFT, range('00:00', '0' + (day - 10) + ':00'), midday))
    if (day !== 17) {
      const minutes = String((day - 11) * 5).padStart(2, '0')
      rows.push(await events.createEvent(OWNER, { ...DRAFT, category: 'education' },
        range('10:00', '10:' + minutes), midday))
    }
  }
  const stats = summarizeActivity(rows, 'week', midday)
  assert.ok(stats.summary.some(line => /5 天中.*相关系数为 1\.00/.test(line)))
})

test('开发样例与本机记录分开，体验版和正式版不会读取或清除样例', async () => {
  const { events, page, flags } = runtime()
  const original = await events.createEvent(events.LOCAL_EVENT_SCOPE, DRAFT, { startAt: START, endAt: END }, NOW)
  flags.environment = 'develop'
  events.setDevelopmentSamples(true, NOW)
  const sampleScope = events.currentEventScope()
  const samples = events.loadEvents(sampleScope)
  assert.notEqual(sampleScope, events.LOCAL_EVENT_SCOPE)
  assert.ok(samples.length > 0)
  assert.ok(samples.every(sample => sample.status === 'completed' && Date.parse(sample.actual.endAt) <= NOW))
  await page.initialize()
  assert.equal(page.data.usingSamples, true)
  assert.equal(page.data.rows.length, samples.length)

  for (const environment of ['trial', 'release']) {
    flags.environment = environment
    events.setDevelopmentSamples(false)
    await page.initialize()
    assert.equal(page.data.usingSamples, false)
    assert.equal(page.data.rows[0].eventId, original.eventId)
  }
  flags.environment = 'develop'
  assert.equal(events.loadEvents(events.currentEventScope()).length, samples.length)
  events.setDevelopmentSamples(false)
  await page.initialize()
  assert.equal(page.data.rows.length, 1)
  assert.equal(page.data.rows[0].eventId, original.eventId)
})

test('后端共享样本可被前端校验器接受，字段没有自建第二套协议', () => {
  const { events } = runtime()
  for (const name of ['manual-event-v1.json', 'timer-event-v1.json']) {
    const sample = JSON.parse(fs.readFileSync(path.resolve(__dirname,
      '../../CollegeStudentTimePlannerBackend/schemas/examples', name), 'utf8'))
    assert.doesNotThrow(() => events.validateEvent(sample))
  }
})

test('Excel 支持日期筛选与逐条选择，只提交已勾选的已结束样例', async () => {
  const { events, exportPage: page, flags, wx } = runtime()
  flags.environment = 'develop'
  events.setDevelopmentSamples(true, NOW)
  const scope = events.currentEventScope()
  const sampleCount = events.loadEvents(scope).length
  await events.createEvent(scope, DRAFT, undefined, NOW)
  page.onLoad({ format: 'excel' })
  assert.equal(page.data.selectedCount, sampleCount)
  page.changeDate({ detail: { value: '2026-11-17' }, currentTarget: { dataset: { field: 'start' } } })
  page.changeDate({ detail: { value: '2026-11-17' }, currentTarget: { dataset: { field: 'end' } } })
  assert.ok(page.data.matchCount > 1 && page.data.matchCount < sampleCount)
  const selected = page.data.rows[0].id
  page.changeChecked({ detail: { value: [selected] } })
  assert.equal(page.data.selectedCount, 1)

  const file = Uint8Array.from([0x50, 0x4b, 3, 4, 5]).buffer
  wx.env = { USER_DATA_PATH: '/app-data' }
  let request
  let noticeRequests = 0
  let noticeVersion = '2026-12-02'
  let exportStatus = 200
  let written
  let preview
  wx.request = options => {
    if (options.method === 'GET') {
      noticeRequests++
      assert.equal(options.url, 'http://127.0.0.1:3000/api/privacy/notices')
      assert.equal(options.data, undefined)
      options.success({ statusCode: 200, data: { notices: [{
        purpose: 'excel_export', version: noticeVersion, title: 'Excel 数据说明',
        sections: [{ title: '用途', text: '按选中记录生成工作簿' }]
      }] } })
      return
    }
    request = options
    options.success({ statusCode: exportStatus, data: file,
      header: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } })
  }
  wx.getFileSystemManager = () => ({ writeFile: options => { written = options; options.success() } })
  wx.openDocument = options => { preview = options; options.success() }

  await page.exportSelected()
  assert.equal(page.data.notice.version, noticeVersion)
  assert.equal(request, undefined)
  page.cancelExcelNotice()
  await page.confirmExcelNotice()
  assert.equal(request, undefined)

  exportStatus = 409
  await page.exportSelected()
  await page.confirmExcelNotice()
  assert.match(page.data.error, /数据说明已更新/)
  assert.equal(written, undefined)

  exportStatus = 200
  noticeVersion = '2026-12-03'
  await page.exportSelected()
  assert.equal(noticeRequests, 3)
  await page.confirmExcelNotice()
  assert.equal(page.data.error, '')
  assert.equal(request.url, 'http://127.0.0.1:3000/api/events/export')
  assert.equal(request.data.events.length, 1)
  assert.equal(request.data.events[0].eventId, selected)
  assert.deepEqual(JSON.parse(JSON.stringify(request.data.consent)), {
    purpose: 'excel_export', version: noticeVersion, accepted: true
  })
  assert.ok(request.data.events.every(event => event.status === 'completed'))
  assert.equal(written.data, file)
  assert.equal(preview.filePath, written.filePath)
  assert.equal(preview.showMenu, true)
})

test('无法取得对应的隐私说明时，Excel 不发送记录', async () => {
  const { events, exportPage: page, wx } = runtime()
  await events.createEvent(events.LOCAL_EVENT_SCOPE, DRAFT, { startAt: START, endAt: END }, NOW)
  page.onLoad({ format: 'excel' })
  let requests = 0
  wx.request = options => {
    requests++
    assert.equal(options.method, 'GET')
    options.success({ statusCode: 200, data: { notices: [] } })
  }
  await page.exportSelected()
  await page.confirmExcelNotice()
  assert.equal(requests, 1)
  assert.equal(page.data.notice, null)
  assert.match(page.data.error, /无法读取当前用途的数据说明/)
})

test('HTTP 开发接口不会收到个人本机记录', async () => {
  const { events, exportPage: page, flags } = runtime()
  flags.environment = 'develop'
  await events.createEvent(events.LOCAL_EVENT_SCOPE, DRAFT, { startAt: START, endAt: END }, NOW)
  page.onLoad({ format: 'excel' })
  await page.exportSelected()
  assert.match(page.data.error, /本机记录请使用 HTTPS/)
  assert.equal(page.data.busy, false)
})

test('JSON 日期筛选包含重叠的跨夜记录，导出所选时保留原始区间', async () => {
  const { events, exportPage, wx } = runtime()
  const scope = events.LOCAL_EVENT_SCOPE
  const overnight = await events.createEvent(scope, DRAFT, { startAt: START, endAt: END }, NOW)
  await events.createEvent(scope, DRAFT, {
    startAt: '2026-11-17T21:00:00+08:00', endAt: '2026-11-18T00:00:00+08:00'
  }, NOW)
  await events.createEvent(scope, DRAFT, undefined, NOW)
  wx.env = { USER_DATA_PATH: '/app-data' }
  let backupData
  wx.getFileSystemManager = () => ({ writeFile: options => {
    backupData = JSON.parse(options.data)
    options.success()
  } })
  wx.shareFileMessage = options => options.success()

  exportPage.onLoad({ format: 'json' })
  exportPage.changeDate({ detail: { value: '2026-11-18' }, currentTarget: { dataset: { field: 'start' } } })
  exportPage.changeDate({ detail: { value: '2026-11-18' }, currentTarget: { dataset: { field: 'end' } } })
  assert.equal(exportPage.data.matchCount, 2)
  exportPage.changeChecked({ detail: { value: [overnight.eventId] } })
  await exportPage.exportSelected()
  assert.equal(backupData.events.length, 1)
  assert.deepEqual(backupData.events[0].actual, { mode: 'interval', startAt: START, endAt: END })
})

test('JSON 恢复预览后合并，保留原 ID 和本机计时，重复恢复不增加记录', async () => {
  const { events, backup, transferPage, wx, storage } = runtime()
  const local = events.LOCAL_EVENT_SCOPE
  const saved = await events.createEvent(local, DRAFT, { startAt: START, endAt: END }, NOW)
  const running = await events.createEvent(local, DRAFT, undefined, NOW)
  const incoming = await events.createEvent(OTHER, { ...DRAFT, title: '第二台设备', note: '🕒 备份' }, {
    startAt: START, endAt: END
  }, NOW)
  const incomingTimer = await events.createEvent(OTHER, DRAFT, undefined, NOW)
  const backupText = backup.createBackup([saved, incoming, incomingTimer], NOW)
  assert.match(backupText, /\n {2}"version": 1/)
  wx.chooseMessageFile = options => options.success({
    tempFiles: [{ name: 'backup.json', path: '/backup.json', size: Buffer.byteLength(backupText) }]
  })
  wx.getFileSystemManager = () => ({ readFile: options => options.success({ data: backupText }) })
  const before = structuredClone([...storage])

  wx.showModal = options => {
    assert.match(options.content, /新增 1 条，跳过重复记录 1 条/)
    assert.match(options.content, /跳过 1 条冲突的计时/)
    assert.deepEqual([...storage], before)
    options.success({ confirm: false })
  }
  await transferPage.importFile({ currentTarget: { dataset: { format: 'json' } } })
  assert.deepEqual([...storage], before)

  wx.showModal = options => options.success({ confirm: true })
  await transferPage.importFile({ currentTarget: { dataset: { format: 'json' } } })
  assert.equal(transferPage.data.error, '')
  assert.deepEqual(events.loadEvents(local).map(item => item.eventId), [saved.eventId, running.eventId, incoming.eventId])
  assert.equal(events.loadEvents(local)[2].note, incoming.note)
  await transferPage.importFile({ currentTarget: { dataset: { format: 'json' } } })
  assert.equal(events.loadEvents(local).length, 3)
})

test('Excel 恢复兼容导出表，规范化时间去重，按起止时间恢复新记录', async () => {
  const { events, transferPage, wx } = runtime()
  const local = events.LOCAL_EVENT_SCOPE
  const existing = await events.createEvent(local, DRAFT, { startAt: START, endAt: END }, NOW)
  const workbook = xlsx.utils.book_new()
  const same = [existing.title, '睡眠与休息', new Date(START).toISOString(), new Date(END).toISOString(), 0, '手动填报', '已完成']
  const added = ['吃饭', '饮食', START, END, 0, '计时', '已完成', '从 Excel 导入']
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([
    ['标题', '类别', '开始时间', '结束时间', '时长（秒）', '记录方式', '状态', '备注'],
    same, added, added
  ]), '作息记录')
  const data = xlsx.write(workbook, { bookType: 'xlsx', type: 'array' })

  wx.chooseMessageFile = options => {
    assert.deepEqual(Array.from(options.extension), ['xlsx'])
    options.success({ tempFiles: [{ name: 'activity-records.xlsx', path: '/records.xlsx', size: data.byteLength }] })
  }
  wx.getFileSystemManager = () => ({ readFile: options => {
    assert.equal(options.encoding, undefined)
    options.success({ data })
  } })
  wx.showModal = options => {
    assert.equal(events.loadEvents(local).length, 1)
    assert.equal(options.title, 'Excel 导入预览')
    assert.match(options.content, /2026-11-17 至 2026-11-18/)
    assert.match(options.content, /新增 1 条，跳过重复记录 2 条/)
    options.success({ confirm: true })
  }
  await transferPage.importFile({ currentTarget: { dataset: { format: 'xlsx' } } })
  assert.equal(transferPage.data.error, '')
  assert.equal(transferPage.data.exportCount, 2)
  const restored = events.loadEvents(local)[1]
  assert.equal(restored.category, 'meals')
  assert.equal(restored.source, 'timer')
  assert.equal(restored.note, '从 Excel 导入')
  assert.equal(Date.parse(restored.actual.endAt) - Date.parse(restored.actual.startAt), 460 * 60000)
  wx.showModal = options => {
    assert.match(options.content, /新增 0 条，跳过重复记录 3 条/)
    options.success({ confirm: true })
  }
  await transferPage.importFile({ currentTarget: { dataset: { format: 'xlsx' } } })
  assert.equal(transferPage.data.error, '')
  assert.equal(events.loadEvents(local).length, 2)
})

test('手动跨夜记录按真实区间保存，源为 manual，时长 460 分钟', async () => {
  const { events } = runtime()
  const record = await events.createEvent(OWNER, DRAFT, { startAt: START, endAt: END }, NOW)
  assert.equal(record.title, '睡觉')
  assert.equal(record.source, 'manual')
  assert.equal(record.status, 'completed')
  assert.equal(record.actual.mode, 'interval')
  assert.equal(events.timestampMillis(END) - events.timestampMillis(START), 460 * 60000)
  assert.match(record.eventId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(record.schemaVersion, 1)
  assert.equal('durationSeconds' in record, false)
  assert.equal('userId' in record, false)
  assert.equal(events.loadEvents(OWNER).length, 1)
  assert.equal(events.loadEvents(OTHER).length, 0)
})

test('计时开始即保存，重新运行恢复原 ID 和起点，结束更新同一条', async () => {
  const original = runtime()
  const started = await original.events.createEvent(OWNER, DRAFT, undefined, NOW)
  assert.equal(original.events.loadEvents(OWNER)[0].actual.endAt, null)
  const reopened = runtime(original.storage)
  assert.equal(reopened.events.loadEvents(OWNER)[0].eventId, started.eventId)
  reopened.events.finishEvent(OWNER, started.eventId, NOW + 3600000)
  const saved = reopened.events.loadEvents(OWNER)
  assert.equal(saved.length, 1)
  assert.equal(saved[0].source, 'timer')
  assert.equal(saved[0].status, 'completed')
  assert.equal(Date.parse(saved[0].actual.endAt) - Date.parse(saved[0].actual.startAt), 3600000)
})

test('禁止第二个活动计时，其他账号仍可独立开始', async () => {
  const { events } = runtime()
  await events.createEvent(OWNER, DRAFT, undefined, NOW)
  await assert.rejects(events.createEvent(OWNER, DRAFT, undefined, NOW), /先结束/)
  await events.createEvent(OTHER, DRAFT, undefined, NOW)
  assert.equal(events.loadEvents(OWNER).length, 1)
  assert.equal(events.loadEvents(OTHER).length, 1)
})

test('结束保存失败保留运行中的原计时，成功后可重试', async () => {
  const { events, flags } = runtime()
  const record = await events.createEvent(OWNER, DRAFT, undefined, NOW)
  flags.writeFailure = true
  assert.throws(() => events.finishEvent(OWNER, record.eventId, NOW + 1000), /保存失败/)
  assert.equal(events.loadEvents(OWNER)[0].status, 'in_progress')
  flags.writeFailure = false
  events.finishEvent(OWNER, record.eventId, NOW + 2000)
  assert.equal(events.loadEvents(OWNER)[0].status, 'completed')
})

test('编辑计时记录保留 ID/创建时间/来源，删除只影响当前账号', async () => {
  const { events } = runtime()
  const record = await events.createEvent(OWNER, DRAFT, undefined, NOW)
  events.finishEvent(OWNER, record.eventId, NOW + 3600000)
  events.editEvent(OWNER, record.eventId, { ...DRAFT, title: '午睡' }, START, END, NOW + 3600000)
  const edited = events.loadEvents(OWNER)[0]
  assert.equal(edited.eventId, record.eventId)
  assert.equal(edited.createdAt, record.createdAt)
  assert.equal(edited.source, 'timer')
  assert.equal(edited.title, '午睡')
  await events.createEvent(OTHER, DRAFT, { startAt: START, endAt: END }, NOW)
  events.deleteEvent(OWNER, record.eventId)
  assert.equal(events.loadEvents(OWNER).length, 0)
  assert.equal(events.loadEvents(OTHER).length, 1)
})

test('无效/逆序/未来日期、空名称和随机数失败均不写入', async () => {
  const { events, flags, storage } = runtime()
  for (const invalid of ['2026-02-30T12:00:00+08:00', '2026-11-18T10:60:00+08:00',
    '2026-11-18T10:00:00', '2026-11-18T10:00:00-00:00', '0000-11-18T10:00:00Z']) {
    assert.throws(() => events.timestampMillis(invalid))
  }
  await assert.rejects(events.createEvent(OWNER, DRAFT, { startAt: END, endAt: START }, NOW))
  await assert.rejects(events.createEvent(OWNER, DRAFT, { startAt: START, endAt: '2026-11-19T08:00:00+08:00' }, NOW))
  await assert.rejects(events.createEvent(OWNER, { ...DRAFT, title: '  ' }, undefined, NOW))
  flags.randomFailure = true
  await assert.rejects(events.createEvent(OWNER, DRAFT, undefined, NOW), /记录 ID/)
  assert.equal(storage.size, 0)
})

test('未知格式或重复 ID 缓存拒绝覆盖，保留原数据', async () => {
  const { events, storage } = runtime()
  const record = await events.createEvent(OWNER, DRAFT, undefined, NOW)
  const key = `activity-events:v2:${OWNER}`
  for (const invalid of [[{ ...record, schemaVersion: 2 }], [record, record], { records: [] }]) {
    storage.set(key, invalid)
    assert.throws(() => events.loadEvents(OWNER))
    await assert.rejects(events.createEvent(OWNER, DRAFT, { startAt: START, endAt: END }, NOW))
    assert.equal(storage.get(key), invalid)
  }
})

test('来源/状态/未知字段/日期语义受校验，note 不接受 null', async () => {
  const { events } = runtime()
  const record = await events.createEvent(OWNER, DRAFT, undefined, NOW)
  for (const invalid of [
    { ...record, source: 'manual' }, { ...record, planned: null }, { ...record, note: null },
    { ...record, actual: { ...record.actual, mode: 'duration' } },
    { ...record, actual: { mode: 'interval', startAt: record.actual.startAt } },
    { ...record, updatedAt: START }, { ...record, category: 'not-a-category' }
  ]) assert.throws(() => events.validateEvent(invalid))
})

test('页面重开恢复计时；修改名称不会损失原时间戳的秒与毫秒', async () => {
  const { events, page } = runtime()
  const now = Date.now() - 3600000
  const scope = events.LOCAL_EVENT_SCOPE
  const record = await events.createEvent(scope, DRAFT, undefined, now)
  await page.initialize()
  assert.equal(page.data.activeId, record.eventId)
  events.finishEvent(scope, record.eventId, now + 61000)
  page.refreshRecords()
  page.editRecord({ currentTarget: { dataset: { id: record.eventId } } })
  await page.submitRecord({ detail: { value: { title: '修改名字', note: '' } } })
  const edited = events.loadEvents(scope)[0]
  assert.equal(edited.actual.startAt, record.actual.startAt)
  assert.equal(Date.parse(edited.actual.endAt) - Date.parse(edited.actual.startAt), 61000)
  assert.equal(edited.source, 'timer')
})

test('无登录无网络可页面补记、修改和删除，旧版缓存不影响新版记录', async () => {
  const { events, page, storage } = runtime()
  const event = await events.createEvent(OWNER, DRAFT, { startAt: START, endAt: END }, NOW)
  const oldKey = `activity-events:v1:${events.LOCAL_EVENT_SCOPE}`
  const before = structuredClone([{ ...event, category: 'course' }])
  storage.set(oldKey, structuredClone(before))
  await page.initialize()
  assert.equal(page.data.storageScope, events.LOCAL_EVENT_SCOPE)
  assert.equal(page.data.rows.length, 0)
  page.setData({ mode: 'manual', startDate: '2026-11-17', startTime: '23:50',
    endDate: '2026-11-18', endTime: '07:30' })
  await page.submitRecord({ detail: { value: { title: '离线补记', note: '' } } })
  assert.equal(page.data.error, '')
  assert.equal(page.data.rows.length, 1)
  const record = events.loadEvents(events.LOCAL_EVENT_SCOPE)[0]
  assert.equal(Date.parse(record.actual.endAt) - Date.parse(record.actual.startAt), 460 * 60000)
  page.editRecord({ currentTarget: { dataset: { id: record.eventId } } })
  await page.submitRecord({ detail: { value: { title: '离线修改', note: '' } } })
  assert.equal(events.loadEvents(events.LOCAL_EVENT_SCOPE)[0].title, '离线修改')
  page.deleteRecord({ currentTarget: { dataset: { id: record.eventId } } })
  assert.equal(page.data.rows.length, 0)
  assert.deepEqual(storage.get(oldKey), before)
})

test('离线页面开始计时，重启仍可结束，同一条记录不依赖账号', async () => {
  const first = runtime()
  await first.page.initialize()
  first.page.setData({ mode: 'timer' })
  await first.page.submitRecord({ detail: { value: { title: '离线计时', note: '' } } })
  const scope = first.events.LOCAL_EVENT_SCOPE
  const record = first.events.loadEvents(scope)[0]
  assert.equal(record.status, 'in_progress')
  const reopened = runtime(first.storage)
  await reopened.page.initialize()
  assert.equal(reopened.page.data.activeId, record.eventId)
  // Use a past start to test finish through the page without sleeping.
  first.storage.get(`activity-events:v2:${scope}`)[0].actual.startAt = new Date(Date.now() - 1000).toISOString()
  reopened.page.finishTimer()
  assert.equal(reopened.page.data.error, '')
  assert.equal(reopened.page.data.activeId, '')
  assert.equal(reopened.events.loadEvents(scope)[0].eventId, record.eventId)
  assert.equal(reopened.events.loadEvents(scope)[0].status, 'completed')
})
