const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { spawnSync } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-cloud-'))
after(() => fs.rmSync(output, { recursive: true, force: true }))
const compiler = path.join(path.dirname(require.resolve('typescript/package.json')), 'bin/tsc')
const compiled = spawnSync(process.execPath, [compiler, '--project', 'tsconfig.cloud.json', '--noEmit', 'false', '--outDir', output], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' })
assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr)
const OWNER = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const NOTICE = { purpose: 'cloud_storage', version: '2026-12-18', title: '自动云存', sections: [{ key: 0, title: '数据', text: '完整作息和图片' }] }
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)) }

function runtime(shared = {}) {
  const storage = shared.storage || new Map(), files = shared.files || new Map()
  const requests = [], timers = new Map()
  const flags = { userId: OWNER, networkFailure: false, loseResponse: false, failWriteKey: '', fileFailure: false, autoResponse: true }
  const server = shared.server || { enabled: false, grantId: null, revision: 0, snapshot: null, lastSyncedAt: null, lastWriteId: null }
  let timerId = 0, networkHandler
  function state() { return { enabled: server.enabled, grantId: server.grantId, revision: server.revision,
    hasSnapshot: !!server.snapshot, lastSyncedAt: server.lastSyncedAt, eventCount: server.snapshot?.events.length || 0,
    snapshotBytes: server.snapshot ? Buffer.byteLength(JSON.stringify(server.snapshot)) : 0, lastWriteId: server.lastWriteId,
    legacyProfile: !!server.legacyProfileRecord, legacyAppearance: !!server.legacyAppearanceRecord } }
  function respond(options) {
    if (flags.networkFailure) return options.fail({ errMsg: 'request:fail timeout' })
    const pathname = new URL(options.url).pathname
    if (pathname === '/api/profile') return options.success({ statusCode: 200, data: { profile: server.legacyProfileRecord || null } })
    if (pathname === '/api/appearance') return options.success({ statusCode: 200, data: { settings: server.legacyAppearanceRecord || null } })
    if (pathname === '/api/privacy/notices') return options.success({ statusCode: 200, data: { notices: [NOTICE] } })
    if (pathname === '/api/cloud-storage') return options.success({ statusCode: 200, data: state() })
    if (pathname.endsWith('/consent')) {
      server.enabled = options.method === 'PUT'; server.grantId = server.enabled ? 'grant-a' : null
      return options.success({ statusCode: 200, data: state() })
    }
    if (options.method === 'GET') return options.success({ statusCode: 200, data: { revision: server.revision, snapshot: server.snapshot } })
    if (options.method === 'DELETE') {
      if (options.data.baseRevision !== server.revision) return options.success({ statusCode: 409, data: {} })
      server.snapshot = null; server.enabled = false; server.grantId = null; server.revision++; server.lastWriteId = null
      if (options.data.includeLegacy) { server.legacyProfileRecord = null; server.legacyAppearanceRecord = null }
      return options.success({ statusCode: 200, data: state() })
    }
    if (options.data.writeId === server.lastWriteId) return options.success({ statusCode: 200, data: state() })
    if (options.data.baseRevision !== server.revision || !server.enabled || options.data.grantId !== server.grantId) return options.success({ statusCode: 409, data: {} })
    server.snapshot = structuredClone(options.data.snapshot); server.revision++; server.lastWriteId = options.data.writeId; server.lastSyncedAt = Date.now()
    if (flags.loseResponse) { flags.loseResponse = false; return options.fail({ errMsg: 'request:fail timeout' }) }
    options.success({ statusCode: 200, data: state() })
  }
  const manager = {
    accessSync: file => { if (!files.has(file)) throw Error('missing') },
    readFile: options => {
      if (!files.has(options.filePath)) return options.fail({})
      const value = files.get(options.filePath)
      options.success({ data: value })
    },
    writeFile: options => { if (flags.fileFailure) return options.fail({}); files.set(options.filePath, options.data); options.success({}) },
    unlink: options => { files.delete(options.filePath); options.success?.({}) },
    saveFile: options => { files.set(options.filePath || 'saved/' + options.tempFilePath, files.get(options.tempFilePath)); options.success({ savedFilePath: options.filePath || 'saved/' + options.tempFilePath }) },
    removeSavedFile: options => { files.delete(options.filePath) }
  }
  const wx = {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getStorageSync: key => storage.has(key) ? structuredClone(storage.get(key)) : '',
    setStorageSync: (key, value) => { if (flags.failWriteKey === key) { flags.failWriteKey = ''; throw Error('full') } storage.set(key, structuredClone(value)) },
    removeStorageSync: key => storage.delete(key),
    getFileSystemManager: () => manager,
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release' } }),
    getRandomValues: options => { const bytes = randomBytes(options.length); options.success({ randomValues: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }) },
    onNetworkStatusChange: handler => { networkHandler = handler },
    request: options => { requests.push(options); if (flags.autoResponse) respond(options) }
  }
  const modules = new Map()
  function load(relative) {
    const filename = path.join(output, relative)
    if (filename === path.join(output, 'config/api-env.js')) return { API_ENV: { developmentBaseUrl: 'https://planner.example', releaseBaseUrl: 'https://planner.example' } }
    if (modules.has(filename)) return modules.get(filename).exports
    const module = { exports: {} }; modules.set(filename, module)
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, wx, Promise, Error, Date, Set, WeakMap, ArrayBuffer, Uint8Array,
      setTimeout: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, delay }); return id }, clearTimeout: id => timers.delete(id),
      getApp: () => ({ ensureSession: async () => ({ userId: flags.userId, accessToken: 'cloud-test' }), invalidateSession: () => {} }),
      require: name => load(path.relative(output, path.resolve(path.dirname(filename), name + '.js')))
    }, { filename })
    return module.exports
  }
  const cloud = load('utils/cloud-storage.js')
  const snapshot = load('utils/cloud-snapshot.js')
  const restore = load('utils/cloud-restore.js')
  const appearance = load('utils/appearance.js')
  const changes = load('utils/local-changes.js')
  cloud.initializeCloudStorage()
  return { storage, files, server, requests, flags, timers, state, respond, cloud, snapshot, restore, appearance, changes,
    events: load('utils/events.js'), profile: load('utils/user-profile.js'), preferences: load('utils/routine-comparison-selection.js'),
    async tick() { const entry = timers.entries().next().value; if (entry) { timers.delete(entry[0]); entry[1].fn(); await flush() } },
    network: () => networkHandler?.({ isConnected: true }) }
}

