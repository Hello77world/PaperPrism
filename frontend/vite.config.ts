import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        timeout: 0,
        proxyTimeout: 0,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            // Avoid upstream gzip buffering on SSE streams
            if (proxyReq.getHeader('accept')?.toString().includes('text/event-stream')) {
              proxyReq.setHeader('accept-encoding', 'identity');
            }
          });
          proxy.on('proxyRes', (proxyRes) => {
            const contentType = proxyRes.headers['content-type'] || '';
            if (contentType.includes('text/event-stream')) {
              proxyRes.headers['cache-control'] = 'no-cache';
              proxyRes.headers['x-accel-buffering'] = 'no';
            }
          });
        },
      },
    },
  },
  optimizeDeps: {
    include: ['pdfjs-dist'],
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/pdfjs-dist') || id.includes('node_modules\\pdfjs-dist')) {
            return 'vendor-pdfjs';
          }
          if (id.includes('node_modules/@xyflow') || id.includes('node_modules\\@xyflow')) {
            return 'vendor-xyflow';
          }
          if (id.includes('node_modules/katex') || id.includes('node_modules\\katex')) {
            return 'vendor-katex';
          }
          if (
            id.includes('node_modules/lucide-react') ||
            id.includes('node_modules\\lucide-react')
          ) {
            return 'vendor-icons';
          }
          return undefined;
        },
      },
    },
  },
});
