import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: '/runmap/',
  server: {
    proxy: {
      '/runmap/api': {
        target: 'http://127.0.0.1:7400',
        changeOrigin: true,
        rewrite: p => p.replace(/^\/runmap/, ''),
      },
      '/runmap/ws': {
        target: 'ws://127.0.0.1:7400',
        ws: true,
        rewrite: p => p.replace(/^\/runmap/, ''),
      },
    },
  },
})