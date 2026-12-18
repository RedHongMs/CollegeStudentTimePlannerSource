// New themes register here; every theme must supply all semantic color roles.
export interface ThemePalette {
  accent: string; text: string; muted: string; surface: string; soft: string; border: string
  navigation: string; reference: string; group: string; avatar: string; avatarLine: string
  danger: string; dangerSurface: string; warning: string; warningSurface: string
  onAccent: string; onAccentMuted: string; shadow: string
}
const common = {
  onAccent: '#ffffff', onAccentMuted: 'rgba(255,255,255,0.82)', shadow: 'rgba(33,62,52,0.12)'
}
export const THEME_REGISTRY = {
  default: { label: '纯白', dark: false, colors: { ...common, accent: '#343a40', text: '#202428', muted: '#60676e', surface: '#ffffff', soft: '#f1f2f3', border: '#dedfe2', navigation: '#f7f7f8', reference: '#747e89', group: '#969fa8', avatar: '#eef0f2', avatarLine: '#77818b', danger: '#a04444', dangerSurface: '#fff0f0', warning: '#81613b', warningSurface: '#fbf3e8' } },
  sage: { label: '浅绿', dark: false, colors: { ...common, accent: '#42653c', text: '#253f24', muted: '#60745a', surface: '#f1f7ed', soft: '#dfecd8', border: '#cbdcc2', navigation: '#dfe9dc', reference: '#6c8770', group: '#9b8246', avatar: '#dfecd8', avatarLine: '#567b4c', danger: '#975243', dangerSurface: '#f8ebe5', warning: '#79623a', warningSurface: '#f3ecd9' } },
  sand: { label: '暖沙', dark: false, colors: { ...common, accent: '#855c37', text: '#493622', muted: '#7c6852', surface: '#fff8ef', soft: '#f1e2cf', border: '#e3cdb3', navigation: '#f2e7d8', reference: '#b78a60', group: '#6d7e69', avatar: '#f1e2cf', avatarLine: '#9e744a', danger: '#984535', dangerSurface: '#fae6dc', warning: '#805b29', warningSurface: '#f5e8cc' } },
  mist: { label: '雾蓝', dark: false, colors: { ...common, accent: '#3c6388', text: '#263e54', muted: '#5e7489', surface: '#f0f6fc', soft: '#dde9f4', border: '#c7d8e8', navigation: '#e2e8ef', reference: '#7794af', group: '#8d789a', avatar: '#dde9f4', avatarLine: '#6385a4', danger: '#a04e54', dangerSurface: '#f9e9ee', warning: '#81643f', warningSurface: '#f2ebdc' } },
  charcoal: { label: '墨黑', dark: true, colors: { ...common, accent: '#d7dce2', text: '#eef0f3', muted: '#b1b8c1', surface: '#25292f', soft: '#343a43', border: '#464e59', navigation: '#191c21', reference: '#9faebf', group: '#7d8b9c', avatar: '#343a43', avatarLine: '#c0c8d2', danger: '#ffaaaa', dangerSurface: '#442a30', warning: '#e5c18a', warningSurface: '#3d3427', onAccent: '#20262e', onAccentMuted: '#36404c', shadow: 'rgba(0,0,0,0.30)' } },
  midnight: { label: '午夜蓝', dark: true, colors: { ...common, accent: '#a4c9f1', text: '#e6eef8', muted: '#afc0d5', surface: '#1b2a3d', soft: '#2b3e56', border: '#435a75', navigation: '#111d2c', reference: '#81a3cb', group: '#ac9fcf', avatar: '#2b3e56', avatarLine: '#b2cbea', danger: '#ffabb8', dangerSurface: '#422b40', warning: '#e8cb95', warningSurface: '#3e382c', onAccent: '#192c43', onAccentMuted: '#304963', shadow: 'rgba(0,0,0,0.30)' } },
  forest: { label: '深松', dark: true, colors: { ...common, accent: '#a9cdb8', text: '#e6f0e9', muted: '#acc2b4', surface: '#20372d', soft: '#304d3f', border: '#4b6a59', navigation: '#14251e', reference: '#80a88e', group: '#b5b88c', avatar: '#304d3f', avatarLine: '#b0d0bc', danger: '#f4b0a4', dangerSurface: '#44372f', warning: '#dfca96', warningSurface: '#3c3b2a', onAccent: '#183025', onAccentMuted: '#344c40', shadow: 'rgba(0,0,0,0.30)' } }
} satisfies Record<string, { label: string; dark: boolean; colors: ThemePalette }>
export type ThemeId = keyof typeof THEME_REGISTRY
export const THEME_IDS = Object.keys(THEME_REGISTRY) as ThemeId[]
export const THEME_PRESETS = THEME_IDS.map(id => ({ id, label: THEME_REGISTRY[id].label,
  dark: THEME_REGISTRY[id].dark, color: THEME_REGISTRY[id].colors.surface, accent: THEME_REGISTRY[id].colors.accent }))
