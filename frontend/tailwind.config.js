/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      fontSize: {
        '2xs': ['12px', { lineHeight: '18px' }],
      },
      colors: {
        t: {
          bg: 'rgb(var(--t-bg-rgb) / <alpha-value>)', card: 'var(--t-card)',
          line: 'var(--t-line)', line2: 'var(--t-line-2)',
          bg2: 'rgb(var(--t-bg-2-rgb) / <alpha-value>)', 'bg-2': 'rgb(var(--t-bg-2-rgb) / <alpha-value>)',
          surface: 'rgb(var(--t-surface-rgb) / <alpha-value>)',
          elevated: 'var(--t-elevated)', border: 'rgb(var(--t-border-rgb) / <alpha-value>)', divider: 'rgb(var(--t-divider-rgb) / <alpha-value>)',
          hover: 'rgb(var(--t-hover-rgb) / <alpha-value>)', text: 'var(--t-text)', text2: 'var(--t-text-2)', text3: 'var(--t-text-3)',
          accent: 'rgb(var(--t-accent) / <alpha-value>)', 'accent-hi': 'var(--t-accent-hi)',
          up: 'rgb(var(--t-up-rgb) / <alpha-value>)', down: 'rgb(var(--t-down-rgb) / <alpha-value>)',
          success: 'rgb(var(--t-success-rgb) / <alpha-value>)', error: 'rgb(var(--t-error-rgb) / <alpha-value>)',
          warning: 'rgb(var(--t-warning-rgb) / <alpha-value>)', info: 'rgb(var(--t-info-rgb) / <alpha-value>)',
          predict: 'rgb(var(--t-predict-rgb) / <alpha-value>)',
        },
        fin: {
          bg: 'var(--fin-bg)',
          'bg-secondary': 'var(--fin-bg-secondary)',
          card: 'var(--fin-card)',
          panel: 'var(--fin-panel)',
          border: 'rgb(var(--t-border-rgb) / <alpha-value>)',
          hover: 'rgb(var(--t-hover-rgb) / <alpha-value>)',
          text: 'var(--fin-text)',
          'text-secondary': 'var(--fin-text-secondary)',
          muted: 'var(--fin-muted)',
          primary: 'rgb(var(--fin-primary) / <alpha-value>)',
          success: 'rgb(var(--t-success-rgb) / <alpha-value>)',
          danger: 'rgb(var(--t-error-rgb) / <alpha-value>)',
          warning: 'rgb(var(--t-warning-rgb) / <alpha-value>)',
          predict: 'rgb(var(--t-predict-rgb) / <alpha-value>)',
        },
        trend: {
          up: 'rgb(var(--t-up-rgb) / <alpha-value>)',
          down: 'rgb(var(--t-down-rgb) / <alpha-value>)',
        }
      },
      fontFamily: {
        sans: ['Geist Variable', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono Variable', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      animation: {
        'fade-in': 'fadeIn 0.3s ease-out',
        'slide-up': 'slideUp 0.4s ease-out',
        'slide-in-right': 'slideInRight 0.3s ease-out',
        'fade-out': 'fadeOut 0.25s ease-in forwards',
      },
      keyframes: {
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        slideUp: {
          '0%': { transform: 'translateY(20px)', opacity: '0' },
          '100%': { transform: 'translateY(0)', opacity: '1' },
        },
        slideInRight: {
          '0%': { transform: 'translateX(100%)', opacity: '0' },
          '100%': { transform: 'translateX(0)', opacity: '1' },
        },
        fadeOut: {
          '0%': { opacity: '1', transform: 'translateX(0)' },
          '100%': { opacity: '0', transform: 'translateX(30%)' },
        },
      }
    },
  },
  plugins: [
    require('@tailwindcss/typography'),
  ],
}
