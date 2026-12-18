import { getApiBaseUrl } from '../config/api'
import type { AuthSession } from './user-identity'
import { networkErrorMessage } from './network-error'

export class SessionRequestError extends Error {
  constructor(message: string, public statusCode: number) { super(message) }
}

// 仅支持约定的会话路由，不能把 Bearer 凭证传向任意 URL。
function request(session: AuthSession, route: '/api/auth/me' | '/api/auth/logout'): Promise<unknown> {
  return new Promise((resolve, reject) => {
    wx.request({
      url: `${getApiBaseUrl()}${route}`,
      method: route === '/api/auth/me' ? 'GET' : 'POST',
      header: { Authorization: `Bearer ${session.accessToken}` },
      timeout: 15000,
      success: response => {
        const expectedStatus = route === '/api/auth/me' ? 200 : 204
        if (response.statusCode === expectedStatus) resolve(response.data)
        else reject(new SessionRequestError(response.statusCode === 401
          ? '登录已失效，请重新登录' : '会话操作失败，请稍后重试', response.statusCode))
      },
      fail: error => reject(new SessionRequestError(networkErrorMessage(error), 0))
    })
  })
}

export async function verifySessionUser(session: AuthSession): Promise<string> {
  const response = await request(session, '/api/auth/me')
  if (!response || typeof response !== 'object' ||
      (response as { userId?: unknown }).userId !== session.userId) {
    throw new SessionRequestError('会话用户不一致，请重新登录', 401)
  }
  return session.userId
}

export async function revokeSession(session: AuthSession): Promise<void> {
  try { await request(session, '/api/auth/logout') } catch (error: unknown) {
    // 已经失效的会话没有继续撤销的必要；不自动重放退出或业务写入。
    if (!(error instanceof SessionRequestError) || error.statusCode !== 401) throw error
  }
}
