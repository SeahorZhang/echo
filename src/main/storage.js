import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, app, dialog, ipcMain } from 'electron';
import {
  hasStorageSession,
  sendStorageMessage,
  setStorageMessageHandler,
} from './connection/manager';

const REQUEST_TIMEOUT_MS = 15000;
const CHUNK_TIMEOUT_MS = 60000;
const CHUNK_SIZE = 256 * 1024;
const MAX_UPLOAD_FILES = 100;
const MAX_DOWNLOAD_FILES = 200;

const ERROR_TEXT = {
  permission_required: '需要开启手机「所有文件访问权限」',
  access_denied: '没有访问该文件或目录的权限',
  not_found: '文件或目录不存在',
  already_exists: '同名文件或文件夹已存在',
  invalid_name: '名称无效，不能包含 / \\ 或使用 . / ..',
  io_error: '手机端读写失败',
  device_offline: '手机端 Echo App 未连接',
  timeout: '手机端未响应，请确认手机端 Echo App 已更新并保持连接',
  cancelled: '传输已取消',
  not_supported: '手机端暂不支持该操作',
};

const pendingRequests = new Map();
let requestSeq = 0;

const tasks = new Map();
const taskOrder = [];
const queue = [];
let activeTaskId = null;
let transferSeq = 0;

function createError(code, message) {
  const error = new Error(message || ERROR_TEXT[code] || '操作失败');
  error.code = code || 'io_error';
  return error;
}

function normalizeError(error) {
  return {
    ok: false,
    code: error?.code || 'io_error',
    error: error?.message || ERROR_TEXT[error?.code] || '操作失败',
  };
}

function notify(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function handleStorageMessage(deviceId, message) {
  if (!message || typeof message !== 'object') {
    return;
  }
  if (message.type === 'storage-' + 'session-closed') {
    for (const [requestId, entry] of [...pendingRequests]) {
      if (entry.deviceId !== deviceId) {
        continue;
      }
      pendingRequests.delete(requestId);
      clearTimeout(entry.timer);
      entry.reject(createError('device_offline', '手机已断开连接'));
    }
    for (const task of tasks.values()) {
      if (task.deviceId === deviceId && task.status === 'queued') {
        task.status = 'error';
        task.error = '手机已断开连接';
        notify('storage:transfer', publicTask(task));
      }
    }
    return;
  }
  if (message.type !== 'storage-response') {
    return;
  }
  const entry = pendingRequests.get(message.requestId);
  if (!entry) {
    return;
  }
  pendingRequests.delete(message.requestId);
  clearTimeout(entry.timer);
  if (message.ok === false) {
    entry.reject(createError(message.code || 'io_error', message.error));
  } else {
    entry.resolve(message.data && typeof message.data === 'object' ? message.data : {});
  }
}

setStorageMessageHandler(handleStorageMessage);

function sendRequest(deviceId, payload, timeoutMs = REQUEST_TIMEOUT_MS) {
  const id = String(deviceId ?? '');
  if (!hasStorageSession(id)) {
    return Promise.reject(createError('device_offline', ERROR_TEXT.device_offline));
  }
  requestSeq += 1;
  const requestId = `storage-${Date.now().toString(36)}-${requestSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(createError('timeout', ERROR_TEXT.timeout));
    }, timeoutMs);
    timer.unref?.();
    pendingRequests.set(requestId, {
      deviceId: id,
      resolve,
      reject,
      timer,
    });
    const sent = sendStorageMessage(id, { ...payload, requestId });
    if (!sent) {
      clearTimeout(timer);
      pendingRequests.delete(requestId);
      reject(createError('device_offline', ERROR_TEXT.device_offline));
    }
  });
}

function sendFireAndForget(deviceId, payload) {
  requestSeq += 1;
  const requestId = `storage-${Date.now().toString(36)}-${requestSeq}`;
  return sendStorageMessage(String(deviceId ?? ''), { ...payload, requestId });
}

async function callStorage(deviceId, payload, timeoutMs) {
  try {
    const data = await sendRequest(deviceId, payload, timeoutMs);
    return { ok: true, data };
  } catch (error) {
    return normalizeError(error);
  }
}

export function listStorage(deviceId, remotePath = '') {
  return callStorage(deviceId, { type: 'storage-list', path: String(remotePath ?? '') });
}

export function makeStorageDir(deviceId, remotePath, name) {
  return callStorage(deviceId, {
    type: 'storage-mkdir',
    path: String(remotePath ?? ''),
    name: String(name ?? ''),
  });
}

export function renameStorageEntry(deviceId, remotePath, newName) {
  return callStorage(deviceId, {
    type: 'storage-rename',
    path: String(remotePath ?? ''),
    newName: String(newName ?? ''),
  });
}

export function deleteStorageEntries(deviceId, remotePaths) {
  const paths = Array.isArray(remotePaths)
    ? remotePaths.filter((item) => typeof item === 'string' && item)
    : [];
  if (!paths.length) {
    return Promise.resolve({
      ok: false,
      code: 'invalid_name',
      error: '请选择要删除的文件或文件夹',
    });
  }
  return callStorage(deviceId, { type: 'storage-delete', paths });
}

export function openStoragePermission(deviceId) {
  return callStorage(deviceId, { type: 'storage-open-permission' });
}

function newTransferId() {
  transferSeq += 1;
  return `tr-${Date.now().toString(36)}-${transferSeq}-${crypto.randomBytes(2).toString('hex')}`;
}

function publicTask(task) {
  return {
    id: task.id,
    direction: task.direction,
    deviceId: task.deviceId,
    name: task.name,
    remotePath: task.remotePath,
    localPath: task.localPath,
    size: task.size,
    bytesDone: task.bytesDone,
    status: task.status,
    error: task.error,
  };
}

function notifyTask(task) {
  notify('storage:transfer', publicTask(task));
}

function pumpQueue() {
  if (activeTaskId) {
    return;
  }
  while (queue.length) {
    const id = queue.shift();
    const task = tasks.get(id);
    if (!task || task.status !== 'queued') {
      continue;
    }
    activeTaskId = id;
    task.status = 'running';
    task.error = '';
    notifyTask(task);
    void runTask(task).finally(() => {
      activeTaskId = null;
      pumpQueue();
    });
    return;
  }
}

function enqueueTask(task) {
  tasks.set(task.id, task);
  taskOrder.push(task.id);
  queue.push(task.id);
  notifyTask(task);
  pumpQueue();
  return task;
}

function uniqueLocalPath(dir, rawName) {
  const safeName = path.basename(String(rawName || '未命名文件')) || '未命名文件';
  const ext = path.extname(safeName);
  const base = ext ? safeName.slice(0, -ext.length) : safeName;
  let candidate = path.join(dir, safeName);
  let index = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${index})${ext}`);
    index += 1;
  }
  return candidate;
}

