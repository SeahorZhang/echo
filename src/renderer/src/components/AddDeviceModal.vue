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
import { renderSVG } from 'uqr';
import { computed, ref, watch } from 'vue';
import { useDevices } from '../stores/devices';
import AppScrollArea from './AppScrollArea.vue';

const props = defineProps({
  open: {
    type: Boolean,
    default: false,
  },
});

const emit = defineEmits(['close']);

const { state, connectDiscovered } = useDevices();

// 用 uqr 生成连接二维码：内容为 echoconnect:// 深链，扫码直接打开 Echo 手机端
const qrSvg = computed(() => {
  const qrText = state.info?.qrText;
  if (!qrText) {
    return '';
  }
  return renderSVG(qrText, { ecc: 'M' })
    .replace('fill="white"', 'fill="none"')
    .replace('fill="black"', 'fill="currentColor"');
});

// 手机端下载页地址（二维码走 Echo 私有协议，下载页地址在弹窗中以文本给出）
const downloadUrl = computed(() => {
  const info = state.info;
  if (!info) {
    return '';
  }
  return info.webUrl || `http://${info.host}:${info.webPort}/`;
});

// 附近手机：排除已经连接的设备
const nearbyPhones = computed(() =>
  state.discovered.filter(
    (item) =>
      !state.devices.some(
        (device) => device.id === item.id || (item.host && device.address === item.host),
      ),
  ),
);

const isConnecting = (item) => Boolean(state.connecting?.[item.host]);
const isPaired = (item) =>
  Boolean(state.pairedDevices?.some((paired) => paired.deviceId === item.id));
const installOpen = ref(false);
const connectError = ref('');
// 有附近手机时把安装引导折叠为次要入口，优先展示可直接连接的一键操作
const showInstallGuide = computed(() => !nearbyPhones.value.length || installOpen.value);

// 手机发起连接（打开 App 自动发现）时收起弹窗，由配对确认弹窗接管
watch(
  () => state.pairRequests.length,
  (count) => {
    if (props.open && count > 0) {
      emit('close');
    }
  },
);

// 连接成功（设备上线）后自动关闭弹窗，直接进入 App 选择
watch(
  () => state.devices.length,
  (count, previous) => {
    if (props.open && previous != null && count > previous) {
      emit('close');
    }
  },
);

watch(
  () => props.open,
  (open) => {
    if (open) {
      connectError.value = '';
      installOpen.value = false;
    }
  },
);

