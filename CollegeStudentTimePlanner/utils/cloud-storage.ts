import type { PlannerApp } from '../app'
import { allowLocalWrites, blockLocalWrites, localChangeRevision, subscribeLocalChanges } from './local-changes'
import { captureCloudSnapshot, MAX_AVATAR_BYTES, readSnapshotImage, validateCloudSnapshot } from './cloud-snapshot'
import type { CloudSnapshot } from './cloud-snapshot'
import { applyCloudSnapshot, recoverInterruptedCloudRestores, recoverInterruptedRestore } from './cloud-restore'
import { generateEventIds } from './events'
import { CloudStorageError, fetchCloudSnapshot, fetchCloudStorageStatus, grantCloudStorage,
  pauseCloudStorage, removeCloudSnapshot, writeCloudSnapshot } from './cloud-storage-api'
import type { CloudStorageStatus } from './cloud-storage-api'
import type { PrivacyNotice } from './privacy-notice'
import { cleanDownloadedAvatar, downloadCloudAvatar, fetchCloudProfile } from './profile-cloud'
import { fetchCloudAppearance } from './appearance-cloud'

type Phase = 'off' | 'checking' | 'idle' | 'queued' | 'saving' | 'error' | 'conflict' | 'restoring'
interface PendingWrite { filePath: string; baseRevision: number; writeId: string; grantId: string }
interface DeviceState { revision: number | null; autoEnabled: boolean; dirty: boolean; pending: PendingWrite | null }
export interface CloudStorageView { userId: string; phase: Phase; error: string; autoEnabled: boolean; dirty: boolean; status: CloudStorageStatus | null }

let owner = ''
let generation = 0
let device: DeviceState = emptyDevice()
let status: CloudStorageStatus | null = null
let phase: Phase = 'off'
let error = ''
let timer: ReturnType<typeof setTimeout> | undefined
let running: Promise<void> | null = null
let retryDelay = 5000
let restoring = false
let started = false
const listeners = new Set<(view: CloudStorageView) => void>()
const OFFLINE_DIRTY_KEY = 'cloud-storage:offline-dirty:v1'
const ACTIVE_AUTO_USER_KEY = 'cloud-storage:auto-user:v1'
function emptyDevice(): DeviceState { return { revision: null, autoEnabled: false, dirty: false, pending: null } }
function key(userId: string): string { return 'cloud-storage:device:v1:' + userId }
function emit(): void { const view = cloudStorageView(); listeners.forEach(listener => { try { listener(view) } catch { /* Views do not affect persistence. */ } }) }
function saveDevice(): void { wx.setStorageSync(key(owner), device) }
function clearTimer(): void { if (timer !== undefined) clearTimeout(timer); timer = undefined }
function removePendingFile(pending: PendingWrite | null): void {
  if (!pending || pending.filePath !== wx.env.USER_DATA_PATH + '/planner-cloud-pending-' + pending.writeId + '.json' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(pending.writeId)) return
  try { wx.getFileSystemManager().unlink({ filePath: pending.filePath, fail: () => {} }) } catch { /* No user file is removed. */ }
}
function setFailure(cause: unknown): void {
  error = cause instanceof Error ? cause.message : '自动云存失败，本机数据保留'
  phase = cause instanceof CloudStorageError && cause.statusCode === 409 ? 'conflict' : 'error'
  emit()
}

export function cloudStorageView(): CloudStorageView {
  return { userId: owner, phase, error, autoEnabled: device.autoEnabled && Boolean(status?.enabled), dirty: device.dirty, status }
}
export function subscribeCloudStorage(listener: (view: CloudStorageView) => void): () => void {
  listeners.add(listener); listener(cloudStorageView())
  return () => { listeners.delete(listener) }
}

