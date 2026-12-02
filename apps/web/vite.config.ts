import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// `pnpm dev:web` runs this dev server; start the backend with `pnpm oh web --dev` and open the URL it prints.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/rpc': { target: 'ws://127.0.0.1:4517', ws: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
    // Keep light-dark() as is: lowering it ties the theme to prefers-color-scheme and breaks the manual theme switch.
    cssTarget: ['chrome123', 'edge123', 'firefox120', 'safari17.5'],
  },
})