test('授权前本机修改与页面状态读取不上传，开启后冻结整包自动保存', async () => {
  const r = runtime()
  r.appearance.saveAppearance({ ...r.appearance.DEFAULT_APPEARANCE, theme: 'sand' })
  assert.equal(r.requests.length, 0)
  await r.cloud.refreshCloudStorage(OWNER)
  assert.equal(r.requests.filter(x => x.method === 'PUT').length, 0)
  await r.cloud.enableCloudStorage(NOTICE)
  assert.equal(r.server.snapshot.appearance.theme, 'sand')
  assert.equal(r.cloud.cloudStorageView().phase, 'idle')
  assert.equal(r.server.revision, 1)
  r.appearance.publishAppearance({ ...r.appearance.DEFAULT_APPEARANCE, brightness: 10 })
  assert.equal(r.timers.size, 0)
  r.appearance.saveAppearance({ ...r.appearance.DEFAULT_APPEARANCE, theme: 'midnight' })
  await r.tick()
  assert.equal(r.server.snapshot.appearance.theme, 'midnight')
  assert.equal(r.server.revision, 2)
  assert.ok(!JSON.stringify(r.server.snapshot).includes('imagePath'))
})

test('整包覆盖原始记录与图片但排除开发样例和凭证，超限不悄悄遗漏', async () => {
  const r = runtime()
  const avatar = 'wxfile://usr/avatar.png', background = 'wxfile://usr/planner-background-source.png'
  r.files.set(avatar, PNG); r.files.set(background, PNG)
  r.storage.set('user-profile:' + OWNER, { nickname: '昵称', avatarPath: avatar, gender: 'female', birthday: '2001-01-01', bio: '简介' })
  r.appearance.saveAppearance({ ...r.appearance.DEFAULT_APPEARANCE, background: 'image', imagePath: background, uiBlur: 6 })
  const events = r.events.developmentSampleEvents(Date.now(), 1)
  r.storage.set('activity-events:v2:device-local', events)
  r.storage.set('activity-events:v2:development-samples', [{ private: 'sample' }])
  const snapshot = await r.snapshot.captureCloudSnapshot(OWNER)
  assert.equal(snapshot.events.length, events.length)
  assert.equal(snapshot.profile.avatar.dataBase64, PNG)
  assert.equal(snapshot.backgroundImage.dataBase64, PNG)
  assert.equal(snapshot.appearance.uiBlur, 6)
  assert.ok(!JSON.stringify(snapshot).includes('avatarPath'))
  assert.ok(!JSON.stringify(snapshot).includes('sample'))
  assert.throws(() => r.snapshot.validateSnapshotImage({ mimeType: 'image/jpeg', dataBase64: PNG }, 1024))
  assert.throws(() => r.snapshot.validateSnapshotImage({ mimeType: 'image/png', dataBase64: PNG }, 8))
})

