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
    const { state, percent, message } = status.value;
    switch (state) {
      case 'available':
        return '准备下载更新…';
      case 'downloading':
        return `正在下载更新 ${percent ?? 0}%`;
      case 'downloaded':
        return '新版本已下载，重启即可完成更新';
      case 'error':
        return message ?? '更新失败';
      default:
        return '';
    }
  });

  const title = computed(() => {
    if (status.value.state === 'downloaded') return '更新已就绪';
    if (status.value.state === 'error') return '更新失败';
    return '发现新版本';
  });

  const version = computed(() => status.value.version ?? '');
  const isVisible = computed(
    () =>
      ['available', 'downloading', 'downloaded'].includes(status.value.state) ||
      (status.value.state === 'error' && Boolean(status.value.version)),
  );
  const isDownloading = computed(() => status.value.state === 'downloading');
  const isDownloaded = computed(() => status.value.state === 'downloaded');
  const isError = computed(() => status.value.state === 'error');
  const isBusy = computed(() => BUSY_STATES.has(status.value.state));
  const percent = computed(() => status.value.percent ?? 0);

  const check = () => updater?.check();
  const install = () => updater?.install();
  const cancel = () => updater?.cancel();

  return {
    status,
    text,
    title,
    version,
    isVisible,
    isDownloading,
    isDownloaded,
    isError,
    isBusy,
    percent,
    check,
    install,
    cancel,
  };
}
