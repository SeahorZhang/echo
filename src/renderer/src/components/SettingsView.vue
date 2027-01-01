<script setup>
import { computed } from 'vue';
import { Icon } from '@iconify/vue';

const versions = computed(() => {
  const info = window.echo?.versions;
  if (!info) {
    return [];
  }
  return [
    { label: 'Electron', value: info.electron },
    { label: 'Chromium', value: info.chrome },
    { label: 'Node.js', value: info.node },
  ];
});

const tips = [
  '在手机上打开想投屏的 App，手机与电脑需处于同一局域网，或通过 USB 数据线连接。',
  '在「投屏」页上方选择投屏手机，在下方 App 列表中点选要投屏的 App，即可实时切换投屏内容。',
  '投屏画面支持全屏、旋转与截图，点击「断开投屏」结束当前手机的投屏。',
  '应用更新通过 GitHub Releases 自动推送，可在左下角手动检查。',
];
</script>

<template>
  <section class="h-full space-y-4 overflow-y-auto">
    <div class="rounded-2xl border border-line bg-surface p-5">
      <h2 class="text-sm font-semibold">关于 Echo</h2>
      <p class="mt-1 text-xs leading-relaxed text-muted">
        Echo 是一款手机 App 投屏软件：在手机上打开任意 App，即可把该 App
        的画面实时投屏到电脑，支持同时投屏多台手机并在独立卡片中查看与管理。
      </p>
      <div class="mt-4 flex items-center gap-3">
        <div class="grid h-12 w-12 place-items-center rounded-2xl bg-[#111111] text-white">
          <Icon icon="lucide:monitor-smartphone" class="h-7 w-7" />
        </div>
        <div>
          <p class="text-sm font-semibold">Echo</p>
          <p class="text-[11px] text-muted">手机 App 投屏到电脑</p>
        </div>
      </div>
    </div>

    <div class="rounded-2xl border border-line bg-surface p-5">
      <h2 class="text-sm font-semibold">运行环境</h2>
      <ul class="mt-3 space-y-1.5 font-mono text-[11px] leading-relaxed">
        <li v-for="item in versions" :key="item.label" class="flex justify-between gap-8">
          <span>{{ item.label }}</span>
          <span class="text-muted">{{ item.value }}</span>
        </li>
      </ul>
    </div>

    <div class="rounded-2xl border border-line bg-surface p-5">
      <h2 class="text-sm font-semibold">使用提示</h2>
      <ul class="mt-2.5 space-y-2 text-xs leading-relaxed text-muted">
        <li v-for="tip in tips" :key="tip" class="flex gap-2">
          <span class="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-accent"></span>
          <span>{{ tip }}</span>
        </li>
      </ul>
    </div>
  </section>
</template>
