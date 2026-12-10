import { defineConfig } from 'vite';

// In development the Python server runs on :8000 and Vite proxies the API to it.
export default defineConfig({
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8000' },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
