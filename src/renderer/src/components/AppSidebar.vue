<script setup>
import { Icon } from '@iconify/vue';
import {
  SelectContent,
  SelectIcon,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectViewport,
} from 'reka-ui';
import { computed } from 'vue';
import appIcon from '../../../assets/img/icon.svg';
import AppTooltip from './AppTooltip.vue';
import UpdateCard from './UpdateCard.vue';
import { useDevices } from '../stores/devices';

const props = defineProps({
  view: {
    type: String,
    required: true,
  },
});

const emit = defineEmits(['update:view', 'add']);

const { state, selectedDevice, selectDevice } = useDevices();

// reka-ui 的 SelectValue 读取已注册选项的文本，选项未挂载时不会随设备改名刷新，这里直接取 store 中的名称
const selectedName = computed(() => selectedDevice.value?.name ?? '');

const navItems = [
  { id: 'devices', label: '投屏', icon: 'cast' },
  { id: 'apps', label: '手机 App 管理', icon: 'layout-grid' },
  { id: 'recent', label: '最近投屏', icon: 'history' },
  { id: 'settings', label: '设置', icon: 'settings' },
];

function pickDevice(id) {
  selectDevice(id);
  // 在手机 App 管理页切换手机时停留在当前页，其余页面保持原来的跳转投屏行为
  if (props.view !== 'apps') {
    emit('update:view', 'devices');
  }
}

const statusLabel = (device) => {
  if (device.status !== 'connected') {
    return '连接中…';
  }
  if (device.casting?.length) {
    return `投屏 ${device.casting.length} 个 App`;
  }
  return '已连接';
};

const statusMeta = (device) =>
  [statusLabel(device), device.battery != null ? `${device.battery}%` : '']
    .filter(Boolean)
    .join(' · ');
</script>

<template>
  <aside class="flex w-56 shrink-0 flex-col border-r border-line bg-surface px-3 py-4">
    <div class="flex items-center gap-2.5 px-2">
      <img :src="appIcon" alt="" class="h-9 w-9 shrink-0" />
      <div class="leading-tight">
        <p class="text-sm font-semibold tracking-tight">Echo</p>
        <p class="text-[11px] text-muted">App 投屏</p>
      </div>
    </div>

    <!-- 投屏手机下拉选择 + 添加手机 -->
    <div class="mt-5 flex items-center gap-1.5">
      <SelectRoot
        :model-value="state.selectedId ?? undefined"
        :disabled="!state.devices.length"
        @update:model-value="pickDevice"
      >
        <SelectTrigger
          aria-label="选择投屏手机"
          class="flex h-8 min-w-0 flex-1 items-center justify-between gap-1 rounded-lg border border-line bg-surface px-2 text-xs transition outline-none focus:border-accent/60 focus:ring-2 focus:ring-accent/20 disabled:pointer-events-none disabled:opacity-50 data-[placeholder]:text-muted"
        >
          <span class="flex min-w-0 items-center gap-1.5">
            <span
              v-if="selectedDevice"
              class="h-1.5 w-1.5 shrink-0 rounded-full"
              :class="selectedDevice.status === 'connected' ? 'bg-accent' : 'bg-amber-500'"
            ></span>
            <SelectValue class="truncate" placeholder="暂无手机">
              {{ selectedName || '暂无手机' }}
            </SelectValue>
          </span>
          <SelectIcon as-child>
            <Icon icon="lucide:chevron-down" class="h-3.5 w-3.5 shrink-0 text-muted" />
          </SelectIcon>
        </SelectTrigger>
        <SelectPortal>
          <SelectContent
            position="popper"
            :side-offset="4"
            class="z-50 overflow-hidden rounded-lg border border-line bg-surface p-1 shadow-lg"
            :style="{ minWidth: 'var(--reka-select-trigger-width)' }"
          >
            <SelectViewport class="max-h-60">
              <SelectItem
                v-for="device in state.devices"
                :key="device.id"
                :value="device.id"
                class="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs text-[#16181d] outline-none data-[highlighted]:bg-accent/10 data-[highlighted]:text-accent dark:text-[#e8ecf3]"
              >
                <span class="flex min-w-0 items-center gap-2">
                  <span
                    class="h-1.5 w-1.5 shrink-0 rounded-full"
                    :class="
                      device.status === 'connected'
                        ? device.casting?.length
                          ? 'bg-accent'
                          : 'bg-emerald-500'
                        : 'bg-amber-500'
                    "
                  ></span>
                  <span class="flex min-w-0 flex-col">
                    <SelectItemText class="truncate font-medium">{{ device.name }}</SelectItemText>
                    <span class="mt-0.5 truncate text-[10px] text-muted">
                      {{ statusMeta(device) }}
                    </span>
                  </span>
                </span>
                <SelectItemIndicator as-child>
                  <Icon icon="lucide:check" class="h-3 w-3 shrink-0 text-accent" />
                </SelectItemIndicator>
              </SelectItem>
            </SelectViewport>
          </SelectContent>
        </SelectPortal>
      </SelectRoot>

      <AppTooltip text="连接手机">
        <button
          type="button"
          class="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-dashed border-line text-muted transition hover:border-accent/50 hover:text-accent"
          aria-label="连接手机"
          @click="emit('add')"
        >
          <Icon icon="lucide:plus" class="h-3.5 w-3.5" />
        </button>
      </AppTooltip>
    </div>

    <nav class="mt-4 flex flex-col gap-1">
      <button
        v-for="item in navItems"
        :key="item.id"
        type="button"
        class="nav-item"
        :class="{ 'is-active': view === item.id }"
        @click="$emit('update:view', item.id)"
      >
        <Icon :icon="`lucide:${item.icon}`" class="h-4 w-4" />
        <span>{{ item.label }}</span>
      </button>
    </nav>

    <div class="mt-auto pt-3">
      <UpdateCard />
    </div>
  </aside>
</template>
