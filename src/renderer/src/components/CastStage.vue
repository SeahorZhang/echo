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
  selectable: {
    type: Boolean,
    default: false,
  },
  active: {
    type: Boolean,
    default: false,
  },
});

const emit = defineEmits(['select']);

const {
  state,
  toggleApp,
  startScrcpy,
  stopScrcpy,
  disconnect,
  setScrcpyAlwaysOnTop,
  needsWirelessDebugging,
  openWirelessGuide,
} = useDevices();

function handleDisconnect() {
  disconnect(props.device);
}

// 多设备卡片可点击切换当前投屏手机；卡片内的按钮保持自己的操作语义
function handleCardClick(event) {
  if (!props.selectable || event.target?.closest?.('button')) {
    return;
  }
  emit('select');
}

const orDash = (value) => value ?? '—';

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
const scrcpyActive = computed(
  () => startingSessions.value.length > 0 || runningSessions.value.length > 0,
);
// 仅在投屏进行时展示实时编码帧率与链路延迟，空闲时不占顶行空间
const streamMetrics = computed(() => {
  if (!props.device.casting.length && !scrcpyActive.value) {
    return '';
  }
  const parts = [];
  if (props.device.fps != null) {
    parts.push(`${props.device.fps} fps`);
  }
  if (props.device.latency) {
    parts.push(props.device.latency);
  }
  return parts.join(' · ');
});

// 正在投屏的 App（按主进程推送的 casting id 关联手机上报的 App 信息）
const castingApps = computed(() =>
  props.device.casting.map((id) => props.device.apps.find((app) => app.id === id)).filter(Boolean),
);

// 连接方式悬停提示中展示网络信息（当前地址与端口）
const networkTooltip = computed(() => {
  const address = String(props.device.address ?? '').trim();
  const endpoint = address ? (props.device.port ? `${address}:${props.device.port}` : address) : '';
  if (props.device.connection === 'usb') {
    return endpoint ? `USB 连接 · ${endpoint}` : 'USB 连接';
  }
  return endpoint ? `Wi-Fi · ${endpoint}` : 'Wi-Fi 连接';
});

// Echo App 在线但无线调试未开启：投屏前提前提示，点击可查看开启步骤
const adbNeedsWirelessDebugging = computed(() => needsWirelessDebugging(props.device));
</script>

