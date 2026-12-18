const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { spawnSync } = require('node:child_process')

const output = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-profile-'))
after(() => fs.rmSync(output, { recursive: true, force: true }))
const compiler = path.join(path.dirname(require.resolve('typescript/package.json')), 'bin/tsc')
const compiled = spawnSync(process.execPath, [compiler, '--project', 'tsconfig.profile.json',
  '--noEmit', 'false', '--outDir', output], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' })
assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr)

const USER_A = '7c3585e1-f1f9-4f77-8df2-d0f5cd3a1f46'
const USER_B = 'f471b238-022b-410f-97d7-88cf6eec48e6'

function runtime() {
  const storage = new Map()
  const files = new Set()
  const fileBytes = new Map()
  const requests = []
  const invalidated = []
  const flags = { storageFailure: false, fileFailure: false, removeFailure: false,
    loginFailure: false, logoutFailure: false }
  let logoutCalls = 0
  let page
  let account
  let chooseMedia
  const fileManager = {
    readFile: options => files.has(options.filePath) ? options.success({ data: fileBytes.get(options.filePath) || new Uint8Array([255,216,255,0]).buffer }) : options.fail({}),
    writeFile: options => { files.add(options.filePath); fileBytes.set(options.filePath, options.data); options.success({}) },
    unlink: options => { files.delete(options.filePath); fileBytes.delete(options.filePath) },
    accessSync: file => { if (!files.has(file)) throw new Error('missing') },
    saveFile: options => {
      if (flags.fileFailure) return options.fail({})
      const savedFilePath = `saved/${options.tempFilePath}`
      files.add(savedFilePath)
      if (fileBytes.has(options.tempFilePath)) fileBytes.set(savedFilePath, fileBytes.get(options.tempFilePath))
      options.success({ savedFilePath })
    },
    removeSavedFile: options => {
      if (flags.removeFailure) throw new Error('cleanup failed')
      files.delete(options.filePath)
    }
  }
  const wx = {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    request: options => { requests.push(options) },
    getStorageSync: key => storage.has(key) ? structuredClone(storage.get(key)) : '',
    setStorageSync: (key, value) => {
      if (flags.storageFailure) throw new Error('full')
      storage.set(key, structuredClone(value))
    },
    removeStorageSync: key => {
      if (flags.storageFailure) throw new Error('unavailable')
      storage.delete(key)
    },
    getFileSystemManager: () => fileManager,
    chooseImage: options => { chooseMedia = options },
    showToast: () => {},
    showModal: options => options.success({ confirm: true })
  }
  const modules = new Map()
  function load(filename) {
    if (filename === path.join(output, 'config/api-env.js')) return { API_ENV: {
      developmentBaseUrl: 'https://planner.example', releaseBaseUrl: 'https://planner.example'
    } }
    if (modules.has(filename)) return modules.get(filename).exports
    const module = { exports: {} }
    modules.set(filename, module)
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, wx, Promise, Error, ArrayBuffer, Uint8Array,
      getApp: () => ({
        globalData: { userId: USER_A },
        ensureSession: async () => ({ userId: USER_A, accessToken: 'test-profile-session' }),
        invalidateSession: token => { invalidated.push(token) },
        verifySession: () => flags.loginFailure
          ? Promise.reject(new Error('暂时无法识别用户')) : Promise.resolve(USER_A),
        logout: () => {
          logoutCalls++
          return flags.logoutFailure ? Promise.reject(new Error('offline')) : Promise.resolve()
        }
      }),
      Component: options => {
        page = { ...options.methods, data: structuredClone(options.data) }
        page.setData = changes => {
          for (const [key, value] of Object.entries(changes)) {
            const parts = key.split('.')
            if (parts.length === 2) page.data[parts[0]][parts[1]] = value
            else page.data[key] = value
          }
        }
      },
      Page: options => {
        account = { ...options, data: structuredClone(options.data) }
        account.setData = changes => {
          for (const [key, value] of Object.entries(changes)) {
            const parts = key.split('.')
            if (parts.length === 2) account.data[parts[0]][parts[1]] = value
            else account.data[key] = value
          }
        }
      },
      require: name => load(path.resolve(path.dirname(filename), `${name}.js`))
    }, { filename })
    return module.exports
  }
  const profile = load(path.join(output, 'utils/user-profile.js'))
  load(path.join(output, 'pages/index/index.js'))
  const cloud = load(path.join(output, 'utils/profile-cloud.js'))
  load(path.join(output, 'pages/account-cloud/account-cloud.js'))
  return { profile, cloud, changes: load(path.join(output, 'utils/local-changes.js')), storage, files, fileBytes, requests, invalidated, account, flags, page, selectedMedia: () => chooseMedia,
    logoutCalls: () => logoutCalls }
}

