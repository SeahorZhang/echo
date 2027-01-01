<script setup>
import { computed } from 'vue';
import appIcon from '../../../assets/img/icon.svg';
import { useDevices } from '../stores/devices';

const { state, revokePairedDevice } = useDevices();

function handleRevoke(device) {
  revokePairedDevice(device);
}

// 自动无线调试（ADB 保活）状态提示：由主进程在 Echo App 连接后自动尝试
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

const versions = computed(() => {
  const info = window.echo?.versions;
  if (!info) {
    return [];
  }
  return [
    { label: 'Electron', value: info.electron },
    { label: 'Chromium', value: info.chrome },
    { label: 'Node.js', value: info.node },
  ];
});

const tips = [
  '手机与电脑需处于同一局域网：Android 手机安装 Echo 手机端 App 后会自动发现电脑；扫描电脑端二维码可打开手机端网页，下载 App 并查看连接信息。',
  '在「投屏」页上方选择投屏手机，在下方 App 列表中点选要投屏的 App，可同时投屏多个 App，点击投屏胶囊上的 × 可单独停止。',
  'Android 手机端 App 会同步手机上真实已安装的 App 与图标，并支持电脑主动重连（最近投屏「重新投屏」）。',
  '应用更新通过 GitHub Releases 自动推送，可在左下角手动检查。',
];
</script>

<template>
  <section class="h-full space-y-4 overflow-y-auto">
    <div class="rounded-2xl border border-line bg-surface p-5">
      <h2 class="text-sm font-semibold">关于 Echo</h2>
      <p class="mt-1 text-xs leading-relaxed text-muted">
        Echo 是一款手机 App 投屏软件：在手机上打开任意 App，即可把该 App
        的画面投屏到电脑，支持同时连接多台手机并切换管理。
      </p>
      <div class="mt-4 flex items-center gap-3">
        <img :src="appIcon" alt="" class="h-12 w-12 shrink-0" />
        <div>
          <p class="text-sm font-semibold">Echo</p>
          <p class="text-[11px] text-muted">手机 App 投屏到电脑</p>
        </div>
      </div>
    </div>

    <div class="rounded-2xl border border-line bg-surface p-5">
      <h2 class="text-sm font-semibold">后台保活（自动无线调试）</h2>
      <p class="mt-1.5 text-xs leading-relaxed text-muted">
        手机 App 连接后，电脑会自动通过 ADB 无线调试保持设备在线：即使 App
        退到后台或断开，投屏画面与设备也不会掉线，无需选择连接方式。若自动连接未成功，请确认手机已开启
        开发者选项 → 无线调试（首次需在手机端系统弹窗中完成一次配对）。
      </p>
      <p
        v-if="adbAutoHint"
        class="mt-2 text-[11px]"
        :class="
          state.scrcpy?.adbAuto?.status === 'failed' || state.scrcpy?.available === false
            ? 'text-amber-600 dark:text-amber-400'
            : 'text-muted'
        "
      >
        {{ adbAutoHint }}
      </p>
    </div>

    <div class="rounded-2xl border border-line bg-surface p-5">
      <h2 class="text-sm font-semibold">已配对设备</h2>
      <p class="mt-1.5 text-xs leading-relaxed text-muted">
        允许连接过的手机令牌会保存在本机；撤销后该手机下次连接需要在电脑端重新确认配对。
      </p>
      <ul v-if="state.pairedDevices.length" class="mt-3 space-y-2">
        <li
          v-for="item in state.pairedDevices"
          :key="item.deviceId"
          class="flex items-center justify-between gap-3 rounded-xl border border-line px-3 py-2"
        >
          <div class="min-w-0">
            <p class="truncate text-xs font-medium">{{ item.name }}</p>
            <p class="mt-0.5 truncate text-[11px] text-muted">
              {{ item.os || 'Android 手机' }}{{ item.address ? ` · ${item.address}` : '' }}
            </p>
          </div>
          <button
            type="button"
            class="inline-flex h-7 shrink-0 items-center rounded-lg px-2.5 text-[11px] font-medium text-muted transition hover:bg-red-500/10 hover:text-red-600 dark:hover:bg-red-500/15 dark:hover:text-red-400"
            :aria-label="`撤销 ${item.name} 的配对`"
            @click="handleRevoke(item)"
          >
            撤销配对
          </button>
        </li>
      </ul>
      <p
        v-else
        class="mt-2 rounded-xl border border-dashed border-line px-3 py-3 text-center text-[11px] text-muted"
      >
        暂无已配对设备
      </p>
    </div>

    <div class="rounded-2xl border border-line bg-surface p-5">
      <h2 class="text-sm font-semibold">运行环境</h2>
      <ul class="mt-3 space-y-1.5 font-mono text-[11px] leading-relaxed">
        <li v-for="item in versions" :key="item.label" class="flex justify-between gap-8">
          <span>{{ item.label }}</span>
          <span class="text-muted">{{ item.value }}</span>
        </li>
      </ul>
    </div>

    <div class="rounded-2xl border border-line bg-surface p-5">
      <h2 class="text-sm font-semibold">使用提示</h2>
      <ul class="mt-2.5 space-y-2 text-xs leading-relaxed text-muted">
        <li v-for="tip in tips" :key="tip" class="flex gap-2">
          <span class="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-accent"></span>
          <span>{{ tip }}</span>
        </li>
      </ul>
    </div>
  </section>
</template>