test('网络已写入但回包丢失时通过writeId确认，不重复覆盖，重启恢复待重试内容', async () => {
  const r = runtime()
  r.flags.loseResponse = true
  await assert.rejects(r.cloud.enableCloudStorage(NOTICE), /超时/)
  assert.equal(r.server.revision, 1)
  const deviceKey = 'cloud-storage:device:v1:' + OWNER
  const pending = r.storage.get(deviceKey).pending
  assert.ok(pending)
  assert.ok(r.files.has(pending.filePath))
  const restarted = runtime(r)
  await restarted.cloud.resumeCloudStorage(OWNER)
  assert.equal(restarted.cloud.cloudStorageView().phase, 'idle')
  assert.equal(r.server.revision, 1)
  assert.equal(restarted.storage.get(deviceKey).pending, null)
  assert.ok(!restarted.files.has(pending.filePath))
})

test('失败重试使用同一份冻结内容，后来的本机修改排在下一次', async () => {
  const r = runtime()
  await r.cloud.enableCloudStorage(NOTICE)
  r.appearance.saveAppearance({ ...r.appearance.DEFAULT_APPEARANCE, theme: 'sand' })
  r.flags.autoResponse = false
  const saving = r.cloud.syncCloudStorageNow()
  await flush()
  r.respond(r.requests.at(-1))
  await flush()
  const first = r.requests.at(-1)
  assert.equal(first.method, 'PUT')
  first.fail({ errMsg: 'request:fail timeout' })
  await assert.rejects(saving)
  r.appearance.saveAppearance({ ...r.appearance.DEFAULT_APPEARANCE, theme: 'forest' })
  r.flags.autoResponse = true
  await r.cloud.syncCloudStorageNow()
  const second = r.requests.filter(x => x.url.endsWith('/snapshot') && x.method === 'PUT').at(-1)
  assert.equal(second.data.writeId, first.data.writeId)
  assert.equal(JSON.stringify(second.data.snapshot), JSON.stringify(first.data.snapshot))
  assert.equal(r.server.snapshot.appearance.theme, 'sand')
  await r.tick()
  assert.equal(r.server.snapshot.appearance.theme, 'forest')
})

test('未知基线和跨设备版本变化停在冲突，明确覆盖也检查确认版本', async () => {
  const r = runtime()
  await r.cloud.enableCloudStorage(NOTICE)
  const fresh = runtime({ server: r.server })
  await fresh.cloud.refreshCloudStorage(OWNER)
  assert.equal(fresh.cloud.cloudStorageView().phase, 'conflict')
  assert.equal(fresh.requests.filter(x => x.method === 'PUT').length, 0)
  await fresh.cloud.enableCloudStorage(NOTICE)
  assert.equal(fresh.cloud.cloudStorageView().phase, 'conflict')
  r.server.revision++
  await assert.rejects(fresh.cloud.overwriteWithLocalData(r.server.revision - 1), /变化/)
  assert.equal(r.server.revision, 2)
  await fresh.cloud.overwriteWithLocalData(2)
  assert.equal(r.server.revision, 3)
})

test('暂停立即取消排队，保留云端；删除确认版本并不改本机数据', async () => {
  const r = runtime()
  await r.cloud.enableCloudStorage(NOTICE)
  r.appearance.saveAppearance({ ...r.appearance.DEFAULT_APPEARANCE, theme: 'forest' })
  await r.cloud.pauseAutomaticCloudStorage()
  assert.equal(r.timers.size, 0)
  assert.ok(r.server.snapshot)
  const writes = r.requests.filter(x => x.url.endsWith('/snapshot') && x.method === 'PUT').length
  r.appearance.saveAppearance(r.appearance.DEFAULT_APPEARANCE)
  await r.tick()
  assert.equal(r.requests.filter(x => x.url.endsWith('/snapshot') && x.method === 'PUT').length, writes)
  const before = JSON.stringify(r.appearance.loadAppearance())
  await assert.rejects(r.cloud.deleteUnifiedCloudBackup(0), /变化/)
  await r.cloud.deleteUnifiedCloudBackup(r.server.revision)
  assert.equal(r.server.snapshot, null)
  assert.equal(r.server.enabled, false)
  assert.equal(JSON.stringify(r.appearance.loadAppearance()), before)
})

