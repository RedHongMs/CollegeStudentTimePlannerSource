const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { spawnSync } = require('node:child_process')

// 编译到独立临时目录，不生成小程序源码旁的 JS 文件。
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-identity-'))
after(() => fs.rmSync(output, { recursive: true, force: true }))
const compiler = path.join(path.dirname(require.resolve('typescript/package.json')), 'bin/tsc')
const compiled = spawnSync(process.execPath, [compiler, '--project', 'tsconfig.identity.json',
  '--noEmit', 'false', '--outDir', output], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' })
assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr)

const USER_ID = '7c3585e1-f1f9-4f77-8df2-d0f5cd3a1f46'
const LOGIN_REPLY = { userId: USER_ID, accessToken: 'test.jwt.credential', tokenType: 'Bearer', expiresIn: 3600 }

function createRuntime(environment = 'develop', apiEnv = {
  developmentBaseUrl: 'http://127.0.0.1:3000', releaseBaseUrl: ''
}) {
  let app
  const logins = []
  const requests = []
  const storageWrites = []
  const wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: environment } }),
    getStorageSync: () => [],
    setStorageSync: (key, data) => storageWrites.push({ key, data }),
    login: options => logins.push(options),
    request: options => requests.push(options)
  }
  const modules = new Map()
  function load(filename) {
    if (filename === path.join(output, 'config', 'api-env.js')) return { API_ENV: apiEnv }
    if (modules.has(filename)) return modules.get(filename).exports
    const module = { exports: {} }
    modules.set(filename, module)
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, wx, Promise, Error,
      console: { warn: () => {} },
      App: options => { app = options },
      require: name => load(path.resolve(path.dirname(filename), `${name}.js`))
    }, { filename })
    return module.exports
  }
  load(path.join(output, 'app.js'))
  return { app, logins, requests, storageWrites }
}

test('并发调用只兑换一次，验证成功后缓存当前运行的用户 ID', async () => {
  const { app, logins, requests } = createRuntime()
  const first = app.ensureUserId()
  assert.equal(app.ensureUserId(), first)
  assert.equal(logins.length, 1)
  assert.equal(app.globalData.identityStatus, 'loading')
  assert.equal(app.globalData.userId, null)
  logins[0].success({ code: 'one-use-code' })
  assert.equal(requests[0].url, 'http://127.0.0.1:3000/api/auth/wechat/login')
  assert.equal(requests[0].method, 'POST')
  assert.equal(requests[0].data.code, 'one-use-code')
  requests[0].success({ statusCode: 200, data: { ...LOGIN_REPLY } })
  assert.equal(await first, USER_ID)
  assert.equal(await app.ensureUserId(), USER_ID)
  assert.equal(logins.length, 1)
  assert.equal(app.globalData.identityStatus, 'ready')
})

test('冷启动保持未登录，不请求微信身份或后端', () => {
  const { app, logins, requests, storageWrites } = createRuntime()
  app.onLaunch()
  assert.equal(logins.length, 0)
  assert.equal(requests.length, 0)
  assert.equal(storageWrites.length, 0)
  assert.equal(app.globalData.userId, null)
  assert.equal(app.globalData.identityStatus, 'idle')
})

test('失败后清空状态，重试时重新获取 code', async () => {
  const { app, logins, requests } = createRuntime()
  const failed = app.ensureUserId()
  logins[0].success({ code: 'failed-code' })
  requests[0].fail({ errMsg: 'timeout' })
  await assert.rejects(failed, /连接后端超时/)
  assert.equal(app.globalData.userId, null)
  assert.equal(app.globalData.identityStatus, 'error')
  const retry = app.ensureUserId()
  assert.equal(app.globalData.identityError, null)
  logins[1].success({ code: 'fresh-code' })
  assert.equal(requests[1].data.code, 'fresh-code')
  requests[1].success({ statusCode: 200, data: { ...LOGIN_REPLY } })
  assert.equal(await retry, USER_ID)
})

