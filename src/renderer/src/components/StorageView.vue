<script setup>
import { Icon } from '@iconify/vue';
import { AnimatePresence, motion } from 'motion-v';
import {
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useDevices } from '../stores/devices';
import { toast } from '../composables/useToast';
import AppScrollArea from './AppScrollArea.vue';

const { selectedDevice } = useDevices();
const device = computed(() => selectedDevice.value);

const loading = ref(false);
const error = ref(null);
const list = ref({
  path: '',
  root: '',
  parent: null,
  entries: [],
  usage: null,
});
const selectedPaths = ref([]);
const transfers = ref([]);
let unsubscribeTransfer = null;

const deleteVisible = ref(false);
const pendingDelete = ref([]);
const deleteBusy = ref(false);

const inputVisible = ref(false);
const inputMode = ref('mkdir');
const inputTarget = ref(null);
const inputValue = ref('');
const inputError = ref('');
const inputBusy = ref(false);
const inputRef = ref(null);

function storageApi() {
  return window.echo?.storage;
}

const appOffline = computed(() => Boolean(device.value && device.value.via === 'adb'));
const permissionRequired = computed(() => error.value?.code === 'permission_required');
const canBrowse = computed(
  () =>
    Boolean(device.value) &&
    !appOffline.value &&
    !permissionRequired.value &&
    Boolean(list.value.path) &&
    !loading.value,
);
const selectedSet = computed(() => new Set(selectedPaths.value));
const selectableEntries = computed(() =>
  list.value.entries.filter((entry) => entry.readable !== false),
);
const selectedEntries = computed(() =>
  list.value.entries.filter((entry) => selectedSet.value.has(entry.path)),
);
const allSelected = computed(
  () =>
    selectableEntries.value.length > 0 &&
    selectedPaths.value.length === selectableEntries.value.length,
);

const totalBytes = computed(() => Number(list.value.usage?.totalBytes) || 0);
const freeBytes = computed(() => Number(list.value.usage?.freeBytes) || 0);
const usedBytes = computed(() => Math.max(0, totalBytes.value - freeBytes.value));
const usedPercent = computed(() =>
  totalBytes.value ? Math.min(100, Math.round((usedBytes.value / totalBytes.value) * 100)) : 0,
);

const breadcrumbs = computed(() => {
  const root = list.value.root;
  const current = list.value.path;
  const items = [{ label: '内部存储', path: root || '' }];
  if (!root || !current || current === root) {
    return items;
  }
  const relative = current.startsWith(root) ? current.slice(root.length).replace(/^\/+/, '') : '';
  if (!relative) {
    return items;
  }
  let acc = root;
  for (const part of relative.split('/').filter(Boolean)) {
    acc = `${acc}/${part}`;
    items.push({ label: part, path: acc });
  }
  return items;
});

const deleteHasSensitive = computed(() =>
  pendingDelete.value.some((item) => isSensitivePath(item.path)),
);
const deviceTransfers = computed(() => {
  const id = device.value?.id;
  return id ? transfers.value.filter((task) => task.deviceId === id) : [];
});
const activeTransferCount = computed(
  () => deviceTransfers.value.filter((task) => ['queued', 'running'].includes(task.status)).length,
);
const finishedTransferCount = computed(
  () =>
    deviceTransfers.value.filter((task) => ['done', 'error', 'cancelled'].includes(task.status))
      .length,
);

const inputTitle = computed(() => (inputMode.value === 'rename' ? '重命名' : '新建文件夹'));
const inputDescription = computed(() =>
  inputMode.value === 'rename'
    ? `将「${inputTarget.value?.name ?? ''}」重命名`
    : '在手机当前目录下创建一个新文件夹',
);

function resetList() {
  selectedPaths.value = [];
  error.value = null;
  list.value = { path: '', root: '', parent: null, entries: [], usage: null };
}

async function loadPath(remotePath = '') {
  const api = storageApi();
  const target = device.value;
  if (!api) {
    error.value = { code: 'not_supported', message: '当前版本不支持存储管理' };
    list.value.entries = [];
    return;
  }
  if (!target) {
    return;
  }
  if (target.via === 'adb') {
    error.value = {
      code: 'app_offline',
      message: '存储管理需要手机端 Echo App 保持连接，当前手机仅通过无线调试在线',
    };
    list.value.entries = [];
    return;
  }
  loading.value = true;
  error.value = null;
  try {
    const result = await api.list(target.id, remotePath);
    if (!result?.ok) {
      error.value = {
        code: result?.code || 'io_error',
        message: result?.error || '读取目录失败',
      };
      list.value.entries = [];
      return;
    }
    const data = result.data ?? {};
    list.value = {
      path: String(data.path ?? remotePath ?? ''),
      root: String(data.root ?? ''),
      parent: data.parent ?? null,
      entries: Array.isArray(data.entries) ? data.entries : [],
      usage: data.usage ?? null,
    };
    selectedPaths.value = [];
  } catch (caught) {
    error.value = { code: 'io_error', message: caught?.message || '读取目录失败' };
    list.value.entries = [];
  } finally {
    loading.value = false;
  }
}

