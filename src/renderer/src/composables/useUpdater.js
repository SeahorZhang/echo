import { computed, onMounted, onUnmounted, ref } from 'vue';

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

  // 检查与下载都在后台静默进行，只有安装包下载校验完成后才展示提示
  const isDownloaded = computed(() => status.value.state === 'downloaded');
  const isVisible = computed(() => isDownloaded.value);
  const version = computed(() => status.value.version ?? '');
  const title = computed(() => (isDownloaded.value ? '更新已就绪' : ''));
  const text = computed(() => (isDownloaded.value ? '已在后台下载完成，重启 Echo 后自动安装' : ''));

  const check = () => updater?.check();
  const install = () => updater?.install();
  const cancel = () => updater?.cancel();

  return {
    status,
    title,
    text,
    version,
    isVisible,
    isDownloaded,
    check,
    install,
    cancel,
  };
}
