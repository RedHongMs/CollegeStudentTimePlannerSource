export const PRIMARY_TABS = [
  { pagePath: 'pages/index/index', text: '主页', icon: 'home' },
  { pagePath: 'pages/records/records', text: '记录时间', icon: 'clock' },
  { pagePath: 'pages/statistics/statistics', text: '分析', icon: 'chart' },
  { pagePath: 'pages/settings/settings', text: '设置', icon: 'settings' }
] as const

export function tabIndexForRoute(route: string): number {
  return PRIMARY_TABS.findIndex(tab => tab.pagePath === route)
}

export function syncPrimaryTab(): void {
  if (typeof getCurrentPages !== 'function') return
  const pages = getCurrentPages()
  const page = pages[pages.length - 1]
  if (!page) return
  const selected = tabIndexForRoute(page.route)
  if (selected < 0) return
  const instance = page as unknown as WechatMiniprogram.Component.TrivialInstance
  if (typeof instance.selectComponent !== 'function') return
  const navigation = instance.selectComponent('#primary-navigation')
  if (navigation) navigation.setData({ selected })
}
