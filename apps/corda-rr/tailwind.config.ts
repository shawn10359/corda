import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./app/**/*.{js,ts,jsx,tsx}', './src/**/*.{js,ts,jsx,tsx,mdx}'],
  darkMode: ['class', '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        brand: {
          orange: {
            DEFAULT: 'rgb(var(--accent-primary-orange) / <alpha-value>)',
            hover: '#FF6B47',
            pressed: '#D94A2B',
          },
          blue: '#7AB8E0',
        },
        surface: {
          'warm-white': '#F5F0EB',
          white: '#FFFFFF',
          'footer-dark': '#222427',
          base: 'rgb(var(--surface-base) / <alpha-value>)',
          'primary-panel': 'rgb(var(--surface-primary-panel) / <alpha-value>)',
          popup: 'rgb(var(--surface-popup) / <alpha-value>)',
          sublabel: 'rgb(var(--surface-sublabel) / <alpha-value>)',
          'table-header': 'rgb(var(--surface-table-header) / <alpha-value>)',
        },
        text: {
          black: '#1A1A1A',
          charcoal: '#333333',
          'charcoal-hover': '#3A3A3A',
          'dark-gray': '#4A4A4A',
          gray: '#888888',
          'light-gray': '#C4C4C4',
          'row-value': '#2A2A2A',
          primary: 'rgb(var(--text-primary) / <alpha-value>)',
          secondary: 'rgb(var(--text-secondary) / <alpha-value>)',
          tertiary: 'rgb(var(--text-tertiary) / <alpha-value>)',
          muted: 'rgb(var(--text-muted) / <alpha-value>)',
          inverted: 'rgb(var(--text-inverted) / <alpha-value>)',
        },
        lines: {
          base: 'rgb(var(--lines-base) / <alpha-value>)',
        },
        control: {
          input: 'rgb(var(--control-input) / <alpha-value>)',
          'surface-inverse': 'rgb(var(--control-surface-inverse) / <alpha-value>)',
          'toggle-active': 'rgb(var(--control-toggle-active) / <alpha-value>)',
          'disabled-dark': 'rgb(var(--control-disabled-dark) / <alpha-value>)',
        },
        action: {
          'primary-light': 'rgb(var(--action-primary-light) / <alpha-value>)',
        },
        icons: {
          'on-dark': 'rgb(var(--icons-on-dark) / <alpha-value>)',
        },
        graphic: {
          black: 'rgb(var(--graphic-black) / <alpha-value>)',
          white: 'rgb(var(--graphic-white) / <alpha-value>)',
        },
        status: {
          success: 'rgb(var(--status-success) / <alpha-value>)',
          warning: 'rgb(var(--status-warning) / <alpha-value>)',
        },
        semantic: {
          success: {
            DEFAULT: '#34C759',
            bg: '#EEFBF1',
            border: '#C6F0CE',
          },
          error: {
            DEFAULT: '#FF3B30',
            bg: '#FFF0EF',
            border: '#FFD5D2',
          },
          warning: {
            DEFAULT: '#FF9500',
            bg: '#FFF8EE',
            border: '#FFE4C8',
            text: '#C07A1A',
            subtle: '#D4933A',
          },
          info: {
            DEFAULT: '#4A9CC8',
            bg: '#EEF6FB',
            border: '#C8E2F0',
          },
        },
        border: {
          subtle: 'rgba(26, 26, 26, 0.06)',
          med: 'rgba(26, 26, 26, 0.10)',
        },
      },

      fontFamily: {
        sans: ['var(--font-delight)', 'system-ui', 'sans-serif'],
        display: ['var(--font-delight)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-jetbrains-mono)', 'SF Mono', 'Menlo', 'Monaco', 'monospace'],
      },
      fontSize: {
        xs: '11px',
        sm: '12px',
        base: '14px',
        md: '15px',
        lg: '17px',
        xl: '20px',
        '2xl': '28px',
        '3xl': '38px',
        display: 'clamp(52px, 7.5vw, 92px)',
        /* Figma scale aliases — use these in restyled components. */
        'fg-12': '12px',
        'fg-14': '14px',
        'fg-16': '16px',
        'fg-20': '20px',
        'fg-24': '24px',
        'fg-32': '32px',
        'fg-48': '48px',
        'stat-sm': ['24px', { lineHeight: '24px', fontWeight: '500' }],
        'stat-lg': ['48px', { lineHeight: '40px', fontWeight: '500' }],
        'heading-sm': ['20px', { lineHeight: '24px', fontWeight: '500' }],
        'heading-md': ['24px', { lineHeight: '24px', fontWeight: '500' }],
        'heading-lg': ['32px', { lineHeight: '24px', fontWeight: '500' }],
        'body-sm': ['12px', { lineHeight: '16px', fontWeight: '400' }],
        'body-md': ['14px', { lineHeight: '20px', fontWeight: '400' }],
        'body-lg': ['16px', { lineHeight: '24px', fontWeight: '400' }],
        'label-sm': ['12px', { lineHeight: '16px', fontWeight: '500' }],
        'label-md': ['14px', { lineHeight: '16px', fontWeight: '500' }],
        'label-lg': ['16px', { lineHeight: '16px', fontWeight: '500' }],
      },
      letterSpacing: {
        tight: '-0.03em',
        normal: '-0.01em',
        wide: '0.06em',
        wider: '0.1em',
      },
      lineHeight: {
        tight: '1.1',
        snug: '1.4',
        normal: '1.55',
      },
      borderRadius: {
        sm: '4px',
        md: '8px',
        lg: '12px',
        xl: '20px',
        pill: '999px',
        /* Figma alias for pill/full radius. */
        round: '80px',
      },
      boxShadow: {
        sm: '0 1px 3px rgba(0, 0, 0, 0.04)',
        md: '0 4px 20px rgba(255, 87, 51, 0.12)',
        card: '0 8px 40px rgba(0, 0, 0, 0.05), 0 1px 3px rgba(0, 0, 0, 0.03)',
        elevated: '0 8px 40px rgba(0, 0, 0, 0.06), 0 2px 8px rgba(0, 0, 0, 0.03)',
        modal: '0 24px 80px rgba(0, 0, 0, 0.12), 0 1px 3px rgba(0, 0, 0, 0.05)',
      },
      backgroundImage: {
        'hero-gradient': 'linear-gradient(105deg, #FF5B30 0%, #E07A4F 25%, #B89C9E 50%, #8AB0C6 75%, #65A5D5 100%)',
        'stripe-light-gray': 'repeating-linear-gradient(90deg, #C4C4C4 0 3px, transparent 3px 7px)',
      },
      keyframes: {
        'corda-fade-in': {
          from: { opacity: '0', transform: 'translateY(-8px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        'corda-slide-up': {
          from: { opacity: '0', transform: 'translateY(20px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        'corda-spin': {
          to: { transform: 'rotate(360deg)' },
        },
        'corda-scale-fade': {
          from: { opacity: '0', transform: 'translate(-50%, -50%) scale(0.96)' },
          to: { opacity: '1', transform: 'translate(-50%, -50%) scale(1)' },
        },
        'corda-overlay-fade': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        'corda-toast-in': {
          from: { opacity: '0', transform: 'translateY(16px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        'corda-slide-in-right': {
          from: { transform: 'translateX(100%)' },
          to: { transform: 'translateX(0)' },
        },
        // A dot travelling from Corda to a partner in the leave-site notice.
        'corda-handoff': {
          '0%': { left: '0%', opacity: '0' },
          '20%': { opacity: '1' },
          '80%': { opacity: '1' },
          '100%': { left: '100%', opacity: '0' },
        },
      },
      animation: {
        'corda-fade-in': 'corda-fade-in 0.3s ease-out',
        'corda-slide-up': 'corda-slide-up 0.3s cubic-bezier(0.16, 1, 0.3, 1)',
        'corda-spin': 'corda-spin 0.7s linear infinite',
        'corda-scale-fade': 'corda-scale-fade 0.2s ease-out',
        'corda-overlay-fade': 'corda-overlay-fade 0.2s ease-out',
        'corda-toast-in': 'corda-toast-in 0.3s cubic-bezier(0.16, 1, 0.3, 1)',
        'corda-slide-in-right': 'corda-slide-in-right 0.35s cubic-bezier(0.16, 1, 0.3, 1)',
        'corda-handoff': 'corda-handoff 1.8s cubic-bezier(0.45, 0, 0.55, 1) infinite',
      },
      maxWidth: {
        content: '1280px',
      },
    },
  },
  plugins: [],
};

export default config;
