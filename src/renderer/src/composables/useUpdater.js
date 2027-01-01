import { computed, onMounted, onUnmounted, ref } from 'vue';

const BUSY_STATES = new Set(['checking', 'available', 'downloading', 'downloaded', 'unsupported']);

export function useUpdater() {
  const updater = window.echo?.updater;
  const status = ref({});
  let unsubscribe = null;

  const apply = (next = {}) => {
    status.value = next;
  };

  onMounted(() => {
    if (!updater) {
      return;
    }
    unsubscribe = updater.onStatus(apply);
    updater
      .getStatus()
      .then(apply)
      .catch(() => apply({ state: 'error', message: '无法获取更新状态' }));
  });

  onUnmounted(() => {
    unsubscribe?.();
  });

  const text = computed(() => {
    const { state, version, percent, message } = status.value;
    switch (state) {
      case 'checking':
        return '正在检查更新…';
      case 'available':
        return `发现新版本 v${version}，正在下载…`;
      case 'downloading':
        return `正在下载更新 ${percent ?? 0}%`;
      case 'downloaded':
        return `新版本 v${version} 已下载，点击「重启安装」完成更新`;
      case 'not-available':
        return `当前已是最新版本${version ? ` v${version}` : ''}`;
      case 'error':
        return `检查更新失败：${message ?? '未知错误'}`;
      case 'unsupported':
        return message ?? '当前环境不支持自动更新';
      default:
        return '等待检查更新';
    }
  });

  const isDownloading = computed(() => status.value.state === 'downloading');
  const isDownloaded = computed(() => status.value.state === 'downloaded');
  const isBusy = computed(() => BUSY_STATES.has(status.value.state));
  const percent = computed(() => status.value.percent ?? 0);

  const check = () => updater?.check();
  const install = () => updater?.install();

  return { status, text, isDownloading, isDownloaded, isBusy, percent, check, install };
}
