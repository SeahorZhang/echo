<script setup>
import { Icon } from '@iconify/vue';
import AppPicker from './AppPicker.vue';
import CastStage from './CastStage.vue';
import { useDevices } from '../stores/devices';

defineEmits(['add']);

const { state, selectedDevice, refreshScrcpy } = useDevices();
</script>

<template>
  <section v-if="state.devices.length" class="flex h-full min-h-0 flex-col gap-3">
    <CastStage v-if="selectedDevice" :device="selectedDevice" class="shrink-0" />
    <div
      v-if="state.scrcpy?.available === false"
      class="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300"
    >
      <Icon icon="lucide:triangle-alert" class="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div class="min-w-0 flex-1">
        视频画面由内置 scrcpy 提供：{{
          state.scrcpy.error || '未找到内置 scrcpy / adb'
        }}。应用已自带 scrcpy 与 adb，无需单独安装；请确认安装包完整（开发环境执行 pnpm
        bundle:scrcpy），并确保手机已开启 USB 调试或无线调试。
      </div>
      <button
        type="button"
        class="btn-secondary h-7 shrink-0 px-2.5 text-[11px]"
        @click="refreshScrcpy"
      >
        重新检测
      </button>
    </div>
    <AppPicker v-if="selectedDevice" :device="selectedDevice" />
  </section>

  <section
    v-else
    class="flex h-full flex-col items-center justify-center rounded-2xl border border-dashed border-line bg-surface/60 px-6 text-center"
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