async function runUpload(task) {
  const handle = await fs.promises.open(task.localPath, 'r');
  try {
    await sendRequest(
      task.deviceId,
      {
        type: 'storage-upload-start',
        transferId: task.id,
        dir: task.remoteDir,
        name: task.name,
        size: task.size,
        overwrite: true,
      },
      CHUNK_TIMEOUT_MS,
    );
    let offset = 0;
    while (offset < task.size) {
      if (task.cancelRequested) {
        throw createError('cancelled');
      }
      const length = Math.min(CHUNK_SIZE, task.size - offset);
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      if (!bytesRead) {
        throw createError('io_error', '读取本地文件失败');
      }
      const chunk = buffer.subarray(0, bytesRead);
      await sendRequest(
        task.deviceId,
        {
          type: 'storage-upload-chunk',
          transferId: task.id,
          offset,
          data: chunk.toString('base64'),
        },
        CHUNK_TIMEOUT_MS,
      );
      offset += bytesRead;
      task.bytesDone = offset;
      notifyTask(task);
    }
    if (task.cancelRequested) {
      throw createError('cancelled');
    }
    await sendRequest(
      task.deviceId,
      { type: 'storage-upload-finish', transferId: task.id },
      CHUNK_TIMEOUT_MS,
    );
    task.bytesDone = task.size;
  } finally {
    await handle.close().catch(() => {});
  }
}

async function runDownload(task) {
  const start = await sendRequest(
    task.deviceId,
    { type: 'storage-download-start', transferId: task.id, path: task.remotePath },
    CHUNK_TIMEOUT_MS,
  );
  task.name = path.basename(String(start.name || path.basename(task.remotePath) || '下载文件'));
  task.size = Number.isFinite(Number(start.size)) ? Math.max(0, Number(start.size)) : 0;
  task.localPath = uniqueLocalPath(task.localDir, task.name);
  task.bytesDone = 0;
  notifyTask(task);
  const handle = await fs.promises.open(task.localPath, 'w');
  let offset = 0;
  let finished = false;
  try {
    while (offset < task.size) {
      if (task.cancelRequested) {
        throw createError('cancelled');
      }
      const length = Math.min(CHUNK_SIZE, task.size - offset);
      const result = await sendRequest(
        task.deviceId,
        {
          type: 'storage-download-chunk',
          transferId: task.id,
          offset,
          length,
        },
        CHUNK_TIMEOUT_MS,
      );
      const chunk = Buffer.from(String(result.data || ''), 'base64');
      if (!chunk.length) {
        if (result.eof) {
          break;
        }
        throw createError('io_error', '手机端返回了空数据块');
      }
      await handle.write(chunk);
      offset += chunk.length;
      task.bytesDone = offset;
      notifyTask(task);
      if (result.eof) {
        break;
      }
    }
    finished = true;
  } finally {
    await handle.close().catch(() => {});
    if (!finished) {
      await fs.promises.unlink(task.localPath).catch(() => {});
    }
  }
  await sendRequest(
    task.deviceId,
    { type: 'storage-download-end', transferId: task.id },
    REQUEST_TIMEOUT_MS,
  ).catch(() => {});
  task.bytesDone = offset;
  task.size = offset;
  notifyTask(task);
}

