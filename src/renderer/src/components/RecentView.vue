<script setup>
import { Icon } from '@iconify/vue';
import { useDevices } from '../stores/devices';

const emit = defineEmits(['open-devices']);

const { state, reconnect } = useDevices();

function handleReconnect(item) {
  reconnect(item);
  emit('open-devices');
}

const appNames = (item) =>
  item.apps?.length ? item.apps.map((app) => app.name).join('、') : '未选择 App';
</script>

<template>
  <section class="h-full overflow-y-auto">
    <ul class="space-y-2.5">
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
  </section>
</template>
