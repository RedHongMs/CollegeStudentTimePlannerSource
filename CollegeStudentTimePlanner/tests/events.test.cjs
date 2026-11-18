const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { spawnSync } = require('node:child_process')
const { randomBytes } = require('node:crypto')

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
  const flags = { writeFailure: false, randomFailure: false }
  const wx = {
    getStorageSync: key => storage.has(key) ? structuredClone(storage.get(key)) : '',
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
    if (modules.has(filename)) return modules.get(filename).exports
    const module = { exports: {} }
    modules.set(filename, module)
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, wx, Promise, Error, Date, Uint8Array, setInterval, clearInterval,
      getApp: () => ({ ensureUserId: () => Promise.resolve(OWNER) }),
      Page: options => {
        page = { ...options, data: structuredClone(options.data) }
        page.setData = data => Object.assign(page.data, data)
      },
      require: name => load(path.resolve(path.dirname(filename), `${name}.js`))
    }, { filename })
    return module.exports
  }
  const events = load(path.join(output, 'utils/events.js'))
  load(path.join(output, 'pages/records/records.js'))
  return { events, page, flags, storage }
}

test('后端共享样本可被前端校验器接受，字段没有自建第二套协议', () => {
  const { events } = runtime()
  for (const name of ['manual-event-v1.json', 'timer-event-v1.json']) {
    const sample = JSON.parse(fs.readFileSync(path.resolve(__dirname,
      '../../CollegeStudentTimePlannerBackend/schemas/examples', name), 'utf8'))
    assert.doesNotThrow(() => events.validateEvent(sample))
  }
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
  const key = `activity-events:v1:${OWNER}`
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
  const record = await events.createEvent(OWNER, DRAFT, undefined, now)
  await page.initialize()
  assert.equal(page.data.activeId, record.eventId)
  events.finishEvent(OWNER, record.eventId, now + 61000)
  page.refreshRecords()
  page.editRecord({ currentTarget: { dataset: { id: record.eventId } } })
  await page.submitRecord({ detail: { value: { title: '修改名字', note: '' } } })
  const edited = events.loadEvents(OWNER)[0]
  assert.equal(edited.actual.startAt, record.actual.startAt)
  assert.equal(Date.parse(edited.actual.endAt) - Date.parse(edited.actual.startAt), 61000)
  assert.equal(edited.source, 'timer')
})
