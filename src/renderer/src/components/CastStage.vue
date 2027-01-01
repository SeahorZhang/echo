<script setup>
import { Icon } from '@iconify/vue';
import { motion } from 'motion-v';
import { computed } from 'vue';
import AppTooltip from './AppTooltip.vue';
import { useDevices } from '../stores/devices';

const props = defineProps({
  device: {
    type: Object,
    required: true,
  },
});

const { runAction, toggleApp } = useDevices();

const stageLabel = computed(() => {
  if (props.device.status !== 'connected') return '正在连接手机';
  if (props.device.casting.length) return `正在投屏 ${props.device.casting.length} 个 App`;
  return '等待选择 App';
});

// 正在投屏的 App（按主进程推送的 casting id 关联手机上报的 App 信息）
const castingApps = computed(() =>
  props.device.casting.map((id) => props.device.apps.find((app) => app.id === id)).filter(Boolean),
);

const orDash = (value) => value ?? '—';
</script>

<template>
  <article class="rounded-2xl border border-line bg-surface px-4 py-3">
    <!-- 顶行：手机信息、连接状态与连接 / 投屏方式（次要信息集中在此） -->
    <div
      class="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-line/70 pb-2 text-[11px] text-muted"
    >
      <span class="font-medium text-[#16181d] dark:text-[#e8ecf3]">来自 {{ device.name }}</span>
      <span class="h-1 w-1 rounded-full bg-muted/60"></span>
      <span>{{ device.os }}</span>

      <span
        v-if="device.status === 'connecting'"
        class="chip bg-amber-500/10 text-amber-600 dark:text-amber-400"
      >
        <Icon icon="lucide:loader-circle" class="h-3 w-3 animate-spin" />
        连接中
      </span>
      <span v-else class="chip bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
        <span class="h-1.5 w-1.5 rounded-full bg-emerald-500"></span>
        已连接
      </span>

      <!-- 连接 / 投屏方式：当前使用的方式高亮 -->
      <span
        class="inline-flex items-center gap-1"
        :class="device.connection === 'usb' ? 'font-medium text-accent' : ''"
      >
        <Icon icon="lucide:usb" class="h-3 w-3" />
        USB 连接
      </span>
      <span
        class="inline-flex items-center gap-1"
        :class="device.connection === 'wifi' ? 'font-medium text-accent' : ''"
      >
        <Icon icon="lucide:wifi" class="h-3 w-3" />
        Wi-Fi 投屏
      </span>
      <span class="inline-flex items-center gap-1">
        <Icon icon="lucide:cast" class="h-3 w-3" />
        手机投屏
      </span>

      <span class="inline-flex items-center gap-1">
        <Icon icon="lucide:battery-medium" class="h-3 w-3" />
        {{ orDash(device.battery != null ? `${device.battery}%` : null) }}
      </span>
      <span>{{ orDash(device.latency) }}</span>
      <span>{{ orDash(device.resolution) }}</span>
      <span>{{ orDash(device.fps != null ? `${device.fps} fps` : null) }}</span>

      <div class="ml-auto flex shrink-0 items-center gap-0.5">
        <AppTooltip text="旋转画面">
          <button type="button" class="icon-btn" @click="runAction(device, 'rotate')">
            <Icon icon="lucide:rotate-cw" class="h-3.5 w-3.5" />
          </button>
        </AppTooltip>
        <AppTooltip text="截取画面">
          <button type="button" class="icon-btn" @click="runAction(device, 'shot')">
            <Icon icon="lucide:camera" class="h-3.5 w-3.5" />
          </button>
        </AppTooltip>
      </div>
    </div>

    <!-- 正在投屏的 App：每个 App 自带断开按钮 -->
    <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
      <p class="flex shrink-0 items-center gap-1.5 text-[11px] font-medium text-accent">
        <span class="h-1.5 w-1.5 rounded-full bg-accent"></span>
        {{ stageLabel }}
      </p>

      <div v-if="castingApps.length" class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <!-- 仅做入场动画：退场由 v-for 直接移除节点，避免 AnimatePresence 残留 -->
        <motion.span
          v-for="app in castingApps"
          :key="app.id"
          class="inline-flex items-center gap-1.5 rounded-lg border border-accent/20 bg-accent/[0.06] py-1 pr-1 pl-1 text-xs font-medium"
          :initial="{ opacity: 0, scale: 0.8 }"
          :animate="{ opacity: 1, scale: 1 }"
          :transition="{ type: 'spring', stiffness: 500, damping: 30 }"
        >
          <span
            class="grid h-5 w-5 shrink-0 place-items-center rounded-md bg-linear-to-br text-[10px] font-bold text-white"
            :class="app.tone"
          >
            {{ app.name.slice(0, 1) }}
          </span>
          {{ app.name }}
          <AppTooltip :text="`断开「${app.name}」投屏`">
            <button
              type="button"
              class="grid h-5 w-5 shrink-0 place-items-center rounded-md text-muted transition hover:bg-red-500/10 hover:text-red-500 dark:hover:bg-red-500/15 dark:hover:text-red-400"
              :aria-label="`断开「${app.name}」投屏`"
              @click="toggleApp(app)"
            >
              <Icon icon="lucide:x" class="h-3 w-3" />
            </button>
          </AppTooltip>
        </motion.span>
      </div>
      <p v-else class="min-w-0 flex-1 text-xs text-muted">
        {{
          device.status !== 'connected'
            ? '连接完成后可从下方选择要投屏的 App'
            : device.apps.length
              ? '未选择 App，从下方选择要投屏的 App'
              : '等待手机端提供已安装的 App 列表'
        }}
      </p>
    </div>
  </article>
</template>