test('昵称和头像均可留空，也可只填写一项', async () => {
  const { profile } = runtime()
  const empty = await profile.saveUserProfile(USER_A, { nickname: '', avatarPath: '' })
  assert.equal(empty.nickname, '')
  assert.equal(empty.avatarPath, '')
  const named = await profile.saveUserProfile(USER_A, { nickname: '  小林  ', avatarPath: '' })
  assert.equal(named.nickname, '小林')
  const avatarOnly = await profile.saveUserProfile(USER_B, { nickname: '', avatarPath: 'temp.jpg' })
  assert.equal(avatarOnly.nickname, '')
  assert.equal(avatarOnly.avatarPath, 'saved/temp.jpg')
})

test('资料按账号隔离，临时头像转持久文件后可重新读取', async () => {
  const { profile, files } = runtime()
  await profile.saveUserProfile(USER_A, { nickname: '甲', avatarPath: 'a.jpg' })
  await profile.saveUserProfile(USER_B, { nickname: '乙', avatarPath: 'b.jpg' })
  assert.equal(profile.loadUserProfile(USER_A).nickname, '甲')
  assert.equal(profile.loadUserProfile(USER_B).nickname, '乙')
  assert.equal(profile.loadUserProfile(USER_A).avatarPath, 'saved/a.jpg')
  assert.ok(files.has('saved/a.jpg'))
  assert.ok(files.has('saved/b.jpg'))
})

test('替换和移除头像时清理旧文件，修改昵称不重复保存头像', async () => {
  const { profile, files } = runtime()
  await profile.saveUserProfile(USER_A, { nickname: '', avatarPath: 'old.jpg' })
  await profile.saveUserProfile(USER_A, { nickname: '新名字', avatarPath: 'saved/old.jpg' })
  assert.deepEqual([...files], ['saved/old.jpg'])
  await profile.saveUserProfile(USER_A, { nickname: '新名字', avatarPath: 'new.jpg' })
  assert.deepEqual([...files], ['saved/new.jpg'])
  await profile.saveUserProfile(USER_A, { nickname: '新名字', avatarPath: '' })
  assert.equal(files.size, 0)
})

test('头像持久化失败时保留原资料和旧文件', async () => {
  const { profile, flags, files } = runtime()
  await profile.saveUserProfile(USER_A, { nickname: '原名字', avatarPath: 'old.jpg' })
  flags.fileFailure = true
  await assert.rejects(profile.saveUserProfile(USER_A, { nickname: '新名字', avatarPath: 'new.jpg' }), /头像保存失败/)
  assert.equal(profile.loadUserProfile(USER_A).nickname, '原名字')
  assert.deepEqual([...files], ['saved/old.jpg'])
})

test('写缓存失败时回滚新文件，保留原资料', async () => {
  const { profile, flags, files } = runtime()
  await profile.saveUserProfile(USER_A, { nickname: '原名字', avatarPath: 'old.jpg' })
  flags.storageFailure = true
  await assert.rejects(profile.saveUserProfile(USER_A, { nickname: '新名字', avatarPath: 'new.jpg' }), /原资料已保留/)
  assert.equal(profile.loadUserProfile(USER_A).nickname, '原名字')
  assert.deepEqual([...files], ['saved/old.jpg'])
})

test('文件丢失只回退头像，保留名字', async () => {
  const { profile, files } = runtime()
  await profile.saveUserProfile(USER_A, { nickname: '小林', avatarPath: 'a.jpg' })
  files.clear()
  const loaded = profile.loadUserProfile(USER_A)
  assert.equal(loaded.nickname, '小林')
  assert.equal(loaded.avatarPath, '')
})

