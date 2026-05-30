import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
    plugins: [react()],
    server: {
      port: 5173,
      host: true,
      proxy: {
        '/api': {
          target: 'http://localhost:3000',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/, ''),
        },
        '/llm': {
          target: 'https://api.deepseek.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/llm/, ''),
          headers: {
            Authorization: `Bearer ${env.VITE_DEEPSEEK_API_KEY || ''}`,
          },
        },
        // Baidu TTS — proxy to avoid CORS
        '/baidu-token': {
          target: 'https://aip.baidubce.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/baidu-token/, ''),
        },
        '/baidu-tts': {
          target: 'https://tsn.baidu.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/baidu-tts/, ''),
        },
      },
    },
  };
});
