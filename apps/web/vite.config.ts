import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

export default defineConfig(({mode}) => {
  const envDir = fileURLToPath(new URL('../../', import.meta.url));
  const { API_PORT = '4001', WEB_PORT = '5173' } = loadEnv(mode, envDir, '');
  // Preserve Host and Origin together so the local API's same-origin check stays intact.
  const server = {
    host: '127.0.0.1', port: Number(WEB_PORT), strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:' + API_PORT, changeOrigin: false } },
  };
  return {
    plugins: [react(), tailwind()], envDir, server, preview: server,
    build: { chunkSizeWarningLimit: 3000 },
  };
});
