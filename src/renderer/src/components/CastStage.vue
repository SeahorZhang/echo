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

const { state, runAction, toggleApp, startScrcpy, stopScrcpy, disconnect } = useDevices();

function handleDisconnect() {
  disconnect(props.device);
}

// 当前设备的 scrcpy 画面会话（每个投屏 App 一个虚拟屏幕窗口，按 deviceId 过滤）
const deviceSessions = computed(() =>
  Object.values(state.scrcpy?.sessions ?? {}).filter(
    (session) => session.deviceId === props.device.id,
  ),
);
const runningSessions = computed(() =>
  deviceSessions.value.filter((session) => session.status === 'running'),
);
const startingSessions = computed(() =>
  deviceSessions.value.filter((session) => session.status === 'starting'),
);
const errorSession = computed(
  () => deviceSessions.value.find((session) => session.status === 'error') ?? null,
);
const scrcpyActive = computed(
  () => startingSessions.value.length > 0 || runningSessions.value.length > 0,
);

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
      <span
        v-if="device.via === 'adb'"
        class="chip bg-accent/10 text-accent"
        title="Echo App 已退后台，设备通过无线调试（ADB）保持在线"
      >
        ADB 保活
      </span>

      <!-- 当前连接方式（只展示实际使用的一种） -->
      <span class="inline-flex items-center gap-1 font-medium text-accent">
        <Icon :icon="device.connection === 'usb' ? 'lucide:usb' : 'lucide:wifi'" class="h-3 w-3" />
        {{ device.connection === 'usb' ? 'USB 连接' : 'Wi-Fi 连接' }}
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
        <span class="mx-0.5 h-4 w-px bg-line"></span>
        <AppTooltip text="断开与这台手机的连接">
          <button
            type="button"
            class="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-muted transition hover:bg-red-500/10 hover:text-red-600 dark:hover:bg-red-500/15 dark:hover:text-red-400"
            aria-label="断开连接"
            @click="handleDisconnect"
          >
            <Icon icon="lucide:unplug" class="h-3.5 w-3.5" />
            断开连接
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
          <img
            v-if="app.icon"
            :src="app.icon"
            alt=""
            class="h-5 w-5 shrink-0 rounded-md object-cover"
          />
          <span
            v-else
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

    <!-- 视频画面：由 scrcpy 提供独立窗口，随投屏状态自动启动 / 关闭 -->
    <div
      class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-line/70 pt-2 text-[11px] text-muted"
    >
      <Icon icon="lucide:monitor-play" class="h-3.5 w-3.5 shrink-0" />
      <span class="font-medium text-[#16181d] dark:text-[#e8ecf3]">画面连接</span>
      <span class="rounded bg-accent/10 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
        scrcpy
      </span>

      <span
        v-if="startingSessions.length"
        class="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400"
      >
        <Icon icon="lucide:loader-circle" class="h-3 w-3 animate-spin" />
        正在创建虚拟屏幕并打开 scrcpy 窗口…
      </span>
      <span
        v-else-if="runningSessions.length"
        class="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400"
      >
        <span class="h-1.5 w-1.5 rounded-full bg-emerald-500"></span>
        已打开 {{ runningSessions.length }} 个虚拟屏幕窗口
      </span>
      <span v-else-if="errorSession" class="text-amber-600 dark:text-amber-400">
        {{ errorSession.error || 'scrcpy 启动失败' }}
      </span>
      <span
        v-else-if="state.scrcpy?.available === false"
        class="text-amber-600 dark:text-amber-400"
      >
        {{ state.scrcpy.error || '未找到内置 scrcpy / adb' }}
      </span>
      <span v-else-if="device.casting.length">scrcpy 窗口已关闭，可点击「打开窗口」重新打开</span>
      <span v-else>选择 App 后自动为每个 App 创建虚拟屏幕窗口</span>

      <div class="ml-auto flex shrink-0 items-center gap-1">
        <button
          v-if="!scrcpyActive"
          type="button"
          class="btn-secondary h-7 px-2.5 text-[11px]"
          @click="startScrcpy(device)"
        >
          打开窗口
        </button>
        <button
          v-if="deviceSessions.length"
          type="button"
          class="btn-secondary h-7 px-2.5 text-[11px]"
          @click="stopScrcpy(device)"
        >
          关闭窗口
        </button>
      </div>
    </div>
  </article>
</template>
