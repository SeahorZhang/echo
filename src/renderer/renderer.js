const versionsEl = document.getElementById('versions');

if (window.echo) {
  const items = [
    ['Electron', window.echo.versions.electron],
    ['Chromium', window.echo.versions.chrome],
    ['Node.js', window.echo.versions.node],
  ];

  for (const [label, value] of items) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    const version = document.createElement('span');
    name.textContent = label;
    version.textContent = value;
    version.className = 'text-[#59636e] dark:text-[#9198a1]';
    li.className = 'flex justify-between gap-8';
    li.append(name, version);
    versionsEl.append(li);
  }
}

const updater = window.echo?.updater;

if (updater) {
  const statusEl = document.getElementById('update-status');
  const checkBtn = document.getElementById('update-check');
  const installBtn = document.getElementById('update-install');
  const progressEl = document.getElementById('update-progress');
  const progressBar = document.getElementById('update-progress-bar');

  const busyStates = new Set(['checking', 'available', 'downloading', 'downloaded', 'unsupported']);

  const render = (status = {}) => {
    const { state, version, percent, message } = status;

    installBtn.classList.toggle('hidden', state !== 'downloaded');
    progressEl.classList.toggle('hidden', state !== 'downloading');
    checkBtn.disabled = busyStates.has(state);

    if (state === 'downloading') {
      progressBar.style.width = `${percent ?? 0}%`;
    }

    switch (state) {
      case 'checking':
        statusEl.textContent = '正在检查更新…';
        break;
      case 'available':
        statusEl.textContent = `发现新版本 v${version}，正在下载…`;
        break;
      case 'downloading':
        statusEl.textContent = `正在下载更新 ${percent ?? 0}%`;
        break;
      case 'downloaded':
        statusEl.textContent = `新版本 v${version} 已下载，重启后生效`;
        break;
      case 'not-available':
        statusEl.textContent = `当前已是最新版本${version ? ` v${version}` : ''}`;
        break;
      case 'error':
        statusEl.textContent = `检查更新失败：${message ?? '未知错误'}`;
        break;
      case 'unsupported':
        statusEl.textContent = message ?? '当前环境不支持自动更新';
        break;
      default:
        statusEl.textContent = '等待检查更新';
    }
  };

  checkBtn.addEventListener('click', () => {
    updater.check();
  });

  installBtn.addEventListener('click', () => {
    updater.install();
  });

  updater.onStatus(render);
  updater
    .getStatus()
    .then(render)
    .catch(() => render({ state: 'error', message: '无法获取更新状态' }));
}