function selectOwner(userId: string): void {
  if (owner === userId) return
  clearTimer(); generation++; owner = userId; device = emptyDevice(); status = null; phase = 'off'; error = ''
  if (owner) {
    recoverInterruptedRestore(owner)
    allowLocalWrites()
    const saved = wx.getStorageSync(key(owner)) as Partial<DeviceState> | ''
    if (saved && (saved.revision === null || Number.isSafeInteger(saved.revision) && saved.revision! >= 0)) {
      const pending = saved.pending
      const validPending = pending && typeof pending.filePath === 'string' &&
        pending.filePath === wx.env.USER_DATA_PATH + '/planner-cloud-pending-' + pending.writeId + '.json' &&
        Number.isSafeInteger(pending.baseRevision) && pending.baseRevision >= 0 &&
        typeof pending.writeId === 'string' && typeof pending.grantId === 'string'
      device = { revision: saved.revision ?? null, autoEnabled: saved.autoEnabled === true,
        dirty: saved.dirty === true, pending: validPending ? pending : null }
    }
    if (wx.getStorageSync(OFFLINE_DIRTY_KEY) === true) device.dirty = true
  }
  emit()
}

export function stopCloudStorage(): void {
  try { if (typeof wx.removeStorageSync === 'function') wx.removeStorageSync(ACTIVE_AUTO_USER_KEY) } catch { /* The active in-memory queue still stops. */ }
  selectOwner('')
}

export async function resumeApprovedCloudStorage(): Promise<void> {
  const approvedOwner: unknown = wx.getStorageSync(ACTIVE_AUTO_USER_KEY)
  if (typeof approvedOwner !== 'string' || !approvedOwner) return
  const approved = wx.getStorageSync(key(approvedOwner)) as Partial<DeviceState> | ''
  if (!approved || approved.autoEnabled !== true) return
  try {
    const session = await getApp<PlannerApp>().ensureSession()
    if (session.userId !== approvedOwner) { stopCloudStorage(); return }
    await resumeCloudStorage(approvedOwner)
  } catch { /* An approved cloud retry never blocks device-local startup. */ }
}

function acknowledge(state: CloudStorageStatus): void {
  const pending = device.pending
  device = { ...device, revision: state.revision, pending: null }
  saveDevice()
  if (!device.dirty) wx.removeStorageSync(OFFLINE_DIRTY_KEY)
  removePendingFile(pending)
  status = state
}

function checkBaseline(state: CloudStorageStatus): boolean {
  if (device.pending && state.lastWriteId === device.pending.writeId) acknowledge(state)
  if (!state.hasSnapshot) {
    // An empty remote can be initialized after consent; existing backups need a proven local baseline.
    device.revision = state.revision
    saveDevice()
    return true
  }
  if (device.revision === state.revision) return true
  phase = 'conflict'; error = '云端已有其他版本，请先恢复云端，或明确选择用本机覆盖'; emit()
  return false
}

export async function refreshCloudStorage(userId?: string): Promise<CloudStorageStatus> {
  try { recoverInterruptedCloudRestores(); allowLocalWrites() } catch (cause) {
    blockLocalWrites('上次恢复尚未完成，请先在云端管理重试恢复，勿清理小程序数据')
    setFailure(cause); throw cause
  }
  const target = userId || (await getApp<PlannerApp>().ensureSession()).userId
  selectOwner(target)
  const token = generation
  const baselineBefore = device.revision
  const pendingBefore = device.pending?.writeId
  phase = 'checking'; error = ''; emit()
  try {
    const result = await fetchCloudStorageStatus(target)
    if (token !== generation) throw new Error('账号已变化')
    if (device.revision !== baselineBefore || device.pending?.writeId !== pendingBefore) return status || result
    status = result
    if (!result.enabled) { device.autoEnabled = false; saveDevice() }
    const baselineKnown = checkBaseline(result)
    if (baselineKnown) { phase = device.autoEnabled && result.enabled ? 'idle' : 'off'; error = ''; emit() }
    return result
  } catch (cause) { if (token === generation) setFailure(cause); throw cause }
}

function schedule(delay = 900): void {
  clearTimer()
  if (!owner || !device.autoEnabled || !status?.enabled || phase === 'conflict' || restoring) return
  phase = 'queued'; emit()
  timer = setTimeout(() => { timer = undefined; void syncCloudStorageNow().catch(() => {}) }, delay)
}

