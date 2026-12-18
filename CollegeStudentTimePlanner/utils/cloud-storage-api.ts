import type { PlannerApp } from '../app'
import { getApiBaseUrl } from '../config/api'
import { networkErrorMessage } from './network-error'
import { fetchPrivacyNotice } from './privacy-notice'
import type { PrivacyNotice } from './privacy-notice'
import { validateCloudSnapshot } from './cloud-snapshot'
import type { CloudSnapshot } from './cloud-snapshot'

export const CLOUD_STORAGE_PURPOSE = 'cloud_storage'
export const CLOUD_STORAGE_NOTICE_VERSION = '2026-12-18'
export interface CloudStorageStatus {
  enabled: boolean
  grantId: string | null
  revision: number
  hasSnapshot: boolean
  lastSyncedAt: number | null
  eventCount: number
  snapshotBytes: number
  lastWriteId: string | null
  legacyProfile: boolean
  legacyAppearance: boolean
  pendingCleanup: boolean
}

export class CloudStorageError extends Error {
  constructor(message: string, public statusCode: number) { super(message) }
}

export function parseCloudStorageStatus(value: unknown): CloudStorageStatus {
  if (!value || typeof value !== 'object') throw new Error('云端状态格式有误')
  const data = value as CloudStorageStatus
  const nonnegative = (value: number) => Number.isSafeInteger(value) && value >= 0
  if (typeof data.enabled !== 'boolean' || typeof data.hasSnapshot !== 'boolean' || !nonnegative(data.revision) ||
      !nonnegative(data.eventCount) || !nonnegative(data.snapshotBytes) ||
      !(data.grantId === null || typeof data.grantId === 'string' && data.grantId.length > 0) ||
      data.enabled && !data.grantId ||
      !(data.lastSyncedAt === null || nonnegative(data.lastSyncedAt) && Number.isFinite(new Date(data.lastSyncedAt).getTime())) ||
      !(data.lastWriteId === null || typeof data.lastWriteId === 'string' && data.lastWriteId.length > 0)) throw new Error('云端状态格式有误')
  return { enabled: data.enabled, grantId: data.grantId, revision: data.revision, hasSnapshot: data.hasSnapshot,
    lastSyncedAt: data.lastSyncedAt, eventCount: data.eventCount, snapshotBytes: data.snapshotBytes, lastWriteId: data.lastWriteId,
    legacyProfile: data.legacyProfile === true, legacyAppearance: data.legacyAppearance === true, pendingCleanup: data.pendingCleanup === true }
}

function endpoint(): string {
  const baseUrl = getApiBaseUrl()
  if (!baseUrl.startsWith('https://')) throw new Error('自动云存需使用 HTTPS 接口')
  return baseUrl + '/api/cloud-storage'
}

async function request(userId: string, path: '' | '/consent' | '/snapshot', method: 'GET' | 'PUT' | 'DELETE',
  data?: WechatMiniprogram.IAnyObject): Promise<unknown> {
  const url = endpoint() + path
  const app = getApp<PlannerApp>()
  const session = await app.ensureSession()
  if (session.userId !== userId) throw new CloudStorageError('账号已变化，请重新查看云端状态', 401)
  return new Promise((resolve, reject) => wx.request({ url, method, data, timeout: path === '/snapshot' ? 65000 : 15000,
    header: { Authorization: 'Bearer ' + session.accessToken, 'content-type': 'application/json' },
    success: response => {
      if (response.statusCode === 200 || method === 'DELETE' && response.statusCode === 204) { resolve(response.data); return }
      if (response.statusCode === 401) app.invalidateSession(session.accessToken)
      const message = response.statusCode === 409 ? '云端版本或授权已变化，请先刷新并选择恢复或覆盖'
        : response.statusCode === 401 ? '登录已失效，自动云存已暂停'
          : response.statusCode === 403 ? '自动云存尚未授权或授权已暂停'
            : response.statusCode === 413 ? '备份超过云端容量上限，请减少图片或记录大小'
              : response.statusCode === 404 ? '云存服务暂不可用，请稍后重试' : '云存操作失败，本机数据保留，请重试'
      reject(new CloudStorageError(message, response.statusCode))
    }, fail: error => reject(new CloudStorageError(networkErrorMessage(error), 0)) }))
}

export async function fetchCloudStorageNotice(): Promise<PrivacyNotice> {
  endpoint()
  const notice = await fetchPrivacyNotice(getApiBaseUrl(), CLOUD_STORAGE_PURPOSE)
  if (notice.version !== CLOUD_STORAGE_NOTICE_VERSION) throw new Error('云存说明已更新，请更新小程序后重试')
  return notice
}
export async function fetchCloudStorageStatus(userId: string): Promise<CloudStorageStatus> {
  return parseCloudStorageStatus(await request(userId, '', 'GET'))
}
export async function grantCloudStorage(userId: string, notice: PrivacyNotice): Promise<CloudStorageStatus> {
  if (notice.purpose !== CLOUD_STORAGE_PURPOSE || notice.version !== CLOUD_STORAGE_NOTICE_VERSION) throw new Error('请先阅读当前自动云存说明')
  return parseCloudStorageStatus(await request(userId, '/consent', 'PUT',
    { purpose: notice.purpose, version: notice.version, accepted: true }))
}
export async function pauseCloudStorage(userId: string): Promise<CloudStorageStatus> {
  const result = await request(userId, '/consent', 'DELETE')
  return result ? parseCloudStorageStatus(result) : fetchCloudStorageStatus(userId)
}
export async function removeCloudSnapshot(userId: string, baseRevision: number): Promise<CloudStorageStatus> {
  const result = await request(userId, '/snapshot', 'DELETE', { baseRevision, includeLegacy: true })
  return result ? parseCloudStorageStatus(result) : fetchCloudStorageStatus(userId)
}
export async function writeCloudSnapshot(userId: string, grantId: string, baseRevision: number, writeId: string, snapshot: CloudSnapshot): Promise<CloudStorageStatus> {
  return parseCloudStorageStatus(await request(userId, '/snapshot', 'PUT', { grantId, baseRevision, writeId, snapshot }))
}
export async function fetchCloudSnapshot(userId: string): Promise<{ revision: number; snapshot: CloudSnapshot | null }> {
  const data = await request(userId, '/snapshot', 'GET') as { revision?: unknown; snapshot?: unknown } | null
  if (!data || !Number.isSafeInteger(data.revision) || (data.revision as number) < 0 || !Object.prototype.hasOwnProperty.call(data, 'snapshot')) throw new Error('云端备份响应格式有误')
  return { revision: data.revision as number, snapshot: data.snapshot === null ? null : validateCloudSnapshot(data.snapshot) }
}
