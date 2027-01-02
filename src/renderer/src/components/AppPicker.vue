<script setup>
import { Icon } from '@iconify/vue';
import { AnimatePresence, motion } from 'motion-v';
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuPortal,
  ContextMenuRoot,
  ContextMenuSeparator,
  ContextMenuTrigger,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui';
import { computed, ref } from 'vue';
import AppScrollArea from './AppScrollArea.vue';
import { useDevices } from '../stores/devices';

const props = defineProps({
  device: {
    type: Object,
    required: true,
  },
});

const {
  state,
  filteredApps,
  isPinned,
  togglePin,
  toggleApp,
  sendAppToDesktop,
  manageApp,
  needsWirelessDebugging,
  openWirelessGuide,
} = useDevices();

const filter = ref('all');
const busy = ref({});
const confirmState = ref(null);
const confirmVisible = ref(false);

const FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'casting', label: '投屏中' },
  { id: 'pinned', label: '已置顶' },
];

const visibleApps = computed(() => {
  const pinned = new Set(state.pinnedApps[props.device?.id] ?? []);
  return filteredApps.value.filter((app) => {
    if (filter.value === 'casting') {
      return props.device?.casting?.includes(app.id);
    }
    if (filter.value === 'pinned') {
      return pinned.has(app.id);
    }
    return true;
  });
});

const isCasting = (device, app) => device.casting?.includes(app.id);

const adbHintText = computed(() => {
  const auto = state.scrcpy?.adbAuto;
  if (
    auto?.status === 'unauthorized' &&
    auto.host &&
    auto.host === props.device?.address
  ) {
    return '手机已开启无线调试，但这台电脑尚未获得授权，请在手机「无线调试」中重新配对';
  }
  return '投屏与管理操作依赖无线调试（ADB），当前尚未检测到可用的无线调试连接';
});

function actionKey(app, action) {
  return `${props.device?.id ?? ''}::${app.id}::${action}`;
}

function isBusy(app, action) {
  return Boolean(busy.value[actionKey(app, action)]);
}

async function executeAction(app, action) {
  const key = actionKey(app, action);
  if (busy.value[key]) {
    return;
  }
  busy.value = { ...busy.value, [key]: true };
  try {
    await manageApp(props.device, app, action);
  } finally {
    const next = { ...busy.value };
    delete next[key];
    busy.value = next;
  }
}

function openConfirm(app, action) {
  confirmState.value = { app: { ...app }, action };
  confirmVisible.value = true;
}

function closeConfirm() {
  confirmVisible.value = false;
}

function clearConfirm() {
  if (!confirmVisible.value) {
    confirmState.value = null;
  }
}

function requestAction(app, action) {
  if (action === 'clear-data' || action === 'uninstall') {
    openConfirm(app, action);
    return;
  }
  executeAction(app, action);
}

async function confirmAction() {
  const pending = confirmState.value;
  if (!pending) {
    return;
  }
  const { app, action } = pending;
  await executeAction(app, action);
  closeConfirm();
}

const confirmKey = computed(() => {
  const pending = confirmState.value;
  if (!pending) {
    return '';
  }
  return `${props.device?.id ?? ''}::${pending.app.id}::${pending.action}`;
});

const confirmTitle = computed(() =>
  confirmState.value?.action === 'uninstall' ? '卸载手机应用' : '清除应用数据',
);

const confirmDescription = computed(() => {
  const app = confirmState.value?.app;
  if (!app) {
    return '';
  }
  return confirmState.value.action === 'uninstall'
    ? `将从手机上卸载「${app.name}」，应用数据会一并删除，且无法恢复。`
    : `将清除「${app.name}」在手机上的全部数据，且无法恢复。`;
});

