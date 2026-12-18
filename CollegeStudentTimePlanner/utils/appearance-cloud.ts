import type { PlannerApp } from '../app'
import { getApiBaseUrl } from '../config/api'
import { THEME_REGISTRY } from './theme'
import type { ThemeId } from './theme'
import type { AppearanceSettings } from './appearance'
import { networkErrorMessage } from './network-error'

export interface CloudAppearance {
  schemaVersion: 1
  theme: ThemeId
  background: 'theme' | 'image'
  brightness: number
  transparency: number
  blur: number
  uiTransparency: number
  uiBlur: number
}

function parseSettings(value: unknown): CloudAppearance {
  if (!value || typeof value !== 'object') throw new Error('云端外观格式有误')
  const data = value as CloudAppearance
  const uiTransparency = data.uiTransparency === undefined ? 0 : data.uiTransparency
  const uiBlur = data.uiBlur === undefined ? 18 : data.uiBlur
  const integer = (value: number, maximum: number) => Number.isInteger(value) && value >= 0 && value <= maximum
  if (data.schemaVersion !== 1 || !Object.prototype.hasOwnProperty.call(THEME_REGISTRY, data.theme) ||
      (data.background !== 'theme' && data.background !== 'image') || !integer(data.brightness, 100) ||
      !integer(data.transparency, 100) || !integer(data.blur, 30) || !integer(uiTransparency, 100) || !integer(uiBlur, 30)) throw new Error('云端外观格式有误，请更新小程序后重试')
  return { schemaVersion: 1, theme: data.theme, background: data.background,
    brightness: data.brightness, transparency: data.transparency, blur: data.blur, uiTransparency, uiBlur }
}

// Explicitly pick portable fields; device-local file paths never enter the request.
export function appearanceToCloud(settings: AppearanceSettings): CloudAppearance {
  return parseSettings({ schemaVersion: 1, theme: settings.theme, background: settings.background,
    brightness: settings.brightness, transparency: settings.transparency, blur: settings.blur,
    uiTransparency: settings.uiTransparency, uiBlur: settings.uiBlur })
}

export function appearanceFromCloud(cloud: CloudAppearance, local: AppearanceSettings): AppearanceSettings {
  const { schemaVersion: _, ...settings } = parseSettings(cloud)
  return { ...local, ...settings, background: settings.background === 'image' && !local.imagePath ? 'theme' : settings.background }
}

async function request(method: 'GET' | 'PUT' | 'DELETE', data?: CloudAppearance): Promise<CloudAppearance | null> {
  const baseUrl = getApiBaseUrl()
  if (!baseUrl.startsWith('https://')) throw new Error('云端外观需使用 HTTPS 接口')
  const app = getApp<PlannerApp>()
  const session = await app.ensureSession()
  return new Promise((resolve, reject) => {
    wx.request({ url: baseUrl + '/api/appearance', method, data, timeout: 15000,
      header: { Authorization: 'Bearer ' + session.accessToken, 'content-type': 'application/json' },
      success: ({ statusCode, data: response }) => {
        if (method === 'DELETE' && statusCode === 204) { resolve(null); return }
        if (method !== 'DELETE' && statusCode === 200) {
          try {
            if (!response || typeof response !== 'object' || !Object.prototype.hasOwnProperty.call(response, 'settings')) {
              throw new Error('云端外观格式有误')
            }
            const settings = (response as { settings: unknown }).settings
            resolve(settings === null && method === 'GET' ? null : parseSettings(settings))
          } catch (error) { reject(error) }
          return
        }
        if (statusCode === 401) app.invalidateSession(session.accessToken)
        reject(new Error(statusCode === 401 ? '登录已失效，请重试'
          : statusCode === 404 ? '云端外观服务尚未就绪，请稍后重试' : '云端外观操作失败，请稍后重试'))
      }, fail: error => reject(new Error(networkErrorMessage(error))) })
  })
}

export function fetchCloudAppearance(): Promise<CloudAppearance | null> { return request('GET') }
export function saveCloudAppearance(settings: AppearanceSettings): Promise<CloudAppearance | null> {
  return request('PUT', appearanceToCloud(settings))
}
export async function deleteCloudAppearance(): Promise<void> { await request('DELETE') }
