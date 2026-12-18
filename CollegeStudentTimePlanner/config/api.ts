import { API_ENV } from './api-env'

export function getApiBaseUrl(): string {
  const environment = wx.getAccountInfoSync().miniProgram.envVersion
  if (environment === 'develop') {
    return API_ENV.developmentBaseUrl
  }
  if (!API_ENV.releaseBaseUrl.startsWith('https://')) {
    throw new Error('请先配置后端 HTTPS 接口域名')
  }
  return API_ENV.releaseBaseUrl
}
