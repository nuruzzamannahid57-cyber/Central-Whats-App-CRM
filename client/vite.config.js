import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    host: true, // 0.0.0.0 — required for the Arena live preview
    allowedHosts: true, // accept the sandbox preview host
    proxy: {
      '/api': { target: process.env.API_PROXY || 'http://localhost:4000', changeOrigin: true },
      '/socket.io': { target: process.env.API_PROXY || 'http://localhost:4000', ws: true, changeOrigin: true },
    },
  },
  build: { outDir: 'dist', sourcemap: false },
});