async function runTask(task) {
  try {
    if (task.cancelRequested) {
      throw createError('cancelled');
    }
    if (task.direction === 'upload') {
      await runUpload(task);
    } else {
      await runDownload(task);
    }
    if (task.cancelRequested) {
      throw createError('cancelled');
    }
    task.bytesDone = task.size;
    task.status = 'done';
    task.error = '';
    notifyTask(task);
  } catch (error) {
    if (task.direction === 'upload' && (task.cancelRequested || error?.code === 'cancelled')) {
      sendFireAndForget(task.deviceId, {
        type: 'storage-upload-cancel',
        transferId: task.id,
      });
    } else if (task.direction === 'download' && error?.code !== 'device_offline') {
      sendFireAndForget(task.deviceId, {
        type: 'storage-transfer-cancel',
        transferId: task.id,
      });
    }
    if (task.cancelRequested || error?.code === 'cancelled') {
      task.status = 'cancelled';
      task.error = '';
    } else {
      task.status = 'error';
      task.error = error?.message || ERROR_TEXT[error?.code] || '传输失败';
    }
    notifyTask(task);
  }
}

export async function pickUploadFiles(event) {
  const options = {
    title: '选择要上传到手机的文件',
    buttonLabel: '上传',
    properties: ['openFile', 'multiSelections'],
  };
  const parent = BrowserWindow.fromWebContents(event?.sender);
  const picked = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options);
  if (picked.canceled || !picked.filePaths?.length) {
    return { ok: false, canceled: true };
  }
  const files = [];
  for (const filePath of picked.filePaths) {
    try {
      const info = await fs.promises.stat(filePath);
      if (info.isFile()) {
        files.push({
          path: filePath,
          name: path.basename(filePath),
          size: info.size,
        });
      }
    } catch {
      // 跳过无法读取的文件
    }
  }
  if (!files.length) {
    return { ok: false, error: '没有可上传的文件' };
  }
  return { ok: true, files };
}

export async function uploadFiles(deviceId, remoteDir, localPaths) {
  const id = String(deviceId ?? '');
  if (!hasStorageSession(id)) {
    return { ok: false, code: 'device_offline', error: ERROR_TEXT.device_offline };
  }
  const dir = String(remoteDir ?? '');
  if (!dir) {
    return { ok: false, code: 'not_found', error: '请先打开手机存储目录' };
  }
  const paths = Array.isArray(localPaths)
    ? localPaths.filter((item) => typeof item === 'string' && item).slice(0, MAX_UPLOAD_FILES)
    : [];
  if (!paths.length) {
    return { ok: false, error: '请选择要上传的文件' };
  }
  const created = [];
  for (const localPath of paths) {
    try {
      const info = await fs.promises.stat(localPath);
      if (!info.isFile()) {
        continue;
      }
      const name = path.basename(localPath);
      const task = {
        id: newTransferId(),
        direction: 'upload',
        deviceId: id,
        name,
        remoteDir: dir,
        remotePath: `${dir.replace(/\/+$/, '')}/${name}`,
        localPath,
        localDir: '',
        size: info.size,
        bytesDone: 0,
        status: 'queued',
        error: '',
        cancelRequested: false,
      };
      enqueueTask(task);
      created.push(publicTask(task));
    } catch {
      // 跳过无法读取的本地文件
    }
  }
  if (!created.length) {
    return { ok: false, error: '无法读取所选文件' };
  }
  return { ok: true, tasks: created };
}

