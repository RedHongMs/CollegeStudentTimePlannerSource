const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { spawnSync } = require('node:child_process')
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-analysis-'))
after(() => fs.rmSync(output, { recursive: true, force: true }))
const compiler = path.join(path.dirname(require.resolve('typescript/package.json')), 'bin/tsc')
const compiled = spawnSync(process.execPath, [compiler, '--project', 'tsconfig.analysis.json', '--noEmit', 'false', '--outDir', output],
  { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' })
assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr)

const NOW = Date.parse('2026-12-18T12:00:00+08:00')
const NOTICE = { purpose: 'routine_analysis', version: '2026-12-18', title: 'AI 分析说明', thirdPartyHost: 'model.example',
  sections: [{ title: '用途', text: '分类日均、有效片段和按半小时取整的时段摘要，由用户逐次确认。' }] }
function event(index, startAt, endAt, category = 'education') {
  return { schemaVersion: 1, eventId: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`,
    title: '私密原始标题', note: '私密原始备注', category, source: 'manual', status: 'completed', timeZone: 'Asia/Shanghai',
    actual: { mode: 'interval', startAt, endAt }, createdAt: startAt, updatedAt: endAt }
}
function reportFor(inputs) {
  return { schemaVersion: 2, summary: '仅描述已记录的数据。', observations: ['分类时长已经核对。'], suggestions: ['继续记录。'], limitations: ['七日覆盖有限。'],
    categoryAnalysis: Object.keys(inputs.personal.minutesByCategory).map(category => ({ category, observation: '观察有单位和依据。', suggestion: '保持记录并核对。' })),
    regularityAnalysis: inputs.patterns.items.map(({ category }) => ({ category, observation: '只描述记录特征。' })),
    referenceAnalysis: [...(inputs.survey ? [{ reference: 'survey', observation: '选定调查仅供参照。' }] : []),
      ...(inputs.includeGroup ? [{ reference: 'group', observation: '群体口径与个人不同。' }] : [])] }
}
function runtime(records = [11, 12, 13].map((day, index) => event(index + 1, `2026-12-${day}T09:00:00+08:00`, `2026-12-${day}T10:00:00+08:00`))) {
  const storage = new Map([['activity-events:v2:device-local', records]])
  const requests = [], invalidated = []
  const flags = { noticeVersion: NOTICE.version, status: 200, environment: 'release', response: null }
  let component, sessionCalls = 0
  const wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: flags.environment } }),
    getStorageSync: key => storage.has(key) ? structuredClone(storage.get(key)) : '',
    request: options => {
      requests.push(options)
      if (options.url.endsWith('/api/privacy/notices')) return options.success({ statusCode: 200, data: { notices: [{ ...NOTICE, version: flags.noticeVersion }] } })
      options.success({ statusCode: flags.status, data: flags.response || reportFor(options.data) })
    }
  }
  class TestDate extends Date { static now() { return NOW } }
  const modules = new Map()
  function load(filename) {
    if (filename.endsWith(path.join('config', 'api-env.js'))) return { API_ENV: { developmentBaseUrl: 'http://127.0.0.1:3000', releaseBaseUrl: 'https://planner.example' } }
    if (modules.has(filename)) return modules.get(filename).exports
    const module = { exports: {} }; modules.set(filename, module)
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, wx, Error, Date: TestDate, setTimeout, clearTimeout,
      getApp: () => ({ ensureSession: async () => { sessionCalls++; return { userId: '11111111-1111-4111-8111-111111111111', accessToken: 'unit-session' } },
        invalidateSession: token => invalidated.push(token) }),
      Component: options => {
        const properties = Object.fromEntries(Object.entries(options.properties).map(([key, value]) => [key, value.value]))
        component = { ...options.methods, data: structuredClone({ ...properties, ...options.data }) }
        component.setData = value => Object.assign(component.data, value)
      },
      require: name => load(path.resolve(path.dirname(filename), name + '.js'))
    }, { filename })
    return module.exports
  }
  const analysis = load(path.join(output, 'utils/routine-analysis.js'))
  load(path.join(output, 'components/routine-analysis/routine-analysis.js'))
  return { analysis, component, storage, requests, flags, invalidated, sessionCalls: () => sessionCalls }
}

test('分析准备仅在本机汇总，规律和分类时长交叉一致，未记录日期不补零', () => {
  const r = runtime()
  const inputs = r.analysis.prepareRoutineAnalysis(true, true, NOW)
  assert.equal(r.requests.length, 0)
  assert.equal(r.sessionCalls(), 0)
  assert.equal(inputs.personal.recordedDays, 3)
  assert.equal(inputs.personal.minutesByCategory.education, 60)
  assert.equal(inputs.patterns.items[0].activeDays, 3)
  assert.equal(inputs.patterns.items[0].segmentCount, 3)
  assert.equal(inputs.patterns.items[0].meanMinutesPerActiveDay, 60)
  assert.equal(inputs.patterns.items[0].typicalStartMinute, 540)
  assert.ok(inputs.survey.label.length)
  assert.equal(inputs.includeGroup, true)
  assert.doesNotMatch(JSON.stringify(inputs), /私密|startAt|endAt|eventId|title|note/)
})

test('微小时长舍入为零的分类不会留在规律摘要中导致协议不一致', () => {
  const r = runtime([11, 12, 13].map((day, index) => event(index + 1, `2026-12-${day}T09:00:00+08:00`, `2026-12-${day}T10:00:00+08:00`)).concat(
    event(4, '2026-12-14T09:00:00+08:00', '2026-12-14T09:00:00.600+08:00', 'work')))
  const inputs = r.analysis.prepareRoutineAnalysis(false, false, NOW)
  assert.equal(inputs.personal.minutesByCategory.work, undefined)
  assert.equal(inputs.patterns.items.some(item => item.category === 'work'), false)
})

test('旧版说明不能用于新规律摘要，查看或取消说明都不登录、不发分析', async () => {
  const r = runtime()
  r.flags.noticeVersion = '2026-12-09'
  await r.component.openAnalysisNotice()
  assert.match(r.component.data.error, /版本/)
  assert.equal(r.component.data.notice, null)
  assert.equal(r.sessionCalls(), 0)
  r.flags.noticeVersion = NOTICE.version
  await r.component.openAnalysisNotice()
  assert.equal(r.component.data.recordedDays, 3)
  assert.equal(r.component.data.patternRows[0].feature, '多日出现 · 主时段较集中')
  r.component.cancelAnalysis()
  await r.component.confirmAnalysis()
  assert.equal(r.requests.filter(request => request.method === 'POST').length, 0)
  assert.equal(r.sessionCalls(), 0)
})

test('同意只发送冻结的聚合快照与本次说明版本，重复点击不重复提交，按三类分节展示', async () => {
  const r = runtime()
  await r.component.openAnalysisNotice()
  const approved = structuredClone(r.component.data.inputs)
  r.storage.set('activity-events:v2:device-local', [])
  r.component.setData({ includeSurvey: false, includeGroup: false })
  const pending = r.component.confirmAnalysis()
  await r.component.confirmAnalysis()
  await pending
  const posts = r.requests.filter(request => request.method === 'POST')
  assert.equal(posts.length, 1)
  assert.equal(posts[0].header.Authorization, 'Bearer unit-session')
  assert.deepEqual(JSON.parse(JSON.stringify(posts[0].data)), { consent: { purpose: NOTICE.purpose, version: NOTICE.version, accepted: true }, ...approved })
  assert.doesNotMatch(JSON.stringify(posts[0].data), /私密|startAt|endAt|eventId/)
  assert.equal(r.component.data.categoryRows[0].label, '学习')
  assert.equal(r.component.data.regularityRows.length, 1)
  assert.equal(r.component.data.referenceRows.length, 2)
  assert.equal(r.component.data.busy, false)
})

test('新版报告拒绝缺失分类、重复分类、未知分类和重复或未选择参照', async () => {
  const r = runtime()
  const inputs = r.analysis.prepareRoutineAnalysis(false, false, NOW)
  const notice = await r.analysis.fetchRoutineAnalysisNotice()
  const invalid = [
    report => { delete report.schemaVersion },
    report => { report.categoryAnalysis = [] },
    report => { report.categoryAnalysis.push(report.categoryAnalysis[0]) },
    report => { report.categoryAnalysis[0].category = 'invented' },
    report => { report.regularityAnalysis = [] },
    report => { report.referenceAnalysis = [{ reference: 'group', observation: '未选择' }] }
  ]
  for (const mutate of invalid) {
    const report = reportFor(inputs); mutate(report); r.flags.response = report
    await assert.rejects(r.analysis.requestRoutineAnalysis(notice, inputs), /格式/)
  }
})

test('401清除失效会话，409要求重看说明，均不自动重试模型请求', async () => {
  const r = runtime()
  const inputs = r.analysis.prepareRoutineAnalysis(false, false, NOW)
  const notice = await r.analysis.fetchRoutineAnalysisNotice()
  r.flags.status = 401
  await assert.rejects(r.analysis.requestRoutineAnalysis(notice, inputs), /登录/)
  assert.deepEqual(r.invalidated, ['unit-session'])
  r.flags.status = 409
  await assert.rejects(r.analysis.requestRoutineAnalysis(notice, inputs), /说明已更新/)
  assert.equal(r.requests.filter(request => request.method === 'POST').length, 2)
})

test('HTTP开发分析始终使用独立合成样例，真实本机文本不会进入请求', () => {
  const r = runtime()
  r.flags.environment = 'develop'
  const inputs = r.analysis.prepareRoutineAnalysis(true, true, NOW)
  assert.equal(inputs.personal.recordedDays, 7)
  assert.ok(inputs.patterns.items.length > 1)
  assert.doesNotMatch(JSON.stringify(inputs), /私密/)
})

test('13类七日全量摘要有相同分母，界限内且新版报告完整覆盖各类', async () => {
  const categories = ['sleep', 'meals', 'education', 'work', 'household', 'exercise', 'leisure', 'travel', 'health', 'social', 'unpaid_work', 'personal', 'other']
  const records = []
  for (let day = 11; day <= 17; day++) {
    const midnight = Date.parse(`2026-12-${day}T00:00:00+08:00`)
    categories.forEach((category, index) => records.push(event(records.length + 1,
      new Date(midnight + index * 40 * 60000).toISOString(), new Date(midnight + (index + 1) * 40 * 60000).toISOString(), category)))
  }
  const r = runtime(records)
  const inputs = r.analysis.prepareRoutineAnalysis(true, true, NOW)
  assert.equal(inputs.personal.recordedDays, 7)
  assert.equal(inputs.patterns.items.length, 13)
  for (const item of inputs.patterns.items) {
    assert.equal(item.activeDays, 7)
    assert.equal(item.segmentCount, 7)
    assert.equal(item.durationStdDevMinutes, 0)
    assert.equal(item.meanMinutesPerActiveDay * item.activeDays, inputs.personal.minutesByCategory[item.category] * inputs.personal.recordedDays)
    assert.ok(item.typicalStartMinute >= 0 && item.typicalStartMinute <= 1410 && item.typicalStartMinute % 30 === 0)
  }
  const notice = await r.analysis.fetchRoutineAnalysisNotice()
  const report = await r.analysis.requestRoutineAnalysis(notice, inputs)
  assert.equal(report.categoryAnalysis.length, 13)
  assert.equal(report.regularityAnalysis.length, 13)
  assert.ok(Buffer.byteLength(JSON.stringify(inputs)) < 16 * 1024)
})