test('恢复原始记录、图片与偏好，确认后有本机修改则拒绝覆盖', async () => {
  const r = runtime()
  const snapshot = await r.snapshot.captureCloudSnapshot(OWNER)
  snapshot.profile.nickname = '云端昵称'
  snapshot.backgroundImage = { mimeType: 'image/png', dataBase64: PNG }
  snapshot.appearance.background = 'image'
  snapshot.comparison.surveyEnabled = true
  const revision = r.changes.localChangeRevision()
  r.appearance.saveAppearance({ ...r.appearance.DEFAULT_APPEARANCE, theme: 'forest' })
  await assert.rejects(r.restore.applyCloudSnapshot(snapshot, OWNER, revision), /变化/)
  assert.equal(r.profile.loadUserProfile(OWNER).nickname, '')
  await r.restore.applyCloudSnapshot(snapshot, OWNER, r.changes.localChangeRevision())
  assert.equal(r.profile.loadUserProfile(OWNER).nickname, '云端昵称')
  assert.ok(r.files.has(r.appearance.loadAppearance().imagePath))
  assert.equal(r.preferences.loadRoutineComparisonEnabled(), true)
})

test('恢复中途存储失败回滚全部旧值，不删原图片', async () => {
  const r = runtime()
  const oldImage = 'wxfile://usr/planner-background-original.png'
  r.files.set(oldImage, PNG)
  r.appearance.saveAppearance({ ...r.appearance.DEFAULT_APPEARANCE, background: 'image', imagePath: oldImage, theme: 'forest' })
  const snapshot = await r.snapshot.captureCloudSnapshot(OWNER)
  snapshot.profile.nickname = '不应生效'
  snapshot.appearance.theme = 'sand'
  const before = JSON.stringify([...r.storage])
  r.flags.failWriteKey = 'appearance:v1:device-local'
  await assert.rejects(r.restore.applyCloudSnapshot(snapshot, OWNER, r.changes.localChangeRevision()))
  assert.equal(JSON.stringify([...r.storage]), before)
  assert.ok(r.files.has(oldImage))
  assert.equal(r.files.size, 1)
})

test('旧独立云端副本明确显示，可手动恢复且删除包括旧副本', async () => {
  const r = runtime()
  r.server.legacyProfileRecord = { nickname: '旧云端', gender: 'female', birthday: null, bio: '旧简介', hasAvatar: false }
  r.server.legacyAppearanceRecord = { schemaVersion: 1, theme: 'forest', background: 'image', brightness: 50, transparency: 0, blur: 8, uiTransparency: 10, uiBlur: 9 }
  await r.cloud.refreshCloudStorage(OWNER)
  assert.equal(r.cloud.cloudStorageView().status.legacyProfile, true)
  assert.equal(r.cloud.cloudStorageView().status.hasSnapshot, false)
  await r.cloud.restoreLegacyCloudData()
  assert.equal(r.profile.loadUserProfile(OWNER).nickname, '旧云端')
  assert.equal(r.appearance.loadAppearance().theme, 'forest')
  assert.equal(r.appearance.loadAppearance().background, 'theme')
  assert.equal(r.requests.filter(x => x.method === 'PUT').length, 0)
  await r.cloud.deleteUnifiedCloudBackup(r.server.revision)
  assert.equal(r.requests.at(-1).data.includeLegacy, true)
  assert.equal(r.server.legacyProfileRecord, null)
  assert.equal(r.server.legacyAppearanceRecord, null)
  assert.equal(r.profile.loadUserProfile(OWNER).nickname, '旧云端')
})

test('授权说明版本不匹配不得开启或上传，账号退出立即停止后续写入', async () => {
  const r = runtime()
  await assert.rejects(r.cloud.enableCloudStorage({ ...NOTICE, version: 'old' }), /说明/)
  assert.equal(r.requests.length, 0)
  await r.cloud.enableCloudStorage(NOTICE)
  r.appearance.saveAppearance({ ...r.appearance.DEFAULT_APPEARANCE, theme: 'forest' })
  r.flags.autoResponse = false
  const syncing = r.cloud.syncCloudStorageNow()
  await flush()
  const statusRequest = r.requests.at(-1)
  r.cloud.stopCloudStorage()
  r.respond(statusRequest)
  await syncing
  assert.equal(r.cloud.cloudStorageView().userId, '')
  assert.equal(r.requests.filter(x => x.method === 'PUT' && x.url.endsWith('/snapshot')).length, 1)
  assert.equal(r.server.snapshot.appearance.theme, 'default')
})

