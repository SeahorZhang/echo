<script setup>
import { Icon } from '@iconify/vue';
import { motion } from 'motion-v';
import AppScrollArea from './AppScrollArea.vue';
import { useDevices } from '../stores/devices';

defineProps({
  device: {
    type: Object,
    required: true,
  },
});

const { state, filteredApps, isPinned, togglePin, toggleApp, sendAppToDesktop } = useDevices();

const isCasting = (device, app) => device.casting?.includes(app.id);
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col rounded-2xl border border-line bg-surface py-4">
    <div class="flex flex-wrap items-center justify-between gap-3 px-4">
      <div>
        <h2 class="text-base font-semibold tracking-tight">选择要投屏的 App</h2>
        <p class="mt-0.5 text-[11px] text-muted">点击 App 开始或停止投屏，可同时投屏多个 App</p>
      </div>

      <div class="flex shrink-0 items-center gap-3">
        <span class="text-[11px] text-muted">
          已投屏 {{ device.casting.length }} 个 ·
          {{
            state.keyword.trim()
              ? `找到 ${filteredApps.length} 个 App`
              : `共 ${filteredApps.length} 个 App`
          }}
        </span>
        <label class="relative">
          <span class="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted">
            <Icon icon="lucide:search" class="h-3.5 w-3.5" />
          </span>
          <input
            v-model="state.keyword"
            type="search"
            placeholder="搜索 App 名称或包名"
            class="h-8 w-44 rounded-lg border border-line bg-surface pr-3 pl-8 text-xs transition outline-none placeholder:text-muted focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
          />
        </label>
      </div>
    </div>

    <AppScrollArea
      v-if="device.apps.length && filteredApps.length"
      type="auto"
      class="mt-3 min-h-0 flex-1"
      viewport-class="px-4"
    >
      <div class="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] content-start gap-2">
        <motion.div
          v-for="(app, index) in filteredApps"
          :key="app.id"
          class="group relative"
          :initial="{ opacity: 0, scale: 0.9 }"
          :animate="{ opacity: 1, scale: 1 }"
          :transition="{ duration: 0.18, delay: Math.min(index * 0.02, 0.2) }"
        >
          <button
            type="button"
            data-app-button
            class="flex w-full flex-col items-center gap-1.5 rounded-xl border px-1.5 py-3 transition"
            :class="
              isCasting(device, app)
                ? 'border-accent/60 bg-accent/[0.06] ring-2 ring-accent/25'
                : 'border-line bg-surface hover:border-accent/40'
            "
            @click="toggleApp(app)"
          >
            <img
              v-if="app.icon"
              :src="app.icon"
              alt=""
              class="h-10 w-10 shrink-0 rounded-xl object-cover shadow-sm"
            />
            <span
              v-else
              class="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-linear-to-br text-base font-bold text-white shadow-sm"
              :class="app.tone"
            >
              {{ app.name.slice(0, 1) }}
            </span>
            <span
              class="w-full truncate text-center text-xs font-medium"
              :class="isCasting(device, app) ? 'text-accent' : ''"
            >
              {{ app.name }}
            </span>
          </button>
          <button
            type="button"
            data-desktop-button
            class="absolute top-1.5 left-1.5 grid h-5 w-5 place-items-center rounded-md border border-line/70 bg-surface/95 shadow-sm transition hover:border-accent/50 hover:text-accent focus-visible:opacity-100 disabled:pointer-events-none"
            :class="
              state.sendingDesktop[`${device.id}::${app.id}`]
                ? 'text-accent opacity-100'
                : 'text-muted opacity-0 group-hover:opacity-100'
            "
            :disabled="Boolean(state.sendingDesktop[`${device.id}::${app.id}`])"
            :aria-label="`发送「${app.name}」到桌面`"
            title="选择保存位置（默认桌面，点击快捷方式自动打开投屏）"
            @click.stop="sendAppToDesktop(app)"
          >
            <Icon
              :icon="
                state.sendingDesktop[`${device.id}::${app.id}`]
                  ? 'lucide:loader-circle'
                  : 'lucide:monitor-up'
              "
              class="h-3 w-3"
              :class="state.sendingDesktop[`${device.id}::${app.id}`] ? 'animate-spin' : ''"
            />
          </button>
          <button
            type="button"
            data-pin-button
            class="absolute top-1.5 right-1.5 grid h-5 w-5 place-items-center rounded-md border border-line/70 bg-surface/95 shadow-sm transition hover:border-accent/50 hover:text-accent focus-visible:opacity-100"
            :class="
              isPinned(app.id, device.id)
                ? 'text-accent opacity-100'
                : 'text-muted opacity-0 group-hover:opacity-100'
            "
            :aria-label="
              isPinned(app.id, device.id) ? `取消置顶「${app.name}」` : `置顶「${app.name}」`
            "
            :aria-pressed="isPinned(app.id, device.id)"
            :title="isPinned(app.id, device.id) ? '取消置顶' : '置顶'"
            @click.stop="togglePin(app)"
          >
            <Icon
              icon="lucide:pin"
              class="h-3 w-3"
              :class="isPinned(app.id, device.id) ? 'fill-current' : ''"
            />
          </button>
        </motion.div>
      </div>
    </AppScrollArea>

    <div
      v-else-if="device.apps.length"
      class="mx-4 mt-3 rounded-xl border border-dashed border-line px-6 py-10 text-center text-xs text-muted"
    >
      没有找到与「{{ state.keyword.trim() }}」匹配的 App
    </div>

    <div
      v-else
      class="mx-4 mt-3 rounded-xl border border-dashed border-line px-6 py-10 text-center text-xs leading-relaxed text-muted"
    >
      等待手机端提供已安装的 App 列表
      <br />
      手机完成连接后会自动上报，届时即可在这里点选要投屏的 App
    </div>
  </div>
</template>
