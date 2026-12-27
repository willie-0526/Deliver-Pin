import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  const base = process.env.VITE_RELATIVE_BASE === 'true' ? './' : '/';
  return {
    base,
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      // Excludes unreferenced AI Studio design-reference screenshots/PDFs (~35 MB)
      // from production web and Android APK bundles without moving source attachments.
      {
        name: 'strip-reference-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const refDir = path.resolve(__dirname, 'dist/assets/aistudio');
          if (fs.existsSync(refDir)) {
            fs.rmSync(refDir, {recursive: true, force: true});
          }
        },
      },
      // Injects built JS/CSS chunk URLs and a deterministic SHA-256 build hash
      // into dist/sw.js so lazy-loaded tabs and app shell remain available offline.
      {
        name: 'precache-built-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const swPath = path.resolve(__dirname, 'dist/sw.js');
          const assetsDir = path.resolve(__dirname, 'dist/assets');
          if (!fs.existsSync(swPath) || !fs.existsSync(assetsDir)) {
            return;
          }
          const assetPrefix = base === './' ? './assets/' : '/assets/';
          const assets = fs
            .readdirSync(assetsDir, {withFileTypes: true})
            .filter((entry) => entry.isFile() && /\.(js|css)$/.test(entry.name))
            .map((entry) => `${assetPrefix}${entry.name}`)
            .sort();
          const buildVersion =
            assets.length > 0
              ? crypto.createHash('sha256').update(assets.join('|')).digest('hex').slice(0, 12)
              : 'dev';
          const source = fs.readFileSync(swPath, 'utf8');
          const updated = source
            .replace(/\/\*__BUILD_ASSETS__\*\/\[\]/, JSON.stringify(assets))
            .replace(/\/\*__BUILD_VERSION__\*\/'dev'/, JSON.stringify(buildVersion));
          fs.writeFileSync(swPath, updated, 'utf8');
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