test('恢复图片写入期间账号变化取消落盘，不改任何本机数据', async () => {
  const r = runtime()
  const snapshot = await r.snapshot.captureCloudSnapshot(OWNER)
  snapshot.profile.nickname = '不得写入'
  snapshot.profile.avatar = { mimeType: 'image/png', dataBase64: PNG }
  const before = JSON.stringify([...r.storage])
  await assert.rejects(r.restore.applyCloudSnapshot(snapshot, OWNER, r.changes.localChangeRevision(), () => false), /取消/)
  assert.equal(JSON.stringify([...r.storage]), before)
  assert.equal(r.files.size, 0)
})

test('自动授权绑定账号，其他账号资料变化不进入当前快照', async () => {
  const r = runtime()
  await r.cloud.enableCloudStorage(NOTICE)
  const before = r.server.revision
  await r.profile.saveUserProfile(OTHER, { ...r.profile.EMPTY_PROFILE, nickname: '另一个人' })
  assert.equal(r.timers.size, 0)
  assert.equal(r.server.revision, before)
  r.cloud.stopCloudStorage()
  r.flags.userId = OTHER
  await r.cloud.resumeCloudStorage(OTHER)
  assert.equal(r.cloud.cloudStorageView().autoEnabled, false)
  assert.equal(r.server.revision, before)
})

test('文件持久化失败或无效快照保留原本机状态，不进入部分恢复', async () => {
  const r = runtime()
  const snapshot = await r.snapshot.captureCloudSnapshot(OWNER)
  snapshot.profile.avatar = { mimeType: 'image/png', dataBase64: PNG }
  const before = JSON.stringify([...r.storage])
  r.flags.fileFailure = true
  await assert.rejects(r.restore.applyCloudSnapshot(snapshot, OWNER, r.changes.localChangeRevision()), /写入失败/)
  assert.equal(JSON.stringify([...r.storage]), before)
  assert.equal(r.files.size, 0)
  assert.throws(() => r.snapshot.validateCloudSnapshot({ ...snapshot, events: [{ invalid: true }] }))
})

test('冷启动只恢复明确批准的账号，暂停后不自动登录或读取云端', async () => {
  const fresh = runtime()
  await fresh.cloud.resumeApprovedCloudStorage()
  assert.equal(fresh.requests.length, 0)
  const r = runtime()
  await r.cloud.enableCloudStorage(NOTICE)
  r.appearance.saveAppearance({ ...r.appearance.DEFAULT_APPEARANCE, theme: 'forest' })
  const resumed = runtime(r)
  await resumed.cloud.resumeApprovedCloudStorage()
  await resumed.tick()
  assert.equal(r.server.snapshot.appearance.theme, 'forest')
  await resumed.cloud.pauseAutomaticCloudStorage()
  const paused = runtime(resumed)
  await paused.cloud.resumeApprovedCloudStorage()
  assert.equal(paused.requests.length, 0)
})

test('原始记录写入才通知，开发样例与保存失败不进入自动队列', async () => {
  const r = runtime()
  const changes = []
  r.changes.subscribeLocalChanges(change => changes.push(change.category))
  await r.events.createEvent('device-local', { title: '学习', category: 'education', note: '备注' }, { mode: 'interval', startAt: '2026-12-17T00:00:00Z', endAt: '2026-12-17T01:00:00Z' })
  assert.deepEqual(changes, ['records'])
  await r.events.createEvent('development-samples', { title: '样例', category: 'education', note: '' }, { startAt: '2026-12-17T00:00:00Z', endAt: '2026-12-17T01:00:00Z' })
  assert.deepEqual(changes, ['records'])
  r.flags.failWriteKey = 'activity-events:v2:device-local'
  await assert.rejects(r.events.createEvent('device-local', { title: '不能保存', category: 'education', note: '' }, { startAt: '2026-12-17T02:00:00Z', endAt: '2026-12-17T03:00:00Z' }))
  assert.deepEqual(changes, ['records'])
})

test('授权请求返回前已换号，不把旧账号同意应用到新账号', async () => {
  const r = runtime()
  r.flags.autoResponse = false
  const enabling = r.cloud.enableCloudStorage(NOTICE)
  await flush()
  const consent = r.requests.at(-1)
  assert.match(consent.url, /\/consent$/)
  r.cloud.stopCloudStorage()
  r.flags.userId = OTHER
  await r.cloud.resumeCloudStorage(OTHER)
  r.respond(consent)
  await assert.rejects(enabling, /账号已变化/)
  assert.equal(r.cloud.cloudStorageView().userId, OTHER)
  assert.equal(r.cloud.cloudStorageView().autoEnabled, false)
  assert.equal(r.requests.filter(x => x.url.endsWith('/snapshot')).length, 0)
})
