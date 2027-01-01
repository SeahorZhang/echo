import { createApp } from 'vue';
import { addCollection } from '@iconify/vue';
import lucideIcons from '@iconify-json/lucide/icons.json';
import App from './App.vue';
import './assets/app.css';

// 离线注册 lucide 图标集（打包进产物，运行时不请求 iconify API）
addCollection(lucideIcons);

createApp(App).mount('#app');
