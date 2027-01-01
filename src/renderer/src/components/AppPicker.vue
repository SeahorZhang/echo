<script setup>
import { Icon } from '@iconify/vue';
import { motion } from 'motion-v';
import {
  ScrollAreaCorner,
  ScrollAreaRoot,
  ScrollAreaScrollbar,
  ScrollAreaThumb,
  ScrollAreaViewport,
} from 'reka-ui';
import { useDevices } from '../stores/devices';

defineProps({
  device: {
    type: Object,
    required: true,
  },
});

const { state, filteredApps, toggleApp } = useDevices();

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

    <ScrollAreaRoot
      v-if="device.apps.length && filteredApps.length"
      type="auto"
      class="mt-3 min-h-0 flex-1 overflow-hidden"
    >
      <ScrollAreaViewport class="h-full w-full px-4">
        <div class="grid grid-cols-3 content-start gap-2.5 min-[900px]:grid-cols-6">
          <motion.button
            v-for="(app, index) in filteredApps"
            :key="app.id"
            type="button"
            class="flex flex-col items-center gap-1.5 rounded-xl border px-2 py-3 transition"
            :class="
              isCasting(device, app)
                ? 'border-accent/60 bg-accent/[0.06] ring-2 ring-accent/25'
                : 'border-line bg-surface hover:border-accent/40'
            "
            :initial="{ opacity: 0, scale: 0.9 }"
            :animate="{ opacity: 1, scale: 1 }"
            :transition="{ duration: 0.18, delay: Math.min(index * 0.02, 0.2) }"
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
          </motion.button>
        </div>
      </ScrollAreaViewport>

      <ScrollAreaScrollbar
        orientation="vertical"
        class="flex w-2 touch-none p-0.5 transition-opacity select-none data-[state=hidden]:opacity-0"
      >
        <ScrollAreaThumb
          class="relative flex-1 rounded-full bg-muted/35 transition-colors hover:bg-muted/60"
        />
      </ScrollAreaScrollbar>
      <ScrollAreaCorner />
    </ScrollAreaRoot>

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
