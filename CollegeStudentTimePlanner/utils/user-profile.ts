export interface UserProfile {
  nickname: string
  avatarPath: string
}

const EMPTY_PROFILE: UserProfile = { nickname: '', avatarPath: '' }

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
    avatarPath: typeof profile.avatarPath === 'string' ? profile.avatarPath : ''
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

export async function saveUserProfile(userId: string, draft: UserProfile): Promise<UserProfile> {
  const key = profileKey(userId)
  const nickname = draft.nickname.trim()
  if (Array.from(nickname).length > 20) throw new Error('名字最多填写 20 个字')
  const previous = loadUserProfile(userId)
  let avatarPath = draft.avatarPath
  const hasNewAvatar = Boolean(avatarPath && avatarPath !== previous.avatarPath)
  if (hasNewAvatar) avatarPath = await persistAvatar(avatarPath)
  const profile = { nickname, avatarPath }
  try {
    wx.setStorageSync(key, profile)
  } catch {
    if (hasNewAvatar) removeAvatar(avatarPath)
    throw new Error('资料保存失败，原资料已保留，请稍后重试')
  }
  if (previous.avatarPath && previous.avatarPath !== avatarPath) {
    removeAvatar(previous.avatarPath)
  }
  return profile
}

export function clearUserProfile(userId: string): void {
  const previous = loadUserProfile(userId)
  // 先移除记录，再清理文件；记录移除失败时原资料仍可使用。
  wx.removeStorageSync(profileKey(userId))
  removeAvatar(previous.avatarPath)
}