test('清除当前账号不影响其他账号，缓存移除失败不删旧文件', async () => {
  const { profile, flags, files } = runtime()
  await profile.saveUserProfile(USER_A, { nickname: '甲', avatarPath: 'a.jpg' })
  await profile.saveUserProfile(USER_B, { nickname: '乙', avatarPath: 'b.jpg' })
  flags.storageFailure = true
  assert.throws(() => profile.clearUserProfile(USER_A))
  assert.ok(files.has('saved/a.jpg'))
  flags.storageFailure = false
  profile.clearUserProfile(USER_A)
  assert.equal(profile.loadUserProfile(USER_A).nickname, '')
  assert.equal(profile.loadUserProfile(USER_B).nickname, '乙')
  assert.deepEqual([...files], ['saved/b.jpg'])
})

test('清理旧文件失败不会把成功保存报告为失败', async () => {
  const { profile, flags } = runtime()
  await profile.saveUserProfile(USER_A, { nickname: '原', avatarPath: 'old.jpg' })
  flags.removeFailure = true
  await profile.saveUserProfile(USER_A, { nickname: '新', avatarPath: 'new.jpg' })
  assert.equal(profile.loadUserProfile(USER_A).nickname, '新')
})

test('未识别用户不能保存，过长昵称不会覆盖原资料', async () => {
  const { profile } = runtime()
  await assert.rejects(profile.saveUserProfile('', { nickname: '名字', avatarPath: '' }), /身份识别/)
  await assert.rejects(profile.saveUserProfile(USER_A, { nickname: '字'.repeat(21), avatarPath: '' }), /20/)
})

test('账户页取消头像选择不报错，未保存的草稿不写本机资料', async () => {
  const { account, selectedMedia, profile } = runtime()
  await account.login()
  account.chooseImage()
  selectedMedia().fail({ errMsg: 'chooseImage:fail cancel' })
  assert.equal(account.data.error, '')
  account.chooseAvatar({ detail: { avatarUrl: 'temp.jpg' } })
  account.setText({ currentTarget: { dataset: { field: 'nickname' } }, detail: { value: '草稿' } })
  assert.equal(account.data.draft.nickname, '草稿')
  assert.equal(profile.loadUserProfile(USER_A).nickname, '')
  assert.equal(profile.loadUserProfile(USER_A).avatarPath, '')
})

test('保存使用提交时昵称，识别失败时不能打开资料编辑', async () => {
  const { account, flags, profile } = runtime()
  flags.loginFailure = true
  await account.login()
  await account.saveProfile({ detail: { value: { nickname: '不可保存', bio: '' } } })
  assert.equal(account.data.userId, '')
  assert.equal(profile.loadUserProfile(USER_A).nickname, '')
  assert.match(account.data.error, /识别用户/)
  flags.loginFailure = false
  await account.login()
  account.chooseAvatar({ detail: { avatarUrl: 'wechat.jpg' } })
  await account.saveProfile({ detail: { value: { nickname: '微信昵称', bio: '' } } })
  assert.equal(profile.loadUserProfile(USER_A).nickname, '微信昵称')
  assert.equal(profile.loadUserProfile(USER_A).avatarPath, 'saved/wechat.jpg')
  assert.equal(account.data.busy, false)
})

test('退出清空页面和草稿，保留本机记录及账号资料，再登录可以恢复资料', async () => {
  const { account, profile, storage, logoutCalls } = runtime()
  await profile.saveUserProfile(USER_A, { nickname: '已保存', avatarPath: 'a.jpg' })
  storage.set('activity-events:v1:device-local', [{ eventId: 'local-event' }])
  const before = structuredClone([...storage])
  await account.login()
  account.setText({ currentTarget: { dataset: { field: 'nickname' } }, detail: { value: '未保存' } })
  await account.logout()
  assert.equal(logoutCalls(), 1)
  assert.equal(account.data.userId, '')
  assert.equal(account.data.draft.nickname, '')
  assert.equal(account.data.busy, false)
  assert.deepEqual([...storage], before)
  await account.login()
  assert.equal(account.data.userId, USER_A)
  assert.equal(account.data.draft.nickname, '已保存')
  assert.equal(account.data.draft.avatarPath, 'saved/a.jpg')
})

