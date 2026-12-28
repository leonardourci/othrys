import { readFileSync } from 'node:fs'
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
  resolve: {
    conditions: [
      ...defaultClientConditions,
      'source',
    ],
  },
  build: {
    target: JSON.parse(readFileSync(
      new URL(
        './browser-targets.json',
        import.meta.url,
      ),
      'utf8',
    )) as string[],
    outDir: '../../apps/.build/ui',
    emptyOutDir: true,
    rolldownOptions: { input: 'apps/web/shell.html' },
  },
})
