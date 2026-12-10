import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: process.env.VITE_BASE_PATH ?? '/',
  server: {
    // Same-origin /api; the Host header is preserved so the API resolves the tenant/platform host.
    // ws: live updates (Socket.IO: new food orders, floor, kitchen) upgrade to a WebSocket through the same /api path.
    proxy: { '/api': { target: process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000', changeOrigin: false, ws: true } },
    allowedHosts: true,
  },
  // Maps are generated for error tracking (upload to Sentry) but not referenced from the bundles or served.
  build: { sourcemap: 'hidden' },
});
