import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  plugins: [
    react(),
    tailwindcss(),
  ],
  build: {
    outDir: '../shells/.build/ui',
    emptyOutDir: true,
    rolldownOptions: { input: 'ui/shell.html' },
  },
})