const confirmButtonText = computed(() => {
  if (confirmKey.value && busy.value[confirmKey.value]) {
    return confirmState.value?.action === 'uninstall' ? '正在卸载' : '正在清除';
  }
  return confirmState.value?.action === 'uninstall' ? '确认卸载' : '确认清除';
});
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col rounded-2xl border border-line bg-surface py-4">
    <div class="flex flex-wrap items-center justify-between gap-3 px-4">
      <div>
        <h2 class="text-base font-semibold tracking-tight">选择要投屏的 App</h2>
        <p class="mt-0.5 text-[11px] text-muted">
          点击 App 开始或停止投屏，右键可置顶、添加到桌面或管理手机应用
        </p>
      </div>

      <div class="flex shrink-0 flex-wrap items-center justify-end gap-2">
        <div
          class="flex items-center gap-0.5 rounded-[10px] bg-black/[0.06] p-[2px] ring-1 ring-black/[0.04] ring-inset dark:bg-white/[0.1] dark:ring-white/[0.06]"
        >
          <button
            v-for="item in FILTERS"
            :key="item.id"
            type="button"
            class="h-7 rounded-[7px] px-2.5 text-[11px] font-medium transition-colors duration-150"
            :class="
              filter === item.id
                ? 'bg-white text-[#1d1d1f] shadow-[0_1px_2px_rgba(0,0,0,0.12),0_0_0_0.5px_rgba(0,0,0,0.06)] dark:bg-[#636366] dark:text-white'
                : 'text-muted hover:bg-black/[0.04] hover:text-[#16181d] dark:hover:bg-white/[0.06] dark:hover:text-[#e8ecf3]'
            "
            @click="filter = item.id"
          >
            {{ item.label }}
          </button>
        </div>
        <span class="text-[11px] text-muted">
          已投屏 {{ device.casting.length }} 个 ·
          {{
            state.keyword.trim() || filter !== 'all'
              ? `找到 ${visibleApps.length} 个 App`
              : `共 ${visibleApps.length} 个 App`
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

    <div
      v-if="needsWirelessDebugging(device)"
      data-manage-adb-hint
      class="mx-4 mt-3 flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300"
    >
      <span class="flex min-w-0 items-center gap-2">
        <Icon icon="lucide:triangle-alert" class="h-3.5 w-3.5 shrink-0" />
        {{ adbHintText }}
      </span>
      <button
        type="button"
        class="btn-secondary h-7 shrink-0 px-2.5 text-[11px]"
        @click="openWirelessGuide(device)"
      >
        连接引导
      </button>
    </div>

    <AppScrollArea
      v-if="device.apps.length && visibleApps.length"
      type="auto"
      class="mt-3 min-h-0 flex-1"
      viewport-class="px-4"
    >
      <div class="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] content-start gap-2">
        <motion.div
          v-for="(app, index) in visibleApps"
          :key="app.id"
          class="group relative"
          :initial="{ opacity: 0, scale: 0.9 }"
          :animate="{ opacity: 1, scale: 1 }"
          :transition="{ duration: 0.18, delay: Math.min(index * 0.02, 0.2) }"
        >
          <ContextMenuRoot>
            <ContextMenuTrigger as-child>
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
            </ContextMenuTrigger>
            <ContextMenuPortal>
              <ContextMenuContent
                data-app-menu
                class="z-50 min-w-44 cursor-pointer rounded-lg border border-line bg-surface p-1 text-xs shadow-lg"
                :collision-padding="8"
              >
                <ContextMenuItem
                  data-pin-menu-item
                  class="group flex h-8 items-center gap-2 rounded-md px-2 text-xs outline-none select-none data-[highlighted]:bg-black/[0.05] data-[highlighted]:text-accent dark:data-[highlighted]:bg-white/[0.08]"
                  @select="togglePin(app)"
                >
                  <Icon
                    icon="lucide:pin"
                    class="h-3.5 w-3.5 group-data-[highlighted]:text-current"
                    :class="isPinned(app.id, device.id) ? 'fill-current text-accent' : 'text-muted'"
                  />
                  <span>{{ isPinned(app.id, device.id) ? '取消置顶' : '置顶' }}</span>
                </ContextMenuItem>
                <ContextMenuItem
                  data-desktop-menu-item
                  class="group flex h-8 items-center gap-2 rounded-md px-2 text-xs outline-none select-none data-[disabled]:opacity-45 data-[highlighted]:bg-black/[0.05] data-[highlighted]:text-accent dark:data-[highlighted]:bg-white/[0.08]"
                  :disabled="Boolean(state.sendingDesktop[`${device.id}::${app.id}`])"
                  @select="sendAppToDesktop(app)"
                >
                  <Icon
                    :icon="
                      state.sendingDesktop[`${device.id}::${app.id}`]
                        ? 'lucide:loader-circle'
                        : 'lucide:monitor-up'
                    "
                    class="h-3.5 w-3.5 group-data-[highlighted]:text-current"
                    :class="
                      state.sendingDesktop[`${device.id}::${app.id}`]
                        ? 'animate-spin text-accent'
                        : 'text-muted'
                    "
                  />
                  <span>
                    {{
                      state.sendingDesktop[`${device.id}::${app.id}`]
                        ? '正在选择保存位置'
                        : '添加到桌面'
                    }}
                  </span>
                </ContextMenuItem>
                <ContextMenuSeparator class="my-1 h-px bg-line" />
                <ContextMenuItem
                  data-launch-menu-item
                  class="group flex h-8 items-center gap-2 rounded-md px-2 text-xs outline-none select-none data-[disabled]:opacity-45 data-[highlighted]:bg-black/[0.05] data-[highlighted]:text-accent dark:data-[highlighted]:bg-white/[0.08]"
                  :disabled="isBusy(app, 'launch')"
                  @select="requestAction(app, 'launch')"
                >
                  <Icon
                    :icon="isBusy(app, 'launch') ? 'lucide:loader-circle' : 'lucide:play'"
                    class="h-3.5 w-3.5 text-muted group-data-[highlighted]:text-current"
                    :class="isBusy(app, 'launch') ? 'animate-spin' : ''"
                  />
                  <span>{{ isBusy(app, 'launch') ? '正在打开' : '在手机打开' }}</span>
                </ContextMenuItem>
                <ContextMenuItem
                  data-force-stop-menu-item
                  class="group flex h-8 items-center gap-2 rounded-md px-2 text-xs outline-none select-none data-[disabled]:opacity-45 data-[highlighted]:bg-black/[0.05] data-[highlighted]:text-accent dark:data-[highlighted]:bg-white/[0.08]"
                  :disabled="isBusy(app, 'force-stop')"
                  @select="requestAction(app, 'force-stop')"
                >
                  <Icon
                    :icon="isBusy(app, 'force-stop') ? 'lucide:loader-circle' : 'lucide:square'"
                    class="h-3.5 w-3.5 text-muted group-data-[highlighted]:text-current"
                    :class="isBusy(app, 'force-stop') ? 'animate-spin' : ''"
                  />
                  <span>{{ isBusy(app, 'force-stop') ? '正在停止' : '强制停止' }}</span>
                </ContextMenuItem>
                <ContextMenuSeparator class="my-1 h-px bg-line" />
                <ContextMenuItem
                  data-clear-data-menu-item
                  class="group flex h-8 items-center gap-2 rounded-md px-2 text-xs text-red-600 outline-none select-none data-[disabled]:opacity-45 data-[highlighted]:bg-red-500/10 data-[highlighted]:text-red-600 dark:text-red-400 dark:data-[highlighted]:text-red-400"
                  :disabled="isBusy(app, 'clear-data')"
                  @select="requestAction(app, 'clear-data')"
                >
                  <Icon
                    :icon="isBusy(app, 'clear-data') ? 'lucide:loader-circle' : 'lucide:eraser'"
                    class="h-3.5 w-3.5 text-red-500 group-data-[highlighted]:text-current dark:text-red-400"
                    :class="isBusy(app, 'clear-data') ? 'animate-spin' : ''"
                  />
                  <span>{{ isBusy(app, 'clear-data') ? '正在清除' : '清除数据' }}</span>
                </ContextMenuItem>
                <ContextMenuItem
                  data-uninstall-menu-item
                  class="group flex h-8 items-center gap-2 rounded-md px-2 text-xs text-red-600 outline-none select-none data-[disabled]:opacity-45 data-[highlighted]:bg-red-500/10 data-[highlighted]:text-red-600 dark:text-red-400 dark:data-[highlighted]:text-red-400"
                  :disabled="isBusy(app, 'uninstall') || app.uninstallable === false"
                  @select="requestAction(app, 'uninstall')"
                >
                  <Icon
                    :icon="isBusy(app, 'uninstall') ? 'lucide:loader-circle' : 'lucide:trash-2'"
                    class="h-3.5 w-3.5 text-red-500 group-data-[highlighted]:text-current dark:text-red-400"
                    :class="isBusy(app, 'uninstall') ? 'animate-spin' : ''"
                  />
                  <span>{{ isBusy(app, 'uninstall') ? '正在卸载' : '卸载应用' }}</span>
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenuPortal>
          </ContextMenuRoot>
          <span
            v-if="isPinned(app.id, device.id)"
            data-pin-indicator
            class="pointer-events-none absolute top-1.5 right-1.5 text-accent"
            aria-hidden="true"
          >
            <Icon icon="lucide:pin" class="h-3 w-3 fill-current" />
          </span>
        </motion.div>
      </div>
    </AppScrollArea>

    <div
      v-else-if="device.apps.length"
      class="mx-4 mt-3 rounded-xl border border-dashed border-line px-6 py-10 text-center text-xs text-muted"
    >
      {{
        state.keyword.trim()
          ? `没有找到与「${state.keyword.trim()}」匹配的 App`
          : filter === 'casting'
            ? '当前没有正在投屏的 App'
            : filter === 'pinned'
              ? '还没有置顶的 App'
              : '没有找到匹配的 App'
      }}
    </div>

    <div
      v-else
      class="mx-4 mt-3 rounded-xl border border-dashed border-line px-6 py-10 text-center text-xs leading-relaxed text-muted"
    >
      等待手机端提供已安装的 App 列表
      <br />
      手机完成连接后会自动上报，届时即可在这里点选要投屏的 App
    </div>

    <DialogRoot
      :open="confirmVisible"
      @update:open="
        (open) => {
          if (!open) closeConfirm();
        }
      "
    >
      <DialogPortal>
        <AnimatePresence>
          <DialogOverlay v-if="confirmVisible" key="confirm-overlay" force-mount as-child>
            <motion.div
              class="fixed inset-0 z-40 bg-black/45 backdrop-blur-sm"
              :initial="{ opacity: 0 }"
              :animate="{ opacity: 1 }"
              :exit="{ opacity: 0 }"
              :transition="{ duration: 0.18 }"
            />
          </DialogOverlay>
        </AnimatePresence>
        <AnimatePresence :on-exit-complete="clearConfirm">
          <DialogContent v-if="confirmVisible" key="confirm-dialog" force-mount as-child>
            <motion.div
              data-confirm-dialog
              class="fixed top-1/2 left-1/2 z-50 w-[calc(100%-3rem)] max-w-[400px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl outline-none"
              :initial="{ opacity: 0, scale: 0.96, y: 10 }"
              :animate="{ opacity: 1, scale: 1, y: 0 }"
              :exit="{ opacity: 0, scale: 0.96, y: 8 }"
              :transition="{ type: 'spring', stiffness: 420, damping: 32 }"
            >
              <div class="flex items-start justify-between gap-4 px-5 pt-5 pb-4">
                <div class="flex min-w-0 items-start gap-3">
                  <span
                    class="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-red-500/10 text-red-600 dark:text-red-400"
                  >
                    <Icon
                      :icon="
                        confirmState?.action === 'uninstall' ? 'lucide:trash-2' : 'lucide:eraser'
                      "
                      class="h-4 w-4"
                    />
                  </span>
                  <div class="min-w-0">
                    <DialogTitle class="text-base font-semibold tracking-tight">
                      {{ confirmTitle }}
                    </DialogTitle>
                    <DialogDescription class="mt-0.5 text-xs leading-relaxed text-muted">
                      {{ confirmDescription }}
                    </DialogDescription>
                  </div>
                </div>
                <DialogClose as-child>
                  <button type="button" class="icon-btn" aria-label="关闭">
                    <Icon icon="lucide:x" class="h-4 w-4" />
                  </button>
                </DialogClose>
              </div>
              <div class="flex items-center justify-end gap-2 border-t border-line px-5 py-3.5">
                <DialogClose as-child>
                  <button type="button" class="btn-secondary">取消</button>
                </DialogClose>
                <button
                  type="button"
                  class="btn-primary bg-red-600 hover:brightness-95"
                  :disabled="Boolean(confirmKey && busy[confirmKey])"
                  data-confirm-manage
                  @click="confirmAction"
                >
                  <Icon
                    v-if="confirmKey && busy[confirmKey]"
                    icon="lucide:loader-circle"
                    class="h-3.5 w-3.5 animate-spin"
                  />
                  {{ confirmButtonText }}
                </button>
              </div>
            </motion.div>
          </DialogContent>
        </AnimatePresence>
      </DialogPortal>
    </DialogRoot>
  </div>
</template>
