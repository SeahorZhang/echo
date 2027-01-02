<script setup>
import { Icon } from '@iconify/vue';
import { AnimatePresence, motion } from 'motion-v';
import {
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui';
import { computed, ref, watch } from 'vue';
import { useDevices } from '../stores/devices';

const { state, respondPairing } = useDevices();

const current = computed(() => state.pairRequests[0] ?? null);
const queued = computed(() => Math.max(state.pairRequests.length - 1, 0));
const busy = ref(false);
const visible = ref(false);
const displayed = ref(null);

watch(
  current,
  (request) => {
    if (request) {
      displayed.value = request;
      visible.value = true;
    } else {
      visible.value = false;
    }
  },
  { immediate: true, flush: 'sync' },
);

function clearDisplayed() {
  if (!visible.value) {
    displayed.value = null;
  }
}

async function respond(allow) {
  const request = current.value;
  if (!request || busy.value) {
    return;
  }
  busy.value = true;
  try {
    await respondPairing(request, allow);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <DialogRoot :open="visible">
    <DialogPortal>
      <AnimatePresence>
        <DialogOverlay v-if="visible" key="pair-overlay" force-mount as-child>
          <motion.div
            class="fixed inset-0 z-[60] bg-black/45 backdrop-blur-sm"
            :initial="{ opacity: 0 }"
            :animate="{ opacity: 1 }"
            :exit="{ opacity: 0 }"
            :transition="{ duration: 0.2 }"
          />
        </DialogOverlay>
      </AnimatePresence>

      <AnimatePresence :on-exit-complete="clearDisplayed">
        <DialogContent
          v-if="visible"
          key="pair-dialog"
          force-mount
          as-child
          @pointer-down-outside.prevent
          @escape-key-down.prevent
        >
          <motion.div
            class="fixed top-1/2 left-1/2 z-[60] w-[calc(100%-3rem)] max-w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line bg-surface p-5 shadow-2xl outline-none"
            data-pair-dialog
            :initial="{ opacity: 0, scale: 0.96, y: 12 }"
            :animate="{ opacity: 1, scale: 1, y: 0 }"
            :exit="{ opacity: 0, scale: 0.96, y: 8 }"
            :transition="{ type: 'spring', stiffness: 420, damping: 32 }"
          >
            <div class="flex items-center gap-3">
              <span
                class="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent"
              >
                <Icon icon="lucide:smartphone" class="h-5 w-5" />
              </span>
              <div class="min-w-0">
                <DialogTitle class="text-sm font-semibold tracking-tight">
                  允许这台手机连接？
                </DialogTitle>
                <DialogDescription class="mt-0.5 text-[11px] text-muted">
                  {{ displayed?.name }} 请求连接到 Echo
                </DialogDescription>
              </div>
            </div>

            <div class="mt-4 rounded-xl border border-line bg-canvas/60 px-3.5 py-2.5 text-[11px]">
              <div class="flex items-center justify-between gap-3">
                <span class="text-muted">手机</span>
                <span class="truncate font-medium">{{ displayed?.name }}</span>
              </div>
              <div v-if="displayed?.os" class="mt-1.5 flex items-center justify-between gap-3">
                <span class="text-muted">系统</span>
                <span class="truncate">{{ displayed?.os }}</span>
              </div>
              <div class="mt-1.5 flex items-center justify-between gap-3">
                <span class="text-muted">局域网地址</span>
                <span class="truncate font-mono">{{ displayed?.address || '—' }}</span>
              </div>
            </div>

            <p class="mt-3 text-[11px] leading-relaxed text-muted">
              确认是身边的手机后点击「允许并连接」，配对成功后会自动记住这台手机，下次无需再次确认。
            </p>
            <p v-if="queued > 0" class="mt-1 text-[11px] text-muted">
              后面还有 {{ queued }} 个请求
            </p>

            <div class="mt-4 flex justify-end gap-2">
              <button
                type="button"
                class="btn-secondary h-8 px-3 text-xs"
                :disabled="busy"
                @click="respond(false)"
              >
                拒绝
              </button>
              <button
                type="button"
                class="btn-primary h-8 px-3 text-xs"
                :disabled="busy"
                @click="respond(true)"
              >
                允许并连接
              </button>
            </div>
          </motion.div>
        </DialogContent>
      </AnimatePresence>
    </DialogPortal>
  </DialogRoot>
</template>
