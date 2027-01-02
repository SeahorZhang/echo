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
import { computed, ref, watch } from 'vue';
import { useDevices } from '../stores/devices';

const {
  state,
  closeWirelessGuide,
  recheckWirelessDebugging,
  pairWirelessDebugging,
} = useDevices();

const visible = ref(false);
const displayedGuide = ref({ ...state.wirelessGuide });
const pairingCode = ref('');
const unauthorized = computed(() => {
  const auto = state.scrcpy?.adbAuto;
  return Boolean(
    auto?.status === 'unauthorized' &&
    auto.host &&
    auto.host === (displayedGuide.value.host || state.wirelessGuide.host),
  );
});

watch(
  () => state.wirelessGuide,
  (guide) => {
    if (guide.open) {
      displayedGuide.value = { ...guide };
      visible.value = true;
    } else {
      visible.value = false;
      pairingCode.value = '';
    }
  },
  { immediate: true, flush: 'sync' },
);

const pairingCodeReady = computed(() => /^\d{6}$/.test(pairingCode.value.trim()));

function submitPairingCode() {
  if (!pairingCodeReady.value || displayedGuide.value.pairing) {
    return;
  }
  pairWirelessDebugging(pairingCode.value.trim());
}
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
                    {{ unauthorized ? '重新授权无线调试' : '连接手机无线调试' }}
                  </DialogTitle>
                  <DialogDescription class="mt-0.5 text-xs leading-relaxed text-muted">
                    {{
                      unauthorized
                        ? '手机已开启无线调试，这台电脑需要重新配对授权一次'
                        : '手机已连接 Echo，但电脑尚未通过无线调试（ADB）连接手机'
                    }}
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
              <p
                v-if="unauthorized"
                data-wireless-unauthorized
                class="mb-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-3 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300"
              >
                手机已开启无线调试，但这台电脑之前的无线调试授权已失效。请在手机「无线调试 →
                已配对的设备」中删除旧的 Echo / 电脑记录，再点击「使用配对码配对设备」，输入手机弹窗中显示的
                6 位配对码即可重新授权（仅需这一次）。
              </p>
              <div
                v-if="unauthorized"
                data-wireless-pair-form
                class="mb-3 rounded-xl border border-line bg-canvas/60 px-3.5 py-3"
              >
                <p class="text-[11px] font-medium text-[#16181d] dark:text-[#e8ecf3]">
                  重新授权这台电脑
                </p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-muted">
                  保持手机上的配对弹窗打开，输入手机显示的 6 位配对码，配对地址会自动发现。
                </p>
                <div class="mt-2 flex items-center gap-2">
                  <input
                    v-model="pairingCode"
                    data-wireless-pair-code
                    type="text"
                    inputmode="numeric"
                    maxlength="6"
                    autocomplete="one-time-code"
                    placeholder="6 位配对码"
                    class="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2.5 text-xs tracking-[0.2em] outline-none placeholder:tracking-normal placeholder:text-muted focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
                    :disabled="displayedGuide.pairing"
                    @input="pairingCode = pairingCode.replace(/\D/g, '').slice(0, 6)"
                    @keydown.enter.prevent="submitPairingCode"
                  />
                  <button
                    type="button"
                    data-wireless-pair-submit
                    class="btn-primary h-8 shrink-0 px-3 text-[11px]"
                    :disabled="!pairingCodeReady || displayedGuide.pairing"
                    @click="submitPairingCode"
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
              <ol v-if="!unauthorized" class="grid gap-2.5">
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
                    <p class="font-medium text-[#16181d] dark:text-[#e8ecf3]">重新检测并继续投屏</p>
                    <p class="mt-0.5 text-muted">
                      保持手机与电脑连接同一个
                      Wi-Fi，点击下方「重新检测」；检测成功后会自动开始投屏。若已开启无线调试仍检测不到，请在手机「无线调试
                      → 已配对的设备」中确认已配对 Echo 或电脑，必要时重新配对后再检测。
                    </p>
                  </div>
                </li>
              </ol>

              <p
                v-if="!unauthorized"
                class="mt-3 rounded-xl border border-line px-3.5 py-2.5 text-[11px] leading-relaxed text-muted"
              >
                其他品牌手机：通常在「设置 → 关于手机 /
                关于本机」连续点击「版本号」即可开启开发者模式，再进入「开发者选项」打开「无线调试」。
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
                :disabled="displayedGuide.checking"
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
