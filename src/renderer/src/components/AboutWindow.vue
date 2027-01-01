<script setup>
import appIcon from '../../../assets/img/icon.svg';

defineProps({
  version: {
    type: String,
    default: '',
  },
});

const runtime = window.echo?.versions ?? {};
</script>

<template>
  <div
    class="flex h-screen flex-col items-center justify-center bg-surface px-8 text-center select-none"
  >
    <img :src="appIcon" alt="" class="h-20 w-20 shrink-0" />
    <h1 class="mt-5 text-xl font-semibold tracking-tight">Echo</h1>
    <p class="mt-1.5 text-xs text-muted">手机 App 投屏到电脑</p>

    <div class="mt-6 flex flex-col items-center gap-2">
      <p
        class="rounded-full border border-line bg-canvas px-2.5 py-0.5 text-[11px] font-medium text-muted"
      >
        版本 {{ version || '—' }}
      </p>
      <div v-if="runtime.electron" class="space-y-1 text-[11px] leading-4 text-muted">
        <p>Electron {{ runtime.electron }} · Chromium {{ runtime.chrome }}</p>
        <p>Node.js {{ runtime.node }}</p>
      </div>
    </div>

    <p class="mt-7 text-[10px] text-muted/80">Copyright © 2026 Seahor</p>
  </div>
</template>
