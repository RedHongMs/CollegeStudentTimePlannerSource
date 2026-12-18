const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { renderConfig } = require('../scripts/configure-api.cjs')

test('dotenv 引号、注释和不同环境地址可用，仅输出公开地址字段', () => {
  const result = renderConfig(`
API_BASE_URL="http://192.168.1.20:3000/" # LAN
API_RELEASE_BASE_URL='https://tunnel.example.com/planner/'
WECHAT_APP_SECRET=do-not-emit-this-value
OTHER_PRIVATE_VALUE=also-private
`)
  assert.match(result, /http:\/\/192\.168\.1\.20:3000"/)
  assert.match(result, /https:\/\/tunnel\.example\.com\/planner"/)
  assert.equal(result.includes('do-not-emit'), false)
  assert.equal(result.includes('PRIVATE'), false)
  assert.equal(result.includes('WECHAT'), false)
})

test('体验地址可留空，但必须填写开发地址；拒绝非 HTTPS 体验地址', () => {
  assert.match(renderConfig('API_BASE_URL=http://localhost:3000'), /"releaseBaseUrl": ""/)
  assert.throws(() => renderConfig('API_BASE_URL='), /API_BASE_URL/)
  assert.throws(() => renderConfig('API_BASE_URL=http://localhost:3000\nAPI_RELEASE_BASE_URL=http://example.com'), /HTTPS/)
})

test('拒绝 UDP/TCP、用户密码、查询、片段与错误地址，错误不回显私密内容', () => {
  for (const address of ['udp://example.com:3000', 'tcp://example.com:3000',
    'https://user:private@example.com', 'https://example.com?token=private',
    'https://example.com/#private', 'not a URL']) {
    assert.throws(() => renderConfig(`API_BASE_URL=${JSON.stringify(address)}`), error => {
      assert.equal(error.message.includes('private'), false)
      return true
    })
  }
})

test('小程序打包配置排除本地 .env 和示例，源码生成文件被 Git 忽略', () => {
  const root = path.resolve(__dirname, '..')
  const project = JSON.parse(fs.readFileSync(path.join(root, 'project.config.json'), 'utf8'))
  for (const name of ['.env', '.env.example']) {
    assert.ok(project.packOptions.ignore.some(item => item.type === 'file' && item.value === name))
  }
  assert.match(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), /\/config\/api-env\.ts/)
})
