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
import { renderSVG } from 'uqr';
import { computed, nextTick, ref, watch } from 'vue';
import { useDevices } from '../stores/devices';

const props = defineProps({
  open: {
    type: Boolean,
    default: false,
  },
});

const emit = defineEmits(['close']);

const { state, connectDiscovered, connectManual } = useDevices();

const manualIp = ref('');
const manualInput = ref(null);

// 自动无线调试（ADB 保活）状态提示：由主进程在 Echo App 连接后自动尝试，无需用户选择连接方式
const adbAutoHint = computed(() => {
  const scrcpyState = state.scrcpy;
  if (!scrcpyState) {
    return '';
  }
  if (scrcpyState.available === false) {
    return scrcpyState.error || '内置 adb 不可用';
  }
  const auto = scrcpyState.adbAuto;
  if (auto?.status === 'connected') {
    return `已自动连接无线调试${auto.address ? `：${auto.address}` : ''}`;
  }
  if (auto?.status === 'failed') {
    return '暂未发现无线调试服务：请确认手机已开启无线调试并完成过配对';
  }
  return 'Echo App 连接后将自动尝试无线调试';
});

// 用 uqr 生成真实的配对二维码（内容来自主进程的本机局域网地址与端口）
const qrSvg = computed(() => {
  const qrText = state.info?.qrText;
  if (!qrText) {
    return '';
  }
  return renderSVG(qrText, { ecc: 'M' })
    .replace('fill="white"', 'fill="none"')
    .replace('fill="black"', 'fill="currentColor"');
});

const isAdded = (item) => state.devices.some((device) => device.name === item.name);

watch(
  () => props.open,
  async (open) => {
    if (!open) {
      return;
    }
    manualIp.value = '';
    await nextTick();
    manualInput.value?.focus();
  },
);

function connect(item) {
  emit('close');
  connectDiscovered(item);
}

