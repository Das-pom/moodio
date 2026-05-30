/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        'moodio-bg': '#0a0a0a',
        'moodio-surface': '#1a1a1a',
        'moodio-text': '#e0e0e0',
        'moodio-green': '#00ff88',
        'moodio-yellow': '#f5c542',
        'moodio-gray': '#333333',
        'moodio-muted': '#888888',
      },
      fontFamily: {
        pixel: ['"Press Start 2P"', 'cursive'],
        dot: ['"DotGothic16"', 'monospace'],
        mono: ['"VT323"', 'monospace'],
      },
      animation: {
        blink: 'blink 1.2s ease-in-out infinite',
        'wave-bar': 'waveBar 1.2s ease-in-out infinite',
      },
      keyframes: {
        blink: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.3' },
        },
        waveBar: {
          '0%, 100%': { height: '4px' },
          '50%': { height: '16px' },
        },
      },
    },
  },
  plugins: [],
};
