<script setup>
import { useUpdater } from '../composables/useUpdater';

const { text, isDownloading, isDownloaded, isBusy, percent, check, install } = useUpdater();
</script>

<template>
  <div class="mt-auto rounded-xl border border-line bg-canvas/70 p-3">
    <div class="flex items-center gap-1.5 text-[11px] font-semibold">
      <span class="h-1.5 w-1.5 rounded-full bg-accent"></span>
      <span>自动更新</span>
    </div>
    <p class="mt-1.5 text-[11px] leading-relaxed text-muted">{{ text }}</p>
    <div v-if="isDownloading" class="mt-2 h-1 w-full overflow-hidden rounded-full bg-line">
      <div
        class="h-full rounded-full bg-accent transition-[width]"
        :style="{ width: `${percent}%` }"
      ></div>
    </div>
    <div class="mt-2.5 flex flex-wrap gap-1.5">
      <button
        type="button"
        class="btn-secondary h-7 px-2.5 text-[11px]"
        :disabled="isBusy"
        @click="check"
      >
        检查更新
      </button>
      <button
        v-if="isDownloaded"
        type="button"
        class="btn-primary h-7 px-2.5 text-[11px]"
        @click="install"
      >
        重启安装
      </button>
    </div>
  </div>
</template>
