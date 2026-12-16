import { execSync } from 'node:child_process';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  const buildTime = new Date().toISOString();
  let commitHash = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || '';
  if (!commitHash) {
    try {
      commitHash = execSync('git rev-parse --short HEAD', {
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .toString()
        .trim();
    } catch {
      commitHash = 'local';
    }
  }

  return {
    define: {
      __APP_BUILD_TIME__: JSON.stringify(buildTime),
      __APP_COMMIT_HASH__: JSON.stringify(commitHash || 'local'),
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['favicon.ico', 'apple-touch-icon.png', 'pepeto-logo.png', 'pepeto-p-icon.png'],
        manifest: {
          id: '/',
          name: 'Pepeto - setlisty',
          short_name: 'Pepeto Setlisty',
          description: 'Pepeto - setlisty: správce a generátor hudebních setlistů pro kapelu s exportem do barevného PDF a MobileSheets XML.',
          theme_color: '#3f3847',
          background_color: '#1c1821',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
          maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
          navigateFallbackDenylist: [/^\/api\//],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname || '.', '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio preview iframe sandbox
      hmr: false,
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
