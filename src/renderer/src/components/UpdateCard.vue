<script setup>
import { Icon } from '@iconify/vue';
import { useUpdater } from '../composables/useUpdater';

const {
  text,
  title,
  version,
  isVisible,
  isDownloading,
  isDownloaded,
  isError,
  percent,
  check,
  install,
  cancel,
} = useUpdater();
</script>

<template>
  <div
    v-if="isVisible"
    class="mt-auto overflow-hidden rounded-xl border border-accent/20 bg-accent/[0.05] p-3"
  >
    <div class="flex items-start gap-2.5">
      <span
        class="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-accent/10 text-accent"
      >
        <Icon
          :icon="
            isError
              ? 'lucide:triangle-alert'
              : isDownloaded
                ? 'lucide:circle-check'
                : 'lucide:download'
          "
          class="h-3.5 w-3.5"
        />
      </span>
      <div class="min-w-0 flex-1">
        <div class="flex items-center justify-between gap-2">
          <span class="truncate text-xs font-semibold">{{ title }}</span>
          <span
            v-if="version"
            class="shrink-0 rounded-full bg-accent/10 px-1.5 py-0.5 text-[10px] font-semibold text-accent"
          >
            v{{ version }}
          </span>
        </div>
        <p class="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-muted" :title="text">
          {{ text }}
        </p>
      </div>
    </div>

    <div v-if="isDownloading" class="mt-2.5 h-1 w-full overflow-hidden rounded-full bg-accent/10">
      <div
        class="h-full rounded-full bg-accent transition-[width] duration-200"
        :style="{ width: `${percent}%` }"
      ></div>
    </div>

    <div class="mt-2.5 flex items-center gap-1.5">
      <button
        v-if="isDownloaded"
        type="button"
        class="btn-primary h-7 flex-1 px-2.5 text-[11px]"
        @click="install"
      >
        重启安装
      </button>
      <button
        v-if="isError"
        type="button"
        class="btn-primary h-7 flex-1 px-2.5 text-[11px]"
        @click="check"
      >
        重试
      </button>
      <button
        type="button"
        class="btn-secondary h-7 px-2.5 text-[11px]"
        :class="{ 'flex-1': !isDownloaded && !isError }"
        @click="cancel"
      >
        取消
      </button>
    </div>
  </div>
</template>
