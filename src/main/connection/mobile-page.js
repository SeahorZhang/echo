/**
 * 手机端网页：桌面端通过内置 HTTP 服务托管，在手机浏览器中输入电脑端显示的地址打开。
 *
 * 页面用于下载 Android 手机端 App 与展示信息（电脑端 / App 版本、下载大小、连接地址、使用步骤）。
 * 扫码打开本页时：已安装 App 会通过 intent:// 自动打开对应版本 App 并连接电脑；
 * 未安装 App 时回退到本页提示下载安装；不通过 WebSocket 接入投屏会话。
 * 页面数据来自 GET /api/info（见 manager.js），下载走 GET /app.apk。
 */
export const MOBILE_PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="#5b5bd6" />
<title>Echo 手机端</title>
<link rel="icon" type="image/png" href="/icon.png" />
<style>
  :root {
    --canvas: #f5f6f8;
    --surface: #ffffff;
    --line: #e3e6ec;
    --muted: #6b7382;
    --text: #16181d;
    --accent: #5b5bd6;
    --online: #10b981;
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
  .logo { width: 36px; height: 36px; flex: none; display: block; }
  .brand-name { font-size: 16px; font-weight: 700; letter-spacing: -0.01em; }
  .brand-sub { font-size: 11px; color: var(--muted); }
  .chip {
    display: inline-flex; align-items: center; gap: 6px; flex: none;
    padding: 5px 10px; border-radius: 999px; font-size: 11px; font-weight: 600;
    background: color-mix(in srgb, var(--muted) 12%, transparent);
    color: var(--muted);
  }
  .chip .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
  .chip.online { background: color-mix(in srgb, var(--online) 12%, transparent); color: var(--online); }
  .chip.offline { background: color-mix(in srgb, var(--offline) 12%, transparent); color: var(--offline); }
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
  .btn.secondary {
    margin-top: 8px;
    background: transparent;
    color: var(--accent);
    border: 1px solid color-mix(in srgb, var(--accent) 40%, var(--line));
  }
  .btn[hidden] { display: none; }
  .row-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
  h2 { margin: 0; font-size: 13px; font-weight: 600; }
  .hint { font-size: 11px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tip { margin: 8px 0 0; font-size: 11px; line-height: 1.6; color: var(--muted); }
  .info-line { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 10px; font-size: 12px; color: var(--muted); }
  .info-line:first-of-type { margin-top: 4px; }
  .info-line .mono { color: var(--text); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .steps { margin: 10px 0 0; padding: 0; list-style: none; display: grid; gap: 10px; }
  .steps li { display: flex; gap: 10px; font-size: 12px; line-height: 1.6; color: var(--muted); }
  .steps .num {
    flex: none; width: 18px; height: 18px; margin-top: 1px; border-radius: 50%;
    display: grid; place-items: center;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    color: var(--accent); font-size: 10px; font-weight: 700;
  }
  .steps strong { color: var(--text); font-weight: 600; }
  .foot { margin-top: 18px; text-align: center; font-size: 11px; color: var(--muted); }
</style>
</head>
<body>
<div class="app">
  <header class="top">
    <div class="brand">
      <img class="logo" src="/icon.png" alt="" />
      <div>
        <div class="brand-name">Echo</div>
        <div class="brand-sub">手机 App 投屏到电脑</div>
      </div>
    </div>
    <span id="statusChip" class="chip"><i class="dot"></i><span id="statusText">获取信息中…</span></span>
  </header>

  <section class="card download-card" id="downloadCard">
    <div class="row-head">
      <h2>下载 Echo 手机端 App</h2>
      <span id="apkMeta" class="hint"></span>
    </div>
    <p class="tip">本页面仅用于下载 Android 手机端 App 与展示信息，不提供网页投屏。安装 App 后会自动读取手机上真实已安装的应用并同步到电脑。</p>
    <a class="btn" id="downloadBtn" href="/app.apk" download="EchoPhone.apk">下载 Echo 手机端 App（Android）</a>
    <a class="btn secondary" id="openAppBtn" href="#" hidden>已安装 Echo？打开 App 连接电脑</a>
    <p class="tip" id="installTip" hidden>未检测到 Echo 手机端 App，请下载安装后再重新扫描电脑端二维码连接。</p>
    <p class="tip">下载后需允许浏览器安装未知来源应用；安装包签名一致时可直接覆盖升级。</p>
  </section>

  <section class="card">
    <div class="row-head">
      <h2>连接信息</h2>
      <span id="desktopName" class="hint"></span>
    </div>
    <div class="info-line"><span>电脑端版本</span><span id="desktopVersion" class="mono">—</span></div>
    <div class="info-line"><span>手机端 App</span><span id="apkVersion" class="mono">—</span></div>
    <div class="info-line"><span>安装包大小</span><span id="apkSize" class="mono">—</span></div>
    <div class="info-line"><span>本页地址</span><span id="serverUrl" class="mono">—</span></div>
    <div class="info-line"><span>投屏服务</span><span id="tcpAddress" class="mono">—</span></div>
    <p id="platformHint" class="tip" hidden>当前设备不是 Android：请使用 Android 手机扫描电脑端二维码打开本页下载安装 App。</p>
    <p class="tip">手机与电脑需连接同一局域网（Wi-Fi）；投屏与状态同步由手机端 App 通过局域网完成。</p>
  </section>

  <section class="card">
    <div class="row-head"><h2>使用步骤</h2></div>
    <ol class="steps">
      <li><span class="num">1</span><span>扫描电脑端二维码会自动打开本页：已安装 App 时自动跳转 App 并在电脑端确认连接；未安装时点击上方按钮<strong>下载并安装 App</strong>。</span></li>
      <li><span class="num">2</span><span>确保手机与电脑连接<strong>同一个 Wi-Fi</strong>。</span></li>
      <li><span class="num">3</span><span>打开「Echo 手机端」，App 会自动发现并连接电脑；首次连接时在电脑端点击「允许并连接」即可。</span></li>
      <li><span class="num">4</span><span>在电脑端选择要投屏的 App，可同时投屏多个 App，并在「最近投屏」中快速恢复。</span></li>
      <li><span class="num">5</span><span>需要更新时，连接电脑后，桌面端会自动通过 ADB 覆盖安装最新版本，无需在手机上手动操作。</span></li>
    </ol>
  </section>

  <section class="card">
    <div class="row-head"><h2>说明</h2></div>
    <p class="tip">Echo 仅支持 Android 手机端 App。本网页不读取手机应用、不参与投屏，仅用于下载安装包与查看连接信息。</p>
  </section>

  <footer class="foot">Echo · 将手机 App 画面投屏到电脑</footer>
</div>
<script>
(function () {
  function detectOs() {
    var ua = navigator.userAgent || '';
    if (/Android/i.test(ua)) {
      var match = ua.match(/Android\\s([\\d.]+)/);
      return { os: 'Android' + (match ? ' ' + match[1] : ''), platform: 'android' };
    }
    if (/Macintosh/i.test(ua)) return { os: 'macOS 浏览器', platform: 'web' };
    if (/Windows/i.test(ua)) return { os: 'Windows 浏览器', platform: 'web' };
    return { os: '其他设备', platform: 'web' };
  }
  function formatSize(bytes) {
    if (!bytes || bytes <= 0) return '—';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  var detected = detectOs();
  // 下载 Android App 卡片仅对 Android 设备显示（非 Android 设备按 UA 隐藏并提示用 Android 手机打开）
  var downloadCard = document.getElementById('downloadCard');
  if (downloadCard && detected.platform !== 'android') {
    downloadCard.style.display = 'none';
  }
  var platformHint = document.getElementById('platformHint');
  if (platformHint && detected.platform !== 'android') {
    platformHint.hidden = false;
  }

  var els = {
    statusChip: document.getElementById('statusChip'),
    statusText: document.getElementById('statusText'),
    desktopName: document.getElementById('desktopName'),
    desktopVersion: document.getElementById('desktopVersion'),
    apkVersion: document.getElementById('apkVersion'),
    apkSize: document.getElementById('apkSize'),
    apkMeta: document.getElementById('apkMeta'),
    serverUrl: document.getElementById('serverUrl'),
    tcpAddress: document.getElementById('tcpAddress'),
    openAppBtn: document.getElementById('openAppBtn')
  };

  els.serverUrl.textContent = location.host;

  function setStatus(kind, text) {
    els.statusChip.className = 'chip ' + kind;
    els.statusText.textContent = text;
  }

  var isFallback = new URLSearchParams(location.search).get('fallback') === '1';
  var installTip = document.getElementById('installTip');
  if (isFallback && installTip) {
    installTip.hidden = false;
  }

  var connectInfo = null;
  function openEchoApp(info) {
    if (!info || !info.host || !info.tcpPort) return false;
    var scheme = info.connectScheme || 'echoconnect';
    var pkg = info.connectPackage || 'com.echo.phone';
    var fallbackUrl = location.origin + '/connect?fallback=1';
    var intentUrl = 'intent://connect?host=' + encodeURIComponent(info.host) +
      '&port=' + encodeURIComponent(info.tcpPort) +
      '#Intent;scheme=' + scheme +
      ';package=' + pkg +
      ';S.browser_fallback_url=' + encodeURIComponent(fallbackUrl) +
      ';end';
    window.location.href = intentUrl;
    return true;
  }

  // 展示电脑端与安装包信息（版本、大小、地址）；页面不建立投屏连接
  fetch('/api/info')
    .then(function (response) { return response.json(); })
    .then(function (info) {
      if (!info) return;
      setStatus('online', '电脑端在线');
      if (info.version) {
        els.desktopName.textContent = 'Echo v' + info.version;
        els.desktopVersion.textContent = 'Echo v' + info.version;
      }
      if (info.host && info.tcpPort) {
        connectInfo = info;
        els.tcpAddress.textContent = info.host + ':' + info.tcpPort;
        if (els.openAppBtn && detected.platform === 'android') {
          els.openAppBtn.hidden = false;
          els.openAppBtn.onclick = function (event) {
            event.preventDefault();
            openEchoApp(info);
          };
        }
        // 手机扫码打开本页：已安装 App 自动唤起并连接电脑（随后由电脑端确认连接）
        if (detected.platform === 'android' && !isFallback) {
          setStatus('online', '正在打开 Echo App…');
          openEchoApp(info);
        } else if (isFallback) {
          setStatus('offline', '未安装 Echo App');
        }
      }
      if (info.apkVersion) {
        els.apkVersion.textContent = 'v' + info.apkVersion;
      }
      if (info.apkSize) {
        els.apkSize.textContent = formatSize(info.apkSize);
      }
      if (info.apkName) {
        els.apkMeta.textContent = 'Android' + (info.apkVersion ? ' · v' + info.apkVersion : '') + (info.apkSize ? ' · ' + formatSize(info.apkSize) : '');
        var link = document.getElementById('downloadBtn');
        if (link) {
          link.setAttribute('download', info.apkName);
          if (info.apkVersion) {
            link.textContent = '下载 Echo 手机端 App（Android v' + info.apkVersion + '）';
          }
        }
      }
    })
    .catch(function () {
      setStatus('offline', '未获取到信息');
    });
})();
</script>
</body>
</html>`;
