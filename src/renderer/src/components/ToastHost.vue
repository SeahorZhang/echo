<script setup>
import { Icon } from '@iconify/vue';
import { AnimatePresence, motion } from 'motion-v';
import { useToast } from '../composables/useToast';

const { toasts } = useToast();
</script>

<template>
  <div class="pointer-events-none fixed right-5 bottom-5 z-50 flex flex-col items-end gap-2">
    <AnimatePresence>
      <motion.div
        v-for="item in toasts"
        :key="item.id"
        class="pointer-events-auto flex max-w-sm items-start gap-2 rounded-xl border border-line bg-surface px-3.5 py-2.5 text-xs font-medium shadow-lg"
        :initial="{ opacity: 0, y: 12, scale: 0.95 }"
        :animate="{ opacity: 1, y: 0, scale: 1 }"
        :exit="{ opacity: 0, y: 8, scale: 0.95 }"
        :transition="{ type: 'spring', stiffness: 500, damping: 35 }"
      >
        <Icon icon="lucide:check" class="mt-px h-3.5 w-3.5 shrink-0 text-accent" />
        <span class="min-w-0 break-words">{{ item.message }}</span>
      </motion.div>
    </AnimatePresence>
  </div>
</template>