for (const scenario of [
  { name: '微信登录失败', execute: r => r.logins[0].fail({}), message: /微信登录失败/ },
  { name: '空登录码', execute: r => r.logins[0].success({ code: '' }), message: /登录码/ },
  { name: '后端拒绝', response: { statusCode: 400, data: { error: { message: '登录码已失效' } } }, message: /登录码已失效/ },
  { name: '非 JSON 错误', response: { statusCode: 502, data: '<html>bad gateway</html>' }, message: /用户识别失败/ },
  { name: '非 UUID 用户 ID', response: { statusCode: 200, data: { userId: 'local-id' } }, message: /用户 ID 无效/ },
  { name: '数字用户 ID', response: { statusCode: 200, data: { userId: 123 } }, message: /用户 ID 无效/ },
  { name: '缺少用户 ID', response: { statusCode: 200, data: null }, message: /用户 ID 无效/ },
  { name: '缺少凭证', response: { statusCode: 200, data: { userId: USER_ID } }, message: /会话凭证无效/ },
  { name: '凭证带空白', response: { statusCode: 200, data: { ...LOGIN_REPLY, accessToken: 'token\nheader' } }, message: /会话凭证无效/ },
  { name: '失效有效期', response: { statusCode: 200, data: { ...LOGIN_REPLY, expiresIn: 0 } }, message: /会话凭证无效/ },
  { name: '错误凭证类型', response: { statusCode: 200, data: { ...LOGIN_REPLY, tokenType: 'Basic' } }, message: /会话凭证无效/ }
]) {
  test(`${scenario.name}不会将用户标为识别成功`, async () => {
    const runtime = createRuntime()
    const result = runtime.app.ensureUserId()
    if (scenario.execute) scenario.execute(runtime)
    else {
      runtime.logins[0].success({ code: 'code' })
      runtime.requests[0].success(scenario.response)
    }
    await assert.rejects(result, scenario.message)
    assert.equal(runtime.app.globalData.userId, null)
    assert.equal(runtime.app.globalData.identityStatus, 'error')
  })
}

test('主动登录失败被处理，不影响此前本地启动', async () => {
  const { app, logins } = createRuntime()
  app.onLaunch()
  const identity = app.ensureUserId()
  logins[0].fail({})
  await assert.rejects(identity, /微信登录失败/)
  assert.equal(app.globalData.identityStatus, 'error')
})

test('正式环境未配置 HTTPS 地址时不向本机发送登录码', async () => {
  const { app, logins, requests } = createRuntime('release')
  await assert.rejects(app.ensureUserId(), /HTTPS/)
  assert.equal(logins.length, 0)
  assert.equal(requests.length, 0)
  assert.equal(app.globalData.userId, null)
})

for (const environment of ['develop', 'trial', 'release']) {
  test(`${environment} 使用对应环境地址，登录和携带凭证的请求保持同一后端`, async () => {
    const apiEnv = { developmentBaseUrl: 'http://192.168.10.2:3000',
      releaseBaseUrl: 'https://tunnel.example.com/planner' }
    const runtime = createRuntime(environment, apiEnv)
    const baseUrl = environment === 'develop' ? apiEnv.developmentBaseUrl : apiEnv.releaseBaseUrl
    await signIn(runtime)
    assert.equal(runtime.requests[0].url, `${baseUrl}/api/auth/wechat/login`)
    const verification = runtime.app.verifySession()
    await Promise.resolve()
    assert.equal(runtime.requests[1].url, `${baseUrl}/api/auth/me`)
    assert.equal(runtime.requests[1].header.Authorization, `Bearer ${LOGIN_REPLY.accessToken}`)
    runtime.requests[1].success({ statusCode: 200, data: { userId: USER_ID } })
    assert.equal(await verification, USER_ID)
  })
}

async function signIn(runtime, reply = LOGIN_REPLY) {
  const promise = runtime.app.ensureSession()
  runtime.logins[runtime.logins.length - 1].success({ code: 'fresh-code' })
  runtime.requests[runtime.requests.length - 1].success({ statusCode: 200, data: { ...reply } })
  return promise
}

for (const [errMsg, expected] of [
  ['request:fail url not in domain list', /域名校验/],
  ['request:fail timeout', /超时/],
  ['request:fail SSL certificate error', /HTTPS/]
]) {
  test(`请求失败可区分 ${errMsg}，不回显请求中的私密内容`, async () => {
    const runtime = createRuntime()
    const identity = runtime.app.ensureUserId()
    runtime.logins[0].success({ code: 'private-login-code' })
    runtime.requests[0].fail({ errMsg: errMsg + ' private-login-code' })
    await assert.rejects(identity, error => {
      assert.match(error.message, expected)
      assert.equal(error.message.includes('private-login-code'), false)
      return true
    })
    assert.equal(runtime.app.globalData.userId, null)
  })
}

