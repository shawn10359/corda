/**
 * Raw theme color values for non-className contexts only.
 *
 * Use this in SVG attributes, Recharts props, and anywhere a string
 * color value is required. For everything else, use Tailwind classes
 * sourced from tailwind.config.ts.
 *
 * Keep these in sync with tailwind.config.ts — they ARE the same
 * tokens, just exposed as raw strings for non-CSS consumers. Adding a
 * color to tailwind.config.ts but not here will force callers to
 * hardcode hex literals; the canonical lint check (`grep "#[0-9A-Fa-f]\{6\}"`)
 * will then fail.
 */
export const THEME_COLORS = {
  // Brand
  brandOrange: '#FF5733',
  brandOrangeHover: '#FF6B47',
  brandOrangePressed: '#D94A2B',
  brandBlue: '#7AB8E0',

  // Surfaces
  surfaceWarmWhite: '#F5F0EB',
  surfaceWhite: '#FFFFFF',
  surfaceFooterDark: '#222427',

  // Text
  textBlack: '#1A1A1A',
  textCharcoal: '#333333',
  textCharcoalHover: '#3A3A3A',
  textDarkGray: '#4A4A4A',
  textGray: '#888888',
  textLightGray: '#C4C4C4',
  textRowValue: '#2A2A2A',

  // Semantic — success
  semanticSuccess: '#34C759',
  semanticSuccessBg: '#EEFBF1',
  semanticSuccessBorder: '#C6F0CE',

  // Semantic — error
  semanticError: '#FF3B30',
  semanticErrorBg: '#FFF0EF',
  semanticErrorBorder: '#FFD5D2',

  // Semantic — warning
  semanticWarning: '#FF9500',
  semanticWarningBg: '#FFF8EE',
  semanticWarningBorder: '#FFE4C8',
  semanticWarningText: '#C07A1A',
  semanticWarningSubtle: '#D4933A',

  // Semantic — info
  semanticInfo: '#4A9CC8',
  semanticInfoBg: '#EEF6FB',
  semanticInfoBorder: '#C8E2F0',

  // Borders (rgba — note: not pure hex, included for completeness)
  borderSubtle: 'rgba(26, 26, 26, 0.06)',
  borderMed: 'rgba(26, 26, 26, 0.10)',
} as const;

export type ThemeColor = keyof typeof THEME_COLORS;