function toggleSelect(entry) {
  if (entry.readable === false) {
    return;
  }
  const set = new Set(selectedPaths.value);
  if (set.has(entry.path)) {
    set.delete(entry.path);
  } else {
    set.add(entry.path);
  }
  selectedPaths.value = [...set];
}

function toggleSelectAll() {
  if (allSelected.value) {
    selectedPaths.value = [];
  } else {
    selectedPaths.value = selectableEntries.value.map((entry) => entry.path);
  }
}

function clearSelection() {
  selectedPaths.value = [];
}

function handleRowClick(entry) {
  if (entry.isDir) {
    if (entry.readable === false) {
      toast('该文件夹不可访问', 3000);
      return;
    }
    loadPath(entry.path);
    return;
  }
  toggleSelect(entry);
}

async function openPermission() {
  const api = storageApi();
  if (!api || !device.value) {
    return;
  }
  try {
    const result = await api.openPermission(device.value.id);
    if (result?.ok === false) {
      toast(result.error || '无法打开手机设置', 4000);
      return;
    }
    toast('请在手机上开启「所有文件访问权限」，完成后点击「重新检测」', 5000);
  } catch (caught) {
    toast(caught?.message || '无法打开手机设置', 4000);
  }
}

async function uploadFiles() {
  const api = storageApi();
  if (!api || !device.value || !canBrowse.value) {
    return;
  }
  try {
    const picked = await api.pickUploadFiles();
    if (!picked?.ok) {
      if (!picked?.canceled && picked?.error) {
        toast(picked.error, 4000);
      }
      return;
    }
    const paths = (picked.files ?? []).map((file) => file.path).filter(Boolean);
    if (!paths.length) {
      return;
    }
    const result = await api.upload(device.value.id, list.value.path, paths);
    if (result?.ok === false) {
      toast(result.error || '无法开始上传', 4000);
    }
  } catch (caught) {
    toast(caught?.message || '上传失败', 4000);
  }
}

async function downloadSelected() {
  const api = storageApi();
  if (!api || !device.value) {
    return;
  }
  const entries = selectedEntries.value;
  if (!entries.length) {
    return;
  }
  if (entries.some((entry) => entry.isDir)) {
    toast('暂不支持直接下载文件夹，请进入文件夹选择文件', 3500);
    return;
  }
  try {
    const result = await api.download(
      device.value.id,
      entries.map((entry) => entry.path),
    );
    if (result?.ok === false && !result.canceled) {
      toast(result.error || '无法开始下载', 4000);
    }
  } catch (caught) {
    toast(caught?.message || '下载失败', 4000);
  }
}

function openMkdirDialog() {
  if (!canBrowse.value) {
    return;
  }
  inputMode.value = 'mkdir';
  inputTarget.value = null;
  inputValue.value = '';
  inputError.value = '';
  inputVisible.value = true;
  nextTick(() => inputRef.value?.focus());
}

function openRenameDialog() {
  const entries = selectedEntries.value;
  if (entries.length !== 1) {
    return;
  }
  inputMode.value = 'rename';
  inputTarget.value = { ...entries[0] };
  inputValue.value = entries[0].name;
  inputError.value = '';
  inputVisible.value = true;
  nextTick(() => {
    inputRef.value?.focus();
    inputRef.value?.select();
  });
}

function closeInputDialog() {
  if (inputBusy.value) {
    return;
  }
  inputVisible.value = false;
}

function clearInputDialog() {
  if (!inputVisible.value) {
    inputTarget.value = null;
    inputError.value = '';
  }
}

async function submitInputDialog() {
  if (inputBusy.value) {
    return;
  }
  const api = storageApi();
  if (!api || !device.value) {
    return;
  }
  const name = inputValue.value.trim();
  if (!name) {
    inputError.value = '请输入名称';
    return;
  }
  if (name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
    inputError.value = '名称不能包含 / 或使用 . / ..';
    return;
  }
  inputBusy.value = true;
  inputError.value = '';
  try {
    const result =
      inputMode.value === 'mkdir'
        ? await api.mkdir(device.value.id, list.value.path, name)
        : await api.rename(device.value.id, inputTarget.value?.path ?? '', name);
    if (!result?.ok) {
      inputError.value = result?.error || '操作失败';
      return;
    }
    inputVisible.value = false;
    await loadPath(list.value.path);
  } catch (caught) {
    inputError.value = caught?.message || '操作失败';
  } finally {
    inputBusy.value = false;
  }
}

