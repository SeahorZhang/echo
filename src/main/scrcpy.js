import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * scrcpy 视频画面管理（主进程，不依赖 electron 以便单元测试）。
 *
 * 视频连接统一使用项目自带的 scrcpy 与 adb（vendor/scrcpy/<platform>-<arch>/，打包后位于 resources/scrcpy/）：
 *  - 不依赖电脑本地安装 scrcpy / adb；仅在开发调试时可用 ECHO_SCRCPY_PATH / ECHO_ADB_PATH 覆盖
 *  - 通过 `adb devices -l` 匹配 Echo 设备（优先 IP:port 无线调试序列号，其次机型名，单设备直接匹配）
 *  - 每个投屏 App 启动一个独立 scrcpy 窗口，并通过 `--new-display --start-app=+<包名>` 创建虚拟屏幕，
 *    只显示该 App 而不是镜像整机；停止投屏该 App 时关闭对应窗口
 *  - 状态（available / error / 每个窗口的会话）通过 onChange 推送给主进程再转发到渲染层
 */

/** 解析 `scrcpy --version` 输出中的版本号 */
export function parseScrcpyVersion(output) {
  const match = /scrcpy\s+([\d.]+)/i.exec(String(output ?? ''));
  return match ? match[1] : '';
}

/** 解析 `adb version` 输出中的版本号 */
export function parseAdbVersion(output) {
  const match = /version\s+([\d.]+)/i.exec(String(output ?? ''));
  return match ? match[1] : '';
}

/**
 * 判断 `adb shell dumpsys window windows` 输出中目标 App 是否已有可见窗口：
 * 需要匹配该包名的 Window 块，且已有 Surface、未标记不可见 / 未就绪。
 */