export function initializeCloudStorage(): void {
  if (started) return
  try { recoverInterruptedCloudRestores(); allowLocalWrites() } catch (cause) {
    blockLocalWrites('上次恢复尚未完成，请先在云端管理重试恢复，勿清理小程序数据')
    setFailure(cause)
  }
  started = true
  subscribeLocalChanges(change => {
    if (restoring || change.userId && owner && change.userId !== owner) return
    if (!owner) {
      try { wx.setStorageSync(OFFLINE_DIRTY_KEY, true) } catch { /* Local data still remains saved. */ }
      return
    }
    device.dirty = true
    try { saveDevice(); if (!running) schedule(); else emit() } catch (cause) { setFailure(cause) }
  })
  if (typeof wx.onNetworkStatusChange === 'function') wx.onNetworkStatusChange(({ isConnected }) => {
    if (isConnected && device.autoEnabled && (device.dirty || device.pending)) schedule(500)
  })
}

export async function resumeCloudStorage(userId: string): Promise<void> {
  initializeCloudStorage()
  try {
    selectOwner(userId)
    if (!device.autoEnabled) return
    await refreshCloudStorage(userId)
    if (device.dirty || device.pending) schedule()
  } catch { /* Expose status in cloud management; local startup remains available. */ }
}

async function readPending(pending: PendingWrite): Promise<CloudSnapshot> {
  const text = await new Promise<string>((resolve, reject) => wx.getFileSystemManager().readFile({ filePath: pending.filePath, encoding: 'utf8',
    success: result => typeof result.data === 'string' ? resolve(result.data) : reject(new Error('待同步备份格式有误')),
    fail: () => reject(new Error('待同步备份文件丢失，请刷新后选择重新上传本机数据')) }))
  return validateCloudSnapshot(JSON.parse(text))
}

async function runSync(): Promise<void> {
  if (!owner || !device.autoEnabled || restoring) return
  const target = owner, token = generation
  clearTimer(); phase = 'saving'; error = ''; emit()
  try {
    const remote = await fetchCloudStorageStatus(target)
    if (token !== generation || !device.autoEnabled) return
    status = remote
    if (!remote.enabled || !remote.grantId) {
      device.autoEnabled = false; saveDevice(); phase = 'off'; error = '云端授权已暂停，请重新开启'; emit(); return
    }
    if (!checkBaseline(remote)) return
    if (!device.pending && !device.dirty) { phase = 'idle'; emit(); return }
    if (!device.pending) {
      const capturedRevision = localChangeRevision()
      const snapshot = await captureCloudSnapshot(target)
      if (token !== generation || !device.autoEnabled) return
      if (capturedRevision !== localChangeRevision()) { device.dirty = true; saveDevice(); phase = 'idle'; schedule(); return }
      const [writeId] = await generateEventIds(1)
      const filePath = wx.env.USER_DATA_PATH + '/planner-cloud-pending-' + writeId + '.json'
      await new Promise<void>((resolve, reject) => wx.getFileSystemManager().writeFile({ filePath, data: JSON.stringify(snapshot), encoding: 'utf8',
        success: () => resolve(), fail: () => reject(new Error('待同步备份暂存失败，本机数据保留')) }))
      if (token !== generation || !device.autoEnabled) { removePendingFile({ filePath, writeId } as PendingWrite); return }
      device.pending = { filePath, baseRevision: remote.revision, writeId, grantId: remote.grantId }
      device.dirty = localChangeRevision() !== capturedRevision
      try { saveDevice() } catch (cause) { removePendingFile(device.pending); device.pending = null; device.dirty = true; throw cause }
    }
    const pending = device.pending
    const snapshot = await readPending(pending)
    if (token !== generation || !device.autoEnabled) return
    const result = await writeCloudSnapshot(target, pending.grantId, pending.baseRevision, pending.writeId, snapshot)
    if (token !== generation || !device.autoEnabled) return
    acknowledge(result); retryDelay = 5000; phase = 'idle'; error = ''; emit()
  } catch (cause) {
    if (token !== generation) return
    if (cause instanceof CloudStorageError && [401, 403].includes(cause.statusCode)) { device.autoEnabled = false; saveDevice() }
    setFailure(cause)
    if (device.autoEnabled && cause instanceof CloudStorageError && (cause.statusCode === 0 || cause.statusCode === 429 || cause.statusCode >= 500)) {
      const delay = retryDelay; retryDelay = Math.min(retryDelay * 2, 60000)
      clearTimer(); timer = setTimeout(() => { timer = undefined; void syncCloudStorageNow().catch(() => {}) }, delay)
    }
    throw cause
  }
}

