import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const proxyConfig = {
  '/api': {
    target: 'http://localhost:5000',
    changeOrigin: false,
    secure: false,
  },
};

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
  ],
  server: {
    port: 5173,
    proxy: proxyConfig,
  },
  preview: {
    proxy: proxyConfig,
  },
  // `npm test` — component/integration tests (jsdom).
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{js,jsx}'],
    testTimeout: 20000,
  },
})