function submitManual() {
  if (connectManual(manualIp.value)) {
    emit('close');
  } else {
    manualInput.value?.focus();
  }
}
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
      <DialogOverlay as-child>
        <motion.div
          class="fixed inset-0 z-40 bg-black/45 backdrop-blur-sm"
          :initial="{ opacity: 0 }"
          :animate="{ opacity: 1 }"
          :transition="{ duration: 0.2 }"
        />
      </DialogOverlay>

      <DialogContent
        class="fixed top-1/2 left-1/2 z-50 max-h-[calc(100vh-3rem)] w-[calc(100%-3rem)] max-w-[540px] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-line bg-surface shadow-2xl outline-none"
      >
        <motion.div
          class="rounded-2xl p-5"
          :initial="{ opacity: 0, scale: 0.96, y: 12 }"
          :animate="{ opacity: 1, scale: 1, y: 0 }"
          :transition="{ type: 'spring', stiffness: 420, damping: 32 }"
        >
          <div class="flex items-start justify-between gap-4">
            <div>
              <DialogTitle class="text-base font-semibold tracking-tight">添加设备</DialogTitle>
              <DialogDescription class="mt-0.5 text-xs text-muted">
                连接手机后，在电脑上选择要投屏的 App
              </DialogDescription>
            </div>
            <DialogClose as-child>
              <button type="button" class="icon-btn" aria-label="关闭">
                <Icon icon="lucide:x" class="h-4 w-4" />
              </button>
            </DialogClose>
          </div>

          <div
            class="mt-4 flex items-center gap-4 rounded-xl border border-line bg-canvas/60 p-3.5"
          >
            <div
              v-if="qrSvg"
              class="grid h-24 w-24 shrink-0 place-items-center rounded-xl bg-white p-1.5 text-[#16181d] [&>svg]:h-full [&>svg]:w-full"
              v-html="qrSvg"
            ></div>
            <div
              v-else
              class="grid h-24 w-24 shrink-0 place-items-center rounded-xl border border-dashed border-line text-center text-[10px] leading-relaxed text-muted"
            >
              正在获取本机网络信息…
            </div>
            <div class="min-w-0">
              <p class="text-xs font-semibold">扫码下载手机端 App</p>
              <p class="mt-1 text-[11px] leading-relaxed text-muted">
                用手机相机或浏览器扫描左侧二维码，打开 Echo 手机端网页，下载安装 Android App
                后可同步真实 App 列表并投屏。
              </p>
              <p v-if="state.info" class="mt-1 truncate font-mono text-[10px] text-muted/80">
                {{ state.info.host }}:{{ state.info.webPort }}
              </p>
              <p class="mt-1 text-[10px] leading-relaxed text-muted">
                网页仅用于下载 App 与展示连接信息，不提供网页投屏。
              </p>
            </div>
          </div>

          <div
            class="mt-3 flex items-center justify-between gap-3 rounded-xl border border-line bg-canvas/60 px-3.5 py-2.5"
          >
            <div class="min-w-0">
              <p class="text-xs font-semibold">首次配对码</p>
              <p class="mt-0.5 text-[11px] leading-relaxed text-muted">
                手机首次连接时在 App 中输入此配对码；配对成功后自动保存令牌，后续连接无需再次输入。
              </p>
            </div>
            <span
              v-if="state.info?.pairingCode"
              class="shrink-0 font-mono text-lg font-semibold tracking-[0.2em] text-accent"
            >
              {{ state.info.pairingCode }}
            </span>
            <span v-else class="shrink-0 font-mono text-sm text-muted">— — —</span>
          </div>

          <div class="mt-3 rounded-xl border border-line bg-canvas/60 px-3.5 py-2.5">
            <p class="text-xs font-semibold">后台保活（自动无线调试）</p>
            <p class="mt-1 text-[11px] leading-relaxed text-muted">
              手机 App 连接后，电脑会自动通过 ADB 无线调试保持设备在线：即使 App
              退到后台或断开，投屏画面与设备也不会掉线，无需选择连接方式。若自动连接未成功，请确认手机已开启
              开发者选项 → 无线调试（首次需在手机端完成一次配对）。
            </p>
            <p
              v-if="adbAutoHint"
              class="mt-1 text-[10px]"
              :class="
                state.scrcpy?.adbAuto?.status === 'failed' || state.scrcpy?.available === false
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-muted'
              "
            >
              {{ adbAutoHint }}
            </p>
          </div>

          <div class="mt-4">
            <p class="text-[11px] font-medium tracking-wide text-muted">同一局域网发现的手机</p>
            <ul v-if="state.discovered.length" class="mt-2 space-y-2">
              <li
                v-for="item in state.discovered"
                :key="item.id"
                class="flex items-center justify-between gap-3 rounded-xl border border-line px-3 py-2"
              >
                <div class="min-w-0">
                  <p class="truncate text-xs font-medium">{{ item.name }}</p>
                  <p class="mt-0.5 flex items-center gap-1 text-[11px] text-muted">
                    <Icon icon="lucide:wifi" class="h-3 w-3" />
                    {{ item.os ? `${item.os} · ` : '' }}{{ item.host }}
                  </p>
                </div>
                <button
                  type="button"
                  class="btn-secondary h-7 px-2.5 text-[11px]"
                  :disabled="isAdded(item)"
                  @click="connect(item)"
                >
                  {{ isAdded(item) ? '已连接' : '连接' }}
                </button>
              </li>
            </ul>
            <p
              v-else
              class="mt-2 rounded-xl border border-dashed border-line px-3 py-4 text-center text-[11px] leading-relaxed text-muted"
            >
              正在监听局域网广播…也可以用手机扫码，或手动输入 IP 连接
            </p>
          </div>

          <div class="mt-4 flex gap-2">
            <input
              ref="manualInput"
              v-model="manualIp"
              type="text"
              placeholder="手动输入手机 IP（Android 手机端 App 已打开）"
              class="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 text-xs transition outline-none placeholder:text-muted focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
              @keydown.enter="submitManual"
            />
            <button type="button" class="btn-secondary" @click="submitManual">连接投屏</button>
          </div>
        </motion.div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
