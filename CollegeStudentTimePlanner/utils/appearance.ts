import { resolveTheme, THEME_REGISTRY } from './theme'
import type { ThemeId } from './theme'
import { ensureLocalWritesAllowed, notifyLocalChange } from './local-changes'

export const APPEARANCE_KEY = 'appearance:v1:device-local'
export interface AppearanceSettings {
  theme: ThemeId
  background: 'theme' | 'image'
  imagePath: string
  brightness: number
  transparency: number
  blur: number
  uiTransparency: number
  uiBlur: number
}
export const DEFAULT_APPEARANCE: AppearanceSettings = {
  theme: 'default', background: 'theme', imagePath: '', brightness: 50, transparency: 0, blur: 0, uiTransparency: 0, uiBlur: 18
}
const listeners = new Set<(settings: AppearanceSettings) => void>()
let fileSequence = 0
function imagePrefix(): string { return wx.env.USER_DATA_PATH + '/planner-background-' }
function isOwnedImage(path: string): boolean {
  return path.startsWith(imagePrefix()) && /^[a-zA-Z0-9.-]+$/.test(path.slice(imagePrefix().length))
}
function validate(value: unknown): AppearanceSettings {
  if (!value || typeof value !== 'object') throw new Error('外观设置格式无效')
  const settings = value as AppearanceSettings
  if (!Object.prototype.hasOwnProperty.call(THEME_REGISTRY, settings.theme) ||
      !(settings.background === 'image' || settings.background === 'theme') ||
      typeof settings.imagePath !== 'string' || (settings.imagePath !== '' && !isOwnedImage(settings.imagePath)) ||
      (settings.background === 'image' && !settings.imagePath) ||
      !Number.isInteger(settings.brightness) || settings.brightness < 0 || settings.brightness > 100 ||
      !Number.isInteger(settings.transparency) || settings.transparency < 0 || settings.transparency > 100 ||
      !Number.isInteger(settings.blur) || settings.blur < 0 || settings.blur > 30 ||
      !Number.isInteger(settings.uiTransparency) || settings.uiTransparency < 0 || settings.uiTransparency > 100 ||
      !Number.isInteger(settings.uiBlur) || settings.uiBlur < 0 || settings.uiBlur > 30) {
    throw new Error('外观设置格式无效')
  }
  return { theme: settings.theme, background: settings.background, imagePath: settings.imagePath,
    brightness: settings.brightness, transparency: settings.transparency, blur: settings.blur,
    uiTransparency: settings.uiTransparency, uiBlur: settings.uiBlur }
}
export function loadAppearance(): AppearanceSettings {
  const stored: unknown = wx.getStorageSync(APPEARANCE_KEY)
  if (stored === '' || stored === null || stored === undefined) return { ...DEFAULT_APPEARANCE }
  // Existing color choices become theme-following backgrounds; custom image files are retained.
  const legacy = stored as Partial<AppearanceSettings>
  const previousBackground: unknown = legacy.background
  const isPreviousColor = typeof previousBackground === 'string' &&
    Object.prototype.hasOwnProperty.call(THEME_REGISTRY, previousBackground)
  const settings = validate({ ...legacy,
    theme: legacy.theme === undefined ? (isPreviousColor ? previousBackground : 'default') : legacy.theme,
    background: isPreviousColor ? 'theme' : previousBackground, blur: legacy.blur === undefined ? 0 : legacy.blur,
    uiTransparency: legacy.uiTransparency === undefined ? 0 : legacy.uiTransparency,
    uiBlur: legacy.uiBlur === undefined ? 18 : legacy.uiBlur })
  if (settings.imagePath) {
    try { wx.getFileSystemManager().accessSync(settings.imagePath) } catch {
      return { ...settings, imagePath: '', background: settings.background === 'image' ? 'theme' : settings.background }
    }
  }
  return settings
}
export function publishAppearance(settings: AppearanceSettings): void {
  const valid = validate(settings)
  listeners.forEach(listener => { try { listener({ ...valid }) } catch { /* Keep other views in sync. */ } })
}
export function subscribeAppearance(listener: (settings: AppearanceSettings) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function saveAppearance(settings: AppearanceSettings): AppearanceSettings {
  ensureLocalWritesAllowed()
  const valid = validate(settings)
  try { wx.setStorageSync(APPEARANCE_KEY, valid) } catch { throw new Error('外观设置保存失败') }
  publishAppearance(valid)
  notifyLocalChange('appearance')
  return valid
}
function removeImage(path: string): void {
  if (!path || !isOwnedImage(path)) return
  try { wx.getFileSystemManager().unlink({ filePath: path, fail: () => {} }) } catch { /* Saved settings remain valid. */ }
}
export async function saveBackgroundImage(tempFilePath: string): Promise<AppearanceSettings> {
  const previous = loadAppearance()
  const extension = tempFilePath.match(/\.(png|jpe?g|webp|gif|bmp)$/i)?.[0].toLowerCase() ?? '.jpg'
  const filePath = imagePrefix() + Date.now() + '-' + (++fileSequence) + extension
  const saved = await new Promise<string>((resolve, reject) => {
    wx.getFileSystemManager().saveFile({ tempFilePath, filePath,
      success: result => resolve(result.savedFilePath),
      fail: () => reject(new Error('背景图片保存失败')) })
  })
  let settings: AppearanceSettings
  try { settings = saveAppearance({ ...previous, background: 'image', imagePath: saved }) } catch (error) {
    removeImage(saved)
    throw error
  }
  if (previous.imagePath && previous.imagePath !== saved) removeImage(previous.imagePath)
  return settings
}
export function removeBackgroundImage(): AppearanceSettings {
  const previous = loadAppearance()
  const settings = saveAppearance({ ...previous, imagePath: '',
    background: previous.background === 'image' ? 'theme' : previous.background })
  removeImage(previous.imagePath)
  return settings
}
export function resetBackground(): AppearanceSettings {
  const previous = loadAppearance()
  const settings = saveAppearance({ ...previous, background: 'theme', imagePath: '', brightness: 50, transparency: 0, blur: 0 })
  removeImage(previous.imagePath)
  return settings
}
export function resetAppearance(): AppearanceSettings {
  let previousImage = ''
  try { previousImage = loadAppearance().imagePath } catch { /* A reset also repairs invalid appearance metadata. */ }
  const settings = saveAppearance({ ...DEFAULT_APPEARANCE })
  removeImage(previousImage)
  return settings
}
export function appearanceLayers(settings: AppearanceSettings) {
  const palette = THEME_REGISTRY[settings.theme]
  const custom = settings.background === 'image' && Boolean(settings.imagePath)
  const opacity = custom ? 1 - settings.transparency / 100 : 1
  return { baseColor: palette.dark ? '#0b1116' : '#f7f7f8', color: palette.colors.navigation,
    imagePath: custom ? settings.imagePath : '', opacity, blur: custom ? settings.blur : 0,
    shadeColor: settings.brightness < 50 ? '#000000' : '#ffffff',
    shadeOpacity: custom ? Math.abs(settings.brightness - 50) / 50 * 0.8 * opacity : 0 }
}

export function appearanceTheme(settings: AppearanceSettings) {
  const glass = settings.background === 'image' && Boolean(settings.imagePath)
  return resolveTheme(settings.theme, glass, settings.uiTransparency, settings.uiBlur)
}

type ThemeTarget = { setData(data: Record<string, unknown>): void }
function applyTheme(target: ThemeTarget, settings: AppearanceSettings): void {
  const theme = appearanceTheme(settings)
  target.setData(theme)
  // Only the visible page controls system status-bar text. Cached pages still update their own colors.
  if (typeof getCurrentPages === 'function' && typeof wx.setNavigationBarColor === 'function') {
    const pages = getCurrentPages()
    if (pages[pages.length - 1] === target) {
      wx.setNavigationBarColor({ frontColor: theme.themeDark ? '#ffffff' : '#000000',
        backgroundColor: theme.themeNativeBackground, fail: () => {} })
    }
  }
}
const themeSubscriptions = new WeakMap<object, () => void>()
export function bindAppearanceTheme(target: ThemeTarget): void {
  if (!themeSubscriptions.has(target)) {
    themeSubscriptions.set(target, subscribeAppearance(settings => applyTheme(target, settings)))
  }
  try { applyTheme(target, loadAppearance()) } catch { applyTheme(target, DEFAULT_APPEARANCE) }
}
export function unbindAppearanceTheme(target: ThemeTarget): void {
  const stop = themeSubscriptions.get(target)
  if (stop) stop()
  themeSubscriptions.delete(target)
}
