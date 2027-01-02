<script setup>
import { Icon } from '@iconify/vue';
import { motion } from 'motion-v';
import {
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
import AppTooltip from './AppTooltip.vue';
import { useDevices } from '../stores/devices';

defineEmits(['add']);

const {
  state,
  selectedDevice,
  isPinned,
  togglePin,
  toggleApp,
  manageApp,
  needsWirelessDebugging,
  openWirelessGuide,
} = useDevices();

const keyword = ref('');
const filter = ref('all');
const busy = ref({});
const confirmState = ref(null);

const FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'casting', label: '投屏中' },
  { id: 'pinned', label: '已置顶' },
];

const filteredApps = computed(() => {
  const device = selectedDevice.value;
  const apps = device?.apps ?? [];
  const kw = keyword.value.trim().toLowerCase();
  const pinned = new Set(state.pinnedApps[device?.id] ?? []);
  const matched = apps.filter((app) => {
    if (filter.value === 'casting' && !device?.casting?.includes(app.id)) {
      return false;
    }
    if (filter.value === 'pinned' && !pinned.has(app.id)) {
      return false;
    }
    if (!kw) {
      return true;
    }
    return (
      String(app.name ?? '')
        .toLowerCase()
        .includes(kw) ||
      String(app.id ?? '')
        .toLowerCase()
        .includes(kw) ||
      String(app.category ?? '')
        .toLowerCase()
        .includes(kw)
    );
  });
  if (!pinned.size) {
    return matched;
  }
  return [...matched].sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)));
});

const isCasting = (app) => Boolean(selectedDevice.value?.casting?.includes(app.id));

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

const confirmKey = computed(() => {
  const pending = confirmState.value;
  const device = selectedDevice.value;
  if (!pending || !device) {
    return '';
  }
  return `${device.id}::${pending.app.id}::${pending.action}`;
});

const confirmButtonText = computed(() => {
  if (confirmKey.value && busy.value[confirmKey.value]) {
    return confirmState.value?.action === 'uninstall' ? '正在卸载…' : '正在清除…';
  }
  return confirmState.value?.action === 'uninstall' ? '确认卸载' : '确认清除';
});

function actionKey(app, action) {
  return `${selectedDevice.value?.id ?? ''}::${app.id}::${action}`;
}

function isBusy(app, action) {
  return Boolean(busy.value[actionKey(app, action)]);
}

async function executeAction(app, action) {
  const device = selectedDevice.value;
  if (!device) {
    return;
  }
  const key = actionKey(app, action);
  if (busy.value[key]) {
    return;
  }
  busy.value = { ...busy.value, [key]: true };
  try {
    await manageApp(device, app, action);
  } finally {
    const next = { ...busy.value };
    delete next[key];
    busy.value = next;
  }
}

