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
  const flags = { storageFailure: false, fileFailure: false, removeFailure: false, loginFailure: false }
  let page
  let chooseMedia
  const fileManager = {
    accessSync: file => { if (!files.has(file)) throw new Error('missing') },
    saveFile: options => {
      if (flags.fileFailure) return options.fail({})
      const savedFilePath = `saved/${options.tempFilePath}`
      files.add(savedFilePath)
      options.success({ savedFilePath })
    },
    removeSavedFile: options => {
      if (flags.removeFailure) throw new Error('cleanup failed')
      files.delete(options.filePath)
    }
  }
  const wx = {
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
    chooseMedia: options => { chooseMedia = options },
    showToast: () => {},
    showModal: options => options.success({ confirm: true })
  }
  const modules = new Map()
  function load(filename) {
    if (modules.has(filename)) return modules.get(filename).exports
    const module = { exports: {} }
    modules.set(filename, module)
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, wx, Promise, Error,
      getApp: () => ({ ensureUserId: () => flags.loginFailure
        ? Promise.reject(new Error('暂时无法识别用户')) : Promise.resolve(USER_A) }),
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
      require: name => load(path.resolve(path.dirname(filename), `${name}.js`))
    }, { filename })
    return module.exports
  }
  const profile = load(path.join(output, 'utils/user-profile.js'))
  load(path.join(output, 'pages/index/index.js'))
  return { profile, storage, files, flags, page, selectedMedia: () => chooseMedia }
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

test('用户取消头像选择不报错，暂不修改会丢弃草稿', async () => {
  const { page, selectedMedia } = runtime()
  await page.loadIdentity()
  page.openProfileEditor()
  page.chooseCustomAvatar()
  selectedMedia().fail({ errMsg: 'chooseMedia:fail cancel' })
  assert.equal(page.data.profileError, '')
  page.onChooseAvatar({ detail: { avatarUrl: 'temp.jpg' } })
  page.onNicknameChange({ detail: { value: '草稿' } })
  page.cancelProfileEditor()
  assert.equal(page.data.draft.nickname, '')
  assert.equal(page.data.draft.avatarPath, '')
  assert.equal(page.data.editingProfile, false)
})

test('保存使用提交时昵称，识别失败时不能打开资料编辑', async () => {
  const { page, flags, profile } = runtime()
  flags.loginFailure = true
  await page.loadIdentity()
  page.openProfileEditor()
  assert.equal(page.data.editingProfile, false)
  assert.match(page.data.identityError, /识别用户/)
  flags.loginFailure = false
  await page.loadIdentity()
  page.openProfileEditor()
  page.onChooseAvatar({ detail: { avatarUrl: 'wechat.jpg' } })
  await page.saveProfile({ detail: { value: { nickname: '微信昵称' } } })
  assert.equal(profile.loadUserProfile(USER_A).nickname, '微信昵称')
  assert.equal(profile.loadUserProfile(USER_A).avatarPath, 'saved/wechat.jpg')
  assert.equal(page.data.editingProfile, false)
})