<template>
  <article
    class="rounded-2xl border border-line bg-surface px-4 py-3 transition"
    :class="[
      selectable ? 'cursor-pointer hover:border-accent/40' : '',
      active ? 'border-accent/60 ring-2 ring-accent/15' : '',
    ]"
    :aria-current="selectable && active ? 'true' : undefined"
    @click="handleCardClick"
  >
    <!-- 顶行：左侧连接信息可独立换行，右侧断开按钮固定并垂直居中 -->
    <div class="flex items-center justify-between gap-3 text-[11px] text-muted">
      <div class="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span v-if="device.os" class="font-medium text-[#16181d] dark:text-[#e8ecf3]">
          {{ device.os }}
        </span>
        <span v-if="device.os" class="h-1 w-1 rounded-full bg-muted/60"></span>

        <AppTooltip :text="networkTooltip">
          <span data-network-status class="inline-flex items-center gap-1 font-medium text-accent">
            <Icon
              :icon="device.connection === 'usb' ? 'lucide:usb' : 'lucide:wifi'"
              class="h-3 w-3"
            />
            {{ device.connection === 'usb' ? 'USB 连接' : 'Wi-Fi 连接' }}
          </span>
        </AppTooltip>
        <button
          v-if="adbNeedsWirelessDebugging"
          type="button"
          class="chip bg-amber-500/10 text-amber-600 transition hover:bg-amber-500/20 dark:text-amber-400"
          title="点击查看开启无线调试的步骤"
          @click.stop="openWirelessGuide(device)"
        >
          <Icon icon="lucide:triangle-alert" class="h-3 w-3" />
          未开启无线调试
        </button>
        <span
          v-if="device.phoneAppUpdating"
          class="chip bg-accent/10 text-accent"
          title="正在通过 ADB 更新手机端 App"
        >
          <Icon icon="lucide:loader-circle" class="h-3 w-3 animate-spin" />
          更新手机 App
        </span>
        <span
          v-if="device.status === 'connecting'"
          class="chip bg-amber-500/10 text-amber-600 dark:text-amber-400"
        >
          <Icon icon="lucide:loader-circle" class="h-3 w-3 animate-spin" />
          连接中
        </span>

        <span
          data-battery
          class="inline-flex items-center gap-1"
          :title="device.charging ? '正在充电' : '电池电量'"
        >
          <Icon
            :icon="device.charging ? 'lucide:battery-charging' : 'lucide:battery-medium'"
            class="h-3 w-3"
            :class="device.charging ? 'text-accent' : ''"
          />
          {{ orDash(device.battery != null ? `${device.battery}%` : null) }}
        </span>
        <span title="分辨率">{{ orDash(device.resolution) }}</span>
        <span
          v-if="streamMetrics"
          data-stream-metrics
          class="inline-flex items-center gap-1"
          title="投屏编码帧率 · 链路延迟"
        >
          <Icon icon="lucide:activity" class="h-3 w-3" />
          {{ streamMetrics }}
        </span>
      </div>

      <AppTooltip text="断开与这台手机的连接">
        <button
          type="button"
          class="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-muted transition hover:bg-red-500/10 hover:text-red-600 dark:hover:bg-red-500/15 dark:hover:text-red-400"
          aria-label="断开连接"
          @click="handleDisconnect"
        >
          <Icon icon="lucide:unplug" class="h-3.5 w-3.5" />
          断开连接
        </button>
      </AppTooltip>
    </div>

    <!-- 投屏状态：紧凑单行，App 胶囊可自动换行 -->
    <div
      v-if="device.status !== 'connected' || device.casting.length"
      class="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-t border-line/70 pt-2.5 text-[11px]"
    >
      <span
        v-if="device.status !== 'connected'"
        class="inline-flex shrink-0 items-center gap-1.5 font-medium text-amber-600 dark:text-amber-400"
      >
        <Icon icon="lucide:loader-circle" class="h-3.5 w-3.5 animate-spin" />
        正在连接手机
      </span>
      <span v-else class="inline-flex shrink-0 items-center gap-1.5 font-medium text-accent">
        <span class="h-1.5 w-1.5 rounded-full bg-accent"></span>
        正在投屏
      </span>

      <div v-if="castingApps.length" class="flex min-w-0 flex-auto flex-wrap items-center gap-1.5">
        <!-- 仅做入场动画：退场由 v-for 直接移除节点，避免 AnimatePresence 残留 -->
        <motion.span
          v-for="app in castingApps"
          :key="app.id"
          class="inline-flex max-w-full min-w-0 items-center gap-1 rounded-full border border-accent/15 bg-accent/[0.06] py-0.5 pr-1 pl-1 text-[11px] font-medium"
          :initial="{ opacity: 0, scale: 0.8 }"
          :animate="{ opacity: 1, scale: 1 }"
          :transition="{ type: 'spring', stiffness: 500, damping: 30 }"
        >
          <img
            v-if="app.icon"
            :src="app.icon"
            alt=""
            class="h-5 w-5 shrink-0 rounded-full object-cover"
          />
          <span
            v-else
            class="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-linear-to-br text-[10px] font-bold text-white"
            :class="app.tone"
          >
            {{ app.name.slice(0, 1) }}
          </span>
          <span class="max-w-32 truncate">{{ app.name }}</span>
          <AppTooltip :text="`断开「${app.name}」投屏`">
            <button
              type="button"
              class="grid h-4 w-4 shrink-0 place-items-center rounded-full text-muted transition hover:bg-red-500/10 hover:text-red-500 dark:hover:bg-red-500/15 dark:hover:text-red-400"
              :aria-label="`断开「${app.name}」投屏`"
              @click="toggleApp(app)"
            >
              <Icon icon="lucide:x" class="h-2.5 w-2.5" />
            </button>
          </AppTooltip>
        </motion.span>
      </div>

      <!-- scrcpy 窗口：正常时只保留操作按钮，异常时才展示状态文字 -->
      <div
        v-if="device.status === 'connected' && device.casting.length"
        class="ml-auto flex shrink-0 items-center gap-1.5"
      >
        <span
          v-if="startingSessions.length"
          class="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400"
        >
          <Icon icon="lucide:loader-circle" class="h-3 w-3 animate-spin" />
          打开中…
        </span>
        <span
          v-else-if="state.scrcpy?.available === false"
          class="max-w-44 truncate text-amber-600 dark:text-amber-400"
          :title="state.scrcpy.error || '未找到内置 scrcpy / adb'"
        >
          {{ state.scrcpy.error || '未找到内置 scrcpy / adb' }}
        </span>

        <button
          v-if="state.scrcpy?.available !== false"
          type="button"
          class="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-1.5 text-[11px] font-medium transition"
          :class="
            state.scrcpy?.alwaysOnTop === true
              ? 'border-accent/40 bg-accent/10 text-accent'
              : 'border-line bg-surface text-muted hover:bg-black/[0.03] hover:text-[#16181d] dark:hover:bg-white/[0.06] dark:hover:text-[#e8ecf3]'
          "
          :aria-label="state.scrcpy?.alwaysOnTop === true ? '取消投屏窗口置顶' : '置顶投屏窗口'"
          :aria-pressed="state.scrcpy?.alwaysOnTop === true"
          :title="
            state.scrcpy?.alwaysOnTop === true
              ? '投屏窗口置顶（重新打开投屏后生效）'
              : '投屏窗口不置顶（重新打开投屏后生效）'
          "
          @click="setScrcpyAlwaysOnTop(state.scrcpy?.alwaysOnTop !== true)"
        >
          <Icon
            icon="lucide:pin"
            class="h-3 w-3 shrink-0"
            :class="state.scrcpy?.alwaysOnTop === true ? 'fill-current' : ''"
          />
          置顶
        </button>

        <button
          v-if="state.scrcpy?.available !== false"
          type="button"
          class="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-line bg-surface px-2 text-[11px] font-medium text-muted transition hover:bg-black/[0.03] hover:text-[#16181d] dark:hover:bg-white/[0.06] dark:hover:text-[#e8ecf3]"
          @click="scrcpyActive ? stopScrcpy(device) : startScrcpy(device)"
        >
          <Icon
            :icon="scrcpyActive ? 'lucide:x' : 'lucide:monitor-play'"
            class="h-3 w-3 shrink-0"
          />
          {{ scrcpyActive ? '关闭窗口' : '打开窗口' }}
        </button>
      </div>
    </div>
  </article>
</template>
