import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'fs';
import path from 'path';

/**
 * Serves the repository root CHANGELOG.md at /CHANGELOG.md in dev and emits
 * it into the build output without widening server.fs.allow to the repo root.
 */
export function rootChangelogPlugin(changelogPath = path.resolve(__dirname, 'CHANGELOG.md')): Plugin {
  return {
    name: 'root-changelog',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = req.url?.split('?')[0];
        if (pathname !== '/CHANGELOG.md' || (req.method !== 'GET' && req.method !== 'HEAD')) {
          next();
          return;
        }
        const content = fs.readFileSync(changelogPath, 'utf-8');
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        res.end(content);
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'CHANGELOG.md',
        source: fs.readFileSync(changelogPath, 'utf-8'),
      });
    },
  };
}

/**
 * A literal filesystem path as a glob prefix. Every glob character is put in
 * brackets, so a checkout under a folder such as "John (Work)" cannot turn the
 * server-source deny rule into a pattern that matches nothing (review seat on
 * forge-pm security finding al:802d7317c90eb745).
 */
export function literalGlobPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/[()[\]{}*?!+@|]/g, (c) => `[${c}]`);
}

export default defineConfig({
  plugins: [tailwindcss(), react(), rootChangelogPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@components': path.resolve(__dirname, './src/components'),
      '@core': path.resolve(__dirname, './src/core'),
      '@types': path.resolve(__dirname, './src/types'),
      '@utils': path.resolve(__dirname, './src/utils'),
    },
  },
  server: {
    // Loopback unless FORGE_UI_HOST opts in (same variable as the API server).
    // For phone/LAN access: FORGE_UI_HOST=0.0.0.0 plus ALLOWED_ORIGINS.
    host: process.env.FORGE_UI_HOST || '127.0.0.1',
    port: 5050, // NXTG-Forge dedicated UI port
    strictPort: true, // FAIL if port in use - do NOT auto-increment
    open: true,
    // Vite injects /@vite/client ahead of index.html's referrer <meta>, so the
    // policy must also come as a header (DIRECTIVE-NXTG-20261008-03).
    // `vite preview` inherits server.headers.
    headers: { 'Referrer-Policy': 'strict-origin' },
    // The dev server serves files from the repo root, which in dev is also the
    // API's working directory. Serve only what the app needs (allow): project
    // state, logs, build output, docs and scripts at the root are refused
    // because they are outside it. Inside it, deny server code and project
    // state. Any client of :5050 could otherwise read them without a
    // credential (forge-pm security finding al:802d7317c90eb745). Keep the
    // deny globs narrow: a broad one such as **/dist/** also matches packages
    // in node_modules, including Vite's own client. The first four deny
    // entries are Vite's defaults, which this list replaces.
    fs: {
      allow: ['src', 'public', 'node_modules', 'index.html'],
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem}',
        '**/.git/**',
        '**/.claude/**',
        '**/.forge/**',
        '**/.asif/**',
        `${literalGlobPath(path.resolve(__dirname, 'src/server'))}/**`,
      ],
    },
    proxy: {
      // 127.0.0.1, not localhost: the API binds IPv4 loopback only, and
      // `localhost` can resolve to ::1 first.
      '/api': {
        target: 'http://127.0.0.1:5051',
        changeOrigin: true,
        // Every client reaches the API from 127.0.0.1 through this proxy, so
        // record the real client address in X-Forwarded-For. The API refuses
        // sign-in codes when any recorded address is another machine.
        xfwd: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:5051',
        ws: true,
        changeOrigin: true,
      },
      '/terminal': {
        target: 'ws://127.0.0.1:5051',
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist-ui',
    sourcemap: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-motion', test: /[\\/]node_modules[\\/](framer-motion|motion-dom|motion-utils)[\\/]/ },
            { name: 'vendor-ui', test: /[\\/]node_modules[\\/](lucide-react|class-variance-authority|tailwind-merge|clsx)[\\/]/ },
          ],
        },
      },
    },
  },
});
