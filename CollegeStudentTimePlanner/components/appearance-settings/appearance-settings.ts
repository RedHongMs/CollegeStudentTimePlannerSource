import { THEME_GROUPS, THEME_PRESETS } from '../../utils/theme'
import { bindAppearanceTheme, unbindAppearanceTheme, DEFAULT_APPEARANCE, loadAppearance, publishAppearance,
  removeBackgroundImage, resetAppearance, resetBackground, saveAppearance, saveBackgroundImage } from '../../utils/appearance'
import type { AppearanceSettings } from '../../utils/appearance'

Component({
  data: { themeGroups: THEME_GROUPS, themeExpanded: false, expanded: false, busy: false, error: '', settings: { ...DEFAULT_APPEARANCE } },
  lifetimes: { attached() { bindAppearanceTheme(this); this.reloadSettings() }, detached() { unbindAppearanceTheme(this) } },
  pageLifetimes: { show() { bindAppearanceTheme(this); this.reloadSettings() } },
  methods: {
    reloadSettings() {
      try { this.setData({ settings: loadAppearance(), error: '' }) } catch {
        this.setData({ error: '外观设置读取失败' })
      }
    },
    toggleExpanded() { this.setData({ expanded: !this.data.expanded }) },
    toggleThemeExpanded() { this.setData({ themeExpanded: !this.data.themeExpanded }) },
    commitSettings(settings: AppearanceSettings) {
      try { this.setData({ settings: saveAppearance(settings), error: '' }) } catch (error: unknown) {
        this.setData({ error: error instanceof Error ? error.message : '外观设置保存失败' })
        try { const previous = loadAppearance(); this.setData({ settings: previous }); publishAppearance(previous) } catch { /* Retain the visible preview. */ }
      }
    },
    followTheme() {
      if (!this.data.busy) this.commitSettings({ ...this.data.settings, background: 'theme' })
    },
    selectTheme(event: WechatMiniprogram.CustomEvent) {
      const theme = event.currentTarget.dataset.id
      if (this.data.busy || !THEME_PRESETS.some(item => item.id === theme)) return
      this.commitSettings({ ...this.data.settings, theme })
    },
    resetBackground() {
      if (this.data.busy) return
      try { this.setData({ settings: resetBackground(), error: '' }) } catch {
        this.setData({ error: '背景重置失败' })
      }
    },
    selectSavedImage() {
      if (!this.data.busy && this.data.settings.imagePath) {
        this.commitSettings({ ...this.data.settings, background: 'image' })
      }
    },
    previewSlider(event: WechatMiniprogram.CustomEvent<{ value: number }>) {
      const field = event.currentTarget.dataset.field
      if (this.data.busy || !['brightness', 'transparency', 'blur', 'uiTransparency', 'uiBlur'].includes(field)) return
      const settings = { ...this.data.settings, [field]: event.detail.value }
      try { publishAppearance(settings); this.setData({ settings }) } catch { /* Ignore invalid slider input. */ }
    },
    saveSlider(event: WechatMiniprogram.CustomEvent<{ value: number }>) {
      const field = event.currentTarget.dataset.field
      if (this.data.busy || !['brightness', 'transparency', 'blur', 'uiTransparency', 'uiBlur'].includes(field)) return
      this.commitSettings({ ...this.data.settings, [field]: event.detail.value })
    },
    chooseBackground() {
      if (this.data.busy) return
      this.setData({ busy: true, error: '' })
      const success = (file?: { tempFilePath: string; size: number }) => {
        if (!file) { this.setData({ busy: false }); return }
        if (file.size > 5 * 1024 * 1024) { this.setData({ busy: false, error: '请选择 5 MB 以内的图片' }); return }
        void saveBackgroundImage(file.tempFilePath).then(settings => this.setData({ settings, busy: false }))
          .catch((error: unknown) => this.setData({ busy: false, error: error instanceof Error ? error.message : '图片保存失败' }))
      }
      const fail = (error: { errMsg: string }) => this.setData({ busy: false,
        error: error.errMsg.includes('cancel') ? '' : '无法选择图片' })
      try {
        wx.chooseImage({ count: 1, sourceType: ['album'],
          success: result => { const file = result.tempFiles[0]; success(file && { tempFilePath: file.path, size: file.size }) }, fail })
      } catch { this.setData({ busy: false, error: '无法选择图片，请稍后重试' }) }
    },
    removeImage() {
      if (this.data.busy) return
      try { this.setData({ settings: removeBackgroundImage(), error: '' }) } catch {
        this.setData({ error: '图片移除失败' })
      }
    },
    resetSettings() {
      if (this.data.busy) return
      try { this.setData({ settings: resetAppearance(), error: '' }) } catch {
        this.setData({ error: '外观重置失败' })
      }
    }
  }
})
