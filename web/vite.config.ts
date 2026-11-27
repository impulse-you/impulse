import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// The workspace for app.impulse.you. In development Vite serves it on 5173
// and forwards API, page and media requests to the app server on 3100.
const app = 'http://localhost:3100'
export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': `${import.meta.dirname}/src` } },
  server: { port: 5173, proxy: { '/api': app, '/p/': app, '/m/': app } },
  // The manifest lists which file each page's code ended up in, so the server can send a page with its own
  // code already on the way (see pageTemplate in src/server.ts).
  build: { outDir: 'dist', emptyOutDir: true, manifest: true },
})
