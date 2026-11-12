import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const apiPort = process.env.API_PORT ?? '8787';
const webPort = Number(process.env.WEB_PORT ?? 5173);

export default defineConfig({
  // Chemin de base à la construction (ex. WEB_BASE=/learning/ derrière un reverse proxy qui retire le préfixe).
  base: process.env.WEB_BASE ?? '/',
  plugins: [react()],
  server: {
    host: process.env.HOST ?? '127.0.0.1',
    port: webPort,
    proxy: { '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false } },
  },
});
