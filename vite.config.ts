import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, '.', '');
    return {
      server: {
        port: 3000,
        host: '0.0.0.0',
        // 前端与接口同源，登录 Cookie 无需跨域；手机经局域网访问也能用
        proxy: {
          '/api': env.EMS_API_TARGET || 'http://localhost:3001',
        },
      },
      test: {
        // 现有测试不登录；需要登录的测试文件在导入后端前把它改为 on
        env: { EMS_AUTH_MODE: 'off' },
      },
      // 电脑端 index.html 与手机端 mobile.html 两个入口（S4）
      build: {
        rollupOptions: {
          input: {
            main: path.resolve(__dirname, 'index.html'),
            mobile: path.resolve(__dirname, 'mobile.html'),
          },
        },
      },
      plugins: [react(), tailwindcss()],
      define: {
        'process.env.API_KEY': JSON.stringify(env.GEMINI_API_KEY),
        'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY)
      },
	      resolve: {
	        alias: {
	          '@': path.resolve(__dirname, '.'),
	        }
	      }
	    };
});
