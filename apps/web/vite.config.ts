import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig, loadEnv } from 'vite';

const appDirectory = fileURLToPath(new URL('.', import.meta.url));
const workspaceRoot = resolve(appDirectory, '../..');

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, workspaceRoot, '');

  return {
    envDir: workspaceRoot,
    plugins: [vue()],
    server: {
      proxy: {
        '/api': {
          target: env.API_PROXY_TARGET || 'http://127.0.0.1:3000',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/, ''),
          // Dev convenience only: production browser uses HttpOnly session cookie (never embeds API_TOKEN)
          configure: (proxy) => {
            proxy.on('proxyReq', (request) => {
              if (mode === 'development' && env.DEV_PROXY_INJECT_API_TOKEN === 'true' && env.API_TOKEN) {
                request.setHeader('Authorization', `Bearer ${env.API_TOKEN}`);
              }
            });
          },
        },
      },
    },
  };
});
