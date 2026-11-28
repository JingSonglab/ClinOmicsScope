import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// ClinOmicsScope is served next to MetaDataScope under the same host:
//   https://bioinforlab.org.cn/clinomicscope/   -> this SPA
//   https://bioinforlab.org.cn/api/analysis*    -> this service (port 8002)
// The base therefore carries the site prefix; every in-app asset URL is written
// against it and nginx serves the whole tree from one alias.
export default defineConfig({
  plugins: [react()],
  base: '/clinomicscope/',
  server: {
    // 5174 keeps the corpus frontend's 5173 free so both can run at once.
    port: 5174,
    proxy: {
      '/api': {
        target: 'http://localhost:8002',
        changeOrigin: true,
      },
    },
  },
  // `npm run preview` serves the production build under the real base path, with
  // the same API proxy, so a deploy can be checked before nginx points at it.
  preview: {
    port: 4174,
    proxy: {
      '/api': {
        target: 'http://localhost:8002',
        changeOrigin: true,
      },
    },
  },
})