test('会话只保存在内存，已有页面可以继续获取同一个用户 ID', async () => {
  const runtime = createRuntime()
  const session = await signIn(runtime)
  assert.equal(session.accessToken, LOGIN_REPLY.accessToken)
  assert.ok(session.expiresAt > Date.now())
  assert.equal(await runtime.app.ensureUserId(), USER_ID)
  assert.equal(runtime.logins.length, 1)
  assert.equal(runtime.storageWrites.length, 0)
})

test('过期会话重新 wx.login，多个调用共享同一次会话刷新', async () => {
  const runtime = createRuntime()
  await signIn(runtime)
  runtime.app.globalData.session.expiresAt = Date.now() - 1000
  const refresh = runtime.app.ensureSession()
  assert.equal(runtime.app.ensureSession(), refresh)
  assert.equal(runtime.logins.length, 2)
  runtime.logins[1].success({ code: 'renew-code' })
  runtime.requests[1].success({ statusCode: 200, data: { ...LOGIN_REPLY, accessToken: 'new.token.value' } })
  assert.equal((await refresh).accessToken, 'new.token.value')
})

test('me 使用受控地址与 Authorization 请求头，返回用户必须相同', async () => {
  const runtime = createRuntime()
  await signIn(runtime)
  const verification = runtime.app.verifySession()
  await Promise.resolve()
  const request = runtime.requests[1]
  assert.equal(request.url, 'http://127.0.0.1:3000/api/auth/me')
  assert.equal(request.header.Authorization, `Bearer ${LOGIN_REPLY.accessToken}`)
  assert.equal(request.url.includes(LOGIN_REPLY.accessToken), false)
  request.success({ statusCode: 200, data: { userId: USER_ID } })
  assert.equal(await verification, USER_ID)
})

test('401 清除失效会话而不自动重放请求，下一次再获取新 code', async () => {
  const runtime = createRuntime()
  await signIn(runtime)
  const verification = runtime.app.verifySession()
  await Promise.resolve()
  runtime.requests[1].success({ statusCode: 401, data: { error: { code: 'AUTH_REQUIRED' } } })
  await assert.rejects(verification, /登录已失效/)
  assert.equal(runtime.app.globalData.session, null)
  assert.equal(runtime.app.globalData.userId, null)
  assert.equal(runtime.logins.length, 1)
  const next = await signIn(runtime)
  assert.equal(next.userId, USER_ID)
  assert.equal(runtime.logins.length, 2)
})

test('旧请求的失效响应不会清除新会话，me 用户错配会失败', async () => {
  const runtime = createRuntime()
  const old = await signIn(runtime)
  runtime.app.invalidateSession(old.accessToken)
  await signIn(runtime, { ...LOGIN_REPLY, accessToken: 'new.token.value' })
  runtime.app.invalidateSession(old.accessToken)
  assert.equal(runtime.app.globalData.session.accessToken, 'new.token.value')
  const verification = runtime.app.verifySession()
  await Promise.resolve()
  runtime.requests[2].success({ statusCode: 200, data: { userId: 'somebody-else' } })
  await assert.rejects(verification, /会话用户不一致/)
  assert.equal(runtime.app.globalData.session, null)
})

test('退出调用 POST logout，204 后仅清除会话，不删除本地业务数据', async () => {
  const runtime = createRuntime()
  await signIn(runtime)
  const logout = runtime.app.logout()
  assert.equal(runtime.requests[1].method, 'POST')
  assert.equal(runtime.requests[1].url, 'http://127.0.0.1:3000/api/auth/logout')
  runtime.requests[1].success({ statusCode: 204, data: '' })
  await logout
  assert.equal(runtime.app.globalData.session, null)
  assert.equal(runtime.app.globalData.userId, null)
  assert.equal(runtime.storageWrites.length, 0)
})

test('退出网络失败仍清除本机会话，但报告服务端撤销未确认', async () => {
  const runtime = createRuntime()
  await signIn(runtime)
  const logout = runtime.app.logout()
  runtime.requests[1].fail({})
  await assert.rejects(logout, /无法连接后端/)
  assert.equal(runtime.app.globalData.session, null)
  assert.equal(runtime.requests.length, 2)
})