function requestAction(app, action) {
  if (action === 'clear-data' || action === 'uninstall') {
    confirmState.value = { app: { ...app }, action };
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
  confirmState.value = null;
}
</script>

<template>
  <section v-if="state.devices.length && selectedDevice" class="flex h-full min-h-0 flex-col gap-3">
    <div class="shrink-0 rounded-2xl border border-line bg-surface px-4 py-3.5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0">
          <h2 class="text-base font-semibold tracking-tight">手机 App 管理</h2>
          <p class="mt-0.5 text-[11px] text-muted">
            管理
            {{ selectedDevice.name }} 上已安装的应用：投屏、置顶、打开、强制停止、清除数据或卸载
          </p>
        </div>
        <div class="flex shrink-0 flex-wrap items-center justify-end gap-2">
          <div class="flex items-center gap-1 rounded-lg border border-line bg-canvas/60 p-0.5">
            <button
              v-for="item in FILTERS"
              :key="item.id"
              type="button"
              class="h-7 rounded-md px-2 text-[11px] font-medium transition"
              :class="
                filter === item.id
                  ? 'bg-surface text-accent shadow-sm'
                  : 'text-muted hover:text-[#16181d] dark:hover:text-[#e8ecf3]'
              "
              @click="filter = item.id"
            >
              {{ item.label }}
            </button>
          </div>
          <label class="relative">
            <span class="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted">
              <Icon icon="lucide:search" class="h-3.5 w-3.5" />
            </span>
            <input
              v-model="keyword"
              type="search"
              placeholder="搜索 App 名称或包名"
              class="h-8 w-44 rounded-lg border border-line bg-surface pr-3 pl-8 text-xs transition outline-none placeholder:text-muted focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
            />
          </label>
        </div>
      </div>

      <div
        v-if="needsWirelessDebugging(selectedDevice)"
        data-manage-adb-hint
        class="mt-2.5 flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300"
      >
        <span class="flex min-w-0 items-center gap-2">
          <Icon icon="lucide:triangle-alert" class="h-3.5 w-3.5 shrink-0" />
          管理操作依赖无线调试（ADB），当前尚未检测到手机无线调试
        </span>
        <button
          type="button"
          class="btn-secondary h-7 shrink-0 px-2.5 text-[11px]"
          @click="openWirelessGuide(selectedDevice)"
        >
          开启引导
        </button>
      </div>
    </div>

    <div
      class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-line bg-surface"
    >
      <div
        class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5 text-[11px] text-muted"
      >
        <span>
          {{
            keyword.trim() || filter !== 'all'
              ? `找到 ${filteredApps.length} 个 App`
              : `共 ${filteredApps.length} 个 App`
          }}
          · 已投屏 {{ selectedDevice.casting.length }} 个
        </span>
        <span>清除数据与卸载不可恢复，操作前会二次确认</span>
      </div>

      <AppScrollArea
        v-if="selectedDevice.apps.length && filteredApps.length"
        type="auto"
        class="min-h-0 flex-1"
        viewport-class="px-1"
      >
        <ul>
          <li
            v-for="app in filteredApps"
            :key="app.id"
            data-app-manage-row
            class="flex items-center gap-3 rounded-xl px-3 py-2 transition hover:bg-black/[0.025] dark:hover:bg-white/[0.035]"
          >
            <img
              v-if="app.icon"
              :src="app.icon"
              alt=""
              class="h-9 w-9 shrink-0 rounded-xl object-cover shadow-sm"
            />
            <span
              v-else
              class="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-linear-to-br text-sm font-bold text-white shadow-sm"
              :class="app.tone"
            >
              {{ app.name.slice(0, 1) }}
            </span>

            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5">
                <span class="truncate text-xs font-medium">{{ app.name }}</span>
                <span v-if="isCasting(app)" class="chip bg-accent/10 text-accent">投屏中</span>
                <span
                  v-if="isPinned(app.id)"
                  class="chip bg-amber-500/10 text-amber-600 dark:text-amber-400"
                >
                  已置顶
                </span>
              </div>
              <p class="mt-0.5 truncate font-mono text-[10px] text-muted">{{ app.id }}</p>
            </div>

            <div class="flex shrink-0 items-center gap-0.5">
              <AppTooltip :text="isCasting(app) ? '停止投屏' : '投屏到电脑'">
                <button
                  type="button"
                  class="icon-btn"
                  :class="isCasting(app) ? 'text-accent' : ''"
                  :aria-label="`${isCasting(app) ? '停止' : '开始'}投屏「${app.name}」`"
                  data-manage-action="cast"
                  @click="toggleApp(app)"
                >
                  <Icon icon="lucide:cast" class="h-3.5 w-3.5" />
                </button>
              </AppTooltip>
              <AppTooltip :text="isPinned(app.id) ? '取消置顶' : '置顶'">
                <button
                  type="button"
                  class="icon-btn"
                  :class="isPinned(app.id) ? 'text-accent' : ''"
                  :aria-label="`${isPinned(app.id) ? '取消置顶' : '置顶'}「${app.name}」`"
                  data-manage-action="pin"
                  @click="togglePin(app)"
                >
                  <Icon
                    icon="lucide:pin"
                    class="h-3.5 w-3.5"
                    :class="isPinned(app.id) ? 'fill-current' : ''"
                  />
                </button>
              </AppTooltip>
              <AppTooltip text="在手机打开">
                <button
                  type="button"
                  class="icon-btn"
                  :disabled="isBusy(app, 'launch')"
                  :aria-label="`在手机上打开「${app.name}」`"
                  data-manage-action="launch"
                  @click="requestAction(app, 'launch')"
                >
                  <Icon
                    :icon="isBusy(app, 'launch') ? 'lucide:loader-circle' : 'lucide:play'"
                    class="h-3.5 w-3.5"
                    :class="isBusy(app, 'launch') ? 'animate-spin' : ''"
                  />
                </button>
              </AppTooltip>
              <AppTooltip text="强制停止">
                <button
                  type="button"
                  class="icon-btn"
                  :disabled="isBusy(app, 'force-stop')"
                  :aria-label="`强制停止「${app.name}」`"
                  data-manage-action="force-stop"
                  @click="requestAction(app, 'force-stop')"
                >
                  <Icon
                    :icon="isBusy(app, 'force-stop') ? 'lucide:loader-circle' : 'lucide:square'"
                    class="h-3.5 w-3.5"
                    :class="isBusy(app, 'force-stop') ? 'animate-spin' : ''"
                  />
                </button>
              </AppTooltip>
              <AppTooltip text="清除数据">
                <button
                  type="button"
                  class="icon-btn hover:!bg-amber-500/10 hover:!text-amber-600 dark:hover:!text-amber-400"
                  :disabled="isBusy(app, 'clear-data')"
                  :aria-label="`清除「${app.name}」的数据`"
                  data-manage-action="clear-data"
                  @click="requestAction(app, 'clear-data')"
                >
                  <Icon
                    :icon="isBusy(app, 'clear-data') ? 'lucide:loader-circle' : 'lucide:eraser'"
                    class="h-3.5 w-3.5"
                    :class="isBusy(app, 'clear-data') ? 'animate-spin' : ''"
                  />
                </button>
              </AppTooltip>
              <AppTooltip text="卸载应用">
                <button
                  type="button"
                  class="icon-btn hover:!bg-red-500/10 hover:!text-red-600 dark:hover:!text-red-400"
                  :disabled="isBusy(app, 'uninstall')"
                  :aria-label="`卸载「${app.name}」`"
                  data-manage-action="uninstall"
                  @click="requestAction(app, 'uninstall')"
                >
                  <Icon
                    :icon="isBusy(app, 'uninstall') ? 'lucide:loader-circle' : 'lucide:trash-2'"
                    class="h-3.5 w-3.5"
                    :class="isBusy(app, 'uninstall') ? 'animate-spin' : ''"
                  />
                </button>
              </AppTooltip>
            </div>
          </li>
        </ul>
      </AppScrollArea>

      <div
        v-else-if="selectedDevice.apps.length"
        class="m-4 rounded-xl border border-dashed border-line px-6 py-10 text-center text-xs text-muted"
      >
        没有找到{{ keyword.trim() ? `与「${keyword.trim()}」匹配的` : '' }}应用
      </div>

      <div
        v-else
        class="m-4 rounded-xl border border-dashed border-line px-6 py-10 text-center text-xs leading-relaxed text-muted"
      >
        等待手机端提供已安装的 App 列表
        <br />
        手机完成连接后会自动上报，届时即可在这里管理手机 App
      </div>
    </div>

    <DialogRoot
      :open="Boolean(confirmState)"
      @update:open="
        (open) => {
          if (!open) confirmState = null;
        }
      "
    >
      <DialogPortal>
        <DialogOverlay as-child>
          <motion.div
            class="fixed inset-0 z-40 bg-black/45 backdrop-blur-sm"
            :initial="{ opacity: 0 }"
            :animate="{ opacity: 1 }"
            :transition="{ duration: 0.18 }"
          />
        </DialogOverlay>
        <DialogContent
          class="fixed top-1/2 left-1/2 z-50 w-[calc(100%-3rem)] max-w-[400px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl outline-none"
        >
          <motion.div
            :initial="{ opacity: 0, scale: 0.96, y: 10 }"
            :animate="{ opacity: 1, scale: 1, y: 0 }"
            :transition="{ type: 'spring', stiffness: 420, damping: 32 }"
          >
            <div class="flex items-start justify-between gap-4 px-5 pt-5 pb-4">
              <div class="flex min-w-0 items-start gap-3">
                <span
                  class="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl"
                  :class="
                    confirmState?.action === 'uninstall'
                      ? 'bg-red-500/10 text-red-600 dark:text-red-400'
                      : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                  "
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
      </DialogPortal>
    </DialogRoot>
  </section>

  <section
    v-else
    class="flex h-full flex-col items-center justify-center rounded-2xl border border-dashed border-line bg-surface/60 px-6 text-center"
  >
    <div class="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-accent/10 text-accent">
      <Icon icon="lucide:layout-grid" class="h-7 w-7" />
    </div>
    <h3 class="mt-4 text-sm font-semibold">还没有可管理的手机</h3>
    <p class="mx-auto mt-1.5 max-w-xs text-xs leading-relaxed text-muted">
      在手机端打开 Echo App，并与电脑连接同一 Wi-Fi，连接后即可在电脑上管理手机里已安装的 App。
    </p>
    <button type="button" class="btn-primary mt-5" @click="$emit('add')">连接手机</button>
  </section>
</template>
