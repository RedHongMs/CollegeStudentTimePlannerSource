import { appearanceLayers, DEFAULT_APPEARANCE, loadAppearance, subscribeAppearance } from '../../utils/appearance'
import type { AppearanceSettings } from '../../utils/appearance'

const unsubscribers = new WeakMap<object, () => void>()

Component({
  options: { virtualHost: true },
  data: { ...appearanceLayers(DEFAULT_APPEARANCE) },
  lifetimes: {
    attached() {
      unsubscribers.set(this, subscribeAppearance(settings => this.applyAppearance(settings)))
      this.reloadAppearance()
    },
    detached() { const stop = unsubscribers.get(this); if (stop) stop(); unsubscribers.delete(this) }
  },
  pageLifetimes: { show() { this.reloadAppearance() } },
  methods: {
    applyAppearance(settings: AppearanceSettings) { this.setData(appearanceLayers(settings)) },
    reloadAppearance() {
      try { this.applyAppearance(loadAppearance()) } catch { this.applyAppearance(DEFAULT_APPEARANCE) }
    },
    hideMissingImage() { this.setData({ imagePath: '' }) }
  }
})
