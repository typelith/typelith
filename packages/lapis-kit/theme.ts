import { semanticColors } from '@lapisui/core/compiler-contracts';

export default {
  colors: semanticColors,
  radius: { xs: 1, sm: 2, md: 6, lg: 8, xl: 12, '2xl': 16, full: 9999,
    control: 6, field: 6, container: 12, overlay: 8, sheet: 16, indicator: 4, pill: 9999,
  },
  spacing: {
    'control-sm': { macos: 22, windows: 28, ios: 36, android: 40, 'web-coarse': 36, default: 32 },
    'control-md': { macos: 28, windows: 32, linux: 32, ios: 44, android: 48, web: 36, 'web-coarse': 44 },
    'control-lg': { macos: 34, windows: 40, ios: 52, android: 56, 'web-coarse': 52, default: 44 },
    'pad-sm': 8, 'pad-md': 12, 'pad-lg': 16,
    'row-sm': 28, 'row-md': 36, 'row-lg': 44,
    'inset-sm': 8, 'inset-md': 16, 'inset-lg': 24,
    'stack-sm': 4, 'stack-md': 8, 'stack-lg': 16, 'inline-sm': 4, 'inline-md': 8,
    indicator: 16, 'switch-w': 40, 'switch-h': 24, thumb: 20, 'track-h': 4,
    'icon-sm': 16, 'icon-md': 20, 'avatar-sm': 24, 'avatar-md': 32, 'avatar-lg': 40,
    dialog: 448, 'hit-min': { ios: 44, android: 48, 'web-coarse': 44, default: 24 },
  },
  fontSize: {
    // The text of controls: 16 where a finger types (iOS enlarges the page for a smaller field).
    control: { ios: ['1rem', '1.5rem'], android: ['1rem', '1.5rem'], 'web-coarse': ['1rem', '1.5rem'], default: ['0.875rem', '1.25rem'] },
    caption: ['0.75rem', '1rem'], label: ['0.875rem', '1.25rem'],
    body: ['1rem', '1.5rem'], 'body-lg': ['1.125rem', '1.75rem'],
    'heading-1': ['2rem', '2.5rem'], 'heading-2': ['1.5rem', '2rem'],
    'heading-3': ['1.25rem', '1.75rem'], 'heading-4': ['1.125rem', '1.5rem'],
    mono: ['0.875rem', '1.25rem'], input: ['1rem', '1.5rem'],
  },
  springs: {
    snappy: { visualDuration: 180, bounce: 0.12 },
    smooth: { visualDuration: 300, bounce: 0 },
    bouncy: { visualDuration: 400, bounce: 0.35 },
    gentle: { visualDuration: 500, bounce: 0.05 },
  },
};
