/**
 * 手机端连接页：桌面端通过内置 HTTP 服务托管，手机扫码后在浏览器中打开。
 *
 * 页面通过 WebSocket（/ws）接入桌面端的连接服务，消息格式与 TCP 协议一致
 * （换行分隔 JSON；WebSocket 每条消息为一条 JSON）。流程：
 *   打开页面 → 自动连接 /ws → 发送 hello（设备信息 + 已安装 App）
 *   收到 welcome → 已连接，周期上报 status / ping
 *   收到 cast-request → 回报 cast-started / cast-stopped
 *   修改名称 / App 开关 → 发送 device / apps 增量更新
 */
export const MOBILE_PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="#5b5bd6" />
<title>Echo 手机端</title>
<style>
  :root {
    --canvas: #f5f6f8;
    --surface: #ffffff;
    --line: #e3e6ec;
    --muted: #6b7382;
    --text: #16181d;
    --accent: #5b5bd6;
    --online: #10b981;
    --pending: #d97706;
    --offline: #ef4444;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --canvas: #0b0d12;
      --surface: #0f1218;
      --line: #1c2130;
      --muted: #8a93a3;
      --text: #e8ecf3;
      --accent: #8b8bf0;
    }
  }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { margin: 0; padding: 0; }
  body {
    background: var(--canvas);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'HarmonyOS Sans SC', 'Microsoft YaHei', 'Segoe UI', Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.5;
    padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
  }
  .app { max-width: 480px; margin: 0 auto; padding: 16px 14px 28px; }
  .top { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 4px 2px 14px; }
  .brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .logo {
    width: 36px; height: 36px; border-radius: 10px; flex: none;
    display: grid; place-items: center;
    background: linear-gradient(135deg, #5b5bd6, #8b5cf6);
    color: #fff; font-weight: 700; font-size: 17px;
  }
  .brand-name { font-size: 16px; font-weight: 700; letter-spacing: -0.01em; }
  .brand-sub { font-size: 11px; color: var(--muted); }
  .chip {
    display: inline-flex; align-items: center; gap: 6px; flex: none;
    padding: 5px 10px; border-radius: 999px; font-size: 11px; font-weight: 600;
    background: color-mix(in srgb, var(--pending) 12%, transparent);
    color: var(--pending);
  }
  .chip .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
  .chip.online { background: color-mix(in srgb, var(--online) 12%, transparent); color: var(--online); }
  .chip.offline { background: color-mix(in srgb, var(--offline) 12%, transparent); color: var(--offline); }
  .chip.pending .dot { animation: pulse 1.2s ease-in-out infinite; }
  @keyframes pulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }
  .card {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 16px;
    padding: 14px;
    margin-top: 12px;
  }
  .download-card { border-color: color-mix(in srgb, var(--accent) 35%, var(--line)); }
  .btn {
    display: flex; align-items: center; justify-content: center;
    margin-top: 10px; height: 42px; border-radius: 12px;
    background: var(--accent); color: #fff; font-size: 14px; font-weight: 600;
    text-decoration: none;
  }
  .btn:active { filter: brightness(0.95); }
  .row-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
  h2 { margin: 0; font-size: 13px; font-weight: 600; }
  .hint { font-size: 11px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tip { margin: 8px 0 0; font-size: 11px; line-height: 1.6; color: var(--muted); }
  .field { display: flex; align-items: center; gap: 10px; margin-top: 12px; }
  .field span { flex: none; font-size: 12px; color: var(--muted); }
  .field input {
    flex: 1; min-width: 0; height: 38px; padding: 0 12px;
    border: 1px solid var(--line); border-radius: 10px;
    background: var(--canvas); color: var(--text); font-size: 14px;
    outline: none;
  }
  .field input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent); }
  .meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 12px; }
  .meta { display: flex; flex-direction: column; gap: 2px; padding: 9px 10px; border-radius: 10px; background: var(--canvas); }
  .meta-label { font-size: 10px; color: var(--muted); }
  .meta-value { font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .apps { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 8px; }
  .app-item {
    display: flex; align-items: center; gap: 10px;
    padding: 8px 10px; border: 1px solid var(--line); border-radius: 12px;
  }
  .app-item.is-off { opacity: 0.5; }
  .app-icon {
    width: 32px; height: 32px; border-radius: 9px; flex: none;
    display: grid; place-items: center; color: #fff; font-size: 13px; font-weight: 700;
  }
  .app-name { flex: 1; min-width: 0; font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .switch { position: relative; width: 40px; height: 24px; flex: none; }
  .switch input { position: absolute; inset: 0; opacity: 0; margin: 0; width: 100%; height: 100%; }
  .switch .track {
    position: absolute; inset: 0; border-radius: 999px; background: var(--line);
    transition: background 0.18s ease;
  }
  .switch .track::after {
    content: ''; position: absolute; top: 3px; left: 3px;
    width: 18px; height: 18px; border-radius: 50%; background: #fff;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
    transition: transform 0.18s ease;
  }
  .switch input:checked + .track { background: var(--accent); }
  .switch input:checked + .track::after { transform: translateX(16px); }
  .casting { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 8px; }
  .casting-item {
    display: flex; align-items: center; gap: 10px;
    padding: 9px 10px; border-radius: 12px;
    border: 1px solid color-mix(in srgb, var(--accent) 28%, transparent);
    background: color-mix(in srgb, var(--accent) 7%, transparent);
  }
  .casting-badge { margin-left: auto; font-size: 10px; font-weight: 600; color: var(--accent); white-space: nowrap; }
  .empty { margin: 10px 0 0; font-size: 12px; color: var(--muted); }
  .info-line { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 10px; font-size: 12px; color: var(--muted); }
  .info-line .mono { color: var(--text); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .foot { margin-top: 18px; text-align: center; font-size: 11px; color: var(--muted); }
</style>
</head>
<body>
<div class="app">
  <header class="top">
    <div class="brand">
      <span class="logo">E</span>
      <div>
        <div class="brand-name">Echo</div>
        <div class="brand-sub">手机投屏连接页</div>
      </div>
    </div>
    <span id="statusChip" class="chip pending"><i class="dot"></i><span id="statusText">连接中…</span></span>
  </header>

  <section class="card download-card" id="downloadCard">
    <div class="row-head">
      <h2>Android 手机：同步真实 App 列表</h2>
    </div>
    <p class="tip">当前网页只能显示示例 App（浏览器无法读取手机已安装应用）。安装 Echo 手机端 App 后，会自动读取你手机上的真实应用并同步到电脑，无需手动连接。</p>
    <a class="btn" id="downloadBtn" href="/app.apk" download="EchoPhone.apk">下载 Echo 手机端 App（Android）</a>
  </section>

  <section class="card">
    <div class="row-head">
      <h2>设备信息</h2>
      <span id="desktopName" class="hint"></span>
    </div>
    <label class="field">
      <span>手机名称</span>
      <input id="deviceName" maxlength="24" autocomplete="off" />
    </label>
    <div class="meta-grid">
      <div class="meta"><span class="meta-label">系统</span><span id="deviceOs" class="meta-value">—</span></div>
      <div class="meta"><span class="meta-label">电量</span><span id="deviceBattery" class="meta-value">—</span></div>
      <div class="meta"><span class="meta-label">分辨率</span><span id="deviceResolution" class="meta-value">—</span></div>
      <div class="meta"><span class="meta-label">延迟</span><span id="deviceLatency" class="meta-value">—</span></div>
    </div>
    <p class="tip">修改名称后会立即同步到电脑端。</p>
  </section>

  <section class="card">
    <div class="row-head">
      <h2>可投屏的 App</h2>
      <span id="appsCount" class="hint"></span>
    </div>
    <ul id="appList" class="apps"></ul>
    <p class="tip">关闭某个 App 后，电脑端的 App 列表会同步隐藏它。</p>
  </section>

  <section class="card">
    <div class="row-head">
      <h2>正在被电脑投屏</h2>
      <span id="castingCount" class="hint"></span>
    </div>
    <ul id="castingList" class="casting"></ul>
    <p id="castingEmpty" class="empty">电脑端还没有选择要投屏的 App。</p>
  </section>

  <section class="card">
    <div class="row-head"><h2>连接信息</h2></div>
    <div class="info-line"><span>电脑地址</span><span id="serverUrl" class="mono">—</span></div>
    <div class="info-line"><span>连接方式</span><span>局域网 · WebSocket</span></div>
    <p class="tip">请保持本页面在前台并让屏幕常亮；切到后台或锁屏可能被系统暂停，回到页面后会自动重连。</p>
  </section>

  <footer class="foot">Echo · 将手机 App 画面投屏到电脑</footer>
</div>
<script>
(function () {
  var CATALOG = [
    { id: 'com.demo.douyin', name: '抖音', tone: '#e5484d' },
    { id: 'com.demo.wechat', name: '微信', tone: '#22c55e' },
    { id: 'com.demo.xiaohongshu', name: '小红书', tone: '#f43f5e' },
    { id: 'com.demo.bilibili', name: '哔哩哔哩', tone: '#0ea5e9' },
    { id: 'com.demo.wangzhe', name: '王者荣耀', tone: '#f59e0b' },
    { id: 'com.demo.taobao', name: '淘宝', tone: '#f97316' },
    { id: 'com.demo.amap', name: '高德地图', tone: '#3b82f6' },
    { id: 'com.demo.netease', name: '网易云音乐', tone: '#dc2626' },
    { id: 'com.demo.gallery', name: '相册', tone: '#8b5cf6' },
    { id: 'com.demo.notes', name: '备忘录', tone: '#eab308' },
    { id: 'com.demo.dingtalk', name: '钉钉', tone: '#2563eb' },
    { id: 'com.demo.settings', name: '设置', tone: '#64748b' }
  ];
  var STORAGE_ID = 'echo.device.id';
  var STORAGE_NAME = 'echo.device.name';
  var STORAGE_APPS = 'echo.device.apps';

  function readStore(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function writeStore(key, value) {
    try { localStorage.setItem(key, value); } catch (e) {}
  }
  function detectOs() {
    var ua = navigator.userAgent || '';
    if (/iPhone|iPad|iPod/i.test(ua)) return { os: 'iOS', platform: 'ios' };
    if (/Android/i.test(ua)) {
      var match = ua.match(/Android\\s([\\d.]+)/);
      return { os: 'Android' + (match ? ' ' + match[1] : ''), platform: 'android' };
    }
    if (/Macintosh/i.test(ua)) return { os: 'macOS 浏览器', platform: 'web' };
    if (/Windows/i.test(ua)) return { os: 'Windows 浏览器', platform: 'web' };
    return { os: '未知设备', platform: 'web' };
  }
  function randomId() {
    if (window.crypto && crypto.randomUUID) return 'web-' + crypto.randomUUID();
    return 'web-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  function appTone(id) {
    for (var i = 0; i < CATALOG.length; i += 1) {
      if (CATALOG[i].id === id) return CATALOG[i].tone;
    }
    return '#64748b';
  }
  function appName(id) {
    for (var i = 0; i < CATALOG.length; i += 1) {
      if (CATALOG[i].id === id) return CATALOG[i].name;
    }
    return id;
  }

  var detected = detectOs();
  // 下载 Android App 卡片仅对 Android 设备显示（iOS / 桌面浏览器按 UA 隐藏）
  var downloadCard = document.getElementById('downloadCard');
  if (downloadCard && detected.platform !== 'android') {
    downloadCard.style.display = 'none';
  }
  var deviceId = readStore(STORAGE_ID) || randomId();
  writeStore(STORAGE_ID, deviceId);
  var defaultName =
    detected.platform === 'ios' ? '我的 iPhone' : detected.platform === 'android' ? '我的 Android 手机' : '我的手机';
  var deviceName = readStore(STORAGE_NAME) || defaultName;

  var savedApps = null;
  try { savedApps = JSON.parse(readStore(STORAGE_APPS) || 'null'); } catch (e) { savedApps = null; }
  var enabledApps = {};
  CATALOG.forEach(function (app) {
    enabledApps[app.id] = !Array.isArray(savedApps) || savedApps.indexOf(app.id) >= 0;
  });

  var els = {
    statusChip: document.getElementById('statusChip'),
    statusText: document.getElementById('statusText'),
    desktopName: document.getElementById('desktopName'),
    deviceName: document.getElementById('deviceName'),
    deviceOs: document.getElementById('deviceOs'),
    deviceBattery: document.getElementById('deviceBattery'),
    deviceResolution: document.getElementById('deviceResolution'),
    deviceLatency: document.getElementById('deviceLatency'),
    appsCount: document.getElementById('appsCount'),
    appList: document.getElementById('appList'),
    castingCount: document.getElementById('castingCount'),
    castingList: document.getElementById('castingList'),
    castingEmpty: document.getElementById('castingEmpty'),
    serverUrl: document.getElementById('serverUrl')
  };

  var ws = null;
  var connected = false;
  var casting = {};
  var battery = 82;
  var latencyMs = null;
  var fps = 60;
  var resolution =
    Math.round((window.screen.width || 0) * (window.devicePixelRatio || 1)) +
    ' × ' +
    Math.round((window.screen.height || 0) * (window.devicePixelRatio || 1));
  var pingTimer = null;
  var retryTimer = null;
  var retryDelay = 1000;
  var nameTimer = null;

  els.deviceName.value = deviceName;
  els.deviceOs.textContent = detected.os;
  els.serverUrl.textContent = location.host;

  function selectedApps() {
    return CATALOG.filter(function (app) { return enabledApps[app.id]; }).map(function (app) {
      return { id: app.id, name: app.name };
    });
  }

  function setStatus(kind, text) {
    els.statusChip.className = 'chip ' + kind;
    els.statusText.textContent = text;
  }

  function send(message) {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify(message));
    }
  }

  function sendStatus() {
    send({
      type: 'status',
      battery: battery,
      resolution: resolution,
      fps: fps,
      latency: latencyMs == null ? null : latencyMs + ' ms'
    });
  }

  function helloPayload() {
    return {
      type: 'hello',
      device: {
        id: deviceId,
        name: deviceName,
        os: detected.os,
        platform: detected.platform,
        connection: 'wifi'
      },
      apps: selectedApps(),
      battery: battery,
      resolution: resolution,
      fps: fps
    };
  }

  function renderMeta() {
    els.deviceBattery.textContent = battery + '%';
    els.deviceResolution.textContent = resolution;
    els.deviceLatency.textContent = latencyMs == null ? '—' : latencyMs + ' ms';
  }

  function renderApps() {
    var count = 0;
    els.appList.innerHTML = '';
    CATALOG.forEach(function (app) {
      if (enabledApps[app.id]) count += 1;
      var item = document.createElement('li');
      item.className = 'app-item' + (enabledApps[app.id] ? '' : ' is-off');

      var icon = document.createElement('span');
      icon.className = 'app-icon';
      icon.style.background = app.tone;
      icon.textContent = app.name.slice(0, 1);

      var name = document.createElement('span');
      name.className = 'app-name';
      name.textContent = app.name;

      var label = document.createElement('label');
      label.className = 'switch';
      var input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = !!enabledApps[app.id];
      input.setAttribute('aria-label', '允许投屏 ' + app.name);
      input.addEventListener('change', function () {
        enabledApps[app.id] = input.checked;
        writeStore(
          STORAGE_APPS,
          JSON.stringify(CATALOG.filter(function (a) { return enabledApps[a.id]; }).map(function (a) { return a.id; }))
        );
        renderApps();
        if (connected) {
          send({ type: 'apps', apps: selectedApps() });
        }
      });
      var track = document.createElement('span');
      track.className = 'track';
      label.appendChild(input);
      label.appendChild(track);

      item.appendChild(icon);
      item.appendChild(name);
      item.appendChild(label);
      els.appList.appendChild(item);
    });
    els.appsCount.textContent = '已启用 ' + count + ' / ' + CATALOG.length;
  }

  function renderCasting() {
    var ids = Object.keys(casting).filter(function (id) { return casting[id]; });
    els.castingList.innerHTML = '';
    els.castingEmpty.style.display = ids.length ? 'none' : 'block';
    els.castingCount.textContent = ids.length ? '投屏中 ' + ids.length + ' 个 App' : '';
    ids.forEach(function (id) {
      var item = document.createElement('li');
      item.className = 'casting-item';

      var icon = document.createElement('span');
      icon.className = 'app-icon';
      icon.style.background = appTone(id);
      icon.textContent = appName(id).slice(0, 1);

      var name = document.createElement('span');
      name.className = 'app-name';
      name.textContent = appName(id);

      var badge = document.createElement('span');
      badge.className = 'casting-badge';
      badge.textContent = '电脑正在投屏';

      item.appendChild(icon);
      item.appendChild(name);
      item.appendChild(badge);
      els.castingList.appendChild(item);
    });
  }

  function handleMessage(message) {
    if (!message || typeof message !== 'object') return;
    switch (message.type) {
      case 'welcome':
        connected = true;
        retryDelay = 1000;
        setStatus('online', '已连接');
        if (message.desktop) {
          els.desktopName.textContent = message.desktop.name + ' v' + message.desktop.version;
        }
        startPing();
        break;
      case 'cast-request':
        if (message.active) {
          casting[message.appId] = true;
        } else {
          delete casting[message.appId];
        }
        renderCasting();
        setTimeout(function () {
          send({ type: message.active ? 'cast-started' : 'cast-stopped', appId: message.appId });
        }, 250);
        break;
      case 'pong':
        if (typeof message.t === 'number') {
          latencyMs = Math.max(0, Date.now() - message.t);
          renderMeta();
        }
        break;
      default:
        break;
    }
  }

  function ping() {
    if (!ws || ws.readyState !== 1) return;
    send({ type: 'ping', t: Date.now() });
    sendStatus();
  }
  function startPing() {
    stopPing();
    ping();
    pingTimer = setInterval(ping, 5000);
  }
  function stopPing() {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  }

  function scheduleReconnect() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(function () {
      retryDelay = Math.min(Math.round(retryDelay * 1.6), 5000);
      connect();
    }, retryDelay);
  }

  function connect() {
    clearTimeout(retryTimer);
    setStatus('pending', '连接中…');
    var protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    var socket;
    try {
      socket = new WebSocket(protocol + '//' + location.host + '/ws');
    } catch (e) {
      scheduleReconnect();
      return;
    }
    ws = socket;
    socket.onopen = function () {
      if (ws !== socket) return;
      send(helloPayload());
    };
    socket.onmessage = function (event) {
      if (ws !== socket) return;
      var message;
      try { message = JSON.parse(event.data); } catch (e) { return; }
      handleMessage(message);
    };
    socket.onclose = function () {
      if (ws !== socket) return;
      connected = false;
      stopPing();
      setStatus('offline', '已断开，正在重连…');
      scheduleReconnect();
    };
    socket.onerror = function () {
      // 断开后的重连由 onclose 统一处理
    };
  }

  els.deviceName.addEventListener('input', function () {
    var value = els.deviceName.value.trim();
    if (!value) return;
    deviceName = value.slice(0, 24);
    writeStore(STORAGE_NAME, deviceName);
    clearTimeout(nameTimer);
    nameTimer = setTimeout(function () {
      if (connected) {
        send({ type: 'device', device: { name: deviceName } });
      }
    }, 400);
  });

  if (navigator.getBattery) {
    navigator
      .getBattery()
      .then(function (manager) {
        battery = Math.round(manager.level * 100);
        renderMeta();
        manager.addEventListener('levelchange', function () {
          battery = Math.round(manager.level * 100);
          renderMeta();
          if (connected) sendStatus();
        });
      })
      .catch(function () {});
  }

  renderMeta();
  renderApps();
  renderCasting();
  connect();

  // 展示带版本号的安装包名（如 EchoPhone-0.3.0.apk）
  fetch('/api/info')
    .then(function (response) { return response.json(); })
    .then(function (info) {
      if (!info || !info.apkName) return;
      var link = document.getElementById('downloadBtn');
      if (!link) return;
      link.setAttribute('download', info.apkName);
      if (info.apkVersion) {
        link.textContent = '下载 Echo 手机端 App（Android v' + info.apkVersion + '）';
      }
    })
    .catch(function () {});
})();
</script>
</body>
</html>`;
