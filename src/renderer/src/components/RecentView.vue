<script setup>
import { Icon } from '@iconify/vue';
import { ref, watch } from 'vue';
import { useDevices } from '../stores/devices';
import AppScrollArea from './AppScrollArea.vue';

const emit = defineEmits(['open-devices']);

const { state, reconnect } = useDevices();

// 正在等待重连上线的记录：保持留在最近投屏列表展示「重连中…」，上线后再切到投屏页
const pendingOpen = ref(null);

function handleReconnect(item) {
  const key = item.id ?? item.name;
  const existing = item.id
    ? state.devices.find((device) => device.id === item.id)
    : state.devices.find((device) => device.name === item.name);
  reconnect(item);
  if (existing) {
    emit('open-devices');
    return;
  }
  if (state.reconnecting[key]) {
    pendingOpen.value = item;
  }
}

watch(
  () => state.devices.map((device) => `${device.id}@${device.address ?? ''}`).join('|'),
  () => {
    const item = pendingOpen.value;
    if (!item) {
      return;
    }
    const online = state.devices.some(
      (device) => (item.id && device.id === item.id) || (item.host && device.address === item.host),
    );
    if (online) {
      pendingOpen.value = null;
      emit('open-devices');
    }
  },
);

const appNames = (item) =>
  item.apps?.length ? item.apps.map((app) => app.name).join('、') : '未选择 App';
</script>

<template>
  <AppScrollArea class="h-full" viewport-class="pr-1">
    <ul v-if="state.recent.length" class="space-y-2.5">
      <li
        v-for="item in state.recent"
        :key="item.id ?? item.name"
        class="flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-4 py-3"
      >
        <div class="flex min-w-0 items-center gap-3">
          <img
            v-if="item.apps?.[0]?.icon"
            :src="item.apps[0].icon"
            alt=""
            class="h-9 w-9 shrink-0 rounded-xl object-cover"
          />
          <span
            v-else
            class="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-linear-to-br text-xs font-bold text-white"
            :class="item.apps?.[0]?.tone ?? 'from-slate-500 to-slate-700'"
          >
            {{ item.apps?.[0]?.name.slice(0, 1) ?? '—' }}
          </span>
          <div class="min-w-0">
            <p class="truncate text-xs font-semibold">
              {{ appNames(item) }}
              <span class="ml-1 font-normal text-muted">· {{ item.name }}</span>
            </p>
            <p class="mt-1 flex items-center gap-1.5 text-[11px] text-muted">
              <span>{{ item.os }}</span>
              <span class="h-1 w-1 rounded-full bg-muted/60"></span>
              <span class="inline-flex items-center gap-1">
                <Icon
                  :icon="item.connection === 'usb' ? 'lucide:usb' : 'lucide:wifi'"
                  class="h-3 w-3"
                />
                {{ item.connection === 'usb' ? 'USB' : 'Wi-Fi' }}
              </span>
              <span class="h-1 w-1 rounded-full bg-muted/60"></span>
              <span>{{ item.time }}</span>
            </p>
          </div>
        </div>
        <button
          type="button"
          class="btn-secondary h-7 px-2.5 text-[11px]"
          :disabled="!!state.reconnecting[item.id ?? item.name]"
          @click="handleReconnect(item)"
        >
          <Icon
            v-if="state.reconnecting[item.id ?? item.name]"
            icon="lucide:loader-circle"
            class="h-3 w-3 animate-spin"
          />
          {{ state.reconnecting[item.id ?? item.name] ? '重连中…' : '重新投屏' }}
        </button>
      </li>
    </ul>

    <!-- 暂无记录时的空状态 -->
    <div
      v-else
      class="flex min-h-full flex-col items-center justify-center rounded-2xl border border-dashed border-line bg-surface/60 px-6 py-16 text-center"
    >
      <div class="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-accent/10 text-accent">
        <Icon icon="lucide:history" class="h-7 w-7" />
      </div>
      <h3 class="mt-4 text-sm font-semibold">还没有最近投屏</h3>
      <p class="mx-auto mt-1.5 max-w-xs text-xs leading-relaxed text-muted">
        投屏过的 App 会记录在这里，下次可以一键重新连接并恢复投屏。
      </p>
      <button type="button" class="btn-primary mt-5" @click="emit('open-devices')">去投屏</button>
    </div>
  </AppScrollArea>
</template>
