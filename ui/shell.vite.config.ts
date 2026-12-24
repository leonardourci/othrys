import { defaultClientConditions, defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  plugins: [
    react(),
    tailwindcss(),
  ],
  // Like the app page, read server modules from source: an upgrade builds the shell before dist.
  resolve: {
    conditions: [
      ...defaultClientConditions,
      'source',
    ],
  },
  build: {
    outDir: '../shells/.build/ui',
    emptyOutDir: true,
    rolldownOptions: { input: 'ui/shell.html' },
  },
})
