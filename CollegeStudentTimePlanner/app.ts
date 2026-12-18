import type { AuthSession } from './utils/user-identity'
import { loginForSession } from './utils/user-identity'
import { SessionRequestError, revokeSession, verifySessionUser } from './utils/auth-session'
import { initializeCloudStorage, resumeApprovedCloudStorage, resumeCloudStorage, stopCloudStorage } from './utils/cloud-storage'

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
    initializeCloudStorage()
    // Only an explicitly approved automatic backup may resume login after a cold start.
    void resumeApprovedCloudStorage()
  },
  onShow() {
    if (this.globalData.userId) void resumeCloudStorage(this.globalData.userId)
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
      void resumeCloudStorage(session.userId)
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
    stopCloudStorage()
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
