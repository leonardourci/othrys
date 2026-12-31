import { resolve } from 'node:path'
import { NOTIFICATION_WORKER_PATH } from '#notifications/browser-contract.ts'
import { readFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defaultClientConditions, defineConfig, type Plugin } from 'vite'
import { writtenHomeNames, titanIdentity, localToken } from '#app/server-state.ts'

const PORT = Number(process.env.OTHRYS_DEV_PORT ?? 4319)
const SERVER = `http://127.0.0.1:${PORT}`

// The Titan server accepts only its own origin, so a request from a page this dev server served is passed on as one from
// the server's own page; any other origin passes through and is refused.
const fromDevPage = ({ req }: { req: IncomingMessage }) => req.headers.origin === `http://${req.headers.host}`

// The dev page gets the same token meta the Titan server injects into the built page.
const devToken: Plugin = {
  name: 'othrys-dev-token',
  apply: 'serve',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: {
        name: 'othrys-token',
        content: localToken(),
      },
      injectTo: 'head',
    },
    {
      tag: 'meta',
      attrs: {
        name: 'othrys-home',
        content: writtenHomeNames(),
      },
      injectTo: 'head',
    },
    {
      tag: 'meta',
      attrs: {
        name: 'othrys-titan',
        content: titanIdentity({ titanId: 'dev' }),
      },
      injectTo: 'head',
    },
    {
      tag: 'meta',
      attrs: {
        name: 'othrys-installation',
        content: titanIdentity({ titanId: '' }),
      },
      injectTo: 'head',
    },
  ],
}

const noNodeCode: Plugin = {
  name: 'othrys-no-node-code',
  enforce: 'pre',
  // eslint-disable-next-line othrys/object-params -- Vite owns these positional arguments.
  resolveId(
    id,
    importer,
  ) {
    if (id.startsWith('node:')) {
      this.error(`${importer} brings ${id} into the page. Move what the page needs into a file without it.`)
    }
  },
}

export default defineConfig({
  root: import.meta.dirname,
  plugins: [
    noNodeCode,
    react(),
    tailwindcss(),
    devToken,
  ],
  resolve: {
    alias: process.env.VITE_OTHRYS_PROFILE === '1' ? { 'react-dom/client': 'react-dom/profiling' } : {},
    conditions: [
      ...defaultClientConditions,
      'source',
    ],
  },
  build: {
    rolldownOptions: {
      input: {
        app: resolve(
          import.meta.dirname,
          'index.html',
        ),
        notifications: resolve(
          import.meta.dirname,
          'src/notifications/worker.ts',
        ),
      },
      output: {
        entryFileNames: ({ name }) => name === 'notifications' ? NOTIFICATION_WORKER_PATH.slice(1) : 'assets/[name]-[hash].js',
      },
    },
    target: JSON.parse(readFileSync(
      new URL(
        './browser-targets.json',
        import.meta.url,
      ),
      'utf8',
    )) as string[],
    sourcemap: process.env.VITE_OTHRYS_PROFILE === '1',
    outDir: '../../dist/ui',
    emptyOutDir: true,
  },
  server: {
    host: '127.0.0.1',
    strictPort: true,
    proxy: {
      '^/titan/[^/]+/(?:(?:drawings|documents|attachments|copies|tasks|computer)/|document-page\\?)': {
        target: SERVER,
        changeOrigin: true,
      },
      '/changelog.json': {
        target: SERVER,
        changeOrigin: true,
      },
      '/folders': {
        target: SERVER,
        changeOrigin: true,
        // eslint-disable-next-line othrys/object-params
        rewrite: path => `/titan/dev${path}`,
      },
      '/ws': {
        target: SERVER,
        ws: true,
        changeOrigin: true,
        configure: proxy => proxy.on(
          'proxyReqWs',
          (
            proxyReq,
            req,
          ) => {
            if (fromDevPage({ req })) {
              proxyReq.setHeader(
                'origin',
                SERVER,
              )
            }
          },
        ),
      },
    },
  },
})
