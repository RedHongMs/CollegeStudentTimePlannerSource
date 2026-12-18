const { navigationLayout } = require('../../utils/navigation-layout')
const resizeHandlers = new WeakMap()

Component({
  options: {
    multipleSlots: true // 在组件定义时的选项中启用多slot支持
  },
  /**
   * 组件的属性列表
   */
  properties: {
    extClass: {
      type: String,
      value: ''
    },
    title: {
      type: String,
      value: ''
    },
    background: {
      type: String,
      value: ''
    },
    color: {
      type: String,
      value: ''
    },
    back: {
      type: Boolean,
      value: true
    },
    loading: {
      type: Boolean,
      value: false
    },
    homeButton: {
      type: Boolean,
      value: false,
    },
    animated: {
      // 显示隐藏的时候opacity动画效果
      type: Boolean,
      value: true
    },
    show: {
      // 显示隐藏导航，隐藏的时候navigation-bar的高度占位还在
      type: Boolean,
      value: true,
      observer: '_showChange'
    },
    // back为true的时候，返回的页面深度
    delta: {
      type: Number,
      value: 1
    },
  },
  /**
   * 组件的初始数据
   */
  data: {
    displayStyle: ''
  },
  lifetimes: {
    attached() {
      this.updateLayout()
      const handler = () => this.updateLayout()
      resizeHandlers.set(this, handler)
      if (typeof wx.onWindowResize === 'function') wx.onWindowResize(handler)
    },
    detached() {
      const handler = resizeHandlers.get(this)
      if (handler && typeof wx.offWindowResize === 'function') wx.offWindowResize(handler)
      resizeHandlers.delete(this)
    }
  },
  /**
   * 组件的方法列表
   */
  methods: {
    updateLayout() {
      /** @param {{ windowWidth?: number, statusBarHeight?: number, safeArea?: { top?: number }, platform?: string }} info */
      const apply = info => {
        let menu = {}
        try { menu = wx.getMenuButtonBoundingClientRect() } catch { /* Use safe fallback gutters. */ }
        const layout = navigationLayout(info, menu)
        this.setData({
          innerPaddingRight: `padding-right: ${layout.sideWidth}px`,
          leftWidth: `width: ${layout.sideWidth}px`,
          safeAreaTop: `height: ${layout.totalHeight}px; padding-top: ${layout.safeTop}px`
        })
      }
      if (typeof wx.getWindowInfo === 'function') {
        try { apply(wx.getWindowInfo()); return } catch { /* Older base libraries use async system info. */ }
      }
      wx.getSystemInfo({ success: apply, fail: () => apply({}) })
    },
    /** @param {boolean} show */
    _showChange(show) {
      const animated = this.data.animated
      let displayStyle = ''
      if (animated) {
        displayStyle = `opacity: ${
          show ? '1' : '0'
        };transition:opacity 0.5s;`
      } else {
        displayStyle = `display: ${show ? '' : 'none'}`
      }
      this.setData({
        displayStyle
      })
    },
    back() {
      const data = this.data
      if (data.delta) {
        wx.navigateBack({
          delta: data.delta
        })
      }
      this.triggerEvent('back', { delta: data.delta }, {})
    }
  },
})
