<script setup>
import { Icon } from '@iconify/vue';
import { useDevices } from '../stores/devices';
import AppScrollArea from './AppScrollArea.vue';

defineProps({
  appVersion: {
    type: String,
    default: '',
  },
});

function openAbout() {
  window.echo?.app?.openAbout?.();
}

const { state, revokePairedDevice } = useDevices();

function handleRevoke(device) {
  revokePairedDevice(device);
}
</script>

<template>
  <section class="flex h-full flex-col">
    <AppScrollArea class="min-h-0 flex-1" viewport-class="pr-1 pb-4">
      <div class="rounded-2xl border border-line bg-surface p-5">
        <div class="flex items-center justify-between gap-2">
          <h2 class="text-sm font-semibold">已配对设备</h2>
          <span v-if="state.pairedDevices.length" class="chip bg-canvas text-muted">
            {{ state.pairedDevices.length }} 台
          </span>
        </div>
        <p class="mt-1.5 text-xs leading-relaxed text-muted">
          允许连接过的手机令牌会保存在本机；撤销后该手机下次连接需要在电脑端重新确认配对。
        </p>
        <ul v-if="state.pairedDevices.length" class="mt-3 space-y-2">
          <li
            v-for="item in state.pairedDevices"
            :key="item.deviceId"
            class="flex items-center justify-between gap-3 rounded-xl border border-line px-3 py-2"
          >
            <div class="flex min-w-0 items-center gap-2.5">
              <span
                class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-canvas text-muted"
              >
                <Icon icon="lucide:smartphone" class="h-4 w-4" />
              </span>
              <div class="min-w-0">
                <p class="truncate text-xs font-medium">{{ item.name }}</p>
                <p class="mt-0.5 truncate text-[11px] text-muted">
                  {{ item.os || 'Android 手机' }}{{ item.address ? ` · ${item.address}` : '' }}
                </p>
              </div>
            </div>
            <button
              type="button"
              class="inline-flex h-7 shrink-0 items-center rounded-lg px-2.5 text-[11px] font-medium text-muted transition hover:bg-red-500/10 hover:text-red-600 dark:hover:bg-red-500/15 dark:hover:text-red-400"
              :aria-label="`撤销 ${item.name} 的配对`"
              @click="handleRevoke(item)"
            >
              撤销配对
            </button>
          </li>
        </ul>
        <p
          v-else
          class="mt-2 rounded-xl border border-dashed border-line px-3 py-3 text-center text-[11px] text-muted"
        >
          暂无已配对设备
        </p>
      </div>
    </AppScrollArea>

    <button
      v-if="appVersion"
      type="button"
      class="shrink-0 self-center pt-2 pb-0 font-mono text-[11px] text-muted/70 transition hover:text-muted"
      @click="openAbout"
    >
      v{{ appVersion }}
    </button>
  </section>
</template>
