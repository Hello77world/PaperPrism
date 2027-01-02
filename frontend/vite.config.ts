import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function readCanonicalAppVersion(): string {
  try {
    const manifestPath = path.resolve(__dirname, '..', 'packaging_manifest.json');
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as { version?: string };
    if (raw.version && raw.version.trim()) return raw.version.trim();
  } catch {
    // Fallback to frontend package.json
  }
  try {
    const pkgPath = path.resolve(__dirname, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: string };
    if (pkg.version && pkg.version.trim()) return pkg.version.trim();
  } catch {
    // Fallback
  }
  return '1.5.0';
}

/**
 * Keeps only Latin + Simplified Chinese font subsets from @fontsource-variable packages
 * so unused Cyrillic/Vietnamese/Greek-ext and the 4.7 MB rare archaic CJK `extra` woff2
 * are never bundled into `dist/assets/`.
 */
function pruneUnusedFontSubsetsPlugin(): Plugin {
  return {
    name: 'paperprism-prune-font-subsets',
    enforce: 'pre',
    transform(code, id) {
      const norm = id.replace(/\\/g, '/');
      if (norm.endsWith('/@fontsource-variable/inter/wght.css')) {
        const kept = code
          .split(/(?=@font-face\s*\{)/)
          .filter((block) => !block.includes('@font-face') || /inter-latin(?:-ext)?-wght-normal\.woff2/.test(block))
          .join('');
        return { code: kept, map: null };
      }
      if (norm.endsWith('/@fontsource-variable/noto-sans-sc/wght.css')) {
        const kept = code
          .split(/(?=@font-face\s*\{)/)
          .filter(
            (block) =>
              !block.includes('@font-face') ||
              /noto-sans-sc-(?:chinese-simplified|latin)-wght-normal/.test(block)
          )
          .join('');
        return { code: kept, map: null };
      }
      return null;
    },
  };
}

/**
 * Serves pdfjs-dist cmaps & standard_fonts in `vite dev` and copies them into
 * `dist/pdfjs/{cmaps,standard_fonts}` on `vite build` so CJK & non-embedded-font
 * PDFs render reliably in both dev and PyInstaller standalone builds.
 */
function pdfjsStaticAssetsPlugin(): Plugin {
  const pdfjsRoot = path.resolve(__dirname, 'node_modules', 'pdfjs-dist');
  const assetDirs = ['cmaps', 'standard_fonts'] as const;

  return {
    name: 'paperprism-pdfjs-static-assets',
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
  define: {
    __APP_VERSION__: JSON.stringify(readCanonicalAppVersion()),
  },
  plugins: [pruneUnusedFontSubsetsPlugin(), react(), pdfjsStaticAssetsPlugin()],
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
    include: ['react', 'react-dom', 'lucide-react', 'pdfjs-dist'],
  },
  build: {
    target: 'es2022',
    modulePreload: {
      polyfill: false,
    },
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Keep CSS modules out of JS vendor chunks so lazy CSS imports never pull heavy JS bundles
          if (id.endsWith('.css')) {
            return undefined;
          }
          const norm = id.replace(/\\/g, '/');
          if (!norm.includes('/node_modules/')) {
            return undefined;
          }
          if (
            norm.includes('/node_modules/react/') ||
            norm.includes('/node_modules/react-dom/') ||
            norm.includes('/node_modules/scheduler/')
          ) {
            return 'vendor-react';
          }
          if (norm.includes('/node_modules/pdfjs-dist/')) {
            return 'vendor-pdfjs';
          }
          if (norm.includes('/node_modules/@xyflow/')) {
            return 'vendor-xyflow';
          }
          if (
            norm.includes('/node_modules/dagre/') ||
            norm.includes('/node_modules/graphlib/') ||
            norm.includes('/node_modules/lodash/')
          ) {
            return 'vendor-dagre';
          }
          if (norm.includes('/node_modules/katex/')) {
            return 'vendor-katex';
          }
          if (norm.includes('/node_modules/lucide-react/')) {
            return 'vendor-icons';
          }
          return undefined;
        },
      },
    },
  },
});
