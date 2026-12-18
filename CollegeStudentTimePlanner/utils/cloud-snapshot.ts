import { appearanceToCloud } from './appearance-cloud'
import type { CloudAppearance } from './appearance-cloud'
import { loadAppearance } from './appearance'
import { loadEvents, LOCAL_EVENT_SCOPE, validateEventList } from './events'
import type { ActivityEvent } from './events'
import { loadUserProfile, validateProfileFields } from './user-profile'
import type { UserProfile } from './user-profile'
import { loadRoutineComparisonEnabled, loadRoutineComparisonSelection, loadRoutineGroupComparisonEnabled } from './routine-comparison-selection'
import type { RoutineComparisonSelection } from './routine-comparison-selection'

export interface SnapshotImage { mimeType: string; dataBase64: string }
export interface CloudSnapshot {
  schemaVersion: 1
  events: ActivityEvent[]
  profile: { nickname: string; gender: UserProfile['gender']; birthday: string | null; bio: string; avatar: SnapshotImage | null }
  appearance: CloudAppearance
  backgroundImage: SnapshotImage | null
  comparison: { surveyEnabled: boolean; groupEnabled: boolean; selection: RoutineComparisonSelection | null }
}

export const MAX_BACKGROUND_BYTES = 5 * 1024 * 1024
export const MAX_AVATAR_BYTES = 1024 * 1024
export const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024

function imageMime(base64: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const bytes: number[] = []
  for (let i = 0; i < Math.min(base64.length, 24); i += 4) {
    const value = (alphabet.indexOf(base64[i]) << 18) | (alphabet.indexOf(base64[i + 1]) << 12) |
      ((alphabet.indexOf(base64[i + 2]) & 63) << 6) | (alphabet.indexOf(base64[i + 3]) & 63)
    bytes.push((value >> 16) & 255, (value >> 8) & 255, value & 255)
  }
  if (bytes.slice(0, 8).join(',') === '137,80,78,71,13,10,26,10') return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (String.fromCharCode(...bytes.slice(0, 3)) === 'GIF') return 'image/gif'
  if (String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp'
  if (bytes[0] === 66 && bytes[1] === 77) return 'image/bmp'
  throw new Error('备份图片格式不受支持，请使用 PNG、JPEG、WebP、GIF 或 BMP')
}

export function validateSnapshotImage(value: unknown, maximum: number): SnapshotImage | null {
  if (value === null) return null
  if (!value || typeof value !== 'object') throw new Error('备份图片格式有误')
  const image = value as SnapshotImage
  if (typeof image.dataBase64 !== 'string' || image.dataBase64.length < 8 || image.dataBase64.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(image.dataBase64)) throw new Error('备份图片编码有误')
  const bytes = image.dataBase64.length / 4 * 3 - (image.dataBase64.endsWith('==') ? 2 : image.dataBase64.endsWith('=') ? 1 : 0)
  if (bytes > maximum) throw new Error('图片超过云端备份上限，请选择较小图片')
  if (imageMime(image.dataBase64) !== image.mimeType) throw new Error('备份图片类型与文件内容不一致')
  return { mimeType: image.mimeType, dataBase64: image.dataBase64 }
}

export async function readSnapshotImage(filePath: string, maximum: number): Promise<SnapshotImage | null> {
  if (!filePath) return null
  const dataBase64 = await new Promise<string>((resolve, reject) => wx.getFileSystemManager().readFile({ filePath, encoding: 'base64',
    success: result => typeof result.data === 'string' ? resolve(result.data) : reject(new Error('无法读取备份图片')),
    fail: () => reject(new Error('无法读取本机图片，原设置保留，请检查图片后重试')) }))
  return validateSnapshotImage({ mimeType: imageMime(dataBase64), dataBase64 }, maximum)
}

export function utf8ByteLength(text: string): number {
  let size = 0
  for (const character of text) { const code = character.codePointAt(0)!; size += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4 }
  return size
}

export function validateCloudSnapshot(value: unknown): CloudSnapshot {
  if (!value || typeof value !== 'object') throw new Error('云端备份格式有误')
  const snapshot = value as CloudSnapshot
  if (snapshot.schemaVersion !== 1) throw new Error('云端备份版本不受支持')
  validateEventList(snapshot.events)
  if (snapshot.events.length > 10000) throw new Error('云端备份最多支持10000条记录')
  if (!snapshot.profile || typeof snapshot.profile.nickname !== 'string' || typeof snapshot.profile.bio !== 'string' ||
      !(snapshot.profile.birthday === null || typeof snapshot.profile.birthday === 'string')) throw new Error('备份资料格式有误')
  const profile = validateProfileFields({ ...snapshot.profile, birthday: snapshot.profile.birthday || '' }, 200)
  if (!snapshot.appearance || snapshot.appearance.schemaVersion !== 1) throw new Error('备份外观格式有误')
  const appearance = snapshot.appearance
  // The existing portable-settings parser validates all theme and numeric fields without accepting local paths.
  const portable = appearanceToCloud({ ...appearance, imagePath: '' })
  const comparison = snapshot.comparison
  if (!comparison || typeof comparison.surveyEnabled !== 'boolean' || typeof comparison.groupEnabled !== 'boolean') throw new Error('备份对比偏好格式有误')
  const selection = comparison.selection
  if (selection !== null && (!selection || !['country', 'age', 'surveyKey'].every(key =>
    typeof selection[key as keyof RoutineComparisonSelection] === 'string' && selection[key as keyof RoutineComparisonSelection].length > 0 &&
      selection[key as keyof RoutineComparisonSelection].length <= 256))) throw new Error('备份参照选择格式有误')
  const backgroundImage = validateSnapshotImage(snapshot.backgroundImage, MAX_BACKGROUND_BYTES)
  if (portable.background === 'image' && !backgroundImage) throw new Error('备份缺少当前背景图片')
  return { schemaVersion: 1, events: snapshot.events,
    profile: { ...profile, birthday: profile.birthday || null, avatar: validateSnapshotImage(snapshot.profile.avatar, MAX_AVATAR_BYTES) },
    appearance: portable, backgroundImage,
    comparison: { surveyEnabled: comparison.surveyEnabled, groupEnabled: comparison.groupEnabled,
      selection: selection ? { country: selection.country, age: selection.age, surveyKey: selection.surveyKey } : null } }
}

export async function captureCloudSnapshot(userId: string): Promise<CloudSnapshot> {
  const events = loadEvents(LOCAL_EVENT_SCOPE)
  const appearance = loadAppearance()
  const profile = loadUserProfile(userId)
  const [avatar, backgroundImage] = await Promise.all([readSnapshotImage(profile.avatarPath, MAX_AVATAR_BYTES), readSnapshotImage(appearance.imagePath, MAX_BACKGROUND_BYTES)])
  const snapshot = validateCloudSnapshot({ schemaVersion: 1, events,
    profile: { nickname: profile.nickname, gender: profile.gender, birthday: profile.birthday || null, bio: profile.bio, avatar },
    appearance: appearanceToCloud(appearance), backgroundImage,
    comparison: { surveyEnabled: loadRoutineComparisonEnabled(), groupEnabled: loadRoutineGroupComparisonEnabled(), selection: loadRoutineComparisonSelection() } })
  if (utf8ByteLength(JSON.stringify(snapshot)) > MAX_SNAPSHOT_BYTES - 2048) throw new Error('整包备份超过16 MB，请减少记录或图片大小')
  return snapshot
}
