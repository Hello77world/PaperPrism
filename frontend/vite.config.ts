import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Serves pdfjs-dist cmaps & standard_fonts in `vite dev` and copies them into
 * `dist/pdfjs/{cmaps,standard_fonts}` on `vite build` so CJK & non-embedded-font
 * PDFs render reliably in both dev and PyInstaller standalone builds.
 */
function pdfjsStaticAssetsPlugin(): Plugin {
  const pdfjsRoot = path.resolve(__dirname, 'node_modules', 'pdfjs-dist');
  const assetDirs = ['cmaps', 'standard_fonts'] as const;

  return {
    name: 'paperlens-pdfjs-static-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = (String((req as { url?: string }).url || '')).split('?')[0];
        if (!rawUrl.startsWith('/pdfjs/')) {
          next();
          return;
        }
        const relPath = rawUrl.slice('/pdfjs/'.length);
        const topSeg = relPath.split('/')[0];
        if (topSeg !== 'cmaps' && topSeg !== 'standard_fonts') {
          next();
          return;
        }
        const fullPath = path.resolve(pdfjsRoot, relPath);
        if (!fullPath.startsWith(pdfjsRoot) || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        const contentType =
          ext === '.ttf'
            ? 'font/ttf'
            : ext === '.bcmap' || ext === '.pfb'
              ? 'application/octet-stream'
              : 'application/octet-stream';
        res.setHeader('Content-Type', contentType);
        fs.createReadStream(fullPath).pipe(res);
      });
    },
    closeBundle() {
      const copyDirRecursive = (srcDir: string, destDir: string) => {
        fs.mkdirSync(destDir, { recursive: true });
        for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
          const srcPath = path.join(srcDir, entry.name);
          const destPath = path.join(destDir, entry.name);
          if (entry.isDirectory()) {
            copyDirRecursive(srcPath, destPath);
          } else if (entry.isFile()) {
            fs.copyFileSync(srcPath, destPath);
          }
        }
      };

      const distPdfjsDir = path.resolve(__dirname, 'dist', 'pdfjs');
      for (const dirName of assetDirs) {
        const srcDir = path.join(pdfjsRoot, dirName);
        const destDir = path.join(distPdfjsDir, dirName);
        if (fs.existsSync(srcDir)) {
          copyDirRecursive(srcDir, destDir);
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfjsStaticAssetsPlugin()],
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
