import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = process.env.VITE_OUT_DIR
  ? path.resolve(__dirname, '..', process.env.VITE_OUT_DIR)
  : path.resolve(__dirname, '../dist/web');

export default defineConfig({
  root: __dirname,
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [react()],
  build: {
    outDir,
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
});
