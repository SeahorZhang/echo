<script setup>
import { Icon } from '@iconify/vue';
import { AnimatePresence, motion } from 'motion-v';
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useDevices } from '../stores/devices';
import AppScrollArea from './AppScrollArea.vue';

const props = defineProps({
  open: {
    type: Boolean,
    default: false,
  },
});

const emit = defineEmits(['close']);

const {
  state,
  connectDiscovered,
  startConnectionFlow,
  startCodeConnectionFlow,
  submitConnectionCode,
  retryConnectionFlow,
  cancelConnectionFlow,
  attachConnectionFlow,
  listWirelessPairingDevices,
} = useDevices();

const flow = computed(
  () =>
    state.connectionFlow ?? {
      status: 'idle',
      mode: 'qr',
      message: '',
      error: '',
      qrMatrix: [],
      qrAddress: '',
      retryMode: '',
      retryLabel: '',
      canSwitchToCode: false,
      canSwitchToQr: false,
    },
);

const pairCode = ref('');
const pairingServices = ref([]);
const selectedPairingAddress = ref('');
const submittingCode = ref(false);
const localError = ref('');
const connectError = ref('');
const baseDeviceCount = ref(0);
let codePollTimer = null;
let codePollBusy = false;

const nearbyPhones = computed(() => state.discovered ?? []);
const isCodeMode = computed(() => flow.value.mode === 'code');
const isQrFlow = computed(() => flow.value.mode !== 'code');
const isBusy = computed(() =>
  ['preparing', 'installing', 'launching', 'waiting-app'].includes(flow.value.status),
);
const isError = computed(() => flow.value.status === 'error');

const qrMatrix = computed(() => flow.value.qrMatrix ?? []);
const qrRows = computed(() => qrMatrix.value.length);
const qrColumns = computed(() => qrMatrix.value[0]?.length ?? 0);
const qrPath = computed(() => {
  const matrix = qrMatrix.value;
  if (!matrix.length) {
    return '';
  }
  let path = '';
  for (let y = 0; y < matrix.length; y += 1) {
    const row = matrix[y] ?? [];
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x += 1;
        continue;
      }
      const start = x;
      while (x < row.length && row[x]) {
        x += 1;
      }
      path += `M${start} ${y}h${x - start}v1h-${x - start}z`;
    }
  }
  return path;
});

const selectedPairingService = computed(
  () =>
    pairingServices.value.find((item) => item.address === selectedPairingAddress.value) ??
    pairingServices.value[0] ??
    null,
);
const canSubmitCode = computed(
  () =>
    Boolean(selectedPairingService.value?.address) &&
    /^\d{6}$/.test(pairCode.value) &&
    !submittingCode.value &&
    !isBusy.value,
);

const description = computed(() => {
  if (isError.value) {
    return '按提示重试即可，不需要在电脑上输入 IP 地址';
  }
  if (isCodeMode.value) {
    return '在手机无线调试页用 6 位配对码连接，配对后自动安装并启动 Echo 手机端';
  }
  return '手机无线调试扫码配对，完成后自动连接电脑并打开 Echo 手机端';
});

const qrStatusText = computed(() => {
  if (flow.value.message) {
    return flow.value.message;
  }
  if (flow.value.status === 'waiting-qr') {
    return qrPath.value ? '等待手机扫码…' : '正在生成配对二维码…';
  }
  return '';
});

function stopCodePolling() {
  if (codePollTimer) {
    clearInterval(codePollTimer);
    codePollTimer = null;
  }
}

async function pollPairingServices() {
  if (codePollBusy) {
    return;
  }
  codePollBusy = true;
  try {
    const result = await listWirelessPairingDevices();
    const services = Array.isArray(result?.services) ? result.services : [];
    pairingServices.value = services;
    if (!selectedPairingAddress.value && services.length) {
      selectedPairingAddress.value = services[0].address;
    }
    if (
      selectedPairingAddress.value &&
      !services.some((item) => item.address === selectedPairingAddress.value)
    ) {
      selectedPairingAddress.value = services[0]?.address ?? '';
    }
  } finally {
    codePollBusy = false;
  }
}

function startCodePolling() {
  stopCodePolling();
  pollPairingServices();
  codePollTimer = setInterval(pollPairingServices, 1200);
}