export function isAppWindowVisible(output, appId) {
  const pkg = String(appId ?? '').trim();
  if (!pkg) {
    return false;
  }
  const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const marker = new RegExp(`(^|[\\s{/])${escaped}([/\\s}]|$)`);
  const blocks = String(output ?? '').split(/\r?\n(?=\s*Window #\d+)/);
  for (const block of blocks) {
    const header = block.split(/\r?\n/, 1)[0] ?? '';
    if (!/^\s*Window #\d+/.test(header) || !marker.test(header)) {
      continue;
    }
    if (!/mHasSurface\s*=\s*true/.test(block)) {
      continue;
    }
    if (/isReadyForDisplay\(\)\s*=\s*false/.test(block)) {
      continue;
    }
    if (/isVisible\s*=\s*false/.test(block) || /isOnScreen\s*=\s*false/.test(block)) {
      continue;
    }
    if (/isVisible\s*=\s*true/.test(block) || /isOnScreen\s*=\s*true/.test(block)) {
      return true;
    }
  }
  return false;
}

/** 解析 scrcpy `--print-fps` 输出行中的真实编码帧率（如 "60 fps" / "60 fps (+2 frames skipped)"） */
export function parseFpsFromLine(line) {
  const match = /(\d+)\s+fps\b/i.exec(String(line ?? ''));
  return match ? Number(match[1]) : null;
}

/** 服务端首帧已编码日志（用于尽快开始等待目标 App 窗口可见） */
export function isFirstFrameLine(line) {
  return /\bECHO_FIRST_FRAME\b/.test(String(line ?? ''));
}

/** 解析 `adb shell dumpsys battery; wm size` 输出中的电量、充电状态与分辨率 */
export function parseAdbMetrics(output) {
  const text = String(output ?? '');
  const batteryMatch = /level:\s*(\d{1,3})/i.exec(text);
  let battery = null;
  if (batteryMatch) {
    const value = Number(batteryMatch[1]);
    if (Number.isFinite(value)) {
      battery = Math.min(100, Math.max(0, value));
    }
  }
  const sizeMatch =
    /Override size:\s*(\d+)\s*x\s*(\d+)/i.exec(text) ||
    /Physical size:\s*(\d+)\s*x\s*(\d+)/i.exec(text);
  const resolution = sizeMatch ? `${sizeMatch[1]} × ${sizeMatch[2]}` : null;
  let charging = null;
  const statusMatch = /status:\s*(\d+)/i.exec(text);
  const status = statusMatch ? Number(statusMatch[1]) : null;
  if (/(?:AC|USB|Wireless) powered:\s*true\b/i.test(text) || status === 2 || status === 5) {
    charging = true;
  } else if (/(?:AC|USB|Wireless) powered:\s*false\b/i.test(text) || /status:\s*\d+/i.test(text)) {
    charging = false;
  }
  return { battery, charging, resolution };
}

/** 解析 `adb shell dumpsys package <pkg>` 输出中的版本号与安装 / 更新时间 */
export function parseInstalledAppInfo(output) {
  const text = String(output ?? '');
  const versionMatch = /versionName=([^\s]+)/.exec(text);
  const timeMatch = /lastUpdateTime=(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/.exec(text);
  let updatedAt = null;
  if (timeMatch) {
    updatedAt = new Date(
      Number(timeMatch[1]),
      Number(timeMatch[2]) - 1,
      Number(timeMatch[3]),
      Number(timeMatch[4]),
      Number(timeMatch[5]),
      Number(timeMatch[6]),
    ).getTime();
    if (!Number.isFinite(updatedAt)) {
      updatedAt = null;
    }
  }
  return { version: versionMatch ? versionMatch[1] : '', updatedAt };
}

/** 解析 `adb shell dumpsys package <pkg>` 输出中的 versionName */
export function parseInstalledAppVersion(output) {
  return parseInstalledAppInfo(output).version;
}

/** 解析 `adb devices -l` 输出，仅保留状态为 device 的设备 */
export function parseAdbDevices(output) {
  const devices = [];
  for (const line of String(output ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('List of devices') || trimmed.startsWith('*')) {
      continue;
    }
    const [serial, status, ...rest] = trimmed.split(/\s+/);
    if (!serial || status !== 'device') {
      continue;
    }
    const modelPart = rest.find((part) => part.startsWith('model:'));
    devices.push({ serial, model: modelPart ? modelPart.slice('model:'.length) : '' });
  }
  return devices;
}

/** 将 Echo 设备匹配到 adb 序列号：优先 IP:port，其次机型名，最后单设备兜底 */
export function matchAdbSerial(device, adbDevices) {
  const devices = Array.isArray(adbDevices) ? adbDevices : [];
  if (!devices.length) {
    return null;
  }
  const host = String(device?.address ?? '').trim();
  if (host) {
    const byHost = devices.find(
      (item) => item.serial === host || item.serial.startsWith(`${host}:`),
    );
    if (byHost) {
      return byHost.serial;
    }
    const normalizedName = String(device?.name ?? '')
      .replace(/\s+/g, '_')
      .toLowerCase();
    if (normalizedName) {
      const byModel = devices.find(
        (item) => item.model && item.model.toLowerCase() === normalizedName,
      );
      if (byModel) {
        return byModel.serial;
      }
    }
  }
  return devices.length === 1 ? devices[0].serial : null;
}

/**
 * 解析 `adb mdns services` 输出，查找指定手机 IP 的无线调试连接地址（ip:port）。
 * 优先匹配 `_adb-tls-connect._tcp` 服务（Android 11+ 无线调试），否则回退任意匹配 IP 的地址。
 */
export function parseMdnsServiceForHost(output, host) {
  const targetHost = String(host ?? '').trim();
  if (!targetHost) {
    return '';
  }
  let fallback = '';
  for (const line of String(output ?? '').split(/\r?\n/)) {
    const match = /(\d{1,3}(?:\.\d{1,3}){3}):(\d+)/.exec(line);
    if (!match || match[1] !== targetHost) {
      continue;
    }
    const target = `${match[1]}:${match[2]}`;
    if (line.includes('_adb-tls-connect._tcp')) {
      return target;
    }
    if (!fallback) {
      fallback = target;
    }
  }
  return fallback;
}

/**
 * 解析 `adb pair --qr` 输出的终端二维码（ANSI 上下半块字符）为 0/1 矩阵。
 * 每个字符编码上下两个二维码模块：█ 全黑、▀ 上半黑、▄ 下半黑、空格全白。
 */
export function parseAdbQrMatrix(output) {
  const ansi = /\x1b\[[0-9;]*m/g;
  const lines = String(output ?? '')
    .replace(ansi, '')
    .split(/\r?\n/)
    .filter((line) => /[█▀▄]/.test(line) && /^[█▀▄ ]+$/.test(line));
  if (!lines.length) {
    return [];
  }
  const matrix = [];
  for (const line of lines) {
    const top = [];
    const bottom = [];
    for (const ch of [...line]) {
      // adb 使用白色前景块在黑色终端背景上绘制二维码：块区域代表白色（浅色）模块，空隙代表黑色模块
      if (ch === '█') {
        top.push(0);
        bottom.push(0);
      } else if (ch === '▀') {
        top.push(0);
        bottom.push(1);
      } else if (ch === '▄') {
        top.push(1);
        bottom.push(0);
      } else {
        top.push(1);
        bottom.push(1);
      }
    }
    matrix.push(top);
    matrix.push(bottom);
  }
  const columns = [...lines[0]].length;
  // 二维码高度为奇数时，终端最后一行下半块是终端黑色背景，不属于二维码
  while (matrix.length > columns && matrix[matrix.length - 1].every(Boolean)) {
    matrix.pop();
  }
  return matrix;
}

/** 会话 key：每个投屏 App 一个独立窗口 / 虚拟屏幕；无 appId 时为整机镜像会话 */
export function scrcpySessionKey(deviceId, appId) {
  return appId ? `${deviceId}::${appId}` : String(deviceId ?? '');
}

/** 大屏（弹性显示）基准密度：等效 160dpi，让 App 以平板 / 桌面大屏布局展示 */
export const TABLET_DPI = 160;

/**
 * 计算投屏窗口内容区尺寸：
 *  - 优先使用调用方指定的窗口尺寸（如记忆的用户尺寸 / 大屏自适应结果）
 *  - 平板模式（按 App 投屏）使用 16:10 横屏比例，普通整机镜像使用手机分辨率比例
 *  - 传入屏幕工作区时按大屏自适应（占可用高度约 65%，上限 720px）
 *  - 否则使用默认尺寸（兼容旧调用与测试）
 */
export function getScrcpyWindowSize(device, workArea, { tablet = false } = {}) {
  const explicitWidth = Number(device?.windowWidth);
  const explicitHeight = Number(device?.windowHeight);
  if (
    Number.isFinite(explicitWidth) &&
    Number.isFinite(explicitHeight) &&
    explicitWidth >= 220 &&
    explicitHeight >= 360
  ) {
    return { width: Math.round(explicitWidth), height: Math.round(explicitHeight) };
  }
  const match = /(\d+)\s*[×xX]\s*(\d+)/.exec(String(device?.resolution ?? ''));
  let ratio = match ? Number(match[1]) / Number(match[2]) : 1080 / 2400;
  if (!Number.isFinite(ratio) || ratio <= 0) {
    ratio = 1080 / 2400;
  }
  if (tablet) {
    ratio = 16 / 10;
  }
  // 防止异常分辨率导致窗口过扁或过窄
  ratio = tablet ? ratio : Math.min(1.2, Math.max(0.35, ratio));
  if (
    workArea &&
    Number.isFinite(workArea.width) &&
    Number.isFinite(workArea.height) &&
    workArea.width > 0 &&
    workArea.height > 0
  ) {
    const maxHeight = Math.min(720, Math.max(420, Math.round(workArea.height * 0.65)));
    const maxWidth = Math.max(240, Math.round(workArea.width * 0.9));
    let height = maxHeight;
    let width = Math.round(height * ratio);
    if (width > maxWidth) {
      width = maxWidth;
      height = Math.round(width / ratio);
    }
    return { width: Math.max(220, width), height: Math.max(360, height) };
  }
  const maxWidth = tablet ? 1280 : 390;
  const maxHeight = tablet ? 800 : 760;
  let width = maxWidth;
  let height = Math.round(width / ratio);
  if (height > maxHeight) {
    height = maxHeight;
    width = Math.round(height * ratio);
  }
  return { width: Math.max(220, width), height: Math.max(360, height) };
}

/** 投屏窗口标题栏 / 外框相对内容区的高度（用于过渡屏幕与 scrcpy 窗口精确重叠） */
export function getScrcpyFrameHeight(platform = process.platform) {
  // 投屏窗口使用沉浸式无边框（--window-borderless）：标题栏隐藏、画面铺满整窗，不再额外占用高度
  void platform;
  return 0;
}

/**
 * 构造 scrcpy 启动参数：指定序列号、窗口标题、窗口置顶（始终显示在 Echo 应用上方）、固定初始窗口尺寸、
 * 保持唤醒、沉浸式无边框窗口（--window-borderless：默认隐藏原生窗口按钮，鼠标移到窗口顶部可拖拽区域才显示），
 * 并转发音频到电脑播放（--audio-source=output：转发整机音频输出并在手机上静音）。
 * 打开 App 时使用 `--new-display` 创建虚拟屏幕，并通过 `--start-app=+<包名>` 在该虚拟屏幕上启动 App
 * （`+` 前缀会先强制停止该 App 再启动，确保它运行在独立虚拟屏幕而不是手机主屏幕）。
 */
export function buildScrcpyArgs(device, serial, appId, appName, options = {}) {
  const title = ['Echo', device?.name || 'Android', appName].filter(Boolean).join(' · ');
  const tablet = Boolean(appId);
  const size = getScrcpyWindowSize(device, null, { tablet });
  const scaleFactor = Math.min(4, Math.max(1, Number(device?.scaleFactor) || 1));
  const alwaysOnTop = options.alwaysOnTop ?? device?.alwaysOnTop ?? false;
  const args = [
    `--serial=${serial}`,
    `--window-title=${title}`,
    ...(alwaysOnTop ? ['--always-on-top'] : []),
  ];
  if (!tablet) {
    // scrcpy 5.x 的窗口尺寸参数按物理像素计算，需要乘上屏幕缩放倍率
    args.push(
      `--window-width=${Math.round(size.width * scaleFactor)}`,
      `--window-height=${Math.round(size.height * scaleFactor)}`,
    );
  }
  args.push(
    '--stay-awake',
    '--window-borderless',
    '--audio-source=output',
    '--video-bit-rate=16M',
    '--print-fps',
  );
  const windowX = Number(device?.windowX);
  const windowY = Number(device?.windowY);
  if (Number.isFinite(windowX) && Number.isFinite(windowY)) {
    args.push(`--window-x=${Math.round(windowX)}`, `--window-y=${Math.round(windowY)}`);
  }
  if (appId) {
    // 弹性大屏：虚拟屏分辨率始终跟随窗口大小实时变化，按物理像素与屏幕缩放设置初始尺寸和 DPI，
    // 使 Retina 等高分屏保持 1:1 像素清晰度，同时逻辑 dp 尺寸与窗口一致。
    const displayWidth = Math.round(size.width * scaleFactor);
    const displayHeight = Math.round(size.height * scaleFactor);
    const dpi = Math.round(TABLET_DPI * scaleFactor);
    args.push(
      `--new-display=${displayWidth}x${displayHeight}/${dpi}`,
      '--flex-display',
      // flex-display 默认按原始像素不缩放渲染，调整窗口尺寸时旧画面会露出黑底；
      // 改为拉伸铺满窗口，配合服务端快速 resize 显示尺寸，缩放过程与 AndroMeld 一样没有黑边覆盖过渡。
      '--render-fit=stretched',
      `--start-app=+${appId}`,
    );
  }
  return args;
}

const ECHO_ADB_PAIRING_NAME = 'Echo';
// 独立 adb server 端口：确保由 Echo 以自身环境变量启动，配对名称不受其他工具已启动的 adb server 影响
const ECHO_ADB_SERVER_PORT = '5038';

/**
 * adb 生成配对公钥时会拼接 `${LOGNAME}@${HOSTNAME}`（Windows 为 `USERNAME@COMPUTERNAME`），
 * Android 无线调试页按空白切分公钥字符串并取第二段作为“已配对的设备”名称。
 * 在 LOGNAME 末尾追加空格，使第二段正好是产品名 Echo，而不是系统用户名@主机名。
 */
export function buildAdbEnv(baseEnv = process.env) {
  return {
    ...baseEnv,
    LOGNAME: `${ECHO_ADB_PAIRING_NAME} `,
    USERNAME: `${ECHO_ADB_PAIRING_NAME} `,
    ANDROID_ADB_SERVER_PORT: ECHO_ADB_SERVER_PORT,
  };
}

export function createScrcpyManager({
  spawn = nodeSpawn,
  spawnSync = nodeSpawnSync,
  env = process.env,
  platform = process.platform,
  bundleDirs = [],
  createIconDir = null,
  onChange = () => {},
} = {}) {
  const state = {
    available: false,
    scrcpyPath: '',
    adbPath: '',
    scrcpyServerPath: '',
    version: '',
    adbVersion: '',
    error: '',
    adbDevices: [],
    // 自动无线调试连接状态（Echo App 连接后在后台自动尝试 adb 连接，无需用户选择）
    adbAuto: { status: 'idle', host: '', address: '', message: '' },
    // 扫码配对无线调试状态：starting / waiting / paired / connected / error
    pairQr: { status: 'idle', matrix: [], error: '', address: '' },
    // sessionKey -> session（每个投屏 App 一个窗口；无 appId 时为整机镜像）
    sessions: {},
  };
  // sessionKey -> ChildProcess
  const children = new Map();
  // adb pair --qr 进程（连接引导弹窗打开期间保持运行，扫码配对后退出）
  let pairQrChild = null;
  let pairQrDevice = null;
  let pairQrOnPaired = null;
  // host -> 上次自动尝试时间（避免高频重试）
  const autoAttempts = new Map();
  const AUTO_ADB_RETRY_MS = 15000;
  const adbEnv = buildAdbEnv(env);

  function snapshot() {
    const sessions = {};
    for (const [key, value] of Object.entries(state.sessions)) {
      sessions[key] = { ...value };
    }
    return {
      ...state,
      adbDevices: state.adbDevices.map((item) => ({ ...item })),
      pairQr: {
        ...state.pairQr,
        matrix: state.pairQr.matrix.map((row) => [...row]),
      },
      sessions,
    };
  }

  function emit() {
    try {
      onChange(snapshot());
    } catch {
      // 状态回调异常不影响主流程
    }
  }

  function setSession(key, session) {
    state.sessions = { ...state.sessions, [key]: session };
    emit();
  }

  function updateSession(key, patch) {
    const current = state.sessions[key];
    if (!current) {
      return;
    }
    state.sessions = { ...state.sessions, [key]: { ...current, ...patch } };
    emit();
  }

  function removeSession(key) {
    if (!state.sessions[key]) {
      return;
    }
    const next = { ...state.sessions };
    delete next[key];
    state.sessions = next;
    emit();
  }

  function run(file, args, timeout = 4000) {
    try {
      const result = spawnSync(file, args, {
        encoding: 'utf8',
        timeout,
        env: { ...adbEnv, ...(state.adbPath ? { ADB: state.adbPath } : {}) },
      });
      return {
        ok: result?.status === 0,
        stdout: String(result?.stdout ?? ''),
        stderr: String(result?.stderr ?? ''),
      };
    } catch (error) {
      return { ok: false, stdout: '', stderr: String(error?.message ?? error) };
    }
  }

  /** 异步执行 adb / 外部命令，避免阻塞 Electron 主进程 */
  function runAsync(file, args, timeout = 4000) {
    return new Promise((resolve) => {
      let child;
      let stdout = '';
      let stderr = '';
      let settled = false;
      let timer = null;
      const finish = (result) => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer) {
          clearTimeout(timer);
        }
        resolve(result);
      };
      try {
        child = spawn(file, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...adbEnv, ...(state.adbPath ? { ADB: state.adbPath } : {}) },
        });
      } catch (error) {
        finish({ ok: false, stdout: '', stderr: String(error?.message ?? error) });
        return;
      }
      timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // 忽略超时终止异常
        }
        finish({ ok: false, stdout, stderr: stderr || '命令执行超时' });
      }, timeout);
      child.stdout?.on('data', (chunk) => {
        stdout += String(chunk);
      });
      child.stderr?.on('data', (chunk) => {
        stderr += String(chunk);
      });
      child.on('error', (error) => {
        finish({ ok: false, stdout, stderr: String(error?.message ?? error) });
      });
      child.on('close', (code) => {
        finish({ ok: code === 0, stdout, stderr });
      });
    });
  }

  function resolveBinary(envKey, name) {
    const override = env[envKey];
    if (override) {
      try {
        fs.accessSync(override, fs.constants.X_OK);
        return { path: override, dir: path.dirname(override) };
      } catch {
        // 覆盖路径不可用时继续查找项目自带目录
      }
    }
    for (const dir of bundleDirs) {
      const candidate = path.join(dir, name);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return { path: candidate, dir };
      } catch {
        // 继续查找下一个内置目录
      }
    }
    return { path: '', dir: '' };
  }

  /** 通过 adb 查询电量；首次连接时顺带查询一次分辨率，之后仅刷新电量 */
  function queryAdbMetrics(adbPath, serial, includeResolution) {
    const command = includeResolution ? 'dumpsys battery; wm size' : 'dumpsys battery';
    const result = run(adbPath, ['-s', serial, 'shell', command], 2500);
    if (!result.ok) {
      return {};
    }
    const parsed = parseAdbMetrics(result.stdout);
    const metrics = {};
    if (Number.isFinite(parsed.battery)) {
      metrics.battery = parsed.battery;
    }
    if (typeof parsed.charging === 'boolean') {
      metrics.charging = parsed.charging;
    }
    if (includeResolution && parsed.resolution) {
      metrics.resolution = parsed.resolution;
    }
    return metrics;
  }

  /** 异步查询电量 / 分辨率（轮询使用，不阻塞主进程） */
  async function queryAdbMetricsAsync(adbPath, serial, includeResolution) {
    const command = includeResolution ? 'dumpsys battery; wm size' : 'dumpsys battery';
    const result = await runAsync(adbPath, ['-s', serial, 'shell', command], 2500);
    if (!result.ok) {
      return {};
    }
    const parsed = parseAdbMetrics(result.stdout);
    const metrics = {};
    if (Number.isFinite(parsed.battery)) {
      metrics.battery = parsed.battery;
    }
    if (typeof parsed.charging === 'boolean') {
      metrics.charging = parsed.charging;
    }
    if (includeResolution && parsed.resolution) {
      metrics.resolution = parsed.resolution;
    }
    return metrics;
  }

  async function withAdbMetricsAsync(adbPath, devices, previous = []) {
    const previousBySerial = new Map(previous.map((item) => [item.serial, item]));
    return Promise.all(
      devices.map(async (item) => {
        const prev = previousBySerial.get(item.serial);
        const includeResolution = !prev?.resolution;
        const metrics = await queryAdbMetricsAsync(adbPath, item.serial, includeResolution);
        const merged = { ...item };
        const battery = Number.isFinite(metrics.battery) ? metrics.battery : prev?.battery;
        const charging = typeof metrics.charging === 'boolean' ? metrics.charging : prev?.charging;
        const resolution = metrics.resolution || prev?.resolution;
        if (Number.isFinite(battery)) {
          merged.battery = battery;
        }
        if (typeof charging === 'boolean') {
          merged.charging = charging;
        }
        if (resolution) {
          merged.resolution = resolution;
        }
        return merged;
      }),
    );
  }

  function withAdbMetrics(adbPath, devices, previous = []) {
    const previousBySerial = new Map(previous.map((item) => [item.serial, item]));
    return devices.map((item) => {
      const prev = previousBySerial.get(item.serial);
      // 已有分辨率时不再重复获取；首次连接（或尚无分辨率）才查询一次
      const includeResolution = !prev?.resolution;
      const metrics = queryAdbMetrics(adbPath, item.serial, includeResolution);
      const merged = { ...item };
      const battery = Number.isFinite(metrics.battery) ? metrics.battery : prev?.battery;
      const charging = typeof metrics.charging === 'boolean' ? metrics.charging : prev?.charging;
      const resolution = metrics.resolution || prev?.resolution;
      if (Number.isFinite(battery)) {
        merged.battery = battery;
      }
      if (typeof charging === 'boolean') {
        merged.charging = charging;
      }
      if (resolution) {
        merged.resolution = resolution;
      }
      return merged;
    });
  }

  /** 重新探测项目内置的 scrcpy / adb、版本与当前 adb 设备列表 */
  function refresh() {
    const scrcpyBin = resolveBinary('ECHO_SCRCPY_PATH', 'scrcpy');
    const adbBin = resolveBinary('ECHO_ADB_PATH', 'adb');
    const scrcpyPath = scrcpyBin.path;
    const adbPath = adbBin.path;
    state.scrcpyPath = scrcpyPath;
    state.adbPath = adbPath;
    state.version = '';
    state.adbVersion = '';
    state.adbDevices = [];
    state.scrcpyServerPath = '';
    if (scrcpyBin.dir) {
      const serverCandidate = path.join(scrcpyBin.dir, 'scrcpy-server');
      if (fs.existsSync(serverCandidate)) {
        state.scrcpyServerPath = serverCandidate;
      }
    }
    let error = '';

    if (!scrcpyPath) {
      error = '未找到内置 scrcpy，请确认应用安装包完整（开发环境执行 pnpm bundle:scrcpy）';
    } else {
      const result = run(scrcpyPath, ['--version']);
      if (result.ok) {
        state.version = parseScrcpyVersion(result.stdout || result.stderr);
      } else {
        error = `scrcpy 无法执行：${result.stderr.trim() || '未知错误'}`;
      }
    }

    if (!adbPath) {
      error = error || '未找到内置 adb，请确认应用安装包完整（开发环境执行 pnpm bundle:scrcpy）';
    } else {
      const result = run(adbPath, ['version']);
      if (result.ok) {
        state.adbVersion = parseAdbVersion(result.stdout);
      }
    }

    if (scrcpyPath && adbPath && !error) {
      const result = run(adbPath, ['devices', '-l']);
      if (result.ok) {
        state.adbDevices = withAdbMetrics(adbPath, parseAdbDevices(result.stdout));
      } else {
        error = `adb devices 执行失败：${result.stderr.trim() || '未知错误'}`;
      }
    }

    state.available = Boolean(scrcpyPath && adbPath && !error);
    state.error = error;
    emit();
    return snapshot();
  }

  /** 异步查询手机上已安装的指定包名版本号与更新时间 */
  async function getInstalledAppInfo(serial, packageName) {
    const adbPath = state.adbPath;
    if (!adbPath || !serial || !packageName) {
      return { version: '', updatedAt: null };
    }
    const result = await runAsync(
      adbPath,
      ['-s', serial, 'shell', 'dumpsys', 'package', packageName],
      4000,
    );
    if (!result.ok) {
      return { version: '', updatedAt: null };
    }
    return parseInstalledAppInfo(result.stdout);
  }

  /** 异步查询手机上已安装的指定包名版本号（未安装时返回空字符串） */
  async function getInstalledAppVersion(serial, packageName) {
    return (await getInstalledAppInfo(serial, packageName)).version;
  }

  /** 查询手机上当前正在运行的 Echo 包名：com.echo.phone.dev / com.echo.phone */
  async function getRunningPhonePackage(serial) {
    const adbPath = ensureAdb();
    if (!adbPath || !serial) {
      return '';
    }
    for (const packageName of ['com.echo.phone.dev', 'com.echo.phone']) {
      const result = await runAsync(adbPath, ['-s', serial, 'shell', 'pidof', packageName], 2500);
      if (result.ok && /\d+/.test(result.stdout)) {
        return packageName;
      }
    }
    return '';
  }

  /** 管理手机已安装应用：在手机打开 / 强制停止 / 清除数据 / 卸载（依赖已连接的 ADB 设备） */
  async function manageApp(device, action, packageName) {
    const adbPath = ensureAdb();
    if (!adbPath) {
      return { ok: false, error: state.error || '未找到内置 adb' };
    }
    const pkg = String(packageName ?? '').trim();
    if (!pkg || !/^[A-Za-z][A-Za-z0-9._-]*$/.test(pkg)) {
      return { ok: false, error: '应用包名无效' };
    }
    if (!['launch', 'force-stop', 'clear-data', 'uninstall'].includes(action)) {
      return { ok: false, error: '不支持的管理操作' };
    }
    const serial = matchAdbSerial(device, state.adbDevices);
    if (!serial) {
      return {
        ok: false,
        error: state.adbDevices.length
          ? '未找到对应的 ADB 设备，请确认手机无线调试已连接'
          : '未检测到已连接的 ADB 设备，请开启手机 USB 调试或无线调试',
      };
    }

    if (action === 'launch') {
      const result = await runAsync(
        adbPath,
        ['-s', serial, 'shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1'],
        5000,
      );
      const output = `${result.stdout}\n${result.stderr}`.trim();
      const ok = result.ok && /Events injected:\s*[1-9]/i.test(output);
      return { ok, error: ok ? '' : output || '启动应用失败' };
    }

    if (action === 'force-stop') {
      const result = await runAsync(
        adbPath,
        ['-s', serial, 'shell', 'am', 'force-stop', pkg],
        5000,
      );
      const output = `${result.stdout}\n${result.stderr}`.trim();
      const ok = result.ok && !/Error|Exception/i.test(output);
      return { ok, error: ok ? '' : output || '强制停止应用失败' };
    }

    if (action === 'clear-data') {
      const result = await runAsync(adbPath, ['-s', serial, 'shell', 'pm', 'clear', pkg], 8000);
      const output = `${result.stdout}\n${result.stderr}`.trim();
      const ok = result.ok && /Success/i.test(output);
      return { ok, error: ok ? '' : output || '清除应用数据失败' };
    }

    const result = await runAsync(adbPath, ['-s', serial, 'uninstall', pkg], 20000);
    const output = `${result.stdout}\n${result.stderr}`.trim();
    const ok = result.ok && /Success/i.test(output);
    return { ok, error: ok ? '' : output || '卸载应用失败' };
  }

  /** 通过 adb 直接覆盖安装 APK，成功后自动拉起手机端界面 */
  function installApk(serial, apkPath, packageName) {
    const adbPath = state.adbPath;
    if (!adbPath) {
      return Promise.resolve({ ok: false, error: '未找到内置 adb' });
    }
    if (!serial || !apkPath || !fs.existsSync(apkPath)) {
      return Promise.resolve({ ok: false, error: 'APK 文件不存在' });
    }
    return new Promise((resolve) => {
      let settled = false;
      let output = '';
      let timer = null;
      const finish = (result) => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer) {
          clearTimeout(timer);
        }
        resolve(result);
      };
      let child;
      try {
        child = spawn(adbPath, ['-s', serial, 'install', '-r', apkPath], {
          env: adbEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        finish({ ok: false, error: error?.message || 'adb 安装失败' });
        return;
      }
      timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // 忽略超时终止异常
        }
        finish({ ok: false, error: 'adb 安装超时' });
      }, 60000);
      child.stdout?.on('data', (chunk) => {
        output += String(chunk);
      });
      child.stderr?.on('data', (chunk) => {
        output += String(chunk);
      });
      child.on('error', (error) => {
        finish({ ok: false, error: error?.message || 'adb 安装失败' });
      });
      child.on('close', (code) => {
        if (settled) {
          return;
        }
        if (code === 0 && /Success/i.test(output)) {
          if (!packageName) {
            finish({ ok: true });
            return;
          }
          // 通过 LAUNCHER intent 拉起手机端，避免写死 MainActivity 类名
          runAsync(
            adbPath,
            [
              '-s',
              serial,
              'shell',
              'monkey',
              '-p',
              packageName,
              '-c',
              'android.intent.category.LAUNCHER',
              '1',
            ],
            4000,
          )
            .catch(() => {})
            .finally(() => finish({ ok: true }));
          return;
        }
        finish({ ok: false, error: output.trim() || `adb install 退出码 ${code}` });
      });
    });
  }

  /** 轮询刷新 adb 设备列表与电量 / 分辨率（异步，避免阻塞主进程；并发调用会复用同一请求） */
  let adbRefreshPromise = null;
  async function refreshAdbDevices() {
    if (adbRefreshPromise) {
      return adbRefreshPromise;
    }
    const adbPath = state.adbPath;
    if (!adbPath) {
      return snapshot();
    }
    adbRefreshPromise = (async () => {
      const result = await runAsync(adbPath, ['devices', '-l'], 3000);
      if (!result.ok) {
        return snapshot();
      }
      const next = await withAdbMetricsAsync(
        adbPath,
        parseAdbDevices(result.stdout),
        state.adbDevices,
      );
      if (JSON.stringify(next) !== JSON.stringify(state.adbDevices)) {
        state.adbDevices = next;
        emit();
      }
      return snapshot();
    })();
    try {
      return await adbRefreshPromise;
    } finally {
      adbRefreshPromise = null;
    }
  }

  function start(device, appId, appName, appIcon) {
    const deviceId = device?.id ? String(device.id) : '';
    if (!deviceId) {
      return { ok: false, error: '缺少设备 ID' };
    }
    const id = appId ? String(appId) : null;
    const key = scrcpySessionKey(deviceId, id);
    const appBounds = device?.windowBoundsByApp?.[id ?? ''] ?? null;
    const layoutDevice = appBounds ? { ...device, ...appBounds } : device;
    const windowSize = getScrcpyWindowSize(layoutDevice, null, { tablet: Boolean(id) });
    const baseSession = {
      key,
      deviceId,
      deviceName: device.name ?? '',
      appId: id,
      appName: appName ?? '',
      // 投屏窗口与过渡屏幕共用的窗口尺寸与外框位置
      windowWidth: windowSize.width,
      windowHeight: windowSize.height,
      windowX: Number.isFinite(Number(layoutDevice?.windowX)) ? Number(layoutDevice.windowX) : null,
      windowY: Number.isFinite(Number(layoutDevice?.windowY)) ? Number(layoutDevice.windowY) : null,
      alwaysOnTop: layoutDevice?.alwaysOnTop === true,
      // 实际编码帧率：从 scrcpy --print-fps 输出解析，未输出前为 null
      fps: null,
      // 服务端首个视频帧已编码（ECHO_FIRST_FRAME）
      firstFrame: false,
    };
    if (!state.scrcpyPath || !state.adbPath) {
      refresh();
    }
    if (!state.scrcpyPath || !state.adbPath) {
      const message = state.error || '未检测到 scrcpy / adb';
      setSession(key, {
        ...baseSession,
        status: 'error',
        error: message,
        serial: '',
        pid: null,
        startedAt: Date.now(),
      });
      return { ok: false, error: message };
    }
    const existing = state.sessions[key];
    if (
      existing &&
      (existing.status === 'starting' || existing.status === 'running') &&
      children.has(key)
    ) {
      return { ok: true, session: { ...existing } };
    }

    const serial = matchAdbSerial(device, state.adbDevices);
    if (!serial) {
      const message = state.adbDevices.length
        ? '未找到与该手机匹配的 adb 设备，请在手机「开发者选项 → 无线调试」中开启无线调试后重试'
        : '未检测到已连接的 adb 设备，请在手机「开发者选项 → 无线调试」中开启无线调试，开启后将自动继续投屏';
      setSession(key, {
        ...baseSession,
        status: 'error',
        error: message,
        serial: '',
        pid: null,
        startedAt: Date.now(),
      });
      return { ok: false, error: message };
    }

    const args = buildScrcpyArgs(layoutDevice, serial, id, appName, {
      alwaysOnTop: layoutDevice?.alwaysOnTop === true,
    });
    const app = (device.apps ?? []).find((item) => item.id === id);
    const appIconDataUrl = appIcon ?? app?.icon ?? null;
    let iconDir = null;
    if (createIconDir) {
      try {
        iconDir = createIconDir(key, appIconDataUrl);
      } catch {
        iconDir = null;
      }
    }
    let child;
    try {
      child = spawn(state.scrcpyPath, args, {
        env: {
          ...adbEnv,
          ADB: state.adbPath,
          ...(state.scrcpyServerPath ? { SCRCPY_SERVER_PATH: state.scrcpyServerPath } : {}),
          ...(iconDir ? { SCRCPY_ICON_DIR: iconDir } : {}),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      const message = `scrcpy 启动失败：${error?.message ?? error}`;
      setSession(key, {
        ...baseSession,
        status: 'error',
        error: message,
        serial,
        pid: null,
        startedAt: Date.now(),
      });
      return { ok: false, error: message };
    }

    children.set(key, child);
    setSession(key, {
      ...baseSession,
      serial,
      status: 'starting',
      pid: child.pid ?? null,
      error: '',
      startedAt: Date.now(),
    });

    let stderrTail = '';
    let logBuffer = '';
    const consumeLogs = (chunk) => {
      logBuffer = `${logBuffer}${chunk.toString()}`.slice(-4096);
      const lines = logBuffer.split(/\r?\n/);
      logBuffer = lines.pop() ?? '';
      for (const line of lines) {
        if (isFirstFrameLine(line)) {
          const current = state.sessions[key];
          if (current && !current.firstFrame) {
            updateSession(key, { firstFrame: true });
          }
          continue;
        }
        const fps = parseFpsFromLine(line);
        if (fps == null) {
          continue;
        }
        const current = state.sessions[key];
        if (current && current.fps !== fps) {
          updateSession(key, { fps });
        }
      }
    };
    child.stdout?.on?.('data', consumeLogs);
    child.stderr?.on?.('data', (chunk) => {
      consumeLogs(chunk);
      stderrTail = `${stderrTail}${chunk.toString()}`.slice(-800);
    });
    child.once?.('spawn', () => {
      if (children.get(key) === child) {
        updateSession(key, { status: 'running' });
      }
    });
    child.once?.('error', (error) => {
      if (children.get(key) !== child) {
        return;
      }
      children.delete(key);
      updateSession(key, {
        status: 'error',
        error: `scrcpy 启动失败：${error?.message ?? error}`,
      });
    });
    child.once?.('exit', (code, signal) => {
      if (children.get(key) !== child) {
        return;
      }
      children.delete(key);
      if (!state.sessions[key]) {
        return;
      }
      if (code === 0) {
        removeSession(key);
        return;
      }
      const detail = stderrTail.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ');
      updateSession(key, {
        status: 'error',
        error: `scrcpy 已退出（${code ?? signal ?? '未知原因'}）${detail ? `：${detail}` : ''}`,
      });
    });

    return { ok: true, session: { ...state.sessions[key] } };
  }

  function stopSession(key) {
    const child = children.get(key);
    if (child) {
      children.delete(key);
      try {
        child.kill();
      } catch {
        // 进程可能已退出
      }
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // 进程可能已退出
        }
      }, 2000);
      timer.unref?.();
      removeSession(key);
      return true;
    }
    if (state.sessions[key]) {
      removeSession(key);
      return true;
    }
    return false;
  }

  /** 停止会话：传 appId 时只关闭该 App 的窗口，否则关闭该设备的全部 scrcpy 窗口 */
  function stop(deviceId, appId) {
    const id = String(deviceId ?? '');
    if (!id) {
      return { ok: false, error: '缺少设备 ID' };
    }
    if (appId) {
      return stopSession(scrcpySessionKey(id, String(appId)))
        ? { ok: true }
        : { ok: false, error: '该 App 没有运行中的 scrcpy 窗口' };
    }
    let stopped = false;
    for (const [key, session] of Object.entries(state.sessions)) {
      if (session.deviceId === id) {
        stopped = stopSession(key) || stopped;
      }
    }
    for (const key of [...children.keys()]) {
      if (key === id || key.startsWith(`${id}::`)) {
        stopped = stopSession(key) || stopped;
      }
    }
    return stopped ? { ok: true } : { ok: false, error: '该设备没有运行中的 scrcpy 会话' };
  }

  /** 查询目标 App 窗口是否已经真正显示（用于关闭打开投屏时的过渡屏幕）；命令失败返回 null */
  async function isAppWindowVisible(serial, appId) {
    const adbPath = ensureAdb();
    if (!adbPath || !serial || !appId) {
      return null;
    }
    try {
      const result = await runAsync(
        adbPath,
        ['-s', String(serial), 'shell', 'dumpsys', 'window', 'windows'],
        2000,
      );
      if (!result.ok) {
        return null;
      }
      return isAppWindowVisible(result.stdout, appId);
    } catch {
      return null;
    }
  }

  /** 跟随设备投屏状态：为每个投屏 App 启动独立虚拟屏幕窗口，取消投屏 / 设备断开时关闭对应窗口 */
  function syncDevice(device, options = {}) {
    const retryErrors = options?.retryErrors === true;
    if (!device?.id) {
      return;
    }
    const deviceId = String(device.id);
    const casting = Array.isArray(device.casting) ? device.casting : [];
    const wanted = new Set(casting);

    // 关闭已不再投屏的 App 窗口（含整机镜像会话）
    for (const [key, session] of Object.entries(state.sessions)) {
      if (session.deviceId !== deviceId) {
        continue;
      }
      if (!session.appId || !wanted.has(session.appId)) {
        stopSession(key);
      }
    }

    for (const appId of casting) {
      const key = scrcpySessionKey(deviceId, appId);
      const existing = state.sessions[key];
      if (existing && ['starting', 'running'].includes(existing.status) && children.has(key)) {
        continue;
      }
      if (existing?.status === 'error' && !retryErrors) {
        // 保留错误状态等待用户手动重试或取消投屏，避免反复弹窗
        continue;
      }
      const app = (device.apps ?? []).find((item) => item.id === appId);
      start(device, appId, app?.name ?? '');
    }
  }

  function ensureAdb() {
    if (!state.adbPath) {
      refresh();
    }
    return state.adbPath;
  }

  function setPairQr(patch) {
    state.pairQr = { ...state.pairQr, ...patch };
    emit();
  }

  function stopPairingQr() {
    if (pairQrChild) {
      const child = pairQrChild;
      pairQrChild = null;
      pairQrDevice = null;
      pairQrOnPaired = null;
      try {
        child.kill();
      } catch {
        // 进程可能已退出
      }
    }
    if (state.pairQr.status !== 'idle' || state.pairQr.matrix.length) {
      setPairQr({ status: 'idle', matrix: [], error: '', address: '' });
    }
    return { ok: true };
  }

  /**
   * 启动 Android 17+ 扫码配对：运行 `adb pair --qr`，解析其终端二维码供界面展示，
   * 手机扫描二维码后 adb 自动完成配对并退出；成功后立即尝试无线调试连接。
   */
  function startPairingQr(device, options = {}) {
    const adbPath = ensureAdb();
    if (!adbPath) {
      return { ok: false, error: state.error || '未找到内置 adb' };
    }
    if (pairQrChild) {
      const previous = pairQrChild;
      pairQrChild = null;
      try {
        previous.kill();
      } catch {
        // 忽略上一次二维码进程退出异常
      }
    }
    pairQrDevice = device ? { ...device } : null;
    pairQrOnPaired = typeof options?.onPaired === 'function' ? options.onPaired : null;
    setPairQr({ status: 'starting', matrix: [], error: '', address: '' });

    let child;
    try {
      child = spawn(adbPath, ['pair', '--qr'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...adbEnv, ...(state.adbPath ? { ADB: state.adbPath } : {}) },
        windowsHide: true,
      });
    } catch (error) {
      setPairQr({ status: 'error', matrix: [], error: `生成配对二维码失败：${error?.message ?? error}` });
      return { ok: false, error: state.pairQr.error };
    }
    pairQrChild = child;
    let stdout = '';
    let stderr = '';
    let matrix = [];
    let settled = false;

    const complete = (success, rawOutput = '') => {
      if (settled) {
        return;
      }
      settled = true;
      const target = pairQrDevice;
      const onPaired = pairQrOnPaired;
      if (pairQrChild === child) {
        pairQrChild = null;
        pairQrDevice = null;
        pairQrOnPaired = null;
      }
      if (!success) {
        let error = rawOutput.trim() || '配对失败，请刷新二维码重试';
        if (/failed|error/i.test(rawOutput) && /wrong password|incorrect/i.test(rawOutput)) {
          error = '配对码不正确，请重新扫描最新的二维码';
        } else if (/protocol fault|timed out|timeout|refused|failed to connect|cannot connect|no route|unreachable/i.test(rawOutput)) {
          error = '无法连接到手机，请确认手机与电脑在同一 Wi-Fi，并保持无线调试页面打开';
        }
        setPairQr({ status: 'error', matrix, error });
        return;
      }
      setPairQr({ status: 'paired', matrix: [], error: '' });
      const connected = target ? autoConnect(target, { force: true }) : { ok: false };
      if (connected?.ok) {
        setPairQr({ status: 'connected', matrix: [], error: '', address: connected.address ?? '' });
      }
      try {
        onPaired?.({ ok: true, address: connected?.address ?? '' });
      } catch {
        // 配对成功回调异常不影响状态更新
      }
    };

    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk);
      if (!matrix.length && /Waiting for device to scan QR code/i.test(stdout)) {
        const parsed = parseAdbQrMatrix(stdout);
        if (parsed.length) {
          matrix = parsed;
          setPairQr({ status: 'waiting', matrix, error: '' });
        }
      }
      if (/Successfully paired/i.test(stdout)) {
        complete(true, stdout);
        try {
          child.kill();
        } catch {
          // 已退出
        }
      }
    });
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.once?.('error', (error) => {
      if (pairQrChild !== child) {
        return;
      }
      complete(false, `生成配对二维码失败：${error?.message ?? error}`);
    });
    const onExit = (code) => {
      if (pairQrChild !== child) {
        return;
      }
      const output = `${stdout}\n${stderr}`.trim();
      complete(/Successfully paired/i.test(output), output);
    };
    child.once?.('exit', onExit);
    child.once?.('close', onExit);
    return { ok: true };
  }

  /** 无线调试配对：adb pair <配对地址> <6 位配对码>（Android 11+ 开发者选项 → 无线调试） */
  function pair(address, code) {
    const adbPath = ensureAdb();
    if (!adbPath) {
      return { ok: false, error: state.error || '未找到内置 adb' };
    }
    const target = String(address ?? '').trim();
    const pairingCode = String(code ?? '').trim();
    if (!target || !pairingCode) {
      return { ok: false, error: '请输入配对地址与 6 位配对码' };
    }
    const result = run(adbPath, ['pair', target, pairingCode], 15000);
    const output = `${result.stdout}\n${result.stderr}`.trim();
    const ok = result.ok && /Successfully paired/i.test(output);
    let error = output || '配对失败，请确认配对地址与配对码';
    if (!ok) {
      if (/wrong password|incorrect/i.test(output)) {
        error = '配对码不正确，请查看手机上最新的 6 位配对码';
      } else if (/protocol fault|timed out|timeout|refused|failed to connect|cannot connect|no route|unreachable/i.test(output)) {
        error = '无法连接到配对地址，请确认手机与电脑在同一 Wi-Fi，并保持配对弹窗打开';
      }
    }
    return {
      ok,
      message: output,
      error: ok ? '' : error,
    };
  }

  /** 连接无线调试地址（adb connect ip:端口），随后刷新 adb 设备列表并推送状态 */
  function connect(address) {
    const adbPath = ensureAdb();
    if (!adbPath) {
      return { ok: false, error: state.error || '未找到内置 adb' };
    }
    const target = String(address ?? '').trim();
    if (!target) {
      return { ok: false, error: '请输入无线调试地址（IP:端口）' };
    }
    const result = run(adbPath, ['connect', target], 10000);
    const output = `${result.stdout}\n${result.stderr}`.trim();
    const ok =
      result.ok &&
      /connected to|already connected/i.test(output) &&
      !/failed|unable|cannot/i.test(output);
    refresh();
    return { ok, message: output, error: ok ? '' : output || '连接失败，请确认手机无线调试已开启' };
  }

  /** 断开无线调试连接（adb disconnect），随后刷新 adb 设备列表 */
  function disconnect(address) {
    const adbPath = ensureAdb();
    if (!adbPath) {
      return { ok: false, error: state.error || '未找到内置 adb' };
    }
    const target = String(address ?? '').trim();
    if (!target) {
      return { ok: false, error: '缺少要断开的 adb 地址' };
    }
    const result = run(adbPath, ['disconnect', target], 5000);
    const output = `${result.stdout}\n${result.stderr}`.trim();
    refresh();
    return { ok: result.ok, message: output, error: result.ok ? '' : output || '断开失败' };
  }

  function setAutoStatus(next) {
    const prev = state.adbAuto;
    if (
      prev.status === next.status &&
      prev.host === next.host &&
      prev.address === next.address &&
      prev.message === next.message
    ) {
      return;
    }
    state.adbAuto = next;
    emit();
  }

  function isConnectOutputOk(output) {
    return /connected to|already connected/i.test(output) && !/failed|unable|cannot/i.test(output);
  }

  /**
   * 自动无线调试连接：Echo App 连接后由主进程在后台调用，无需用户手动选择或输入地址。
   * 1. 已存在匹配的 adb 设备直接标记已连接；
   * 2. 通过 `adb mdns services` 发现该手机 IP 的无线调试服务并 `adb connect`；
   * 3. 未发现时尝试兼容端口 `<IP>:5555`（已执行过 adb tcpip 5555 的设备）。
   * 失败时静默记录状态并按 15 秒节流重试，不弹出错误、不影响 Echo App 连接。
   */
  function autoConnect(device, options = {}) {
    const force = options?.force === true;
    const host = String(device?.address ?? '').trim();
    if (!host) {
      return { ok: false, error: '缺少手机 IP' };
    }
    const adbPath = ensureAdb();
    if (!adbPath) {
      return { ok: false, error: state.error || '未找到内置 adb' };
    }
    const matched = matchAdbSerial(device, state.adbDevices);
    if (matched) {
      setAutoStatus({ status: 'connected', host, address: matched, message: '' });
      return { ok: true, address: matched };
    }
    const now = Date.now();
    if (!force && now - (autoAttempts.get(host) ?? 0) < AUTO_ADB_RETRY_MS) {
      return { ok: false, skipped: true };
    }
    autoAttempts.set(host, now);

    // 先刷新一次 adb 设备列表：Android 无线调试经 mDNS 自动重连的设备可能已在列表中，
    // 避免再次 adb connect 产生重复 transport
    const listed = run(adbPath, ['devices', '-l'], 3000);
    if (listed.ok) {
      const current = withAdbMetrics(adbPath, parseAdbDevices(listed.stdout), state.adbDevices);
      const changed = JSON.stringify(current) !== JSON.stringify(state.adbDevices);
      state.adbDevices = current;
      const matchedNow = matchAdbSerial(device, state.adbDevices);
      if (matchedNow) {
        if (changed) {
          emit();
        }
        setAutoStatus({ status: 'connected', host, address: matchedNow, message: '' });
        return { ok: true, address: matchedNow };
      }
      if (changed) {
        emit();
      }
    }

    const mdns = run(adbPath, ['mdns', 'services'], 4000);
    if (mdns.ok) {
      const target = parseMdnsServiceForHost(`${mdns.stdout}\n${mdns.stderr}`, host);
      if (target) {
        const result = run(adbPath, ['connect', target], 8000);
        const output = `${result.stdout}\n${result.stderr}`.trim();
        if (isConnectOutputOk(output)) {
          refresh();
          const serial = matchAdbSerial(device, state.adbDevices) || target;
          setAutoStatus({ status: 'connected', host, address: serial, message: '' });
          return { ok: true, address: serial };
        }
      }
    }

    const legacyTarget = `${host}:5555`;
    const legacy = run(adbPath, ['connect', legacyTarget], 5000);
    const legacyOutput = `${legacy.stdout}\n${legacy.stderr}`.trim();
    if (isConnectOutputOk(legacyOutput)) {
      refresh();
      const serial = matchAdbSerial(device, state.adbDevices) || legacyTarget;
      setAutoStatus({ status: 'connected', host, address: serial, message: '' });
      return { ok: true, address: serial };
    }

    setAutoStatus({ status: 'failed', host, address: '', message: '未发现无线调试服务' });
    return { ok: false, error: '未发现无线调试服务' };
  }

  function getStatus() {
    return snapshot();
  }

  function stopAll() {
    stopPairingQr();
    for (const key of [...children.keys()]) {
      stopSession(key);
    }
    for (const key of Object.keys(state.sessions)) {
      removeSession(key);
    }
  }

  return {
    refresh,
    refreshAdbDevices,
    getInstalledAppInfo,
    getInstalledAppVersion,
    getRunningPhonePackage,
    manageApp,
    installApk,
    getStatus,
    start,
    stop,
    syncDevice,
    stopAll,
    pair,
    startPairingQr,
    stopPairingQr,
    connect,
    disconnect,
    autoConnect,
    isAppWindowVisible,
  };
}
