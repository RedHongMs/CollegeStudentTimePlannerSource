import { getApiBaseUrl } from '../config/api'
import { networkErrorMessage } from './network-error'

const USER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export interface AuthSession {
  userId: string
  accessToken: string
  tokenType: 'Bearer'
  expiresAt: number
}

// userId 是业务标识，不是访问其他用户数据的授权凭证。
export function loginForSession(): Promise<AuthSession> {
  return new Promise((resolve, reject) => {
    const requestedAt = Date.now()
    const baseUrl = getApiBaseUrl()
    wx.login({
      timeout: 10000,
      success: ({ code }) => {
        if (!code) {
          reject(new Error('未获取到微信登录码，请重试'))
          return
        }
        wx.request({
          url: `${baseUrl}/api/auth/wechat/login`,
          method: 'POST',
          header: { 'content-type': 'application/json' },
          data: { code },
          timeout: 15000,
          success: ({ statusCode, data }) => {
            if (statusCode !== 200) {
              const error = isRecord(data) ? data.error : undefined
              const message = isRecord(error) && typeof error.message === 'string'
                ? error.message
                : '用户识别失败，请稍后重试'
              reject(new Error(message))
              return
            }
            if (!isRecord(data) || typeof data.userId !== 'string' ||
                !USER_ID_PATTERN.test(data.userId)) {
              reject(new Error('后端返回的用户 ID 无效，请稍后重试'))
              return
            }
            if (typeof data.accessToken !== 'string' || !data.accessToken ||
                /\s/.test(data.accessToken) || data.accessToken.length > 8192 ||
                data.tokenType !== 'Bearer' || typeof data.expiresIn !== 'number' ||
                !Number.isSafeInteger(data.expiresIn) || data.expiresIn <= 0 ||
                !Number.isSafeInteger(requestedAt + data.expiresIn * 1000)) {
              reject(new Error('后端返回的会话凭证无效，请稍后重试'))
              return
            }
            resolve({ userId: data.userId, accessToken: data.accessToken,
              tokenType: 'Bearer', expiresAt: requestedAt + data.expiresIn * 1000 })
          },
          fail: error => reject(new Error(networkErrorMessage(error)))
        })
      },
      fail: () => reject(new Error('微信登录失败，请重试'))
    })
  })
}