function resetLocalState() {
  baseDeviceCount.value = state.devices?.length ?? 0;
  pairCode.value = '';
  pairingServices.value = [];
  selectedPairingAddress.value = '';
  submittingCode.value = false;
  localError.value = '';
  connectError.value = '';
}

async function switchToCode() {
  resetLocalState();
  await startCodeConnectionFlow();
  if (flow.value.status === 'waiting-code') {
    startCodePolling();
  }
}

async function switchToQr() {
  resetLocalState();
  stopCodePolling();
  await startConnectionFlow({ mode: 'qr' });
}

async function retry() {
  resetLocalState();
  stopCodePolling();
  await retryConnectionFlow();
  if (flow.value.status === 'waiting-code') {
    startCodePolling();
  }
}

function onPairCodeInput(event) {
  pairCode.value = String(event.target?.value ?? '')
    .replace(/\D/g, '')
    .slice(0, 6);
  localError.value = '';
}

async function submitCode() {
  if (!canSubmitCode.value) {
    return;
  }
  submittingCode.value = true;
  localError.value = '';
  try {
    const flowState = await submitConnectionCode(
      selectedPairingService.value.address,
      pairCode.value,
    );
    if (flowState?.status === 'error') {
      localError.value = flowState.error || '配对失败，请重新输入手机上的配对码';
    }
  } finally {
    submittingCode.value = false;
  }
  if (flow.value.status === 'waiting-code') {
    startCodePolling();
  } else {
    stopCodePolling();
  }
}

const isConnecting = (item) => Boolean(state.connecting?.[item.host]);
const isPaired = (item) =>
  Boolean(state.pairedDevices?.some((paired) => paired.deviceId === item.id));
const anyConnecting = computed(() => nearbyPhones.value.some((item) => isConnecting(item)));

async function connectNearby(item) {
  if (isConnecting(item)) {
    return;
  }
  connectError.value = '';
  const result = await connectDiscovered(item);
  if (result?.ok === false) {
    connectError.value = result.error || `无法连接到 ${item.host}`;
  }
}

// 手机主动发起连接并等待电脑确认时，收起连接弹窗，由配对确认弹窗接管
watch(
  () => state.pairRequests.length,
  (count) => {
    if (props.open && count > 0) {
      cancelConnectionFlow();
      emit('close');
    }
  },
);

watch(
  () => props.open,
  (open) => {
    if (open) {
      resetLocalState();
      stopCodePolling();
      if (isBusy.value) {
        // 后台收尾期间重新打开弹窗：继续展示当前进度并在完成后自动收起
        attachConnectionFlow();
      } else {
        startConnectionFlow({ mode: 'qr' });
      }
    } else {
      stopCodePolling();
      cancelConnectionFlow();
    }
  },
  { immediate: true },
);

// 附近的手机由电脑主动发起连接：设备真正上线后收起弹窗
watch(
  () => state.devices.length,
  (count) => {
    if (props.open && count > baseDeviceCount.value) {
      cancelConnectionFlow();
      emit('close');
    }
  },
);

watch(
  () => flow.value.status,
  (status) => {
    if (!props.open) {
      return;
    }
    if (status === 'connected') {
      stopCodePolling();
      emit('close');
      return;
    }
    if (status === 'waiting-code') {
      startCodePolling();
    } else {
      stopCodePolling();
    }
  },
);

onBeforeUnmount(() => {
  stopCodePolling();
  cancelConnectionFlow();
});
</script>