export async function downloadFiles(event, deviceId, remotePaths) {
  const id = String(deviceId ?? '');
  if (!hasStorageSession(id)) {
    return { ok: false, code: 'device_offline', error: ERROR_TEXT.device_offline };
  }
  const paths = Array.isArray(remotePaths)
    ? remotePaths.filter((item) => typeof item === 'string' && item).slice(0, MAX_DOWNLOAD_FILES)
    : [];
  if (!paths.length) {
    return { ok: false, error: '请选择要下载的文件' };
  }
  const options = {
    title: '选择保存到电脑的位置',
    buttonLabel: '保存到这里',
    properties: ['openDirectory', 'createDirectory'],
  };
  try {
    options.defaultPath = app.getPath('downloads');
  } catch {
    // 无法获取下载目录时由系统默认位置接管
  }
  const parent = BrowserWindow.fromWebContents(event?.sender);
  const picked = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options);
  if (picked.canceled || !picked.filePaths?.length) {
    return { ok: false, canceled: true };
  }
  const localDir = picked.filePaths[0];
  const created = [];
  for (const remotePath of paths) {
    const task = {
      id: newTransferId(),
      direction: 'download',
      deviceId: id,
      name: path.posix.basename(remotePath) || '文件',
      remoteDir: '',
      remotePath,
      localPath: '',
      localDir,
      size: 0,
      bytesDone: 0,
      status: 'queued',
      error: '',
      cancelRequested: false,
    };
    enqueueTask(task);
    created.push(publicTask(task));
  }
  return { ok: true, tasks: created };
}

export function cancelTransfer(transferId) {
  const task = tasks.get(String(transferId ?? ''));
  if (!task) {
    return { ok: false, error: '传输任务不存在' };
  }
  if (['done', 'error', 'cancelled'].includes(task.status)) {
    return { ok: true };
  }
  task.cancelRequested = true;
  if (task.status === 'queued') {
    task.status = 'cancelled';
    task.error = '';
    notifyTask(task);
    return { ok: true };
  }
  if (activeTaskId === task.id) {
    if (task.direction === 'upload') {
      sendFireAndForget(task.deviceId, {
        type: 'storage-upload-cancel',
        transferId: task.id,
      });
    } else {
      sendFireAndForget(task.deviceId, {
        type: 'storage-transfer-cancel',
        transferId: task.id,
      });
    }
  }
  return { ok: true };
}

export function retryTransfer(transferId) {
  const task = tasks.get(String(transferId ?? ''));
  if (!task) {
    return { ok: false, error: '传输任务不存在' };
  }
  if (!['error', 'cancelled'].includes(task.status)) {
    return { ok: false, error: '当前任务无需重试' };
  }
  task.status = 'queued';
  task.error = '';
  task.bytesDone = 0;
  task.cancelRequested = false;
  if (task.direction === 'download') {
    task.size = 0;
    task.localPath = '';
  }
  queue.push(task.id);
  notifyTask(task);
  pumpQueue();
  return { ok: true };
}

export function listTransfers() {
  return taskOrder
    .map((id) => tasks.get(id))
    .filter(Boolean)
    .map(publicTask);
}

export function clearFinishedTransfers() {
  for (const [id, task] of [...tasks]) {
    if (['done', 'error', 'cancelled'].includes(task.status)) {
      tasks.delete(id);
      const index = taskOrder.indexOf(id);
      if (index >= 0) {
        taskOrder.splice(index, 1);
      }
    }
  }
  return { ok: true };
}

export function registerStorageIpc() {
  ipcMain.handle('storage:list', (_event, deviceId, remotePath) =>
    listStorage(deviceId, remotePath),
  );
  ipcMain.handle('storage:mkdir', (_event, deviceId, remotePath, name) =>
    makeStorageDir(deviceId, remotePath, name),
  );
  ipcMain.handle('storage:rename', (_event, deviceId, remotePath, newName) =>
    renameStorageEntry(deviceId, remotePath, newName),
  );
  ipcMain.handle('storage:delete', (_event, deviceId, remotePaths) =>
    deleteStorageEntries(deviceId, remotePaths),
  );
  ipcMain.handle('storage:open-permission', (_event, deviceId) => openStoragePermission(deviceId));
  ipcMain.handle('storage:pick-upload-files', (event) => pickUploadFiles(event));
  ipcMain.handle('storage:upload', (_event, deviceId, remoteDir, localPaths) =>
    uploadFiles(deviceId, remoteDir, localPaths),
  );
  ipcMain.handle('storage:download', (event, deviceId, remotePaths) =>
    downloadFiles(event, deviceId, remotePaths),
  );
  ipcMain.handle('storage:cancel-transfer', (_event, transferId) => cancelTransfer(transferId));
  ipcMain.handle('storage:retry-transfer', (_event, transferId) => retryTransfer(transferId));
  ipcMain.handle('storage:list-transfers', () => listTransfers());
  ipcMain.handle('storage:clear-finished-transfers', () => clearFinishedTransfers());
}
