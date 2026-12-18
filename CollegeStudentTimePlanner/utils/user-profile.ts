import { ensureLocalWritesAllowed, notifyLocalChange } from './local-changes'

export interface UserProfile {
  nickname: string
  avatarPath: string
  gender: 'male' | 'female' | 'private'
  birthday: string
  bio: string
}

export const EMPTY_PROFILE: UserProfile = { nickname: '', avatarPath: '', gender: 'private', birthday: '', bio: '' }
type ProfileDraft = Pick<UserProfile, 'nickname' | 'avatarPath'> & Partial<UserProfile>

export function profileToday(): string { return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10) }
function validBirthday(value: string): boolean {
  if (value === '') return true
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > profileToday()) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function validateProfileFields(draft: Pick<UserProfile, 'nickname' | 'gender' | 'birthday' | 'bio'>, bioLimit = 30) {
  const nickname = draft.nickname.trim()
  const bio = draft.bio.trim()
  if (Array.from(nickname).length > 20) throw new Error('名字最多填写 20 个字')
  if (!['male', 'female', 'private'].includes(draft.gender)) throw new Error('请选择男、女或保密')
  if (!validBirthday(draft.birthday)) throw new Error('请选择有效生日，不能晚于今天')
  if (Array.from(bio).length > bioLimit) throw new Error('简介最多填写 ' + bioLimit + ' 个字')
  return { nickname, gender: draft.gender, birthday: draft.birthday, bio }
}

function profileKey(userId: string): string {
  if (!userId) throw new Error('请先完成用户身份识别')
  return `user-profile:${userId}`
}

export function loadUserProfile(userId: string): UserProfile {
  const stored: unknown = wx.getStorageSync(profileKey(userId))
  if (!stored || typeof stored !== 'object') return { ...EMPTY_PROFILE }
  const profile = stored as Partial<UserProfile>
  const result = {
    nickname: typeof profile.nickname === 'string' ? profile.nickname : '',
    avatarPath: typeof profile.avatarPath === 'string' ? profile.avatarPath : '',
    gender: profile.gender === 'male' || profile.gender === 'female' ? profile.gender : 'private' as UserProfile['gender'],
    birthday: typeof profile.birthday === 'string' && validBirthday(profile.birthday) ? profile.birthday : '',
    bio: typeof profile.bio === 'string' ? profile.bio : ''
  }
  if (result.avatarPath) {
    try {
      wx.getFileSystemManager().accessSync(result.avatarPath)
    } catch {
      result.avatarPath = ''
    }
  }
  return result
}

function removeAvatar(filePath: string): void {
  if (!filePath) return
  // 清理失败不影响已经保存的资料，下次也不再引用旧文件。
  try {
    wx.getFileSystemManager().removeSavedFile({ filePath, fail: () => {} })
  } catch {
    // 文件清理不应把成功保存的资料报告为失败。
  }
}

function persistAvatar(tempFilePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().saveFile({
      tempFilePath,
      success: result => resolve(result.savedFilePath),
      fail: () => reject(new Error('头像保存失败，请重新选择或稍后重试'))
    })
  })
}

export async function saveUserProfile(userId: string, draft: ProfileDraft): Promise<UserProfile> {
  ensureLocalWritesAllowed()
  const key = profileKey(userId)
  const previous = loadUserProfile(userId)
  const fields = validateProfileFields({ ...previous, ...draft })
  let avatarPath = draft.avatarPath
  const hasNewAvatar = Boolean(avatarPath && avatarPath !== previous.avatarPath)
  if (hasNewAvatar) avatarPath = await persistAvatar(avatarPath)
  const profile = { ...fields, avatarPath }
  try {
    wx.setStorageSync(key, profile)
  } catch {
    if (hasNewAvatar) removeAvatar(avatarPath)
    throw new Error('资料保存失败，原资料已保留，请稍后重试')
  }
  if (previous.avatarPath && previous.avatarPath !== avatarPath) {
    removeAvatar(previous.avatarPath)
  }
  notifyLocalChange('profile', userId)
  return profile
}

export function clearUserProfile(userId: string): void {
  ensureLocalWritesAllowed()
  const previous = loadUserProfile(userId)
  // 先移除记录，再清理文件；记录移除失败时原资料仍可使用。
  wx.removeStorageSync(profileKey(userId))
  removeAvatar(previous.avatarPath)
  notifyLocalChange('profile', userId)
}