async function connect(item) {
  if (isConnecting(item)) {
    return;
  }
  connectError.value = '';
  const result = await connectDiscovered(item);
  if (result?.ok === false) {
    connectError.value = result.error || `无法连接到 ${item.host}`;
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
                  手机打开 Echo App 会自动连接；也可以从下方附近的手机中主动连接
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
                <!-- 附近的手机：发现设备后优先展示 -->
                <section :class="nearbyPhones.length ? 'order-1' : 'order-2 mt-4'">
                  <div class="flex items-center justify-between gap-2">
                    <p class="text-[11px] font-medium tracking-wide text-muted">附近的手机</p>
                    <span v-if="nearbyPhones.length" class="text-[11px] text-muted">
                      {{ nearbyPhones.length }} 台
                    </span>
                  </div>
                  <ul v-if="nearbyPhones.length" class="mt-2 space-y-2">
                    <li
                      v-for="item in nearbyPhones"
                      :key="item.id"
                      class="flex items-center justify-between gap-3 rounded-xl border border-line px-3 py-2.5"
                    >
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
                      <button
                        type="button"
                        class="btn-secondary inline-flex h-7 shrink-0 items-center gap-1 px-2.5 text-[11px] disabled:opacity-60"
                        :disabled="isConnecting(item)"
                        @click="connect(item)"
                      >
                        <Icon
                          v-if="isConnecting(item)"
                          icon="lucide:loader-circle"
                          class="h-3 w-3 animate-spin"
                        />
                        {{ isConnecting(item) ? '连接中…' : '连接' }}
                      </button>
                    </li>
                  </ul>
                  <p
                    v-else
                    class="mt-2 rounded-xl border border-dashed border-line px-3 py-4 text-center text-[11px] leading-relaxed text-muted"
                  >
                    正在搜索同一 Wi-Fi 下的手机…<br />
                    请在手机上打开 Echo App；若搜索不到，请确认手机与电脑连接同一个 Wi-Fi
                  </p>
                  <p
                    v-if="connectError"
                    class="mt-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-[11px] leading-relaxed text-red-600 dark:text-red-400"
                  >
                    {{ connectError }}
                  </p>
                  <p v-if="nearbyPhones.length" class="mt-2 text-[11px] leading-relaxed text-muted">
                    也可以在手机上直接打开 Echo App，会自动连接这台电脑。
                  </p>
                </section>

                <!-- 安装引导：无附近手机时默认展开，已发现手机时折叠为次要入口 -->
                <section
                  :class="
                    nearbyPhones.length ? 'order-2 mt-4 border-t border-line pt-3' : 'order-1'
                  "
                >
                  <button
                    v-if="nearbyPhones.length"
                    type="button"
                    class="flex w-full items-center justify-between gap-2 rounded-lg px-1 py-1.5 text-left text-[11px] font-medium text-muted transition hover:text-accent"
                    :aria-expanded="installOpen"
                    @click="installOpen = !installOpen"
                  >
                    <span class="flex items-center gap-1.5">
                      <Icon icon="lucide:smartphone" class="h-3.5 w-3.5" />
                      还没有安装手机端 App？查看扫码连接与下载
                    </span>
                    <Icon
                      :icon="installOpen ? 'lucide:chevron-up' : 'lucide:chevron-down'"
                      class="h-3.5 w-3.5 shrink-0"
                    />
                  </button>

                  <div v-if="showInstallGuide" :class="nearbyPhones.length ? 'mt-3' : ''">
                    <div
                      class="flex items-center gap-4 rounded-xl border border-line bg-canvas/60 p-3.5"
                    >
                      <div
                        v-if="qrSvg"
                        class="grid h-28 w-28 shrink-0 place-items-center rounded-xl bg-white p-1.5 text-[#16181d] [&>svg]:h-full [&>svg]:w-full"
                        v-html="qrSvg"
                      ></div>
                      <div
                        v-else
                        class="grid h-28 w-28 shrink-0 place-items-center rounded-xl border border-dashed border-line text-center text-[10px] leading-relaxed text-muted"
                      >
                        正在获取本机网络信息…
                      </div>
                      <div class="min-w-0">
                        <p class="text-xs font-semibold">手机扫码打开 Echo 手机端</p>
                        <p class="mt-1 text-[11px] leading-relaxed text-muted">
                          已安装 Echo 手机端 App 时，用手机相机扫码即可直接打开 App 并连接这台电脑。
                        </p>
                        <p v-if="downloadUrl" class="mt-1 text-[11px] leading-relaxed text-muted">
                          未安装 App？在手机浏览器输入下方地址下载安装：
                          <span class="mt-0.5 block font-mono text-[10px] break-all text-muted/80">
                            {{ downloadUrl }}
                          </span>
                        </p>
                      </div>
                    </div>

                    <ol
                      class="mt-3 grid gap-1.5 rounded-xl border border-line bg-canvas/60 px-3.5 py-2.5"
                    >
                      <li class="flex items-start gap-2 text-[11px] leading-relaxed text-muted">
                        <span class="step-num">1</span>
                        <span
                          >已安装 Echo 手机端 App：用手机相机扫码，直接打开 App 并连接这台电脑</span
                        >
                      </li>
                      <li class="flex items-start gap-2 text-[11px] leading-relaxed text-muted">
                        <span class="step-num">2</span>
                        <span
                          >未安装：在手机浏览器输入上方地址下载并安装 App，确保与电脑连接同一个
                          Wi-Fi</span
                        >
                      </li>
                      <li class="flex items-start gap-2 text-[11px] leading-relaxed text-muted">
                        <span class="step-num">3</span>
                        <span>在电脑端确认「允许连接」，之后会自动记住这台手机</span>
                      </li>
                    </ol>
                  </div>
                </section>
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