export const THEME_GROUPS = [
  { id: 'light', label: '浅色主题', items: THEME_PRESETS.filter(preset => !preset.dark) },
  { id: 'dark', label: '深色主题', items: THEME_PRESETS.filter(preset => preset.dark) }
]
export const THEME_VARIABLES = {
  accent: '--theme-accent', text: '--theme-text', muted: '--theme-muted', surface: '--theme-surface',
  soft: '--theme-soft', border: '--theme-border', navigation: '--theme-navigation', reference: '--theme-reference',
  group: '--theme-group', avatar: '--theme-avatar', avatarLine: '--theme-avatar-line', danger: '--theme-danger',
  dangerSurface: '--theme-danger-surface', warning: '--theme-warning', warningSurface: '--theme-warning-surface',
  onAccent: '--theme-on-accent', onAccentMuted: '--theme-on-accent-muted', shadow: '--theme-shadow'
} satisfies Record<keyof ThemePalette, string>
function translucent(color: string, alpha: number): string {
  const channels = [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16))
  return 'rgba(' + channels.join(',') + ',' + alpha + ')'
}
export function resolveTheme(id: ThemeId, glass: boolean, uiTransparency = 0, uiBlur = 18) {
  const theme = THEME_REGISTRY[id]
  const palette: ThemePalette = theme.colors
  const opacity = 1 - uiTransparency / 100
  const values: ThemePalette = glass ? { ...palette, surface: translucent(palette.surface, theme.dark ? 0.76 : 0.60), soft: translucent(palette.soft, theme.dark ? 0.66 : 0.42), border: translucent(palette.border, theme.dark ? 0.55 : 0.72) } : palette
  const variables = (Object.keys(THEME_VARIABLES) as (keyof ThemePalette)[]).map(key => THEME_VARIABLES[key] + ':' + values[key])
  variables.push('--theme-blur:' + (glass && uiBlur > 0 ? 'blur(' + uiBlur + 'px)' : 'none'))
  // A slightly fuller tint softens busy images without changing the user's blur/transparency settings.
  const glassSurface = glass ? translucent(palette.surface, opacity * (theme.dark ? 0.82 : 0.68)) : palette.surface
  const glassSoft = glass ? translucent(palette.soft, opacity * (theme.dark ? 0.72 : 0.50)) : palette.soft
  variables.push('--theme-glass-surface:' + glassSurface, '--theme-glass-soft:' + glassSoft)
  variables.push('--theme-glass-border:' + (glass ? translucent(palette.border, opacity * (theme.dark ? 0.38 : 0.48)) : palette.border))
  variables.push('--theme-glass-shadow:' + (glass ? '0 6rpx 24rpx rgba(0,0,0,' + (theme.dark ? 0.12 : 0.04) * opacity + ')' : 'none'))
  for (const [index, alpha] of [0.14, 0.36, 0.85, 1].entries()) {
    const channels = [1, 3, 5].map(offset => Math.round(parseInt(palette.accent.slice(offset, offset + 2), 16) * alpha +
      parseInt(palette.surface.slice(offset, offset + 2), 16) * (1 - alpha)))
    variables.push('--theme-heat-' + (index + 1) + ':rgb(' + channels.join(',') + ')')
  }
  return { themeStyle: variables.join(';'), themeAccent: palette.accent, themeText: palette.text,
    themeMuted: palette.muted, themeBorder: palette.border, themeDark: theme.dark,
    themeControls: [{ id: id + (glass ? '-glass' : ''), accent: palette.accent, border: palette.border }],
    themeNavigation: glass ? glassSurface : palette.navigation, themeNativeBackground: palette.navigation, glass }
}
