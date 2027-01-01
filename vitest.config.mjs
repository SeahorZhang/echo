import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      // 组件测试不需要真实图标数据与动画库，替换为轻量桩
      '@iconify/vue': path.join(root, 'tests/stubs/iconify.js'),
      'motion-v': path.join(root, 'tests/stubs/motion-v.js'),
    },
  },
  test: {
    environment: 'happy-dom',
    include: ['tests/**/*.test.js'],
    restoreMocks: true,
  },
});
