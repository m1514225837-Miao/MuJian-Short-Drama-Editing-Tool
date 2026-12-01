import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    }
  },
  renderer: {
    plugins: [
      react(),
      {
        name: 'dramacut-dev-csp',
        apply: 'serve',
        transformIndexHtml(html) {
          return html.replace(
            "script-src 'self';",
            "script-src 'self' 'unsafe-inline';"
          );
        }
      }
    ],
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@renderer': resolve('src/renderer')
      }
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) {
                return 'vendor-react';
              }
              if (id.includes('/lucide-react/')) {
                return 'vendor-icons';
              }
              if (id.includes('/zustand/')) {
                return 'vendor-state';
              }
              return 'vendor-misc';
            }
            if (
              id.includes('EffectsWorkbench') ||
              id.includes('EffectsStage') ||
              id.includes('EffectsTimeline') ||
              id.includes('EffectsSubtitlePanel') ||
              id.includes('EffectsFontComponents')
            ) {
              return 'feature-effects';
            }
            if (id.includes('MontageWorkbench') || id.includes('TrimModal')) {
              return 'feature-montage';
            }
            if (id.includes('StitchWorkbench')) {
              return 'feature-stitch';
            }
            if (id.includes('MediaLibraryView') || id.includes('MyProjectsView')) {
              return 'feature-library-projects';
            }
            return undefined;
          }
        }
      }
    }
  }
});