test('退出网络失败仍隐藏当前资料，明确提示未确认服务端退出', async () => {
  const { account, flags, profile } = runtime()
  await profile.saveUserProfile(USER_A, { nickname: '原资料', avatarPath: '' })
  await account.login()
  flags.logoutFailure = true
  await account.logout()
  assert.equal(account.data.userId, '')
  assert.equal(account.data.draft.nickname, '')
  assert.equal(account.data.busy, false)
  assert.match(account.data.error, /未能确认服务端退出/)
  assert.equal(profile.loadUserProfile(USER_A).nickname, '原资料')
})

test('性别生日简介按账号保存，旧资料兼容且旧昵称入口不清空新字段', async () => {
  const { profile, storage } = runtime()
  storage.set(`user-profile:${USER_A}`, { nickname: '旧昵称', avatarPath: '' })
  assert.equal(profile.loadUserProfile(USER_A).gender, 'private')
  assert.equal(profile.loadUserProfile(USER_A).birthday, '')
  const saved = await profile.saveUserProfile(USER_A, { nickname: '新昵称', avatarPath: '', gender: 'female', birthday: '2004-02-29', bio: '  喜欢阅读  ' })
  assert.equal(saved.bio, '喜欢阅读')
  assert.equal(saved.gender, 'female')
  await profile.saveUserProfile(USER_A, { nickname: '首页修改', avatarPath: '' })
  const loaded = profile.loadUserProfile(USER_A)
  assert.equal(loaded.birthday, '2004-02-29')
  assert.equal(loaded.bio, '喜欢阅读')
  assert.equal(loaded.gender, 'female')
  assert.equal(profile.loadUserProfile(USER_B).bio, '')
  const before = JSON.stringify(loaded)
  for (const invalid of [{ birthday: '2003-02-29' }, { birthday: '2999-01-01' }, { gender: 'unknown' }, { bio: '字'.repeat(31) }]) {
    await assert.rejects(profile.saveUserProfile(USER_A, { ...loaded, ...invalid }))
    assert.equal(JSON.stringify(profile.loadUserProfile(USER_A)), before)
  }
})

const flush = () => new Promise(resolve => setImmediate(resolve))
const cloudProfile = fields => ({ nickname: '小林', gender: 'private', birthday: null, bio: '', hasAvatar: false, ...fields })
test('账户保存仅写本机并通知队列，不直接上传分散的云端接口', async () => {
  const r=runtime()
  r.account.onShow()
  assert.equal(r.account.data.accountExpanded,false)
  r.account.toggleAccountExpanded()
  assert.equal(r.account.data.accountExpanded,true)
  r.account.setGender({detail:{value:'0'}})
  r.account.setBirthday({detail:{value:'2000-01-02'}})
  r.account.clearBirthday()
  await r.account.saveProfile({detail:{value:{nickname:' 小林 ',bio:'简介'}}})
  assert.equal(r.requests.length,0)
  assert.equal(r.profile.loadUserProfile(USER_A).nickname,'小林')
  assert.equal(r.profile.loadUserProfile(USER_A).gender,'male')
  assert.equal(r.profile.loadUserProfile(USER_A).birthday,'')
  r.account.setText({currentTarget:{dataset:{field:'bio'}},detail:{value:'未保存草稿'}})
  r.account.onShow()
  assert.equal(r.account.data.draft.bio,'未保存草稿')
  r.flags.storageFailure=true
  await r.account.saveProfile({detail:{value:{nickname:'失败',bio:'新简介'}}})
  assert.equal(r.account.data.busy,false)
  assert.notEqual(r.account.data.error,'')
  assert.equal(r.profile.loadUserProfile(USER_A).nickname,'小林')
})

