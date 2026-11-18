// 开发者工具使用本机地址；真机调试时改为电脑在局域网内的地址。
const DEVELOPMENT_API_BASE_URL = 'http://127.0.0.1:3000'
// 部署后填写已在微信后台配置的 HTTPS request 合法域名。
const PRODUCTION_API_BASE_URL = ''

export function getApiBaseUrl(): string {
  const environment = wx.getAccountInfoSync().miniProgram.envVersion
  if (environment === 'develop') {
    return DEVELOPMENT_API_BASE_URL.replace(/\/$/, '')
  }
  if (!PRODUCTION_API_BASE_URL.startsWith('https://')) {
    throw new Error('请先配置后端 HTTPS 接口域名')
  }
  return PRODUCTION_API_BASE_URL.replace(/\/$/, '')
}
