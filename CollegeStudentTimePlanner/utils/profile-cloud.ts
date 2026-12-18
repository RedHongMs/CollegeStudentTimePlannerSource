import type { PlannerApp } from '../app'
import { getApiBaseUrl } from '../config/api'
import { networkErrorMessage } from './network-error'
import { validateProfileFields } from './user-profile'
import type { UserProfile } from './user-profile'

export interface CloudProfile {
  nickname: string
  gender: UserProfile['gender']
  birthday: string | null
  bio: string
  hasAvatar: boolean
}

function parseProfile(value: unknown): CloudProfile {
  if (!value || typeof value !== 'object') throw new Error('云端资料格式有误')
  const data = value as CloudProfile
  if (typeof data.nickname !== 'string' || typeof data.bio !== 'string' ||
      !(data.birthday === null || typeof data.birthday === 'string') || typeof data.hasAvatar !== 'boolean') {
    throw new Error('云端资料格式有误')
  }
  // Read historical biographies intact; current writes use the shorter limit.
  const fields = validateProfileFields({ ...data, birthday: data.birthday ?? '' }, 200)
  return { ...fields, birthday: fields.birthday || null, hasAvatar: data.hasAvatar }
}

async function connection(userId: string) {
  const baseUrl = getApiBaseUrl()
  if (!baseUrl.startsWith('https://')) throw new Error('云端资料需使用 HTTPS 接口')
  const app = getApp<PlannerApp>()
  const session = await app.ensureSession()
  if (session.userId !== userId) throw new Error('账号已变化，请重新进入账户设置')
  return { app, session, endpoint: baseUrl + '/api/profile' }
}

async function request(userId: string, path: '' | '/avatar', method: 'GET' | 'PUT' | 'DELETE',
  data?: string | WechatMiniprogram.IAnyObject | ArrayBuffer, contentType = 'application/json', binary = false): Promise<unknown> {
  const { app, session, endpoint } = await connection(userId)
  return new Promise((resolve, reject) => {
    wx.request({ url: endpoint + path, method, data, timeout: 15000,
      responseType: binary ? 'arraybuffer' : 'text',
      header: { Authorization: 'Bearer ' + session.accessToken, 'content-type': contentType },
      success: response => {
        if (response.statusCode === (method === 'DELETE' ? 204 : 200)) { resolve(response.data); return }
        if (response.statusCode === 401) app.invalidateSession(session.accessToken)
        reject(new Error(response.statusCode === 401 ? '登录已失效，请重试'
          : response.statusCode === 413 ? '头像请使用 1 MB 以内的 PNG 或 JPEG 图片'
            : response.statusCode === 404 ? '云端资料服务或头像尚不可用，请稍后重试'
              : '云端资料操作失败，请稍后重试'))
      }, fail: error => reject(new Error(networkErrorMessage(error))) })
  })
}

export async function fetchCloudProfile(userId: string): Promise<CloudProfile | null> {
  const response = await request(userId, '', 'GET')
  if (!response || typeof response !== 'object' || !Object.prototype.hasOwnProperty.call(response, 'profile')) throw new Error('云端资料格式有误')
  const profile = (response as { profile: unknown }).profile
  return profile === null ? null : parseProfile(profile)
}

export async function saveCloudProfile(userId: string, profile: UserProfile): Promise<void> {
  const fields = validateProfileFields(profile)
  const response = await request(userId, '', 'PUT', { ...fields, birthday: fields.birthday || null })
  if (!response || typeof response !== 'object') throw new Error('云端资料格式有误')
  parseProfile((response as { profile: unknown }).profile)
}

export async function syncCloudAvatar(userId: string, avatarPath: string): Promise<void> {
  if (!avatarPath) { await request(userId, '/avatar', 'DELETE'); return }
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    wx.getFileSystemManager().readFile({ filePath: avatarPath,
      success: result => typeof result.data === 'string' ? reject(new Error('无法读取头像文件')) : resolve(result.data),
      fail: () => reject(new Error('无法读取头像文件，请重新选择')) })
  })
  if (bytes.byteLength > 1024 * 1024) throw new Error('资料文字已同步，头像请使用 1 MB 以内的 PNG 或 JPEG 图片')
  const head = new Uint8Array(bytes)
  const png = head.length >= 8 && head[0] === 137 && head[1] === 80 && head[2] === 78 && head[3] === 71
  const jpeg = head.length >= 3 && head[0] === 255 && head[1] === 216 && head[2] === 255
  if (!png && !jpeg) throw new Error('资料文字已同步，头像请使用 PNG 或 JPEG 图片')
  await request(userId, '/avatar', 'PUT', bytes, png ? 'image/png' : 'image/jpeg')
}

export async function downloadCloudAvatar(userId: string): Promise<string> {
  const data = await request(userId, '/avatar', 'GET', undefined, 'application/json', true)
  if (!(data instanceof ArrayBuffer) || data.byteLength === 0 || data.byteLength > 1024 * 1024) throw new Error('云端头像格式有误')
  const filePath = wx.env.USER_DATA_PATH + '/planner-profile-download-' + Date.now() + '.png'
  await new Promise<void>((resolve, reject) => wx.getFileSystemManager().writeFile({ filePath, data,
    success: () => resolve(), fail: () => reject(new Error('云端头像保存失败')) }))
  return filePath
}

export function cleanDownloadedAvatar(filePath: string): void {
  if (!filePath.startsWith(wx.env.USER_DATA_PATH + '/planner-profile-download-')) return
  try { wx.getFileSystemManager().unlink({ filePath, fail: () => {} }) } catch { /* Only remove our download staging file. */ }
}
