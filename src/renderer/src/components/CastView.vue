<script setup>
import { Icon } from '@iconify/vue';
import AppPicker from './AppPicker.vue';
import CastStage from './CastStage.vue';
import { useDevices } from '../stores/devices';

defineEmits(['add']);

const { state, selectedDevice } = useDevices();
</script>

<template>
  <section v-if="state.devices.length" class="flex h-full min-h-0 flex-col gap-3">
    <CastStage v-if="selectedDevice" :device="selectedDevice" class="shrink-0" />
    <AppPicker v-if="selectedDevice" :device="selectedDevice" />
  </section>

  <section
    v-else
    class="rounded-2xl border border-dashed border-line bg-surface/60 px-6 py-16 text-center"
  >
    <div class="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-accent/10 text-accent">
      <Icon icon="lucide:cast" class="h-7 w-7" />
    </div>
    <h3 class="mt-4 text-sm font-semibold">还没有可投屏的手机</h3>
    <p class="mx-auto mt-1.5 max-w-xs text-xs leading-relaxed text-muted">
      在手机端打开 Echo App，扫描二维码或确保与电脑处于同一
      Wi-Fi，连接后即可在电脑上选择并投屏手机里的 App。
    </p>
    <button type="button" class="btn-primary mt-5" @click="$emit('add')">连接手机开始投屏</button>
  </section>
</template>