export function syncCloudStorageNow(): Promise<void> {
  if (running) return running
  const finish = () => {
    running = null
    if (phase === 'idle' && device.autoEnabled && (device.dirty || device.pending)) schedule()
  }
  running = runSync().then(finish, cause => { finish(); throw cause })
  return running
}

export async function saveUnifiedCloudNow(): Promise<void> {
  if (!owner || !device.autoEnabled || !status?.enabled) throw new Error('请先同意并开启自动云存')
  device.dirty = true; saveDevice()
  await syncCloudStorageNow()
}

export async function enableCloudStorage(notice: PrivacyNotice): Promise<void> {
  const session = await getApp<PlannerApp>().ensureSession()
  selectOwner(session.userId)
  const target = owner, token = generation
  const granted = await grantCloudStorage(target, notice)
  if (token !== generation || owner !== target) throw new Error('账号已变化，未在当前设备开启自动云存')
  status = granted
  device.autoEnabled = true; device.dirty = true; saveDevice()
  wx.setStorageSync(ACTIVE_AUTO_USER_KEY, owner)
  if (device.pending && device.pending.grantId !== status.grantId && device.pending.writeId !== status.lastWriteId) {
    const oldPending = device.pending
    device.pending = null; saveDevice(); removePendingFile(oldPending)
  }
  if (checkBaseline(status)) await syncCloudStorageNow()
}

export async function pauseAutomaticCloudStorage(): Promise<void> {
  if (!owner) return
  clearTimer(); generation++; device.autoEnabled = false; saveDevice(); phase = 'off'; error = ''; emit()
  wx.removeStorageSync(ACTIVE_AUTO_USER_KEY)
  const target = owner, token = generation
  try { const paused = await pauseCloudStorage(target); if (token === generation) { status = paused; emit() } }
  catch (cause) { if (token === generation) setFailure(cause); throw cause }
}

export async function overwriteWithLocalData(expectedRevision: number): Promise<void> {
  if (!owner) throw new Error('请先登录')
  clearTimer()
  const target = owner, token = generation
  const result = await fetchCloudStorageStatus(target)
  if (token !== generation) throw new Error('账号已变化，已取消覆盖')
  if (result.revision !== expectedRevision) throw new CloudStorageError('云端备份在确认后发生变化，请刷新后重新确认', 409)
  status = result
  if (!result.enabled) throw new Error('请先同意并开启自动云存')
  const oldPending = device.pending
  device.pending = null; device.revision = result.revision; device.autoEnabled = true; device.dirty = true
  saveDevice(); removePendingFile(oldPending); phase = 'idle'; error = ''
  await syncCloudStorageNow()
}

export async function loadCloudRestore(): Promise<{ revision: number; snapshot: CloudSnapshot | null; localRevision: number }> {
  if (!owner) await refreshCloudStorage()
  const target = owner, token = generation
  const localRevision = localChangeRevision()
  const snapshot = await fetchCloudSnapshot(target)
  if (token !== generation) throw new Error('账号已变化，已取消读取备份')
  return { ...snapshot, localRevision }
}

