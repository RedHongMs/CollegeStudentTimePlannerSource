import { APPEARANCE_KEY, publishAppearance } from './appearance'
import { blockLocalWrites, localChangeRevision, notifyLocalChange } from './local-changes'
import { validateCloudSnapshot } from './cloud-snapshot'
import type { SnapshotImage } from './cloud-snapshot'

type StoredValue = { key: string; value: unknown }
let sequence = 0
function recoveryKey(userId: string): string { return 'cloud-storage:restore-recovery:' + userId }

function removeStagedFiles(paths: string[]): void {
  for (const filePath of paths) {
    const prefix = wx.env.USER_DATA_PATH + '/planner-'
    if (typeof filePath !== 'string' || !filePath.startsWith(prefix) ||
        !/^(background-restore|cloud-avatar)-\d+-\d+\.(png|jpg|webp|gif|bmp)$/.test(filePath.slice(prefix.length))) continue
    try { wx.getFileSystemManager().unlink({ filePath, fail: () => {} }) } catch { /* File cleanup does not alter restored data. */ }
  }
}

async function stageImage(image: SnapshotImage | null, background: boolean): Promise<string> {
  if (!image) return ''
  const extension: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/bmp': '.bmp' }
  const filePath = wx.env.USER_DATA_PATH + (background ? '/planner-background-restore-' : '/planner-cloud-avatar-') + Date.now() + '-' + (++sequence) + extension[image.mimeType]
  await new Promise<void>((resolve, reject) => wx.getFileSystemManager().writeFile({ filePath, data: image.dataBase64, encoding: 'base64',
    success: () => resolve(), fail: () => reject(new Error('备份图片写入失败，本机资料未替换')) }))
  return filePath
}

function writeStoredValues(values: StoredValue[]): void {
  for (const { key, value } of values) {
    if (value === '' || value === undefined || value === null) wx.removeStorageSync(key)
    else wx.setStorageSync(key, value)
  }
}

// A write-ahead recovery entry survives app termination or an unsuccessful rollback.
export function recoverInterruptedRestore(userId: string): void {
  const recovery = wx.getStorageSync(recoveryKey(userId)) as { values?: StoredValue[]; staged?: string[] } | ''
  if (!recovery) return
  const allowed = ['activity-events:v2:device-local', 'user-profile:' + userId, APPEARANCE_KEY,
    'routine-comparison:enabled:v1', 'routine-comparison:group-enabled:v1', 'routine-comparison:selection:v1']
  if (!Array.isArray(recovery.values) || recovery.values.length !== allowed.length ||
      !recovery.values.every(item => item && allowed.includes(item.key)) || new Set(recovery.values.map(item => item.key)).size !== allowed.length) {
    throw new Error('存在未完成的恢复，请保留本机数据并重试')
  }
  writeStoredValues(recovery.values)
  wx.removeStorageSync(recoveryKey(userId))
  if (Array.isArray(recovery.staged)) removeStagedFiles(recovery.staged)
}

export function recoverInterruptedCloudRestores(): void {
  if (typeof wx.getStorageInfoSync !== 'function') return
  const keys = wx.getStorageInfoSync().keys.filter(key => key.startsWith('cloud-storage:restore-recovery:'))
  for (const key of keys) recoverInterruptedRestore(key.slice('cloud-storage:restore-recovery:'.length))
}

export async function applyCloudSnapshot(value: unknown, userId: string, expectedLocalRevision: number, canApply: () => boolean = () => true): Promise<void> {
  const snapshot = validateCloudSnapshot(value)
  const staged: string[] = []
  let originals: StoredValue[] = []
  let journalWritten = false
  let committed = false
  try {
    const avatarPath = await stageImage(snapshot.profile.avatar, false)
    if (avatarPath) staged.push(avatarPath)
    const imagePath = await stageImage(snapshot.backgroundImage, true)
    if (imagePath) staged.push(imagePath)
    if (!canApply()) throw new Error('账号或同步状态已变化，恢复已取消')
    if (localChangeRevision() !== expectedLocalRevision) throw new Error('本机数据在确认后发生变化，请重新读取备份再恢复')
    const appearance = { theme: snapshot.appearance.theme, background: snapshot.appearance.background, imagePath,
      brightness: snapshot.appearance.brightness, transparency: snapshot.appearance.transparency,
      blur: snapshot.appearance.blur, uiTransparency: snapshot.appearance.uiTransparency, uiBlur: snapshot.appearance.uiBlur }
    const changes: StoredValue[] = [
      { key: 'activity-events:v2:device-local', value: snapshot.events },
      { key: 'user-profile:' + userId, value: { nickname: snapshot.profile.nickname, gender: snapshot.profile.gender,
        birthday: snapshot.profile.birthday || '', bio: snapshot.profile.bio, avatarPath } },
      { key: APPEARANCE_KEY, value: appearance },
      { key: 'routine-comparison:enabled:v1', value: snapshot.comparison.surveyEnabled },
      { key: 'routine-comparison:group-enabled:v1', value: snapshot.comparison.groupEnabled },
      { key: 'routine-comparison:selection:v1', value: snapshot.comparison.selection }
    ]
    originals = changes.map(({ key }) => ({ key, value: wx.getStorageSync(key) }))
    wx.setStorageSync(recoveryKey(userId), { values: originals, staged })
    journalWritten = true
    writeStoredValues(changes)
    wx.removeStorageSync(recoveryKey(userId))
    committed = true
    publishAppearance(appearance)
    notifyLocalChange('records')
    notifyLocalChange('profile', userId)
    notifyLocalChange('appearance')
    notifyLocalChange('preferences')
  } catch (error) {
    if (journalWritten && !committed) {
      try { writeStoredValues(originals); wx.removeStorageSync(recoveryKey(userId)) } catch {
        blockLocalWrites('上次恢复尚未完成，请先在云端管理重试恢复，勿清理小程序数据')
        throw new Error('恢复未完成，原数据恢复副本已保留；请重试恢复，勿清理小程序数据')
      }
    }
    throw error
  } finally { if (!committed) removeStagedFiles(staged) }
}
