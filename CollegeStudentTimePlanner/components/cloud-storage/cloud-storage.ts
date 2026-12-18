import type { PlannerApp } from '../../app'
import { bindAppearanceTheme, unbindAppearanceTheme } from '../../utils/appearance'
import { shanghaiParts } from '../../utils/events'
import { fetchCloudStorageNotice } from '../../utils/cloud-storage-api'
import { cloudStorageView, deleteUnifiedCloudBackup, enableCloudStorage, initializeCloudStorage,
  loadCloudRestore, overwriteWithLocalData, pauseAutomaticCloudStorage, refreshCloudStorage,
  restoreCloudStorage, restoreLegacyCloudData, saveUnifiedCloudNow, subscribeCloudStorage } from '../../utils/cloud-storage'
import type { CloudStorageView } from '../../utils/cloud-storage'
import type { PrivacyNotice } from '../../utils/privacy-notice'

const subscriptions = new WeakMap<object, () => void>()
const labels = { off: '未开启', checking: '读取中', idle: '已同步', queued: '等待同步', saving: '正在同步', error: '同步待重试', conflict: '需要处理版本', restoring: '正在恢复' }

Component({
  data: { view: cloudStorageView(), busy: false, notice: null as PrivacyNotice | null, error: '', message: '',
    stateLabel: '未开启', lastSyncLabel: '', backupSizeLabel: '', controlRevision: 0, switchControls: [{ id: 0 }] },
  lifetimes: {
    attached() {
      bindAppearanceTheme(this)
      initializeCloudStorage()
      subscriptions.set(this, subscribeCloudStorage(view => this.applyView(view)))
      this.refreshIfLoggedIn()
    },
    detached() { subscriptions.get(this)?.(); subscriptions.delete(this); unbindAppearanceTheme(this) }
  },
  pageLifetimes: { show() { bindAppearanceTheme(this); this.refreshIfLoggedIn() } },
  methods: {
    applyView(view: CloudStorageView) {
      const synced = view.status?.lastSyncedAt ? shanghaiParts(view.status.lastSyncedAt) : null
      const bytes = view.status?.snapshotBytes || 0
      this.setData({ view, stateLabel: view.phase === 'off' && view.status?.hasSnapshot ? '已暂停' : labels[view.phase],
        lastSyncLabel: synced ? synced.date + ' ' + synced.time : '',
        backupSizeLabel: bytes >= 1024 * 1024 ? (bytes / (1024 * 1024)).toFixed(1) + ' MB' : Math.ceil(bytes / 1024) + ' KB' })
    },
    refreshIfLoggedIn() {
      const userId = getApp<PlannerApp>().globalData.userId
      if (userId) void refreshCloudStorage(userId).catch(() => {})
    },
    resetSwitch() {
      const id = this.data.controlRevision + 1
      this.setData({ controlRevision: id, switchControls: [{ id }] })
    },
    async run(action: () => Promise<void>) {
      if (this.data.busy) return
      this.setData({ busy: true, error: '', message: '' })
      this.triggerEvent('busychange', { busy: true })
      try { await action(); this.triggerEvent('identitychanged') }
      catch (cause: unknown) { this.setData({ error: cause instanceof Error ? cause.message : '云端操作失败，请重试' }) }
      finally { this.setData({ busy: false }); this.resetSwitch(); this.triggerEvent('busychange', { busy: false }) }
    },
    refreshStatus() { return this.run(async () => { await refreshCloudStorage() }) },
    toggleAuto(event: WechatMiniprogram.CustomEvent<{ value: boolean }>) {
      this.resetSwitch()
      if (event.detail.value) return this.run(async () => {
        await refreshCloudStorage()
        this.setData({ notice: await fetchCloudStorageNotice() })
      })
      return this.run(async () => { await pauseAutomaticCloudStorage(); this.setData({ message: '已暂停，云端备份和本机数据保留' }) })
    },
    cancelNotice() { if (!this.data.busy) { this.setData({ notice: null }); this.resetSwitch() } },
    confirmNotice() {
      const notice = this.data.notice
      if (!notice) return
      return this.run(async () => { await enableCloudStorage(notice); this.setData({ notice: null }) })
    },
    saveNow() { return this.run(async () => { await saveUnifiedCloudNow() }) },
    restoreBackup() {
      return this.run(async () => {
        const result = await loadCloudRestore()
        if (!result.snapshot) { this.setData({ message: '云端还没有备份' }); return }
        const snapshot = result.snapshot
        const confirmed = await new Promise<boolean>(resolve => wx.showModal({ title: '恢复云端备份？',
          content: '将用云端的' + snapshot.events.length + '条作息及资料、图片、外观、对比偏好替换本机对应数据。未保存的修改不会保留。',
          confirmText: '恢复备份', success: value => resolve(value.confirm), fail: () => resolve(false) }))
        if (!confirmed) return
        await restoreCloudStorage(snapshot, result.revision, result.localRevision)
        this.setData({ message: '云端备份已恢复' }); this.triggerEvent('restored')
      })
    },
    overwriteBackup() {
      const revision = this.data.view.status?.revision
      if (revision === undefined) return
      return this.run(async () => {
        const confirmed = await new Promise<boolean>(resolve => wx.showModal({ title: '用本机覆盖云端？',
          content: '将用当前本机全部数据替换云端备份，其他设备的未恢复修改可能被覆盖。', confirmText: '覆盖云端',
          success: value => resolve(value.confirm), fail: () => resolve(false) }))
        if (confirmed) await overwriteWithLocalData(revision)
      })
    },
    deleteBackup() {
      const revision = this.data.view.status?.revision
      if (revision === undefined) return
      return this.run(async () => {
        const confirmed = await new Promise<boolean>(resolve => wx.showModal({ title: '删除私人云端数据？',
          content: '删除整包备份、旧版云端资料/头像和外观预设，并暂停自动云存。本机数据保留，群体统计贡献需在原授权入口另行撤回。', confirmText: '删除云端', confirmColor: '#a04444',
          success: value => resolve(value.confirm), fail: () => resolve(false) }))
        if (confirmed) {
          await deleteUnifiedCloudBackup(revision)
          this.setData({ message: cloudStorageView().status?.pendingCleanup
            ? '备份已停用，部分云端副本等待清理，请刷新后重试删除' : '私人云端数据已删除，本机数据保留' })
        }
      })
    },
    restoreLegacy() {
      return this.run(async () => {
        const confirmed = await new Promise<boolean>(resolve => wx.showModal({ title: '恢复旧版云端设置？',
          content: '将替换本机个人资料/头像和外观参数。作息、背景图片文件和对比偏好保留。未保存资料修改不会保留。',
          confirmText: '恢复旧版', success: value => resolve(value.confirm), fail: () => resolve(false) }))
        if (confirmed) { await restoreLegacyCloudData(); this.setData({ message: '旧版云端资料与外观已恢复' }); this.triggerEvent('restored') }
      })
    }
  }
})