function openDeleteConfirm() {
  if (!selectedEntries.value.length) {
    return;
  }
  pendingDelete.value = selectedEntries.value.map((entry) => ({ ...entry }));
  deleteVisible.value = true;
}

function closeDeleteDialog() {
  if (deleteBusy.value) {
    return;
  }
  deleteVisible.value = false;
}

function clearDeleteDialog() {
  if (!deleteVisible.value) {
    pendingDelete.value = [];
  }
}

async function confirmDelete() {
  if (deleteBusy.value) {
    return;
  }
  const api = storageApi();
  if (!api || !device.value) {
    return;
  }
  deleteBusy.value = true;
  try {
    const result = await api.delete(
      device.value.id,
      pendingDelete.value.map((item) => item.path),
    );
    if (!result?.ok) {
      toast(result?.error || '删除失败', 4000);
      return;
    }
    toast(`已删除 ${pendingDelete.value.length} 个项目`, 2500);
    deleteVisible.value = false;
    await loadPath(list.value.path);
  } catch (caught) {
    toast(caught?.message || '删除失败', 4000);
  } finally {
    deleteBusy.value = false;
  }
}

function isSensitivePath(remotePath) {
  const root = list.value.root;
  const relative =
    root && remotePath.startsWith(root) ? remotePath.slice(root.length) : String(remotePath ?? '');
  return /(^|\/)(Android(\/(data|obb))?|\.android|system)(\/|$)/i.test(relative);
}

function handleTransferUpdate(task) {
  if (!task?.id) {
    return;
  }
  const index = transfers.value.findIndex((item) => item.id === task.id);
  if (index >= 0) {
    transfers.value.splice(index, 1, task);
  } else {
    transfers.value.push(task);
  }
  if (task.status === 'done' && task.direction === 'upload' && task.deviceId === device.value?.id) {
    const parent = task.remotePath.slice(0, task.remotePath.lastIndexOf('/'));
    if (parent === list.value.path) {
      loadPath(list.value.path);
    }
  }
}

async function cancelTransfer(task) {
  try {
    await storageApi()?.cancelTransfer?.(task.id);
  } catch (caught) {
    toast(caught?.message || '取消失败', 3000);
  }
}

async function retryTransfer(task) {
  try {
    const result = await storageApi()?.retryTransfer?.(task.id);
    if (result?.ok === false) {
      toast(result.error || '重试失败', 3000);
    }
  } catch (caught) {
    toast(caught?.message || '重试失败', 3000);
  }
}

async function clearFinishedTransfers() {
  try {
    await storageApi()?.clearFinishedTransfers?.();
    const next = await storageApi()?.listTransfers?.();
    transfers.value = Array.isArray(next) ? next : [];
  } catch {
    // 清理失败不影响当前传输列表
  }
}

function isActiveTask(task) {
  return task.status === 'queued' || task.status === 'running';
}

function isRetryableTask(task) {
  return task.status === 'error' || task.status === 'cancelled';
}

function transferPercent(task) {
  if (!task.size) {
    return task.status === 'done' ? 100 : 0;
  }
  return Math.max(0, Math.min(100, Math.round((task.bytesDone / task.size) * 100)));
}