<template>
  <DialogRoot
    :open="open"
    @update:open="
      (value) => {
        if (!value) emit('close');
      }
    "
  >
    <DialogPortal>
      <AnimatePresence>
        <DialogOverlay v-if="open" key="add-device-overlay" force-mount as-child>
          <motion.div
            class="fixed inset-0 z-40 bg-black/45 backdrop-blur-sm"
            :initial="{ opacity: 0 }"
            :animate="{ opacity: 1 }"
            :exit="{ opacity: 0 }"
            :transition="{ duration: 0.2 }"
          />
        </DialogOverlay>
      </AnimatePresence>

      <AnimatePresence>
        <DialogContent v-if="open" key="add-device-dialog" force-mount as-child>
          <motion.div
            class="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-3rem)] w-[calc(100%-3rem)] max-w-[500px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl outline-none"
            :initial="{ opacity: 0, scale: 0.96, y: 12 }"
            :animate="{ opacity: 1, scale: 1, y: 0 }"
            :exit="{ opacity: 0, scale: 0.96, y: 8 }"
            :transition="{ type: 'spring', stiffness: 420, damping: 32 }"
          >
            <div class="flex shrink-0 items-start justify-between gap-4 px-5 pt-5 pb-4">
              <div>
                <DialogTitle class="text-base font-semibold tracking-tight">连接手机</DialogTitle>
                <DialogDescription class="mt-0.5 text-xs text-muted">
                  {{ description }}
                </DialogDescription>
              </div>
              <DialogClose as-child>
                <button type="button" class="icon-btn" aria-label="关闭">
                  <Icon icon="lucide:x" class="h-4 w-4" />
                </button>
              </DialogClose>
            </div>

            <AppScrollArea class="min-h-0 flex-1" viewport-class="px-5 pb-5">
              <div class="flex flex-col">
                <!-- 已配对 / 附近手机：放在最上方直接展示，无需展开 -->
                <section
                  class="mb-3 rounded-xl border border-line bg-canvas/60 p-3.5"
                  data-nearby-phones
                >
                  <div class="flex items-center justify-between gap-2">
                    <p class="flex items-center gap-1.5 text-xs font-semibold">
                      <Icon icon="lucide:smartphone" class="h-3.5 w-3.5 text-accent" />
                      附近的手机
                    </p>
                    <span v-if="nearbyPhones.length" class="chip bg-surface text-muted">
                      {{ nearbyPhones.length }} 台
                    </span>
                  </div>
                  <p class="mt-1 text-[11px] leading-relaxed text-muted">
                    同一 Wi-Fi 下已打开 Echo 的手机，点击连接后在手机上确认即可。
                  </p>
                  <ul v-if="nearbyPhones.length" class="mt-2.5 space-y-2">
                    <li
                      v-for="item in nearbyPhones"
                      :key="item.id"
                      class="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface px-3 py-2.5"
                    >
                      <div class="flex min-w-0 items-center gap-2.5">
                        <span
                          class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-canvas text-muted"
                        >
                          <Icon icon="lucide:smartphone" class="h-4 w-4" />
                        </span>
                        <div class="min-w-0">
                          <p class="flex items-center gap-1.5 text-xs font-medium">
                            <span class="truncate">{{ item.name }}</span>
                            <span
                              v-if="isPaired(item)"
                              class="shrink-0 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400"
                            >
                              已配对
                            </span>
                            <span
                              v-else
                              class="shrink-0 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400"
                            >
                              首次需确认
                            </span>
                          </p>
                          <p class="mt-0.5 flex items-center gap-1 text-[11px] text-muted">
                            <Icon icon="lucide:wifi" class="h-3 w-3" />
                            {{ item.os ? `${item.os} · ` : '' }}{{ item.host }}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        class="btn-secondary inline-flex h-7 shrink-0 items-center gap-1 px-2.5 text-[11px] disabled:opacity-60"
                        :disabled="isConnecting(item)"
                        data-connect-nearby
                        @click="connectNearby(item)"
                      >
                        <Icon
                          v-if="isConnecting(item)"
                          icon="lucide:loader-circle"
                          class="h-3 w-3 animate-spin"
                        />
                        {{ isConnecting(item) ? '等待确认…' : '连接' }}
                      </button>
                    </li>
                  </ul>
                  <p
                    v-else
                    class="mt-2 rounded-xl border border-dashed border-line bg-surface px-3 py-3 text-center text-[11px] leading-relaxed text-muted"
                  >
                    正在搜索同一 Wi-Fi 下的手机…<br />
                    请在手机上打开 Echo 并保持 App 运行
                  </p>
                  <p
                    v-if="connectError"
                    class="mt-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-[11px] leading-relaxed text-red-600 dark:text-red-400"
                  >
                    {{ connectError }}
                  </p>
                  <p v-if="nearbyPhones.length" class="mt-2 text-[11px] leading-relaxed text-muted">
                    <template v-if="anyConnecting">请在手机上点击「允许连接」完成确认。</template>
                    <template v-else>点击「连接」后，需要在手机上确认是否允许连接。</template>
                  </p>
                </section>

                <!-- 连接失败：只展示原因与唯一恢复动作 -->
                <section v-if="isError" class="rounded-xl border border-line bg-canvas/60 p-4">
                  <div
                    class="flex items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-xs leading-relaxed text-red-600 dark:text-red-400"
                    data-pair-error
                  >
                    <Icon icon="lucide:circle-alert" class="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{{ flow.error || '连接失败，请重试' }}</span>
                  </div>
                  <div class="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      class="btn-primary inline-flex h-8 items-center gap-1.5 px-3 text-xs"
                      data-pair-retry
                      @click="retry()"
                    >
                      <Icon icon="lucide:refresh-cw" class="h-3.5 w-3.5" />
                      {{ flow.retryLabel || '重试' }}
                    </button>
                    <button
                      v-if="flow.canSwitchToCode"
                      type="button"
                      class="hover:text-ink text-[11px] text-muted transition-colors"
                      data-use-code-connect
                      @click="switchToCode()"
                    >
                      改用 6 位配对码
                    </button>
                    <button
                      v-if="flow.canSwitchToQr"
                      type="button"
                      class="hover:text-ink text-[11px] text-muted transition-colors"
                      @click="switchToQr()"
                    >
                      改用扫码配对
                    </button>
                  </div>
                </section>

                <!-- 自动准备手机端阶段：不再显示二维码，只展示当前动作 -->
                <section
                  v-else-if="isBusy"
                  class="flex flex-col items-center justify-center rounded-xl border border-line bg-canvas/60 px-4 py-8 text-center"
                  data-connection-progress
                >
                  <div
                    class="grid h-12 w-12 place-items-center rounded-2xl bg-accent/10 text-accent"
                  >
                    <Icon icon="lucide:loader-circle" class="h-6 w-6 animate-spin" />
                  </div>
                  <p class="mt-3 text-sm font-medium">{{ flow.message || '正在连接手机…' }}</p>
                  <p class="mt-1.5 max-w-[320px] text-[11px] leading-relaxed text-muted">
                    保持手机解锁并停留在当前界面，连接完成后会自动打开 Echo 手机端并进入 App 列表。
                  </p>
                </section>

                <!-- 无线调试 6 位配对码（旧系统 / 无法扫码时兜底） -->
                <section
                  v-else-if="isCodeMode"
                  class="rounded-xl border border-line bg-canvas/60 p-4"
                >
                  <div class="flex items-center justify-between gap-2">
                    <p class="text-xs font-semibold">用无线调试的 6 位配对码连接</p>
                    <button
                      type="button"
                      class="hover:text-ink text-[11px] text-muted transition-colors"
                      data-use-qr-connect
                      @click="switchToQr()"
                    >
                      ← 返回扫码
                    </button>
                  </div>
                  <p class="mt-1 text-[11px] leading-relaxed text-muted">
                    手机打开「设置 → 开发者选项 → 无线调试 →
                    使用配对码配对设备」，保持弹窗打开，Echo 会自动发现手机。
                  </p>
                  <div
                    class="mt-3 flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-[11px]"
                    :class="
                      selectedPairingService
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-line text-muted'
                    "
                    data-pair-service
                  >
                    <Icon
                      :icon="selectedPairingService ? 'lucide:smartphone' : 'lucide:loader-circle'"
                      :class="[
                        'h-3.5 w-3.5 shrink-0',
                        selectedPairingService ? '' : 'animate-spin',
                      ]"
                    />
                    <span v-if="selectedPairingService">
                      已发现手机 {{ selectedPairingService.host || selectedPairingService.address }}
                    </span>
                    <span v-else>等待手机打开「使用配对码配对设备」…</span>
                  </div>
                  <div class="mt-2.5 flex items-center gap-2">
                    <input
                      :value="pairCode"
                      type="text"
                      inputmode="numeric"
                      autocomplete="one-time-code"
                      maxlength="6"
                      placeholder="输入手机显示的 6 位配对码"
                      class="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 font-mono text-xs tracking-[0.2em] outline-none focus:border-accent/60"
                      data-pair-code
                      @input="onPairCodeInput"
                      @keydown.enter="submitCode()"
                    />
                    <button
                      type="button"
                      class="btn-primary inline-flex h-9 shrink-0 items-center gap-1.5 px-3.5 text-xs disabled:opacity-50"
                      :disabled="!canSubmitCode"
                      data-pair-submit
                      @click="submitCode()"
                    >
                      <Icon
                        v-if="submittingCode || flow.status === 'pairing-code'"
                        icon="lucide:loader-circle"
                        class="h-3.5 w-3.5 animate-spin"
                      />
                      {{
                        submittingCode || flow.status === 'pairing-code' ? '配对中…' : '配对并连接'
                      }}
                    </button>
                  </div>
                  <p
                    v-if="localError || flow.error"
                    class="mt-2 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-red-600 dark:text-red-400"
                    data-pair-error
                  >
                    {{ localError || flow.error }}
                  </p>
                  <p v-else-if="flow.status === 'pairing-code'" class="mt-2 text-[11px] text-muted">
                    正在配对并连接无线调试…
                  </p>
                </section>

                <!-- 首次连接主流程：只展示无线调试扫码 -->
                <template v-else-if="isQrFlow">
                  <section class="rounded-xl border border-line bg-canvas/60 p-3.5">
                    <div class="flex items-start gap-3.5">
                      <div
                        class="grid h-32 w-32 shrink-0 place-items-center overflow-hidden rounded-xl bg-white p-2 text-[#16181d]"
                      >
                        <svg
                          v-if="qrPath"
                          :viewBox="`0 0 ${qrColumns} ${qrRows}`"
                          class="h-full w-full"
                          shape-rendering="crispEdges"
                          aria-label="无线调试配对二维码"
                          role="img"
                        >
                          <path :d="qrPath" fill="currentColor" />
                        </svg>
                        <div
                          v-else
                          class="flex flex-col items-center gap-1.5 text-center text-[10px] leading-snug text-muted"
                        >
                          <Icon icon="lucide:loader-circle" class="h-5 w-5 animate-spin" />
                          正在生成二维码…
                        </div>
                      </div>
                      <div class="min-w-0 flex-1">
                        <p class="text-xs font-semibold">手机扫码配对无线调试</p>
                        <p
                          class="mt-1 text-[11px] leading-relaxed"
                          :class="qrPath ? 'text-muted' : 'text-accent'"
                          data-pair-qr-status
                        >
                          {{ qrStatusText }}
                        </p>
                        <p class="mt-1 text-[11px] leading-relaxed text-muted">
                          扫码后会自动完成配对、连接无线调试、安装并启动 Echo
                          手机端，电脑端无需再次确认。
                        </p>
                      </div>
                    </div>
                  </section>

                  <ol
                    class="mt-3 grid gap-1.5 rounded-xl border border-line bg-canvas/60 px-3.5 py-2.5"
                  >
                    <li class="flex items-start gap-2 text-[11px] leading-relaxed text-muted">
                      <span class="step-num">1</span>
                      <span
                        >手机打开「设置 → 开发者选项 →
                        无线调试」；首次使用需先在「全部参数与信息」连续点击「OS
                        版本」开启开发者选项</span
                      >
                    </li>
                    <li class="flex items-start gap-2 text-[11px] leading-relaxed text-muted">
                      <span class="step-num">2</span>
                      <span>点击「使用二维码配对设备」，扫描上方二维码</span>
                    </li>
                    <li class="flex items-start gap-2 text-[11px] leading-relaxed text-muted">
                      <span class="step-num">3</span>
                      <span>配对完成后自动连接电脑并安装启动 Echo 手机端，无需其他操作</span>
                    </li>
                  </ol>

                  <button
                    type="button"
                    class="hover:text-ink mt-3 self-start text-[11px] text-muted transition-colors"
                    data-use-code-connect
                    @click="switchToCode()"
                  >
                    无法扫码？改用 6 位配对码
                  </button>
                </template>
              </div>
            </AppScrollArea>
          </motion.div>
        </DialogContent>
      </AnimatePresence>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.step-num {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 16px;
  height: 16px;
  margin-top: 1px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
  font-size: 10px;
  font-weight: 700;
}
</style>
