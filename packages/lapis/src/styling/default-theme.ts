import { semanticColors } from './palette.js';
export const defaultTheme = {
  colors: { background: { light: '#ffffff', dark: '#111827' }, foreground: { light: '#111827', dark: '#ffffff' }, 'brand-500': '#0ea5e9',
    // Default focus ring; natively the compile-time lith.theme.ts colors.focusRing sets it.
    focusRing: { light: '#3b82f6', dark: '#60a5fa' },
    ...semanticColors },
  spacing: { '0': 0, '1': 4, '2': 8, '3': 12, '4': 16, '6': 24, '8': 32 },
  radius: { none: 0, xs: 1, sm: 2, md: 6, lg: 8, xl: 12, '2xl': 16, full: 9999 },
  fontSize: { sm: 14, base: 16, lg: 18 }, shadow: { none: 'none', xs:'xs', sm:'sm', md:'md', lg:'lg', xl:'xl', '2xl':'2xl' },
  screens: { sm: 640, md: 768, lg: 1024, xl: 1280 }, containers: { sm: 640, md: 768, lg: 1024 },
} as const;

// Applications can augment these interfaces for additional tokens in render options.
export interface ThemeColors extends Record<keyof typeof defaultTheme.colors, string> {}
export interface ThemeSpacing extends Record<keyof typeof defaultTheme.spacing, number> {}
export interface ThemeRadius extends Record<keyof typeof defaultTheme.radius, number> {}
export interface ThemeFontSize extends Record<keyof typeof defaultTheme.fontSize, number> {}
export interface ThemeShadow extends Record<keyof typeof defaultTheme.shadow, string> {}
export interface ThemeScreens extends Record<keyof typeof defaultTheme.screens, number> {}
export interface ThemeContainers extends Record<keyof typeof defaultTheme.containers, number> {}
