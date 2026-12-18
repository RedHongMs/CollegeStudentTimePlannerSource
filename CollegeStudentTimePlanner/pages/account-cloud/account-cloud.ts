import { bindAppearanceTheme, unbindAppearanceTheme } from '../../utils/appearance'
import type { PlannerApp } from '../../app'
import { EMPTY_PROFILE, loadUserProfile, profileToday, saveUserProfile } from '../../utils/user-profile'

Page({
  data: { userId: '', accountExpanded: false, profileReady: false, busy: false, cloudBusy: false, error: '', message: '', draft: { ...EMPTY_PROFILE },
    genderLabels: ['男', '女', '保密'], genderIndex: 2, today: profileToday() },
  onLoad(options) { if (options?.section === 'account') this.setData({ accountExpanded: true }) },
  onShow() {
    bindAppearanceTheme(this)
    const userId = getApp<PlannerApp>().globalData.userId || ''
    if (this.data.profileReady && this.data.userId === userId) { this.setData({ today: profileToday() }); return }
    try {
      const draft = userId ? loadUserProfile(userId) : { ...EMPTY_PROFILE }
      this.setData({ userId, draft, profileReady: true, genderIndex: draft.gender === 'male' ? 0 : draft.gender === 'female' ? 1 : 2, today: profileToday() })
    } catch { this.setData({ error: '本机资料读取失败，请稍后重试' }) }
  },
  onUnload() { unbindAppearanceTheme(this) },
  toggleAccountExpanded() { this.setData({ accountExpanded: !this.data.accountExpanded }) },
  onCloudBusyChange(event: WechatMiniprogram.CustomEvent<{ busy: boolean }>) { this.setData({ cloudBusy: event.detail.busy }) },
  reloadAccountIdentity() {
    if ((getApp<PlannerApp>().globalData.userId || '') !== this.data.userId) this.reloadAccountProfile()
  },
  reloadAccountProfile() {
    const userId = getApp<PlannerApp>().globalData.userId || ''
    try {
      const draft = userId ? loadUserProfile(userId) : { ...EMPTY_PROFILE }
      this.setData({ userId, draft, profileReady: true, error: '', message: '',
        genderIndex: draft.gender === 'male' ? 0 : draft.gender === 'female' ? 1 : 2 })
    } catch { this.setData({ error: '本机资料读取失败，请重试' }) }
  },
  async login() {
    if (this.data.busy || this.data.cloudBusy) return
    this.setData({ busy: true, error: '', message: '' })
    try {
      const userId = await getApp<PlannerApp>().verifySession()
      const draft = loadUserProfile(userId)
      this.setData({ userId, draft, profileReady: true, genderIndex: draft.gender === 'male' ? 0 : draft.gender === 'female' ? 1 : 2 })
    } catch (error: unknown) { this.setData({ error: error instanceof Error ? error.message : '登录失败，请重试' }) }
    finally { this.setData({ busy: false }) }
  },
  async logout() {
    if (!this.data.userId || this.data.busy || this.data.cloudBusy) return
    this.setData({ busy: true, error: '', message: '' })
    try { await getApp<PlannerApp>().logout() }
    catch { this.setData({ error: '已退出本机，网络异常，未能确认服务端退出。' }) }
    finally { this.setData({ userId: '', draft: { ...EMPTY_PROFILE }, genderIndex: 2, busy: false }) }
  },
  setText(event: WechatMiniprogram.Input) {
    const field = event.currentTarget.dataset.field
    if (!this.data.busy && !this.data.cloudBusy && (field === 'nickname' || field === 'bio')) {
      this.setData({ ['draft.' + field]: event.detail.value, message: '', error: '' })
    }
  },
  setGender(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const index = Number(event.detail.value)
    if (this.data.busy || this.data.cloudBusy || ![0, 1, 2].includes(index)) return
    this.setData({ genderIndex: index, 'draft.gender': (['male', 'female', 'private'] as const)[index], message: '' })
  },
  setBirthday(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    if (!this.data.busy && !this.data.cloudBusy) this.setData({ 'draft.birthday': event.detail.value, message: '' })
  },
  clearBirthday() { if (!this.data.busy && !this.data.cloudBusy) this.setData({ 'draft.birthday': '', message: '' }) },
  chooseAvatar(event: WechatMiniprogram.CustomEvent<{ avatarUrl: string }>) {
    if (!this.data.busy && !this.data.cloudBusy && event.detail.avatarUrl) this.setData({ 'draft.avatarPath': event.detail.avatarUrl, message: '' })
  },
  chooseImage() {
    if (this.data.busy || this.data.cloudBusy) return
    try {
      wx.chooseImage({ count: 1, sourceType: ['album', 'camera'], success: result => {
        if (!this.data.busy && !this.data.cloudBusy && result.tempFilePaths[0]) this.setData({ 'draft.avatarPath': result.tempFilePaths[0], message: '' })
      }, fail: error => { if (!error.errMsg.includes('cancel')) this.setData({ error: '无法选择头像，请检查相册或相机权限' }) } })
    } catch { this.setData({ error: '无法选择头像，请稍后重试' }) }
  },
  manageAvatar() {
    if (this.data.busy || this.data.cloudBusy) return
    wx.showActionSheet({ itemList: this.data.draft.avatarPath ? ['相册 / 拍照', '移除头像'] : ['相册 / 拍照'],
      success: result => { if (result.tapIndex === 0) this.chooseImage(); else if (result.tapIndex === 1) this.removeAvatar() } })
  },
  removeAvatar() { if (!this.data.busy && !this.data.cloudBusy) this.setData({ 'draft.avatarPath': '', message: '' }) },
  async saveProfile(event: WechatMiniprogram.CustomEvent<{ value: { nickname: string; bio: string } }>) {
    if (this.data.busy || this.data.cloudBusy || !this.data.userId) return
    this.setData({ busy: true, error: '', message: '' })
    try {
      const draft = await saveUserProfile(this.data.userId, { ...this.data.draft,
        nickname: event.detail.value.nickname, bio: event.detail.value.bio })
      this.setData({ draft, message: '资料已保存到本机' })
    } catch (error: unknown) { this.setData({ error: error instanceof Error ? error.message : '资料保存失败，请重试' }) }
    finally { this.setData({ busy: false }) }
  }
})
