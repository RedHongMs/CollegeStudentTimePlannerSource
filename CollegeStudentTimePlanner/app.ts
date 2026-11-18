import { AuthSession, loginForSession } from './utils/user-identity'
import { SessionRequestError, revokeSession, verifySessionUser } from './utils/auth-session'

export interface PlannerApp {
  globalData: {
    userInfo: null
    userId: string | null
    identityStatus: 'idle' | 'loading' | 'ready' | 'error'
    identityError: string | null
    session: AuthSession | null
  }
  ensureUserId(): Promise<string>
  ensureSession(): Promise<AuthSession>
  invalidateSession(accessToken?: string): void
  verifySession(): Promise<string>
  logout(): Promise<void>
}

let pendingIdentity: Promise<string> | null = null
let pendingSession: Promise<AuthSession> | null = null

App<PlannerApp>({
  onLaunch() {
    // 展示本地存储能力
    const logs = wx.getStorageSync('logs') || []
    logs.unshift(Date.now())
    wx.setStorageSync('logs', logs)

    this.ensureUserId().catch(() => {
      // 具体错误保留在 globalData，启动失败不会阻塞小程序页面。
      console.warn('用户识别未完成，可调用 ensureUserId() 重试')
    })
  },
  ensureUserId() {
    if (pendingIdentity) return pendingIdentity
    const identity = this.ensureSession().then(session => session.userId)
    pendingIdentity = identity
    identity.then(() => {
      if (pendingIdentity === identity) pendingIdentity = null
    }, () => {
      if (pendingIdentity === identity) pendingIdentity = null
    })
    return identity
  },
  ensureSession() {
    if (pendingSession) return pendingSession
    const cached = this.globalData.session
    if (cached && cached.expiresAt > Date.now() + 5000) return Promise.resolve(cached)

    this.globalData.session = null
    this.globalData.userId = null
    this.globalData.identityStatus = 'loading'
    this.globalData.identityError = null
    pendingSession = loginForSession().then(session => {
      this.globalData.session = session
      this.globalData.userId = session.userId
      this.globalData.identityStatus = 'ready'
      pendingSession = null
      return session
    }, (error: unknown) => {
      this.globalData.session = null
      this.globalData.userId = null
      this.globalData.identityStatus = 'error'
      this.globalData.identityError = error instanceof Error
        ? error.message
        : '用户识别失败，请重试'
      pendingSession = null
      throw error
    })
    return pendingSession
  },
  invalidateSession(accessToken) {
    // 延迟返回的旧请求不得清除已经更新的会话。
    if (accessToken && this.globalData.session?.accessToken !== accessToken) return
    this.globalData.session = null
    this.globalData.userId = null
    this.globalData.identityStatus = 'idle'
    this.globalData.identityError = null
    pendingIdentity = null
  },
  async verifySession() {
    const session = await this.ensureSession()
    try { return await verifySessionUser(session) } catch (error: unknown) {
      if (error instanceof SessionRequestError && error.statusCode === 401) {
        this.invalidateSession(session.accessToken)
      }
      throw error
    }
  },
  async logout() {
    const session = pendingSession ? await pendingSession : this.globalData.session
    if (!session) { this.invalidateSession(); return }
    try { await revokeSession(session) } finally { this.invalidateSession(session.accessToken) }
  },
  globalData: {
    userInfo: null,
    userId: null,
    identityStatus: 'idle',
    identityError: null,
    session: null
  }
})