export async function restoreCloudStorage(snapshot: CloudSnapshot, revision: number, localRevision: number): Promise<void> {
  if (!owner) throw new Error('请先登录')
  if (running) await running
  const target = owner, token = generation
  clearTimer(); restoring = true; phase = 'restoring'; error = ''; emit()
  try {
    const remote = await fetchCloudStorageStatus(target)
    if (token !== generation) throw new Error('账号已变化，恢复已取消')
    if (remote.revision !== revision) throw new CloudStorageError('云端备份在确认后发生变化，请重新读取', 409)
    await applyCloudSnapshot(snapshot, target, localRevision, () => token === generation && owner === target)
    const pending = device.pending
    device.revision = revision; device.dirty = false; device.pending = null
    saveDevice(); removePendingFile(pending); status = remote; phase = device.autoEnabled && remote.enabled ? 'idle' : 'off'; emit()
  } catch (cause) { if (token === generation) setFailure(cause); throw cause }
  finally { restoring = false }
}

export async function deleteUnifiedCloudBackup(expectedRevision: number): Promise<void> {
  if (!owner) throw new Error('请先登录')
  clearTimer(); generation++; device.autoEnabled = false; saveDevice(); phase = 'off'; emit()
  wx.removeStorageSync(ACTIVE_AUTO_USER_KEY)
  const target = owner, token = generation
  try {
    const remote = await fetchCloudStorageStatus(target)
    if (token !== generation) throw new Error('账号已变化，已取消删除')
    if (remote.revision !== expectedRevision) throw new CloudStorageError('云端备份在确认后发生变化，请刷新后重新确认', 409)
    const result = await removeCloudSnapshot(target, remote.revision)
    if (token !== generation) return
    status = result
    const pending = device.pending
    device = { ...emptyDevice(), revision: status.revision }; saveDevice(); removePendingFile(pending)
    phase = 'off'; error = ''; emit()
  } catch (cause) {
    if (token === generation) {
      try { const result = await fetchCloudStorageStatus(target); if (token === generation) status = result } catch { /* Retain the previous status if refresh is unavailable. */ }
      if (token === generation) setFailure(cause)
    }
    throw cause
  }
}

export async function restoreLegacyCloudData(): Promise<void> {
  if (!owner) throw new Error('请先登录并刷新云端状态')
  if (running) await running
  clearTimer(); restoring = true; phase = 'restoring'; error = ''; emit()
  let downloaded = ''
  const target = owner, token = generation
  try {
    const localRevision = localChangeRevision()
    const remote = await fetchCloudStorageStatus(target)
    if (!remote.legacyProfile && !remote.legacyAppearance) throw new Error('没有旧版云端资料或外观')
    const snapshot = await captureCloudSnapshot(target)
    if (remote.legacyProfile) {
      const profile = await fetchCloudProfile(target)
      if (!profile) throw new Error('旧版资料已变化，请重新刷新')
      if (profile.hasAvatar) downloaded = await downloadCloudAvatar(target)
      snapshot.profile = { nickname: profile.nickname, gender: profile.gender, birthday: profile.birthday, bio: profile.bio,
        avatar: downloaded ? await readSnapshotImage(downloaded, MAX_AVATAR_BYTES) : null }
    }
    if (remote.legacyAppearance) {
      const appearance = await fetchCloudAppearance()
      if (!appearance) throw new Error('旧版外观已变化，请重新刷新')
      snapshot.appearance = { ...appearance, background: appearance.background === 'image' && !snapshot.backgroundImage ? 'theme' : appearance.background }
    }
    if (token !== generation || target !== (await getApp<PlannerApp>().ensureSession()).userId) throw new Error('账号已变化，已取消恢复')
    await applyCloudSnapshot(snapshot, target, localRevision, () => token === generation && owner === target)
    device.dirty = true; saveDevice(); status = remote; phase = 'off'; error = ''; emit()
  } catch (cause) { if (token === generation) setFailure(cause); throw cause }
  finally {
    if (downloaded) cleanDownloadedAvatar(downloaded)
    restoring = false
    if (device.autoEnabled && status?.enabled && !['conflict', 'error'].includes(phase)) schedule()
  }
}
