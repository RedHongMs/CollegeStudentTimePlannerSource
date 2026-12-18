import { bindAppearanceTheme, unbindAppearanceTheme } from '../../utils/appearance'
import { EVENT_CATEGORIES, shanghaiParts } from '../../utils/events'
import type { PrivacyNotice } from '../../utils/privacy-notice'
import type { RoutineSyncStatus, RoutineSyncSummary } from '../../utils/routine-sync'
import {
  fetchRoutineSyncNotice, fetchRoutineSyncStatus, fetchRoutineSyncSummary, grantRoutineSync, revokeRoutineSync,
  routineSyncConnection, syncRoutine
} from '../../utils/routine-sync'

Page({
  onUnload() { unbindAppearanceTheme(this) },
  onShow() { bindAppearanceTheme(this) },
  data: {
    syncBusy: false,
    syncError: '',
    syncStatus: null as RoutineSyncStatus | null,
    syncNotice: null as PrivacyNotice | null,
    developmentAddress: '',
    lastSyncLabel: '',
    groupBusy: false,
    groupError: '',
    groupSummary: null as RoutineSyncSummary | null,
    groupRows: [] as { category: string; label: string; minutesPerDay: number }[]
  },
  onLoad() {
    try {
      const { baseUrl, sampleMode } = routineSyncConnection()
      if (sampleMode) this.setData({ developmentAddress: baseUrl })
    } catch {
      // The Cloud actions display the configuration error when selected.
    }
  },
  applySyncStatus(syncStatus: RoutineSyncStatus) {
    const synced = syncStatus.lastSyncedAt === null ? null : shanghaiParts(syncStatus.lastSyncedAt)
    this.setData({ syncStatus, lastSyncLabel: synced ? synced.date + ' ' + synced.time : '' })
  },
  async runSyncAction(action: () => Promise<void>) {
    if (this.data.syncBusy || this.data.groupBusy) return
    this.setData({ syncBusy: true, syncError: '' })
    try {
      await action()
    } catch (error: unknown) {
      this.setData({ syncError: error instanceof Error ? error.message : '云端操作失败，请重试。' })
    } finally {
      this.setData({ syncBusy: false })
    }
  },
  checkSyncStatus() {
    return this.runSyncAction(async () => {
      this.setData({ syncStatus: null, syncNotice: null, lastSyncLabel: '' })
      this.applySyncStatus(await fetchRoutineSyncStatus())
    })
  },
  openSyncNotice() {
    if (this.data.syncStatus?.enabled) return
    return this.runSyncAction(async () => {
      this.setData({ syncNotice: await fetchRoutineSyncNotice() })
    })
  },
  cancelSyncNotice() {
    if (!this.data.syncBusy) this.setData({ syncNotice: null, syncError: '' })
  },
  confirmSyncNotice() {
    const notice = this.data.syncNotice
    if (!notice) return
    return this.runSyncAction(async () => {
      this.applySyncStatus(await grantRoutineSync(notice))
      this.setData({ syncNotice: null })
    })
  },
  uploadRoutine() {
    const state = this.data.syncStatus
    if (!state?.enabled || !state.grantId) return
    const grantId = state.grantId
    return this.runSyncAction(async () => {
      this.applySyncStatus(await syncRoutine(grantId))
      this.setData({ groupSummary: null, groupRows: [] })
      wx.showToast({ title: '同步完成', icon: 'success' })
    })
  },
  turnOffSync() {
    if (this.data.syncBusy || this.data.groupBusy) return
    wx.showModal({
      title: '关闭云端同步？',
      content: '将撤回授权并删除你已上传的分类时长。你的本机记录会保留。',
      confirmText: '关闭同步',
      success: ({ confirm }) => {
        if (!confirm) return
        void this.runSyncAction(async () => {
          this.setData({ syncStatus: null, lastSyncLabel: '' })
          await revokeRoutineSync()
          this.applySyncStatus({ enabled: false, grantId: null, lastSyncedAt: null })
          this.setData({ groupSummary: null, groupRows: [] })
        })
      }
    })
  },
  async showGroupSummary() {
    if (this.data.groupBusy || this.data.syncBusy) return
    this.setData({ groupBusy: true, groupError: '' })
    try {
      const groupSummary = await fetchRoutineSyncSummary()
      const groupRows = groupSummary.rows.map(row => ({
        ...row, label: EVENT_CATEGORIES.find(item => item.value === row.category)?.label ?? row.category
      }))
      this.setData({ groupSummary, groupRows })
    } catch (error: unknown) {
      this.setData({ groupError: error instanceof Error ? error.message : '群体汇总加载失败。' })
    } finally {
      this.setData({ groupBusy: false })
    }
  }
})
