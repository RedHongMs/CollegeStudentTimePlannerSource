import type { PlannerApp } from '../app'
import { getApiBaseUrl } from '../config/api'
import type { AuthSession } from './user-identity'
import type { PrivacyNotice } from './privacy-notice'
import { fetchPrivacyNotice } from './privacy-notice'
import { networkErrorMessage } from './network-error'
import { developmentSampleEvents, isDevelopmentVersion, loadEvents, LOCAL_EVENT_SCOPE } from './events'
import { routineSyncDays } from './routine-sync-data'

const PURPOSE = 'routine_sync'
const HISTORY_NOTICE_VERSION = '2026-12-09.2'

export interface RoutineSyncStatus {
  enabled: boolean
  grantId: string | null
  lastSyncedAt: number | null
}

export interface RoutineSyncSummary {
  fromDate: string | null
  toDate: string | null
  minimumParticipants: number
  participantCount: number | null
  observedDays: number | null
  rows: { category: string; minutesPerDay: number }[]
}

export function routineSyncConnection() {
  const baseUrl = getApiBaseUrl()
  const sampleMode = isDevelopmentVersion() && baseUrl.startsWith('http://')
  if (!sampleMode && !baseUrl.startsWith('https://')) throw new Error('云端同步需使用 HTTPS 接口。')
  return { baseUrl, sampleMode, endpoint: baseUrl + (sampleMode ? '/api/routine-sync-dev' : '/api/routine-sync') }
}

function request(endpoint: string, session: AuthSession, path: '' | '/consent' | '/data', method: 'GET' | 'PUT' | 'DELETE',
  data?: WechatMiniprogram.IAnyObject): Promise<unknown> {
  return new Promise((resolve, reject) => {
    wx.request({
      url: endpoint + path, method, data, timeout: 15000,
      header: { Authorization: 'Bearer ' + session.accessToken, 'content-type': 'application/json' },
      success: ({ statusCode, data }) => {
        if (statusCode === (method === 'DELETE' ? 204 : 200)) {
          resolve(data)
          return
        }
        if (statusCode === 401) getApp<PlannerApp>().invalidateSession(session.accessToken)
        const message = statusCode === 401 ? '登录已失效，请重试。'
          : statusCode === 403 || statusCode === 409 ? '同步授权已变更，请刷新状态并确认现行数据说明。'
            : statusCode === 413 ? '全历史快照超出服务端当前接收上限。'
              : '云端同步服务暂不可用，请稍后重试。'
        reject(new Error(message))
      },
      fail: error => reject(new Error(networkErrorMessage(error)))
    })
  })
}

function parseStatus(data: unknown): RoutineSyncStatus {
  if (!data || typeof data !== 'object') throw new Error('无法读取云端同步状态。')
  const { enabled, grantId, lastSyncedAt } = data as RoutineSyncStatus
  if (typeof enabled !== 'boolean' ||
    (enabled ? typeof grantId !== 'string' || !grantId : grantId !== null) ||
    (lastSyncedAt !== null && (!Number.isSafeInteger(lastSyncedAt) || !Number.isFinite(new Date(lastSyncedAt).getTime())))) {
    throw new Error('云端同步状态格式有误。')
  }
  return { enabled, grantId, lastSyncedAt }
}

export async function fetchRoutineSyncNotice(): Promise<PrivacyNotice> {
  const notice = await fetchPrivacyNotice(routineSyncConnection().baseUrl, PURPOSE)
  if (notice.version !== HISTORY_NOTICE_VERSION) throw new Error('云端同步的数据说明版本发生变化，请更新小程序或稍后重试。')
  return notice
}

export async function fetchRoutineSyncStatus(): Promise<RoutineSyncStatus> {
  const { endpoint } = routineSyncConnection()
  await fetchRoutineSyncNotice()
  const session = await getApp<PlannerApp>().ensureSession()
  return parseStatus(await request(endpoint, session, '', 'GET'))
}

export async function grantRoutineSync(notice: PrivacyNotice): Promise<RoutineSyncStatus> {
  if (notice.purpose !== PURPOSE || notice.version !== HISTORY_NOTICE_VERSION) {
    throw new Error('请先查看全历史同步的数据说明。')
  }
  const { endpoint } = routineSyncConnection()
  const session = await getApp<PlannerApp>().ensureSession()
  const consent = { purpose: PURPOSE, version: notice.version, accepted: true }
  return parseStatus(await request(endpoint, session, '/consent', 'PUT', consent))
}

export async function syncRoutine(expectedGrantId: string): Promise<RoutineSyncStatus> {
  const { endpoint, sampleMode } = routineSyncConnection()
  await fetchRoutineSyncNotice()
  const session = await getApp<PlannerApp>().ensureSession()
  const state = parseStatus(await request(endpoint, session, '', 'GET'))
  if (!state.enabled || !state.grantId || state.grantId !== expectedGrantId) {
    throw new Error('同步授权已变更，请先刷新状态。')
  }
  const now = Date.now()
  const events = sampleMode ? developmentSampleEvents(now, 30) : loadEvents(LOCAL_EVENT_SCOPE)
  const days = routineSyncDays(events, now)
  return parseStatus(await request(endpoint, session, '/data', 'PUT', { grantId: state.grantId, days }))
}

export async function revokeRoutineSync(): Promise<void> {
  const { endpoint } = routineSyncConnection()
  const session = await getApp<PlannerApp>().ensureSession()
  await request(endpoint, session, '/consent', 'DELETE')
}

export async function fetchRoutineSyncSummary(): Promise<RoutineSyncSummary> {
  const { endpoint } = routineSyncConnection()
  await fetchRoutineSyncNotice()
  return new Promise((resolve, reject) => {
    wx.request({
      url: endpoint + '/summary', method: 'GET', timeout: 15000,
      success: ({ statusCode, data }) => {
        if (statusCode !== 200 || !data || typeof data !== 'object') {
          reject(new Error('群体汇总暂不可用，请稍后重试。'))
          return
        }
        const summary = data as RoutineSyncSummary
        const date = /^\d{4}-\d{2}-\d{2}$/
        const ready = Number.isSafeInteger(summary.participantCount) &&
          summary.participantCount! >= summary.minimumParticipants &&
          Number.isSafeInteger(summary.observedDays) && summary.observedDays! >= summary.participantCount!
        const dates = typeof summary.fromDate === 'string' && date.test(summary.fromDate) &&
          typeof summary.toDate === 'string' && date.test(summary.toDate) && summary.fromDate <= summary.toDate
        const hidden = summary.participantCount === null && summary.observedDays === null && summary.rows?.length === 0
        if (!(ready ? dates : hidden && summary.fromDate === null && summary.toDate === null) ||
          !Number.isSafeInteger(summary.minimumParticipants) || summary.minimumParticipants < 1 ||
          !Array.isArray(summary.rows) ||
          !summary.rows.every(row => row && typeof row.category === 'string' &&
            Number.isFinite(row.minutesPerDay) && row.minutesPerDay >= 0)) {
          reject(new Error('群体汇总格式有误。'))
          return
        }
        resolve(summary)
      },
      fail: error => reject(new Error(networkErrorMessage(error)))
    })
  })
}
