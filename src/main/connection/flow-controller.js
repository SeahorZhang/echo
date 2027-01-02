/**
 * Echo 手机连接统一流程控制器（桌面端主进程）。
 *
 * 目标：把「首次连接引导」和「已配对手机的自动恢复」收敛成同一条流水线：
 *   无线调试配对 → 连接 ADB → 同步设备档案 → 安装/更新手机端 → 拉起手机端 → 等待 App 通道 → 已连接
 *
 * 界面只订阅本控制器的 flow 状态，不再自己拼 pairQr / devices / updater 事件。
 */

export const CONNECTION_FLOW_STATUS = Object.freeze({
  IDLE: 'idle',
  WAITING_QR: 'waiting-qr',
  WAITING_CODE: 'waiting-code',
  PAIRING_CODE: 'pairing-code',
  PREPARING: 'preparing',
  INSTALLING: 'installing',
  LAUNCHING: 'launching',
  WAITING_APP: 'waiting-app',
  CONNECTED: 'connected',
  ERROR: 'error',
});

export const CONNECTION_FLOW_CHANNEL = 'connection:flow';

function emptyFlowState() {
  return {
    status: CONNECTION_FLOW_STATUS.IDLE,
    mode: '',
    message: '',
    error: '',
    qrMatrix: [],
    qrAddress: '',
    deviceId: '',
    deviceName: '',
    retryMode: '',
    retryLabel: '',
    canSwitchToCode: false,
    canSwitchToQr: false,
    updatedAt: 0,
  };
}

function retryLabelFor(mode) {
  if (mode === 'pipeline') {
    return '重试连接手机端';
  }
  if (mode === 'code') {
    return '重新输入配对码';
  }
  return '重新生成二维码';
}

function normalizeModel(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase();
}

function findAdbDevice(devices, { serial = '', host = '' } = {}) {
  const list = Array.isArray(devices) ? devices : [];
  const adb = list.filter((item) => item?.via === 'adb' && item.status === 'connected');
  if (serial) {
    const bySerial = adb.find((item) => item.adbSerial === serial);
    if (bySerial) {
      return bySerial;
    }
  }
  if (host) {
    const byHost = adb.find((item) => item.address === host);
    if (byHost) {
      return byHost;
    }
  }
  return adb.length === 1 ? adb[0] : null;
}

function findAppDevice(devices, target = {}) {
  const list = (Array.isArray(devices) ? devices : []).filter(
    (item) => item?.via === 'app' && item.status === 'connected',
  );
  if (!list.length) {
    return null;
  }
  const matched = list.find(
    (item) =>
      (target.deviceId && item.id === target.deviceId) ||
      (target.address && item.address === target.address) ||
      (target.model && normalizeModel(item.model) === normalizeModel(target.model)),
  );
  return matched ?? null;
}

