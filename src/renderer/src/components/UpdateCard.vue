<script setup>
import { Icon } from '@iconify/vue';
import { AnimatePresence, motion } from 'motion-v';
import { useUpdater } from '../composables/useUpdater';

const { text, title, version, isVisible, install, cancel } = useUpdater();
</script>

<template>
  <AnimatePresence>
    <motion.div
      v-if="isVisible"
      class="relative overflow-hidden rounded-2xl border border-accent/20 bg-linear-to-b from-accent/[0.09] to-surface p-3 shadow-[0_12px_28px_-20px_rgba(91,91,214,0.65)]"
      :initial="{ opacity: 0, y: 10, scale: 0.98 }"
      :animate="{ opacity: 1, y: 0, scale: 1 }"
      :exit="{ opacity: 0, y: 6, scale: 0.98 }"
      :transition="{ duration: 0.2, ease: 'easeOut' }"
    >
      <button
        type="button"
        class="absolute top-1.5 right-1.5 grid h-6 w-6 place-items-center rounded-lg text-muted transition hover:bg-black/[0.05] hover:text-[#16181d] dark:hover:bg-white/[0.08] dark:hover:text-[#e8ecf3]"
        aria-label="暂不更新"
        title="暂不更新"
        @click="cancel"
      >
        <Icon icon="lucide:x" class="h-3.5 w-3.5" />
      </button>

      <div class="flex items-center gap-2.5 pr-5">
        <span
          class="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-accent text-white shadow-sm shadow-accent/25"
        >
          <Icon icon="lucide:sparkles" class="h-4 w-4" />
        </span>
        <span class="min-w-0 truncate text-xs font-semibold">{{ title }}</span>
      </div>

      <p class="mt-2 text-[11px] leading-relaxed text-muted">
        <span v-if="version" class="mr-1 font-mono text-[10px] font-medium text-accent"
          >v{{ version }}</span
        >{{ text }}
      </p>

      <button
        type="button"
        class="btn-primary mt-2.5 h-8 w-full rounded-xl text-[11px]"
        @click="install"
      >
        <Icon icon="lucide:rotate-cw" class="h-3.5 w-3.5" />
        重启并安装
      </button>
    </motion.div>
  </AnimatePresence>
</template>
