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

const {
  state,
  closeWirelessGuide,
  recheckWirelessDebugging,
  pairWirelessDebugging,
  startWirelessPairing,
  stopWirelessPairing,
} = useDevices();

const visible = ref(false);
const displayedGuide = ref({ ...state.wirelessGuide });
const pairAddress = ref('');
const pairCode = ref('');
const canPair = computed(
  () => /^[^\s:]+:\d{1,5}$/.test(pairAddress.value.trim()) && /^\d{6}$/.test(pairCode.value.trim()),
);

const pairQr = computed(
  () => state.scrcpy?.pairQr ?? { status: 'idle', matrix: [], error: '', address: '' },
);
const qrRows = computed(() => pairQr.value.matrix?.length ?? 0);
const qrColumns = computed(() => pairQr.value.matrix?.[0]?.length ?? 0);
const qrPath = computed(() => {
  const matrix = pairQr.value.matrix ?? [];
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
const qrStatusText = computed(() => {
  switch (pairQr.value.status) {
    case 'starting':
      return '正在生成配对二维码…';
    case 'waiting':
      return '等待手机扫码…';
    case 'paired':
    case 'connected':
      return '配对成功，正在连接无线调试…';
    case 'error':
      return pairQr.value.error || '生成配对二维码失败，请点击刷新重试';
    default:
      return '';
  }
});

watch(
  () => state.wirelessGuide,
  (guide) => {
    if (guide.open) {
      const opening = !visible.value;
      if (opening) {
        pairAddress.value = '';
        pairCode.value = '';
      }
      displayedGuide.value = { ...guide };
      visible.value = true;
      if (opening) {
        startWirelessPairing();
      }
    } else {
      visible.value = false;
      stopWirelessPairing();
    }
  },
  { immediate: true, flush: 'sync' },
);

onBeforeUnmount(() => {
  stopWirelessPairing();
});
</script>

<template>
  <DialogRoot
    :open="visible"
    @update:open="
      (value) => {
        if (!value) closeWirelessGuide();
      }
    "
  >
    <DialogPortal>
      <AnimatePresence>
        <DialogOverlay v-if="visible" key="guide-overlay" force-mount as-child>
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
        <DialogContent v-if="visible" key="guide-dialog" force-mount as-child>
          <motion.div
            class="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-3rem)] w-[calc(100%-3rem)] max-w-[480px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl outline-none"
            :initial="{ opacity: 0, scale: 0.96, y: 12 }"
            :animate="{ opacity: 1, scale: 1, y: 0 }"
            :exit="{ opacity: 0, scale: 0.96, y: 8 }"
            :transition="{ type: 'spring', stiffness: 420, damping: 32 }"
          >
            <div class="flex shrink-0 items-start justify-between gap-4 px-5 pt-5 pb-4">
              <div class="flex min-w-0 items-start gap-3">
                <span
                  class="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400"
                >
                  <Icon icon="lucide:wifi" class="h-4.5 w-4.5" />
                </span>
                <div class="min-w-0">
                  <DialogTitle class="text-base font-semibold tracking-tight">
                    连接手机无线调试
                  </DialogTitle>
                  <DialogDescription class="mt-0.5 text-xs leading-relaxed text-muted">
                    手机已连接 Echo，但电脑尚未通过无线调试（ADB）连接手机
                  </DialogDescription>
                </div>
              </div>
              <DialogClose as-child>
                <button type="button" class="icon-btn" aria-label="关闭">
                  <Icon icon="lucide:x" class="h-4 w-4" />
                </button>
              </DialogClose>
            </div>

            <div class="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
              <!-- 扫码配对无线调试：渲染 adb pair --qr 生成的二维码，手机扫码后自动配对连接 -->
              <div class="rounded-xl border border-line bg-canvas/60 p-3.5">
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
                      <Icon
                        :icon="
                          pairQr.status === 'error' ? 'lucide:qr-code' : 'lucide:loader-circle'
                        "
                        :class="
                          pairQr.status === 'error'
                            ? 'h-7 w-7'
                            : 'h-5 w-5 animate-spin'
                        "
                      />
                      {{
                        pairQr.status === 'error'
                          ? '二维码生成失败'
                          : pairQr.status === 'starting'
                            ? '正在生成二维码…'
                            : '等待二维码…'
                      }}
                    </div>
                  </div>
                  <div class="min-w-0 flex-1">
                    <p class="text-xs font-semibold">手机扫码配对无线调试</p>
                    <p class="mt-1 text-[11px] leading-relaxed text-muted">
                      手机打开「设置 → 开发者选项 → 无线调试 →
                      使用二维码配对设备」，扫描左侧二维码即可自动配对并连接。
                    </p>
                    <p
                      v-if="qrStatusText"
                      class="mt-1.5 text-[11px] leading-relaxed font-medium"
                      :class="
                        pairQr.status === 'error'
                          ? 'text-red-600 dark:text-red-400'
                          : pairQr.status === 'waiting'
                            ? 'text-accent'
                            : 'text-emerald-600 dark:text-emerald-400'
                      "
                    >
                      {{ qrStatusText }}
                    </p>
                    <button
                      type="button"
                      class="btn-secondary mt-2 h-7 px-2.5 text-[11px]"
                      @click="startWirelessPairing()"
                    >
                      <Icon icon="lucide:refresh-cw" class="h-3 w-3" />
                      刷新二维码
                    </button>
                  </div>
                </div>
              </div>

              <details class="group mt-3 rounded-xl border border-line bg-canvas/60 px-3.5 py-2.5">
                <summary
                  class="flex cursor-pointer list-none items-center justify-between gap-2 text-[11px] font-medium text-muted transition hover:text-accent [&::-webkit-details-marker]:hidden"
                >
                  <span>无法扫码？使用 6 位配对码配对</span>
                  <Icon
                    icon="lucide:chevron-down"
                    class="h-3.5 w-3.5 shrink-0 transition group-open:rotate-180"
                  />
                </summary>
                <p class="mt-2 text-[11px] leading-relaxed text-muted">
                  在手机「无线调试 → 使用配对码配对设备」中查看 IP 地址和端口及 6
                  位配对码，配对期间保持该弹窗打开。
                </p>
                <div class="mt-2.5 grid gap-2">
                  <input
                    v-model="pairAddress"
                    type="text"
                    inputmode="decimal"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="配对地址，例如 192.168.1.20:41234"
                    class="h-8 w-full rounded-lg border border-line bg-surface px-2.5 text-[11px] transition outline-none placeholder:text-muted focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
                  />
                  <div class="flex items-center gap-2">
                    <input
                      v-model="pairCode"
                      type="text"
                      inputmode="numeric"
                      maxlength="6"
                      autocomplete="off"
                      spellcheck="false"
                      placeholder="6 位配对码"
                      class="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2.5 text-[11px] tracking-[0.2em] transition outline-none placeholder:tracking-normal placeholder:text-muted focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
                    />
                    <button
                      type="button"
                      class="btn-secondary h-8 shrink-0 px-3 text-[11px]"
                      :disabled="displayedGuide.pairing || !canPair"
                      @click="pairWirelessDebugging(pairAddress.trim(), pairCode.trim())"
                    >
                      <Icon
                        v-if="displayedGuide.pairing"
                        icon="lucide:loader-circle"
                        class="h-3.5 w-3.5 animate-spin"
                      />
                      {{ displayedGuide.pairing ? '正在配对…' : '配对并连接' }}
                    </button>
                  </div>
                </div>
              </details>

              <ol class="mt-3 grid gap-2.5">
                <li
                  class="flex items-start gap-2.5 rounded-xl border border-line bg-canvas/60 px-3.5 py-3"
                >
                  <span class="step-num">1</span>
                  <div class="min-w-0 text-[11px] leading-relaxed">
                    <p class="font-medium text-[#16181d] dark:text-[#e8ecf3]">开启开发者模式</p>
                    <p class="mt-0.5 text-muted">
                      打开手机「设置」→「我的设备」→「全部参数与信息」，连续点击「OS 版本」7
                      次，按提示输入锁屏密码即可开启。
                    </p>
                  </div>
                </li>
                <li
                  class="flex items-start gap-2.5 rounded-xl border border-line bg-canvas/60 px-3.5 py-3"
                >
                  <span class="step-num">2</span>
                  <div class="min-w-0 text-[11px] leading-relaxed">
                    <p class="font-medium text-[#16181d] dark:text-[#e8ecf3]">打开「无线调试」</p>
                    <p class="mt-0.5 text-muted">
                      返回「设置」→「更多设置」→「开发者选项」，打开「USB
                      调试」和「无线调试」两个开关。
                    </p>
                  </div>
                </li>
                <li
                  class="flex items-start gap-2.5 rounded-xl border border-line bg-canvas/60 px-3.5 py-3"
                >
                  <span class="step-num">3</span>
                  <div class="min-w-0 text-[11px] leading-relaxed">
                    <p class="font-medium text-[#16181d] dark:text-[#e8ecf3]">扫码或重新检测</p>
                    <p class="mt-0.5 text-muted">
                      保持手机与电脑连接同一个 Wi-Fi，用上方二维码完成配对后会自动连接；若已配对但仍未连上，点击下方「重新检测」。
                    </p>
                  </div>
                </li>
              </ol>

              <p
                class="mt-3 rounded-xl border border-line px-3.5 py-2.5 text-[11px] leading-relaxed text-muted"
              >
                其他品牌手机：通常在「设置 → 关于手机 /
                关于本机」连续点击「版本号」即可开启开发者模式，再进入「开发者选项」打开「无线调试」。
              </p>

              <p
                v-if="displayedGuide.notice"
                class="mt-2.5 rounded-xl border border-accent/30 bg-accent/10 px-3.5 py-2.5 text-[11px] leading-relaxed text-accent"
              >
                {{ displayedGuide.notice }}
              </p>

              <p
                v-if="displayedGuide.error"
                class="mt-2.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-[11px] leading-relaxed text-red-600 dark:text-red-400"
              >
                {{ displayedGuide.error }}
              </p>
            </div>

            <div
              class="flex shrink-0 items-center justify-end gap-2 border-t border-line px-5 py-3.5"
            >
              <button type="button" class="btn-secondary" @click="closeWirelessGuide()">
                取消
              </button>
              <button
                type="button"
                class="btn-primary"
                :disabled="displayedGuide.checking || displayedGuide.pairing"
                @click="recheckWirelessDebugging()"
              >
                <Icon
                  v-if="displayedGuide.checking"
                  icon="lucide:loader-circle"
                  class="h-3.5 w-3.5 animate-spin"
                />
                <Icon v-else icon="lucide:refresh-cw" class="h-3.5 w-3.5" />
                {{ displayedGuide.checking ? '正在检测…' : '重新检测' }}
              </button>
            </div>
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
  width: 18px;
  height: 18px;
  margin-top: 1px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
  font-size: 10px;
  font-weight: 700;
}
</style>