export function createConnectionFlowController({
  scrcpy,
  listDevices = () => [],
  syncAdbDevices = () => {},
  updatePhone = async () => ({ action: 'updated' }),
  launchPhoneApp = async () => ({ ok: true }),
  getConnectUrl = () => '',
  grantDeviceTrust = () => {},
  revokeDeviceTrust = () => {},
  allowReconnectForHost = () => {},
  isReconnectBlocked = () => false,
  notify = () => {},
  now = () => Date.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  launchWaitMs = 15000,
  autoRetryMs = 10000,
} = {}) {
  let state = emptyFlowState();
  let attempt = 0;
  let handledAdbAttempt = -1;
  let launchTimer = null;
  let activeTarget = null;
  let retryContext = { mode: 'qr' };
  // 弹窗在后台收尾阶段被关闭：流程继续执行，但完成/失败后回到 idle，不把旧状态留给下一次打开
  let detached = false;
  const autoJobs = new Map();

  function cloneState() {
    return {
      ...state,
      qrMatrix: state.qrMatrix.map((row) => [...row]),
    };
  }

  function publish(patch = {}) {
    state = { ...state, ...patch, updatedAt: now() };
    notify(CONNECTION_FLOW_CHANNEL, cloneState());
    return cloneState();
  }

  function clearLaunchTimer() {
    if (launchTimer) {
      clearTimer(launchTimer);
      launchTimer = null;
    }
  }

  function stopPairingQr() {
    try {
      scrcpy?.stopPairingQr?.();
    } catch {
      // 已结束扫码流程，忽略停止失败
    }
  }

  function isOnboarding() {
    return [
      CONNECTION_FLOW_STATUS.WAITING_QR,
      CONNECTION_FLOW_STATUS.WAITING_CODE,
      CONNECTION_FLOW_STATUS.PAIRING_CODE,
      CONNECTION_FLOW_STATUS.PREPARING,
      CONNECTION_FLOW_STATUS.INSTALLING,
      CONNECTION_FLOW_STATUS.LAUNCHING,
      CONNECTION_FLOW_STATUS.WAITING_APP,
    ].includes(state.status);
  }

  function fail(message, context = {}) {
    clearLaunchTimer();
    if (detached) {
      detached = false;
      return resetToIdle();
    }
    const retryMode = context.mode || 'qr';
    retryContext = {
      mode: retryMode,
      address: context.address || '',
      target: context.target || null,
    };
    return publish({
      status: CONNECTION_FLOW_STATUS.ERROR,
      mode: context.target ? state.mode : retryMode === 'code' ? 'code' : 'qr',
      message: '',
      error: message || '连接失败，请重试',
      qrMatrix: [],
      qrAddress: '',
      retryMode,
      retryLabel: retryLabelFor(retryMode),
      canSwitchToCode: retryMode === 'qr',
      canSwitchToQr: retryMode === 'code',
    });
  }

  function resetToIdle() {
    clearLaunchTimer();
    if (activeTarget) {
      revokeDeviceTrust(activeTarget);
    }
    activeTarget = null;
    retryContext = { mode: 'qr' };
    state = { ...emptyFlowState(), updatedAt: now() };
    notify(CONNECTION_FLOW_CHANNEL, cloneState());
    return cloneState();
  }

  function complete(device) {
    attempt += 1;
    if (detached) {
      detached = false;
      return resetToIdle();
    }
    clearLaunchTimer();
    if (activeTarget) {
      // 手机端可能凭令牌 / ADB 信任直接握手而没有消费一次性授权，完成后清掉避免残留
      revokeDeviceTrust(activeTarget);
    }
    activeTarget = null;
    retryContext = { mode: 'qr' };
    return publish({
      status: CONNECTION_FLOW_STATUS.CONNECTED,
      message: device?.name ? `已连接 ${device.name}` : '已连接手机',
      error: '',
      qrMatrix: [],
      qrAddress: '',
      deviceId: device?.id || '',
      deviceName: device?.name || '',
      retryMode: '',
      retryLabel: '',
      canSwitchToCode: false,
      canSwitchToQr: false,
    });
  }

  function clearAutoJob(device = {}) {
    for (const [deviceId, job] of autoJobs) {
      const matched =
        device.id === deviceId ||
        (device.address && job.address === device.address) ||
        (device.model && job.model && normalizeModel(device.model) === normalizeModel(job.model));
      if (!matched) {
        continue;
      }
      if (job.timer) {
        clearTimer(job.timer);
      }
      autoJobs.delete(deviceId);
    }
  }

  async function runBringUp(device, target, currentAttempt, job) {
    const onboarding = currentAttempt != null;
    const blocked = () => {
      if (onboarding) {
        return false;
      }
      try {
        return Boolean(isReconnectBlocked(target));
      } catch {
        return false;
      }
    };
    if (blocked()) {
      clearAutoJob(target);
      return;
    }
    if (onboarding) {
      publish({
        status: CONNECTION_FLOW_STATUS.INSTALLING,
        mode: state.mode || 'qr',
        message: '正在安装 Echo 手机端…',
        error: '',
        deviceId: target.deviceId,
        deviceName: target.name || device?.name || '',
      });
    }

    let result;
    try {
      result = await updatePhone(device, target.serial, { installMissing: true });
    } catch (error) {
      result = { action: 'failed', error: error?.message || String(error) };
    }
    if (blocked()) {
      // 用户已在更新/安装期间点击断开连接：不再拉起手机端，避免自动连回来
      clearAutoJob(target);
      return;
    }
    if (onboarding && currentAttempt !== attempt) {
      // 更新过程中手机端已提前连上导致流程提前完成 / 被新流程取代：
      // 若新 APK 已覆盖安装，旧进程已被系统结束，仍要重新拉起手机端，否则连接会断开。
      if (result?.action === 'installed' && result.packageName) {
        const packageName = result.packageName;
        grantDeviceTrust(target);
        try {
          const restart = await launchPhoneApp(
            target.serial,
            packageName,
            getConnectUrl(packageName),
          );
          if (!restart?.ok) {
            revokeDeviceTrust(target);
          }
        } catch {
          revokeDeviceTrust(target);
        }
      }
      return;
    }

    const failed =
      !result || ['failed', 'skipped', 'missing', 'deferred', 'cooldown'].includes(result.action);
    if (failed) {
      const message =
        result?.error ||
        (result?.action === 'deferred'
          ? '手机正在投屏，暂时无法更新手机端，请稍后重试'
          : '安装或更新手机端 Echo 失败，请重试');
      if (onboarding) {
        revokeDeviceTrust(target);
        fail(message, { mode: 'pipeline', target });
      } else {
        job.state = 'failed';
        job.at = now();
      }
      return;
    }
    if (result.action === 'checking') {
      const message = '手机端 Echo 正在准备中，请稍后重试';
      if (onboarding) {
        fail(message, { mode: 'pipeline', target });
      } else {
        job.state = 'failed';
        job.at = now();
      }
      return;
    }

    const packageName = result.packageName || device?.packageName || '';
    if (!packageName) {
      const message = '未能识别手机端 Echo 的应用包名，请重试';
      if (onboarding) {
        fail(message, { mode: 'pipeline', target });
      } else {
        job.state = 'failed';
        job.at = now();
      }
      return;
    }

    if (blocked()) {
      clearAutoJob(target);
      return;
    }

    if (onboarding) {
      publish({
        status: CONNECTION_FLOW_STATUS.LAUNCHING,
        message: '正在打开手机端 Echo…',
      });
    }

    grantDeviceTrust(target);
    let launch;
    try {
      launch = await launchPhoneApp(target.serial, packageName, getConnectUrl(packageName));
    } catch (error) {
      launch = { ok: false, error: error?.message || String(error) };
    }
    if (blocked()) {
      // 拉起期间用户点击了断开：撤销一次性信任并停止后续等待，手机端握手也会被断开抑制拒绝
      revokeDeviceTrust(target);
      clearAutoJob(target);
      return;
    }
    if (onboarding && currentAttempt !== attempt) {
      // 弹窗被新流程取代时清掉旧授权；手机端提前连上完成流程时，hello 通常已消费授权，这里是幂等清理
      revokeDeviceTrust(target);
      return;
    }
    if (!launch?.ok) {
      revokeDeviceTrust(target);
      const message = launch?.error || '拉起手机端 Echo 失败，请重试';
      if (onboarding) {
        fail(message, { mode: 'pipeline', target });
      } else {
        job.state = 'failed';
        job.at = now();
      }
      return;
    }

    const appDevice = findAppDevice(listDevices(), target);
    if (appDevice) {
      if (onboarding) {
        complete(appDevice);
      } else {
        clearAutoJob(appDevice);
      }
      return;
    }

    if (onboarding) {
      publish({
        status: CONNECTION_FLOW_STATUS.WAITING_APP,
        message: '正在与手机端 Echo 建立连接…',
        error: '',
      });
      launchTimer = setTimer(() => {
        if (currentAttempt !== attempt || state.status !== CONNECTION_FLOW_STATUS.WAITING_APP) {
          return;
        }
        fail('手机端 Echo 未在预期时间内连接电脑，请重试', { mode: 'pipeline', target });
      }, launchWaitMs);
    } else {
      job.state = 'waiting';
      job.timer = setTimer(() => {
        if (job.state === 'waiting') {
          job.state = 'failed';
          job.at = now();
          job.timer = null;
        }
      }, launchWaitMs);
    }
  }

  async function handleAdbReady({ serial = '', host = '' }, forceAttempt = null) {
    const currentAttempt = forceAttempt ?? attempt;
    if (currentAttempt !== attempt || handledAdbAttempt === currentAttempt) {
      return;
    }
    handledAdbAttempt = currentAttempt;

    publish({
      status: CONNECTION_FLOW_STATUS.PREPARING,
      mode: state.mode || 'qr',
      message: '已连接无线调试，正在准备手机端…',
      error: '',
      qrMatrix: [],
      qrAddress: '',
    });
    stopPairingQr();

    let status = null;
    try {
      status = scrcpy?.refresh?.() ?? null;
    } catch {
      status = null;
    }
    if (currentAttempt !== attempt) {
      return;
    }
    const resolvedHost = String(host || status?.adbAuto?.host || '').trim();
    const resolvedSerial = String(
      serial || status?.adbAuto?.address || status?.pairQr?.address || '',
    ).trim();
    // 用户已经通过扫码 / 配对码显式重连这台手机：解除此前「电脑端断开」的抑制，
    // 否则 ADB 虽然已连上，设备同步仍会跳过它，流程会误报无法创建设备记录。
    try {
      allowReconnectForHost(resolvedHost);
    } catch {
      // 清理抑制失败不阻断后续同步
    }
    if (status?.adbDevices) {
      try {
        syncAdbDevices(status.adbDevices, {
          host: resolvedHost,
          serial: resolvedSerial,
        });
      } catch {
        // 同步失败时仍尝试用现有设备列表继续
      }
    }

    const adbInfo = (Array.isArray(status?.adbDevices) ? status.adbDevices : []).find(
      (item) =>
        (resolvedSerial && item?.serial === resolvedSerial) ||
        (resolvedHost && String(item?.host ?? '') === resolvedHost),
    );
    const targetModel = adbInfo?.model || '';
    // Echo 手机端在扫码前已经通过 App 通道连上时，设备列表以 App 会话为准，不会生成 via=adb 记录；
    // 此时本次无线调试连接已经指向同一台手机，应直接完成连接，而不是报错。
    const appDevice = findAppDevice(listDevices(), {
      address: resolvedHost,
      model: targetModel,
    });
    if (appDevice) {
      complete(appDevice);
      return;
    }

    const device = findAdbDevice(listDevices(), { serial: resolvedSerial, host: resolvedHost });
    if (!device) {
      fail('无线调试已连接，但未能创建手机设备记录，请重试', { mode: 'qr' });
      return;
    }
    activeTarget = {
      deviceId: device.id,
      serial: device.adbSerial || serial || status?.adbAuto?.address || '',
      address: device.address || host || '',
      model: device.model || '',
      name: device.name || 'Android 手机',
    };
    // 安装/更新前先登记一次性信任，避免手机端在更新阶段提前连上来时弹确认框；
    // 拉起前会再登记一次，覆盖安装耗时超过有效期的情况。
    grantDeviceTrust(activeTarget);
    await runBringUp(device, activeTarget, currentAttempt, null);
  }

  function ensureAutoBringUp() {
    if (isOnboarding() || state.status === CONNECTION_FLOW_STATUS.ERROR) {
      return;
    }
    const devices = Array.isArray(listDevices()) ? listDevices() : [];
    const adbDevices = devices.filter(
      (item) => item?.via === 'adb' && item.status === 'connected' && item.adbSerial,
    );
    const activeIds = new Set(adbDevices.map((item) => item.id));
    for (const [deviceId, job] of autoJobs) {
      if (!activeIds.has(deviceId)) {
        if (job.timer) {
          clearTimer(job.timer);
        }
        autoJobs.delete(deviceId);
      }
    }

    const appAddresses = new Set(
      devices
        .filter((item) => item?.via === 'app' && item.status === 'connected')
        .map((item) => item.address)
        .filter(Boolean),
    );
    for (const device of adbDevices) {
      if (appAddresses.has(device.address)) {
        continue;
      }
      let blocked = false;
      try {
        blocked = Boolean(isReconnectBlocked(device));
      } catch {
        blocked = false;
      }
      if (blocked) {
        const stale = autoJobs.get(device.id);
        if (stale?.timer) {
          clearTimer(stale.timer);
        }
        autoJobs.delete(device.id);
        continue;
      }
      const key = String(device.adbSerial);
      const existing = autoJobs.get(device.id);
      if (existing) {
        if (
          existing.key === key &&
          (existing.state === 'running' || existing.state === 'waiting')
        ) {
          continue;
        }
        if (
          existing.key === key &&
          existing.state === 'failed' &&
          now() - existing.at < autoRetryMs
        ) {
          continue;
        }
        if (existing.timer) {
          clearTimer(existing.timer);
        }
      }
      const job = {
        key,
        state: 'running',
        at: now(),
        timer: null,
        address: device.address || '',
        model: device.model || '',
      };
      autoJobs.set(device.id, job);
      const target = {
        deviceId: device.id,
        serial: device.adbSerial,
        address: device.address || '',
        model: device.model || '',
        name: device.name || '',
      };
      void runBringUp(device, target, null, job);
    }
  }

  function start({ mode = 'qr' } = {}) {
    detached = false;
    attempt += 1;
    clearLaunchTimer();
    activeTarget = null;
    handledAdbAttempt = -1;
    const currentAttempt = attempt;

    if (mode === 'code') {
      retryContext = { mode: 'code' };
      stopPairingQr();
      return publish({
        status: CONNECTION_FLOW_STATUS.WAITING_CODE,
        mode: 'code',
        message: '请在手机无线调试页选择「使用配对码配对设备」，再输入 6 位配对码',
        error: '',
        qrMatrix: [],
        qrAddress: '',
        deviceId: '',
        deviceName: '',
        retryMode: '',
        retryLabel: '',
        canSwitchToCode: false,
        canSwitchToQr: true,
      });
    }

    retryContext = { mode: 'qr' };
    publish({
      status: CONNECTION_FLOW_STATUS.WAITING_QR,
      mode: 'qr',
      message: '正在生成配对二维码…',
      error: '',
      qrMatrix: [],
      qrAddress: '',
      deviceId: '',
      deviceName: '',
      retryMode: '',
      retryLabel: '',
      canSwitchToCode: true,
      canSwitchToQr: false,
    });
    let result;
    try {
      result = scrcpy?.startPairingQr?.() ?? { ok: false, error: '无法启动无线调试配对' };
    } catch (error) {
      result = { ok: false, error: error?.message || String(error) };
    }
    if (currentAttempt !== attempt) {
      return cloneState();
    }
    if (!result?.ok) {
      if (state.status !== CONNECTION_FLOW_STATUS.ERROR) {
        fail(result?.error || '生成配对二维码失败，请点击刷新重试', { mode: 'qr' });
      }
      return cloneState();
    }
    // 打开弹窗只是生成二维码等待扫码，不采纳任何已有 ADB 设备自动完成连接；
    // 只有二维码配对状态变为 connected（用户实际扫码配对成功）后才进入后续流程。
    return cloneState();
  }

  async function submitCode(pairingAddress, code) {
    detached = false;
    const address = String(pairingAddress ?? '').trim();
    const pairingCode = String(code ?? '').trim();
    const currentAttempt = ++attempt;
    clearLaunchTimer();
    activeTarget = null;
    handledAdbAttempt = -1;
    retryContext = { mode: 'code', address };
    publish({
      status: CONNECTION_FLOW_STATUS.PAIRING_CODE,
      mode: 'code',
      message: '正在配对并连接手机无线调试…',
      error: '',
      qrMatrix: [],
      qrAddress: '',
      retryMode: '',
      retryLabel: '',
      canSwitchToCode: false,
      canSwitchToQr: true,
    });
    stopPairingQr();
    if (!/^\d{6}$/.test(pairingCode)) {
      fail('请输入手机上显示的 6 位配对码', { mode: 'code', address });
      return cloneState();
    }
    if (!/^(\d{1,3}\.){3}\d{1,3}:\d{1,5}$/.test(address)) {
      fail('未选择有效的无线调试配对地址，请等待手机配对服务出现后重试', {
        mode: 'code',
        address,
      });
      return cloneState();
    }
    let result;
    try {
      result = await scrcpy?.pairWirelessAddress?.(address, pairingCode);
    } catch (error) {
      result = { ok: false, error: error?.message || String(error) };
    }
    if (currentAttempt !== attempt) {
      return cloneState();
    }
    if (!result?.ok || !result.connected) {
      fail(result?.error || '配对失败，请重新输入手机上的配对码', {
        mode: 'code',
        address,
      });
      return cloneState();
    }
    publish({
      status: CONNECTION_FLOW_STATUS.PREPARING,
      mode: 'code',
      message: '配对成功，正在准备手机端…',
      error: '',
    });
    void handleAdbReady(
      { serial: result.address || '', host: result.host || address.replace(/:\d+$/, '') },
      currentAttempt,
    );
    return cloneState();
  }

  function retry() {
    if (state.status !== CONNECTION_FLOW_STATUS.ERROR) {
      return cloneState();
    }
    if (retryContext.mode === 'pipeline' && retryContext.target) {
      const currentAttempt = ++attempt;
      clearLaunchTimer();
      activeTarget = { ...retryContext.target };
      handledAdbAttempt = currentAttempt;
      const device = (Array.isArray(listDevices()) ? listDevices() : []).find(
        (item) =>
          item?.id === activeTarget.deviceId ||
          (activeTarget.address && item?.address === activeTarget.address),
      );
      if (!device || device.status !== 'connected') {
        return start({ mode: 'qr' });
      }
      publish({
        status: CONNECTION_FLOW_STATUS.PREPARING,
        mode: state.mode || 'qr',
        message: '正在重试连接手机端…',
        error: '',
      });
      void runBringUp(device, activeTarget, currentAttempt, null);
      return cloneState();
    }
    if (retryContext.mode === 'code') {
      return start({ mode: 'code' });
    }
    return start({ mode: 'qr' });
  }

  function stop() {
    // 无线调试已配好、正在安装或拉起手机端时关闭弹窗：流程继续在后台收尾，
    // 不能中断安装后把手机端进程杀掉却不重新拉起。
    if (
      [
        CONNECTION_FLOW_STATUS.PREPARING,
        CONNECTION_FLOW_STATUS.INSTALLING,
        CONNECTION_FLOW_STATUS.LAUNCHING,
        CONNECTION_FLOW_STATUS.WAITING_APP,
      ].includes(state.status)
    ) {
      detached = true;
      return cloneState();
    }
    detached = false;
    attempt += 1;
    clearLaunchTimer();
    activeTarget = null;
    retryContext = { mode: 'qr' };
    stopPairingQr();
    state = { ...emptyFlowState(), updatedAt: now() };
    notify(CONNECTION_FLOW_CHANNEL, cloneState());
    return cloneState();
  }

  function handleScrcpyState(scrcpyState) {
    if (state.status === CONNECTION_FLOW_STATUS.WAITING_QR && state.mode === 'qr') {
      const pairQr = scrcpyState?.pairQr;
      if (!pairQr) {
        return;
      }
      if (pairQr.status === 'error') {
        if (state.status !== CONNECTION_FLOW_STATUS.ERROR) {
          fail(pairQr.error || '生成配对二维码失败，请点击刷新重试', { mode: 'qr' });
        }
        return;
      }
      if (pairQr.status === 'connected') {
        void handleAdbReady({
          serial: pairQr.address || scrcpyState.adbAuto?.address || '',
          host: scrcpyState.adbAuto?.host || '',
        });
        return;
      }
      publish({
        status: CONNECTION_FLOW_STATUS.WAITING_QR,
        qrMatrix: Array.isArray(pairQr.matrix) ? pairQr.matrix.map((row) => [...row]) : [],
        qrAddress: pairQr.address || '',
        message:
          pairQr.status === 'paired'
            ? '配对成功，正在连接无线调试…'
            : pairQr.status === 'starting'
              ? '正在生成配对二维码…'
              : '等待手机扫码…',
      });
      return;
    }
    ensureAutoBringUp();
  }

  function handleDeviceOnline(device) {
    if (!device || device.status !== 'connected') {
      return false;
    }
    clearAutoJob(device);
    if (!isOnboarding() || !activeTarget) {
      return false;
    }
    // 只认可本次流程目标手机上线，避免等待扫码/配对时有其他已配对手机上线误收弹窗
    const matched =
      (activeTarget.deviceId && device.id === activeTarget.deviceId) ||
      (activeTarget.address && device.address && device.address === activeTarget.address) ||
      (activeTarget.model &&
        device.model &&
        normalizeModel(device.model) === normalizeModel(activeTarget.model));
    if (!matched) {
      return false;
    }
    complete(device);
    return true;
  }

  /** 用户点击断开连接时立即取消该设备的自动拉起任务（运行中的任务会在下一个检查点退出） */
  function cancelAutoBringUp(device = {}) {
    clearAutoJob(device);
  }

  function getState() {
    return cloneState();
  }

  /** 后台收尾期间重新打开弹窗：恢复界面跟随流程状态，完成后自动收起 */
  function attach() {
    detached = false;
    return cloneState();
  }

  return {
    getState,
    start,
    submitCode,
    retry,
    stop,
    attach,
    handleScrcpyState,
    handleDeviceOnline,
    cancelAutoBringUp,
  };
}
