import { compareVersions } from './self-updater';

/** 根据桌面端提供的 APK 变体确定手机上对应的应用包名 */
export function phonePackageForApk(apk) {
  return apk?.flavor === 'dev' ? 'com.echo.phone.dev' : 'com.echo.phone';
}

function normalizePhonePackage(value) {
  const pkg = String(value ?? '').trim();
  return pkg === 'com.echo.phone' || pkg === 'com.echo.phone.dev' ? pkg : '';
}

/**
 * 判断手机端是否需要覆盖安装：
 * - 未安装对应包：missing
 * - 版本号已不旧，且安装时间不早于本地 APK 构建时间：updated
 * - 其余情况（版本更旧，或同版本但本地 APK 重新构建过）：install
 */
export function evaluatePhoneUpdate(installed, apk) {
  if (!installed?.version || !apk?.version) {
    return 'missing';
  }
  const versionOutdated = compareVersions(installed.version, apk.version) < 0;
  const buildNewer = !installed.updatedAt || (apk.mtimeMs ?? 0) > installed.updatedAt + 30000;
  if (!versionOutdated && !buildNewer) {
    return 'updated';
  }
  return 'install';
}

/**
 * 创建 ADB 自动更新手机 App 的调度器：
 * - 按设备 ID + APK 指纹去重，避免重连或心跳触发重复安装循环
 * - 手机正在投屏时延后，空闲后再更新
 * - 安装期间通过 onUpdating 通知界面展示「更新手机 App」
 */
export function createPhoneUpdater({
  getApkInfo,
  getInstalledAppInfo,
  installApk,
  onUpdating = () => {},
  now = () => Date.now(),
  retryDelayMs = 30000,
  log = console,
} = {}) {
  const checks = new Map();

  async function update(device, serial, options = {}) {
    if (!device?.id || !serial) {
      return { action: 'skipped' };
    }
    // 自动通过 ADB 连上手机时（手机端 App 可能已卸载），允许直接安装缺失的手机端 App
    const installMissing = options?.installMissing === true;
    const connectedPackage = normalizePhonePackage(device?.packageName);
    let apk = getApkInfo(connectedPackage || undefined);
    let packageName = connectedPackage || phonePackageForApk(apk);
    if ((!apk?.path || !apk.version) && connectedPackage && installMissing) {
      // 手机档案里记住的是另一变体（例如之前装过开发版），而当前桌面端没有对应 APK：
      // 先确认该变体是否真的已不在手机上；已卸载时改装桌面端自带的可用 APK
      let stillInstalled = true;
      try {
        const info = await getInstalledAppInfo(serial, connectedPackage);
        stillInstalled = Boolean(info?.version);
      } catch {
        // 查询失败时保守跳过，避免把另一变体与仍安装的旧变体并存
        stillInstalled = true;
      }
      if (!stillInstalled) {
        const fallback = getApkInfo();
        if (fallback?.path && fallback.version) {
          apk = fallback;
          packageName = phonePackageForApk(fallback);
        }
      }
    }
    if (!apk?.path || !apk.version) {
      if (connectedPackage) {
        log.warn?.(`[echo] 未找到与手机端 ${connectedPackage} 匹配的 APK，跳过更新`);
      }
      return { action: 'skipped' };
    }
    if (!packageName) {
      packageName = phonePackageForApk(apk);
    }
    const key = `${device.id}|${packageName}|${apk.version}|${Math.round(apk.mtimeMs ?? 0)}|${apk.size ?? 0}`;
    const record = checks.get(key);
    const timestamp = now();
    if (record?.state === 'checking') {
      return { action: 'checking', packageName };
    }
    if (record?.state === 'updated') {
      return { action: 'updated', packageName };
    }
    if (
      record &&
      (record.state === 'failed' || record.state === 'missing') &&
      timestamp - record.at < retryDelayMs
    ) {
      return { action: 'cooldown' };
    }
    if (Array.isArray(device.casting) && device.casting.length) {
      checks.set(key, { state: 'deferred', at: timestamp });
      return { action: 'deferred' };
    }

    checks.set(key, { state: 'checking', at: timestamp });
    let installed = { version: '', updatedAt: null };
    try {
      installed = await getInstalledAppInfo(serial, packageName);
    } catch {
      // 查询失败按未安装处理，稍后再试
    }
    const decision = evaluatePhoneUpdate(installed, apk);
    if (decision === 'missing' && !installMissing) {
      checks.set(key, { state: 'missing', at: now() });
      return { action: 'missing', packageName };
    }
    if (decision === 'updated') {
      checks.set(key, { state: 'updated', at: now() });
      return { action: 'updated', packageName };
    }

    onUpdating(device.id, true);
    try {
      const result = await installApk(serial, apk.path, packageName);
      if (result?.ok) {
        checks.set(key, { state: 'updated', at: now() });
        return { action: 'installed', packageName };
      }
      checks.set(key, { state: 'failed', at: now() });
      log.warn?.(`[echo] ADB 更新手机 App 失败：${result?.error || '未知错误'}`);
      return { action: 'failed', error: result?.error || '未知错误' };
    } catch (error) {
      checks.set(key, { state: 'failed', at: now() });
      log.warn?.(`[echo] ADB 更新手机 App 异常：${error?.message || error}`);
      return { action: 'failed', error: error?.message || String(error) };
    } finally {
      onUpdating(device.id, false);
    }
  }

  return { update };
}