function transferStatusText(task) {
  if (task.status === 'queued') {
    return '等待传输';
  }
  if (task.status === 'running') {
    if (!task.size) {
      return '正在传输…';
    }
    return `${formatBytes(task.bytesDone)} / ${formatBytes(task.size)} · ${transferPercent(task)}%`;
  }
  if (task.status === 'done') {
    return `${task.direction === 'upload' ? '已上传' : '已下载'} · ${formatBytes(task.size)}`;
  }
  if (task.status === 'cancelled') {
    return '已取消';
  }
  return task.error || '传输失败';
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) {
    return `${value} B`;
  }
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${units[index]}`;
}

function formatTime(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) {
    return '—';
  }
  const date = new Date(value);
  const pad = (part) => String(part).padStart(2, '0');
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function entryIcon(entry) {
  if (entry.isDir) {
    return 'lucide:folder';
  }
  const name = String(entry.name ?? '').toLowerCase();
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'svg'].includes(ext)) {
    return 'lucide:image';
  }
  if (['mp4', 'mkv', 'mov', 'avi', 'webm', '3gp'].includes(ext)) {
    return 'lucide:film';
  }
  if (['mp3', 'flac', 'wav', 'aac', 'ogg', 'm4a'].includes(ext)) {
    return 'lucide:music';
  }
  if (['apk', 'apks', 'xapk'].includes(ext)) {
    return 'lucide:package';
  }
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) {
    return 'lucide:archive';
  }
  if (
    ['txt', 'md', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'json', 'xml'].includes(ext)
  ) {
    return 'lucide:file-text';
  }
  return 'lucide:file';
}

watch(
  () => [device.value?.id ?? '', device.value?.via ?? '', device.value?.status ?? ''].join('|'),
  () => {
    resetList();
    if (device.value) {
      loadPath('');
    }
  },
  { immediate: true },
);

onMounted(async () => {
  const api = storageApi();
  unsubscribeTransfer = api?.onTransfer?.((task) => handleTransferUpdate(task)) ?? null;
  try {
    const tasks = await api?.listTransfers?.();
    if (Array.isArray(tasks)) {
      transfers.value = tasks;
    }
  } catch {
    // 忽略历史传输读取失败
  }
});

onUnmounted(() => {
  unsubscribeTransfer?.();
});
</script>

<template>
  <section
    v-if="!device"
    class="flex h-full flex-col items-center justify-center rounded-2xl border border-dashed border-line bg-surface/60 px-6 text-center"
  >
    <div class="grid h-14 w-14 place-items-center rounded-2xl bg-accent/10 text-accent">
      <Icon icon="lucide:hard-drive" class="h-7 w-7" />
    </div>
    <h3 class="mt-4 text-sm font-semibold">还没有连接的手机</h3>
    <p class="mx-auto mt-1.5 max-w-xs text-xs leading-relaxed text-muted">
      在手机端打开 Echo App 并完成连接后，即可在这里浏览手机内部存储、上传或下载文件。
    </p>
  </section>

  <section v-else class="flex h-full min-h-0 flex-col gap-3">
    <div
      class="flex shrink-0 items-center gap-3 rounded-2xl border border-line bg-surface px-4 py-3"
    >
      <span class="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
        <Icon icon="lucide:hard-drive" class="h-5 w-5" />
      </span>
      <div class="min-w-0">
        <h2 class="text-sm font-semibold tracking-tight">存储管理</h2>
        <p class="mt-0.5 truncate text-[11px] text-muted">{{ device.name }} · 内部存储</p>
      </div>
      <div v-if="list.usage" class="ml-auto max-w-md min-w-0 flex-1">
        <div class="flex items-baseline justify-between gap-3 text-[11px]">
          <span class="truncate font-medium">已用 {{ formatBytes(usedBytes) }}</span>
          <span class="shrink-0 text-muted">
            共 {{ formatBytes(totalBytes) }} · 可用 {{ formatBytes(freeBytes) }}
          </span>
        </div>
        <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.1]">
          <div class="h-full rounded-full bg-accent" :style="{ width: `${usedPercent}%` }"></div>
        </div>
      </div>
    </div>

    <div class="flex min-h-0 flex-1 gap-3">
      <div
        class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-line bg-surface"
      >
        <div class="flex shrink-0 items-center gap-1.5 border-b border-line px-3 py-2.5">
          <button
            type="button"
            class="icon-btn h-7 w-7 shrink-0"
            title="返回上级"
            aria-label="返回上级"
            :disabled="!list.parent || loading"
            @click="loadPath(list.parent || '')"
          >
            <Icon icon="lucide:arrow-left" class="h-3.5 w-3.5" />
          </button>
          <div class="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto text-[11px]">
            <template v-for="(crumb, index) in breadcrumbs" :key="crumb.path">
              <Icon
                v-if="index > 0"
                icon="lucide:chevron-right"
                class="mx-0.5 h-3 w-3 shrink-0 text-muted/60"
              />
              <button
                v-if="index < breadcrumbs.length - 1"
                type="button"
                class="max-w-32 shrink-0 truncate rounded px-1.5 py-1 text-muted transition hover:bg-black/[0.04] hover:text-[#16181d] dark:hover:bg-white/[0.06] dark:hover:text-[#e8ecf3]"
                :title="crumb.path"
                @click="loadPath(crumb.path)"
              >
                {{ crumb.label }}
              </button>
              <span
                v-else
                class="max-w-40 shrink-0 truncate px-1.5 py-1 font-medium text-[#16181d] dark:text-[#e8ecf3]"
                :title="crumb.path"
              >
                {{ crumb.label }}
              </span>
            </template>
          </div>
          <button
            type="button"
            class="btn-secondary h-7 shrink-0 px-2 text-[11px]"
            :disabled="!canBrowse"
            @click="openMkdirDialog"
          >
            <Icon icon="lucide:folder-plus" class="h-3.5 w-3.5" />
            新建文件夹
          </button>
          <button
            type="button"
            class="btn-secondary h-7 shrink-0 px-2 text-[11px]"
            :disabled="!canBrowse"
            @click="uploadFiles"
          >
            <Icon icon="lucide:upload" class="h-3.5 w-3.5" />
            上传
          </button>
          <button
            type="button"
            class="icon-btn h-7 w-7 shrink-0"
            title="刷新"
            aria-label="刷新"
            :disabled="loading"
            @click="loadPath(list.path)"
          >
            <Icon
              icon="lucide:refresh-cw"
              class="h-3.5 w-3.5"
              :class="loading ? 'animate-spin' : ''"
            />
          </button>
        </div>

        <div
          v-if="!loading && !error && list.entries.length"
          class="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-canvas/40 px-3 py-1.5 text-[11px]"
        >
          <label class="flex items-center gap-2 text-muted">
            <input
              type="checkbox"
              class="h-3.5 w-3.5 accent-accent"
              :checked="allSelected"
              @change="toggleSelectAll"
            />
            <span>已选 {{ selectedPaths.length }} / {{ selectableEntries.length }} 项</span>
          </label>
          <div class="flex items-center gap-1">
            <button
              type="button"
              class="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-muted transition hover:bg-black/[0.05] hover:text-[#16181d] disabled:pointer-events-none disabled:opacity-40 dark:hover:bg-white/[0.08] dark:hover:text-[#e8ecf3]"
              :disabled="!selectedPaths.length"
              @click="downloadSelected"
            >
              <Icon icon="lucide:download" class="h-3 w-3" />
              下载
            </button>
            <button
              type="button"
              class="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-muted transition hover:bg-black/[0.05] hover:text-[#16181d] disabled:pointer-events-none disabled:opacity-40 dark:hover:bg-white/[0.08] dark:hover:text-[#e8ecf3]"
              :disabled="selectedEntries.length !== 1"
              @click="openRenameDialog"
            >
              <Icon icon="lucide:pencil" class="h-3 w-3" />
              重命名
            </button>
            <button
              type="button"
              class="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-red-600 transition hover:bg-red-500/10 disabled:pointer-events-none disabled:opacity-40 dark:text-red-400"
              :disabled="!selectedPaths.length"
              @click="openDeleteConfirm"
            >
              <Icon icon="lucide:trash-2" class="h-3 w-3" />
              删除
            </button>
            <button
              v-if="selectedPaths.length"
              type="button"
              class="inline-flex h-6 items-center rounded-md px-2 text-[11px] text-muted transition hover:bg-black/[0.05] hover:text-[#16181d] dark:hover:bg-white/[0.08] dark:hover:text-[#e8ecf3]"
              @click="clearSelection"
            >
              取消选择
            </button>
          </div>
        </div>

        <div
          v-if="loading && !list.entries.length"
          class="flex flex-1 flex-col items-center justify-center gap-2 text-[11px] text-muted"
        >
          <Icon icon="lucide:loader-circle" class="h-5 w-5 animate-spin" />
          正在读取目录…
        </div>

        <div
          v-else-if="permissionRequired"
          class="flex flex-1 flex-col items-center justify-center px-6 py-8 text-center"
        >
          <span
            class="grid h-12 w-12 place-items-center rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400"
          >
            <Icon icon="lucide:shield-alert" class="h-6 w-6" />
          </span>
          <h3 class="mt-3 text-xs font-semibold">需要开启手机存储权限</h3>
          <p class="mt-1 max-w-sm text-[11px] leading-relaxed text-muted">
            1. 点击下方「去手机授权」<br />
            2. 在手机设置中开启 Echo 的「所有文件访问权限」<br />
            3. 返回电脑后点击「重新检测」
          </p>
          <div class="mt-3 flex items-center gap-2">
            <button type="button" class="btn-primary h-8 px-3 text-[11px]" @click="openPermission">
              <Icon icon="lucide:smartphone" class="h-3.5 w-3.5" />
              去手机授权
            </button>
            <button
              type="button"
              class="btn-secondary h-8 px-3 text-[11px]"
              @click="loadPath(list.path || '')"
            >
              重新检测
            </button>
          </div>
        </div>

        <div
          v-else-if="error"
          class="flex flex-1 flex-col items-center justify-center px-6 py-8 text-center"
        >
          <span
            class="grid h-12 w-12 place-items-center rounded-2xl bg-red-500/10 text-red-600 dark:text-red-400"
          >
            <Icon
              :icon="error.code === 'app_offline' ? 'lucide:smartphone' : 'lucide:triangle-alert'"
              class="h-6 w-6"
            />
          </span>
          <h3 class="mt-3 text-xs font-semibold">
            {{ error.code === 'app_offline' ? '手机端 App 未连接' : '无法读取该目录' }}
          </h3>
          <p class="mt-1 max-w-sm text-[11px] leading-relaxed text-muted">{{ error.message }}</p>
          <div class="mt-3 flex items-center gap-2">
            <button
              type="button"
              class="btn-primary h-8 px-3 text-[11px]"
              @click="loadPath(list.path || '')"
            >
              <Icon icon="lucide:rotate-cw" class="h-3.5 w-3.5" />
              重新检测
            </button>
            <button
              v-if="list.root || list.path"
              type="button"
              class="btn-secondary h-8 px-3 text-[11px]"
              @click="loadPath('')"
            >
              返回内部存储
            </button>
          </div>
        </div>

        <div
          v-else-if="!list.entries.length"
          class="flex flex-1 flex-col items-center justify-center gap-1.5 px-6 py-10 text-center text-[11px] text-muted"
        >
          <Icon icon="lucide:folder-open" class="h-7 w-7 text-muted/50" />
          <p>这个文件夹是空的</p>
          <p class="text-[10px]">可以点击上方「上传」把电脑文件传到手机</p>
        </div>

        <AppScrollArea v-else class="min-h-0 flex-1" viewport-class="p-2">
          <div
            class="grid grid-cols-[20px_minmax(0,1fr)_72px_112px] items-center gap-2 px-2 pb-1 text-[10px] text-muted"
          >
            <span></span>
            <span>名称</span>
            <span class="text-right">大小</span>
            <span class="text-right">修改时间</span>
          </div>
          <div class="space-y-0.5">
            <div
              v-for="entry in list.entries"
              :key="entry.path"
              class="grid cursor-pointer grid-cols-[20px_minmax(0,1fr)_72px_112px] items-center gap-2 rounded-lg px-2 py-1.5 text-[11px] transition hover:bg-black/[0.035] dark:hover:bg-white/[0.05]"
              :class="selectedSet.has(entry.path) ? 'bg-accent/[0.08]' : ''"
              @click="handleRowClick(entry)"
            >
              <input
                type="checkbox"
                class="h-3.5 w-3.5 accent-accent"
                :checked="selectedSet.has(entry.path)"
                :disabled="entry.readable === false"
                :aria-label="`选择 ${entry.name}`"
                @click.stop
                @change="toggleSelect(entry)"
              />
              <span class="flex min-w-0 items-center gap-2">
                <Icon
                  :icon="entryIcon(entry)"
                  class="h-4 w-4 shrink-0"
                  :class="entry.isDir ? 'text-amber-500 dark:text-amber-400' : 'text-muted'"
                />
                <span class="truncate" :class="entry.readable === false ? 'text-muted' : ''">
                  {{ entry.name }}
                </span>
                <span
                  v-if="entry.readable === false"
                  class="chip shrink-0 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                >
                  不可访问
                </span>
              </span>
              <span class="truncate text-right text-[10px] text-muted">
                {{ entry.isDir ? '—' : formatBytes(entry.size) }}
              </span>
              <span class="truncate text-right text-[10px] text-muted">
                {{ formatTime(entry.modified) }}
              </span>
            </div>
          </div>
        </AppScrollArea>
      </div>

      <aside
        class="flex w-64 shrink-0 flex-col overflow-hidden rounded-2xl border border-line bg-surface xl:w-72"
      >
        <div
          class="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2.5"
        >
          <div class="flex items-center gap-1.5">
            <Icon icon="lucide:arrow-up-down" class="h-3.5 w-3.5 text-muted" />
            <h3 class="text-xs font-semibold">传输列表</h3>
            <span v-if="activeTransferCount" class="chip bg-accent/10 text-accent">
              {{ activeTransferCount }}
            </span>
          </div>
          <button
            v-if="finishedTransferCount"
            type="button"
            class="rounded px-1.5 py-0.5 text-[10px] text-muted transition hover:bg-black/[0.04] hover:text-[#16181d] dark:hover:bg-white/[0.06] dark:hover:text-[#e8ecf3]"
            @click="clearFinishedTransfers"
          >
            清除已结束
          </button>
        </div>
        <AppScrollArea class="min-h-0 flex-1" viewport-class="p-2">
          <div
            v-if="!deviceTransfers.length"
            class="px-3 py-8 text-center text-[11px] leading-relaxed text-muted"
          >
            暂无传输任务
            <br />
            上传或下载的文件会显示在这里
          </div>
          <ul v-else class="space-y-1.5">
            <li
              v-for="task in deviceTransfers"
              :key="task.id"
              class="rounded-xl border border-line px-2.5 py-2"
            >
              <div class="flex items-start gap-2">
                <Icon
                  :icon="task.direction === 'upload' ? 'lucide:upload' : 'lucide:download'"
                  class="mt-0.5 h-3.5 w-3.5 shrink-0"
                  :class="
                    task.status === 'error'
                      ? 'text-red-500'
                      : task.status === 'done'
                        ? 'text-emerald-500'
                        : 'text-muted'
                  "
                />
                <div class="min-w-0 flex-1">
                  <div class="flex items-center justify-between gap-2">
                    <p class="truncate text-[11px] font-medium" :title="task.name">
                      {{ task.name }}
                    </p>
                    <button
                      v-if="isActiveTask(task)"
                      type="button"
                      class="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-muted transition hover:bg-black/[0.05] hover:text-red-600 dark:hover:bg-white/[0.08] dark:hover:text-red-400"
                      @click="cancelTransfer(task)"
                    >
                      取消
                    </button>
                    <button
                      v-else-if="isRetryableTask(task)"
                      type="button"
                      class="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-accent transition hover:bg-accent/10"
                      @click="retryTransfer(task)"
                    >
                      重试
                    </button>
                  </div>
                  <p
                    class="mt-0.5 truncate text-[10px]"
                    :class="
                      task.status === 'error'
                        ? 'text-red-600 dark:text-red-400'
                        : task.status === 'done'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-muted'
                    "
                    :title="transferStatusText(task)"
                  >
                    {{ transferStatusText(task) }}
                  </p>
                  <div
                    v-if="isActiveTask(task)"
                    class="mt-1.5 h-1 overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.1]"
                  >
                    <div
                      class="h-full rounded-full bg-accent transition-[width]"
                      :style="{ width: `${transferPercent(task)}%` }"
                    ></div>
                  </div>
                </div>
              </div>
            </li>
          </ul>
        </AppScrollArea>
      </aside>
    </div>

    <DialogRoot
      :open="inputVisible"
      @update:open="
        (open) => {
          if (!open) closeInputDialog();
        }
      "
    >
      <DialogPortal>
        <AnimatePresence>
          <DialogOverlay v-if="inputVisible" key="storage-input-overlay" force-mount as-child>
            <motion.div
              class="fixed inset-0 z-40 bg-black/45 backdrop-blur-sm"
              :initial="{ opacity: 0 }"
              :animate="{ opacity: 1 }"
              :exit="{ opacity: 0 }"
              :transition="{ duration: 0.18 }"
            />
          </DialogOverlay>
        </AnimatePresence>
        <AnimatePresence :on-exit-complete="clearInputDialog">
          <DialogContent v-if="inputVisible" key="storage-input-dialog" force-mount as-child>
            <motion.div
              data-storage-input-dialog
              class="fixed top-1/2 left-1/2 z-50 w-[calc(100%-3rem)] max-w-[380px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl outline-none"
              :initial="{ opacity: 0, scale: 0.96, y: 10 }"
              :animate="{ opacity: 1, scale: 1, y: 0 }"
              :exit="{ opacity: 0, scale: 0.96, y: 8 }"
              :transition="{ type: 'spring', stiffness: 420, damping: 32 }"
            >
              <div class="px-5 pt-5 pb-4">
                <DialogTitle class="text-sm font-semibold tracking-tight">
                  {{ inputTitle }}
                </DialogTitle>
                <DialogDescription class="mt-0.5 text-[11px] text-muted">
                  {{ inputDescription }}
                </DialogDescription>
                <input
                  ref="inputRef"
                  v-model="inputValue"
                  type="text"
                  maxlength="255"
                  class="mt-3 h-8 w-full rounded-lg border border-line bg-surface px-2.5 text-xs transition outline-none placeholder:text-muted focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
                  :placeholder="inputMode === 'rename' ? '输入新名称' : '输入文件夹名称'"
                  @keyup.enter="submitInputDialog"
                />
                <p v-if="inputError" class="mt-1.5 text-[11px] text-red-600 dark:text-red-400">
                  {{ inputError }}
                </p>
              </div>
              <div class="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
                <button
                  type="button"
                  class="btn-secondary h-8 px-3 text-xs"
                  :disabled="inputBusy"
                  @click="closeInputDialog"
                >
                  取消
                </button>
                <button
                  type="button"
                  class="btn-primary h-8 px-3 text-xs"
                  :disabled="inputBusy"
                  @click="submitInputDialog"
                >
                  <Icon
                    v-if="inputBusy"
                    icon="lucide:loader-circle"
                    class="h-3.5 w-3.5 animate-spin"
                  />
                  {{ inputMode === 'rename' ? '保存' : '创建' }}
                </button>
              </div>
            </motion.div>
          </DialogContent>
        </AnimatePresence>
      </DialogPortal>
    </DialogRoot>

    <DialogRoot
      :open="deleteVisible"
      @update:open="
        (open) => {
          if (!open) closeDeleteDialog();
        }
      "
    >
      <DialogPortal>
        <AnimatePresence>
          <DialogOverlay v-if="deleteVisible" key="storage-delete-overlay" force-mount as-child>
            <motion.div
              class="fixed inset-0 z-40 bg-black/45 backdrop-blur-sm"
              :initial="{ opacity: 0 }"
              :animate="{ opacity: 1 }"
              :exit="{ opacity: 0 }"
              :transition="{ duration: 0.18 }"
            />
          </DialogOverlay>
        </AnimatePresence>
        <AnimatePresence :on-exit-complete="clearDeleteDialog">
          <DialogContent v-if="deleteVisible" key="storage-delete-dialog" force-mount as-child>
            <motion.div
              data-storage-delete-dialog
              class="fixed top-1/2 left-1/2 z-50 w-[calc(100%-3rem)] max-w-[420px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl outline-none"
              :initial="{ opacity: 0, scale: 0.96, y: 10 }"
              :animate="{ opacity: 1, scale: 1, y: 0 }"
              :exit="{ opacity: 0, scale: 0.96, y: 8 }"
              :transition="{ type: 'spring', stiffness: 420, damping: 32 }"
            >
              <div class="px-5 pt-5 pb-4">
                <div class="flex items-start gap-3">
                  <span
                    class="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-red-500/10 text-red-600 dark:text-red-400"
                  >
                    <Icon icon="lucide:trash-2" class="h-4 w-4" />
                  </span>
                  <div class="min-w-0 flex-1">
                    <DialogTitle class="text-sm font-semibold tracking-tight">
                      删除 {{ pendingDelete.length }} 个项目
                    </DialogTitle>
                    <DialogDescription class="mt-0.5 text-[11px] leading-relaxed text-muted">
                      将从手机中永久删除以下项目，删除后无法恢复：
                    </DialogDescription>
                    <ul
                      class="mt-2 max-h-28 space-y-1 overflow-y-auto rounded-lg border border-line bg-canvas/50 px-2.5 py-2 text-[11px]"
                    >
                      <li
                        v-for="item in pendingDelete.slice(0, 6)"
                        :key="item.path"
                        class="flex items-center gap-1.5"
                      >
                        <Icon
                          :icon="item.isDir ? 'lucide:folder' : 'lucide:file'"
                          class="h-3.5 w-3.5 shrink-0 text-muted"
                        />
                        <span class="truncate">{{ item.name }}</span>
                        <span v-if="item.isDir" class="shrink-0 text-[10px] text-muted">
                          （文件夹及内容）
                        </span>
                      </li>
                      <li v-if="pendingDelete.length > 6" class="pl-5 text-[10px] text-muted">
                        还有 {{ pendingDelete.length - 6 }} 个项目…
                      </li>
                    </ul>
                    <p
                      v-if="deleteHasSensitive"
                      class="mt-2 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-red-600 dark:text-red-400"
                    >
                      所选内容包含 Android/data 或 Android/obb
                      等敏感目录，删除后可能导致对应应用异常或数据丢失。
                    </p>
                  </div>
                </div>
              </div>
              <div class="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
                <button
                  type="button"
                  class="btn-secondary h-8 px-3 text-xs"
                  :disabled="deleteBusy"
                  @click="closeDeleteDialog"
                >
                  取消
                </button>
                <button
                  type="button"
                  class="btn-primary h-8 bg-red-600 px-3 text-xs hover:brightness-95"
                  data-storage-confirm-delete
                  :disabled="deleteBusy"
                  @click="confirmDelete"
                >
                  <Icon
                    v-if="deleteBusy"
                    icon="lucide:loader-circle"
                    class="h-3.5 w-3.5 animate-spin"
                  />
                  确认删除
                </button>
              </div>
            </motion.div>
          </DialogContent>
        </AnimatePresence>
      </DialogPortal>
    </DialogRoot>
  </section>
</template>
