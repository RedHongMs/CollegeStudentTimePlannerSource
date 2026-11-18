import type { PlannerApp } from '../../app'
import { clearUserProfile, loadUserProfile, saveUserProfile } from '../../utils/user-profile'

Component({
  data: {
    userId: '',
    loadingIdentity: false,
    identityError: '',
    profile: { nickname: '', avatarPath: '' },
    draft: { nickname: '', avatarPath: '' },
    editingProfile: false,
    savingProfile: false,
    profileError: ''
  },
  lifetimes: {
    attached() {
      void this.loadIdentity()
    }
  },
  methods: {
    async loadIdentity() {
      if (this.data.loadingIdentity) return
      this.setData({ loadingIdentity: true, identityError: '', profileError: '' })
      try {
        const userId = await getApp<PlannerApp>().ensureUserId()
        this.setData({ userId })
        try {
          const profile = loadUserProfile(userId)
          this.setData({ profile, draft: { ...profile } })
        } catch {
          this.setData({ userId: '', profileError: '本地资料读取失败，请稍后重试' })
        }
      } catch (error: unknown) {
        this.setData({
          userId: '',
          identityError: error instanceof Error ? error.message : '用户身份识别失败，请重试'
        })
      } finally {
        this.setData({ loadingIdentity: false })
      }
    },
    openProfileEditor() {
      if (!this.data.userId) return
      this.setData({
        draft: { ...this.data.profile }, editingProfile: true, profileError: ''
      })
    },
    cancelProfileEditor() {
      if (this.data.savingProfile) return
      this.setData({
        draft: { ...this.data.profile }, editingProfile: false, profileError: ''
      })
    },
    onNicknameChange(event: WechatMiniprogram.Input) {
      this.setData({ 'draft.nickname': event.detail.value, profileError: '' })
    },
    onChooseAvatar(event: WechatMiniprogram.CustomEvent<{ avatarUrl: string }>) {
      if (this.data.savingProfile || !event.detail.avatarUrl) return
      this.setData({ 'draft.avatarPath': event.detail.avatarUrl, profileError: '' })
    },
    chooseCustomAvatar() {
      wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sourceType: ['album', 'camera'],
        success: result => {
          if (this.data.savingProfile) return
          const selected = result.tempFiles[0]
          if (selected) {
            this.setData({ 'draft.avatarPath': selected.tempFilePath, profileError: '' })
          }
        },
        fail: error => {
          if (!error.errMsg.includes('cancel')) {
            this.setData({ profileError: '未能选择图片，请检查相册或相机权限后重试' })
          }
        }
      })
    },
    removeDraftAvatar() {
      this.setData({ 'draft.avatarPath': '', profileError: '' })
    },
    async saveProfile(event: WechatMiniprogram.CustomEvent<{ value: { nickname: string } }>) {
      if (this.data.savingProfile || !this.data.userId) return
      this.setData({ savingProfile: true, profileError: '' })
      try {
        const profile = await saveUserProfile(this.data.userId, {
          nickname: event.detail.value.nickname,
          avatarPath: this.data.draft.avatarPath
        })
        this.setData({ profile, draft: { ...profile }, editingProfile: false })
        wx.showToast({ title: '资料已保存', icon: 'success' })
      } catch (error: unknown) {
        this.setData({ profileError: error instanceof Error ? error.message : '资料保存失败，请重试' })
      } finally {
        this.setData({ savingProfile: false })
      }
    },
    clearProfile() {
      if (!this.data.userId || this.data.savingProfile) return
      wx.showModal({
        title: '清除本地资料',
        content: '仅清除这位用户在本机的名字和头像，用户 ID 保留。',
        success: result => {
          if (!result.confirm) return
          try {
            clearUserProfile(this.data.userId)
            const profile = { nickname: '', avatarPath: '' }
            this.setData({ profile, draft: { ...profile }, editingProfile: false, profileError: '' })
          } catch {
            this.setData({ profileError: '清除失败，原资料已保留，请稍后重试' })
          }
        }
      })
    }
  }
})
