import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import vike from 'vike/plugin';
import { defineConfig, type Plugin } from 'vite';
import { seoProxy } from './server/seo-proxy.js';

const seoFiles: Plugin = { name: 'gcs-seo-files', configureServer: (server) => void server.middlewares.use(seoProxy) };

export default defineConfig({
  plugins: [seoFiles, react(), vike(), tailwindcss()],
  server: {
    // Browser calls /api on the same origin; the Host header (e.g. demo-cafe.localhost:3000) is
    // forwarded unchanged so the API resolves the tenant exactly as nginx does in production.
    // ws: live session updates (Socket.IO) upgrade to a WebSocket through the same /api path.
    proxy: { '/api': { target: process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000', changeOrigin: false, ws: true } },
    allowedHosts: true,
  },
});