test('头像仅向认证端点发送PNG/JPEG字节，拒绝超限和跨账号请求', async () => {
  const r = runtime()
  r.files.add('avatar.png')
  r.fileBytes.set('avatar.png', new Uint8Array([137,80,78,71,13,10,26,10]).buffer)
  const uploading = r.cloud.syncCloudAvatar(USER_A, 'avatar.png')
  await flush()
  const put = r.requests.at(-1)
  assert.equal(put.header['content-type'], 'image/png')
  assert.ok(put.data instanceof ArrayBuffer)
  assert.equal(put.header.Authorization, 'Bearer test-profile-session')
  put.success({ statusCode: 200, data: {} })
  await uploading
  await assert.rejects(r.cloud.fetchCloudProfile(USER_B), /账号已变化/)
  const count = r.requests.length
  r.fileBytes.set('avatar.png', new ArrayBuffer(1024 * 1024 + 1))
  await assert.rejects(r.cloud.syncCloudAvatar(USER_A, 'avatar.png'), /1 MB/)
  assert.equal(r.requests.length, count)
})

test('兼容资料接口认证读取与头像下载不修改本机资料，失效会话正确上报', async () => {
  const r=runtime()
  await r.profile.saveUserProfile(USER_A,{nickname:'旧名',avatarPath:'old.jpg'})
  const before=JSON.stringify(r.profile.loadUserProfile(USER_A))
  const fetching=r.cloud.fetchCloudProfile(USER_A)
  await flush()
  r.requests.at(-1).success({statusCode:200,data:{profile:cloudProfile({nickname:'云端名',hasAvatar:true})}})
  assert.equal((await fetching).nickname,'云端名')
  const downloading=r.cloud.downloadCloudAvatar(USER_A)
  await flush()
  assert.equal(r.requests.at(-1).responseType,'arraybuffer')
  r.requests.at(-1).success({statusCode:200,data:new Uint8Array([255,216,255,0]).buffer})
  const path=await downloading
  assert.ok(r.files.has(path))
  r.cloud.cleanDownloadedAvatar(path)
  assert.ok(!r.files.has(path))
  const denied=r.cloud.fetchCloudProfile(USER_A)
  await flush()
  r.requests.at(-1).success({statusCode:401,data:{}})
  await assert.rejects(denied,/登录/)
  assert.deepEqual(r.invalidated,['test-profile-session'])
  assert.equal(JSON.stringify(r.profile.loadUserProfile(USER_A)),before)
})

test('简介按Unicode计数上限30，历史较长简介不截断也不覆盖本机', async () => {
  const r = runtime()
  const saved = await r.profile.saveUserProfile(USER_A, { ...r.profile.EMPTY_PROFILE, bio: '😀'.repeat(30) })
  assert.equal(Array.from(saved.bio).length, 30)
  await assert.rejects(r.profile.saveUserProfile(USER_A, { ...saved, bio: '😀'.repeat(31) }), /30/)
  r.account.onShow()
  const before = JSON.stringify(r.profile.loadUserProfile(USER_A))
  const restoring = r.cloud.fetchCloudProfile(USER_A)
  await flush()
  r.requests.at(-1).success({ statusCode: 200, data: { profile: cloudProfile({ bio: '旧'.repeat(40) }) } })
  const historic=await restoring
  assert.equal(historic.bio.length,40)
  await assert.rejects(r.profile.saveUserProfile(USER_A,{...saved,bio:historic.bio}),/30/)
  assert.equal(JSON.stringify(r.profile.loadUserProfile(USER_A)), before)
})

test('资料成功写入才通知对应账号，本机保存不因同步监听器异常失败', async () => {
  const r = runtime()
  const changes = []
  r.changes.subscribeLocalChanges(change => { changes.push(change); throw new Error('queue unavailable') })
  await r.profile.saveUserProfile(USER_A, { ...r.profile.EMPTY_PROFILE, nickname: '本机' })
  assert.equal(changes.length, 1)
  assert.equal(changes[0].category, 'profile')
  assert.equal(changes[0].userId, USER_A)
  r.flags.storageFailure = true
  await assert.rejects(r.profile.saveUserProfile(USER_A, { ...r.profile.EMPTY_PROFILE, nickname: '失败' }))
  assert.equal(changes.length, 1)
  assert.equal(r.profile.loadUserProfile(USER_A).nickname, '本机')
})
