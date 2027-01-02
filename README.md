# Echo

把 Android 手机上的 App 投屏到电脑的桌面软件，支持 macOS / Windows / Linux。

![Echo 软件截图](docs/screenshot.png)

> 后续规划见 [docs/ROADMAP.md](docs/ROADMAP.md)。

## 快速开始

### 安装电脑端

前往 [GitHub Releases](https://github.com/SeahorZhang/echo/releases/latest) 下载对应版本：

| 平台    | 下载文件                                 | 安装步骤                                                                               |
| ------- | ---------------------------------------- | -------------------------------------------------------------------------------------- |
| macOS   | `Echo-<版本>-arm64.dmg`（Apple Silicon） | 打开 DMG，将 Echo 拖入「应用程序」                                                     |
| macOS   | `Echo-<版本>-x64.dmg`（Intel）           | 同上；ZIP 包仅用于应用内自动更新，无需手动下载                                         |
| Windows | `Echo-Setup-<版本>-<架构>.exe`           | 运行安装包，按提示安装；未签名安装包若被 SmartScreen 拦截，点「更多信息」→「仍然运行」 |
| Linux   | `Echo-<版本>-<架构>.AppImage` 或 `.deb`  | AppImage：`chmod +x` 后直接运行；deb：`sudo apt install ./Echo-<版本>-<架构>.deb`      |

> GitHub Releases 当前提供 **macOS** 安装包；Windows / Linux 可自行构建。

**macOS 提示「无法验证开发者 / 已损坏」**：这是未配置 Developer ID 公证时的正常提示，执行一次即可：

```bash
xattr -cr /Applications/Echo.app
```

也可以使用一键安装脚本（自动退出旧进程、替换应用并清理隔离属性）：

```bash
bash scripts/install-mac.sh ~/Downloads/Echo-<版本>-<架构>.dmg
```

### 连接与投屏

1. 电脑端点击「连接手机」后只需一步：手机打开「设置 → 开发者选项 → 无线调试」，用系统扫码配对扫描电脑端二维码（旧系统可点「无法扫码？改用 6 位配对码」），配对成功后会自动完成无线调试连接、安装并启动 Echo 手机端，电脑端不会再次弹出确认框。若手机已安装 Echo，也可展开「手机已安装 Echo？改用手机 App 连接」：在手机上点「连接电脑」由电脑端确认，或直接点选「附近的手机」由手机端确认。
2. 在「投屏」页选择已连接的手机，点击任意 App 开始投屏，每个 App 会打开独立窗口；再次点击或点投屏胶囊上的 × 可停止。
3. 右键 App 卡片并选择「添加到桌面…」，会弹出保存位置窗口（默认桌面）；保存后在所选位置生成带 App 图标与 Echo 角标的快捷方式，之后双击快捷方式会自动唤起 Echo 并打开该 App 的投屏。
4. 左侧「存储」页可浏览手机内部存储、查看容量占用，支持新建文件夹、上传 / 下载、重命名与批量删除；首次使用需在手机上为 Echo 开启「所有文件访问权限」。
5. 手机端 App 退到后台或断开后，电脑端会自动尝试通过无线调试（ADB）保活，此时仍可继续投屏并显示电量等信息。
6. 点击顶行「断开连接」可断开当前手机；断开后手机不会自动重连，手机端点击「连接电脑」时电脑端会弹出确认框，确认后恢复连接。
7. 「最近投屏」里点击「重新投屏」会自动重连并恢复之前投屏的 App。

## 常见问题

- **搜索不到手机**：确认手机与电脑在同一 Wi-Fi，关闭手机 VPN / 路由器 AP 隔离，并保持手机端 App 在前台；可以在手机端点击「连接电脑」，也可以在电脑端「连接手机」弹窗展开「改用手机 App 连接」后在「附近的手机」里主动点击连接。首次连接没有安装手机端时，直接扫描电脑端「连接手机」弹窗里的无线调试二维码即可自动安装并启动。
- **手机连不上电脑**：确认手机已打开 Echo App，并允许系统防火墙放行 Echo（TCP `53621` / `53620`、UDP `53622`）。
- **投屏没有画面 / 提示未检测到无线调试连接**：需要在手机「开发者选项 → 无线调试」中开启无线调试并保持与电脑连接同一 Wi-Fi（如小米机型可在「设置 → 我的设备 → 全部参数与信息」连续点击「OS 版本」7 次开启开发者模式）；点击 App 时 Echo 会弹出连接引导，开启并确认已配对 Echo 或电脑后点击「重新检测」即可自动继续投屏。Android 17 起系统不再向应用暴露无线调试开关状态，手机端会改为提示确认，不再误报为未开启。虚拟屏幕依赖 Android 15+ 系统能力，较低版本可能无法打开独立 App 窗口。
- **存储管理提示需要开启权限**：在手机「设置 → 应用管理 → Echo → 权限」中开启「所有文件访问权限」（或从电脑端点击「去手机授权」跳转），返回电脑端点击「重新检测」；仅通过 ADB 在线时也需要手机端 Echo App 保持连接才能使用存储管理。
- **Windows 提示未知发布者**：当前 Windows 安装包未签名，选择「更多信息」→「仍然运行」即可。

## 项目结构

```text
src/main/            # Electron 主进程：连接服务（connection/）、scrcpy、自更新器、手机 ADB 更新
src/preload/         # contextBridge 预加载脚本
src/renderer/        # Vue 3 渲染进程（组件、stores、样式）
android/             # Android 手机端源码、资源、build.sh 与正式版 APK
tests/               # Vitest 自动化测试（协议、连接、store、组件、scrcpy、更新器等）
scripts/             # mock-phone、图标生成、scrcpy 打包、版本脚本、macOS 安装脚本
vendor/scrcpy/       # 内置 scrcpy / adb 二进制
docs/                # 路线图
```

## 技术栈

| 类别     | 选型                                                                 |
| -------- | -------------------------------------------------------------------- |
| 桌面端   | Electron 45 + electron-vite 6 + electron-builder 26                  |
| 界面     | Vue 3 + reka-ui + Tailwind CSS v4 + motion-v + uqr                   |
| 视频画面 | 内置 scrcpy 4+ / adb（`vendor/scrcpy/<platform>-<arch>/`），独立窗口 |
| 自动更新 | 内置跨平台自更新器（读取 `latest*.yml`、SHA-512 校验、各平台安装）   |
| 手机端   | 原生 Android（Java，无 Gradle），TLS 局域网通信                      |
| 测试     | Vitest + happy-dom + @vue/test-utils                                 |

## 安全与端口

- 渲染进程启用 `contextIsolation`、`sandbox`，关闭 `nodeIntegration`；预加载脚本只暴露受控 API。
- 局域网连接使用 TLS 1.2+（内置自签证书固定校验）与首次配对会话令牌；HTTP `53623` 仅提供手机端下载页与安装包，不参与投屏。
- 设置页可查看并撤销已配对设备，撤销后该手机需重新确认配对。

| 端口 / 协议     | 用途                                                                     |
| --------------- | ------------------------------------------------------------------------ |
| HTTP `53623`    | 手机端下载页（`/`）、扫码连接页（`/connect`）、`/api/info` 与 `/app.apk` |
| TLS TCP `53621` | 桌面端监听；手机端点击「连接电脑」或扫码后主动连入                       |
| TLS TCP `53620` | 手机端监听；电脑端主动连接「附近的手机」或「最近投屏」重连时连入         |
| UDP `53622`     | 双向局域网发现广播（`echo-host` / `echo-phone`）                         |

### 协议

TLS 会话消息为换行分隔的 UTF-8 JSON，字段后带 `?` 表示可选；完整定义见 `src/main/connection/protocol.js` 顶部注释。

| 消息                            | 方向      | 说明                                                                                             |
| ------------------------------- | --------- | ------------------------------------------------------------------------------------------------ |
| `hello`                         | 手机→电脑 | 握手与鉴权：设备信息（含手机端包名）、App 列表、可选令牌、手动重连标记、电量、充电状态与分辨率   |
| `pair-pending`                  | 电脑→手机 | 未配对，等待用户在电脑端确认连接                                                                 |
| `pair-rejected`                 | 电脑→手机 | 电脑端拒绝或确认超时，随后断开；手机清除旧令牌并暂停自动重连                                     |
| `disconnect`                    | 双向      | 任一端主动断开；另一端清理连接并暂停自动重连；电脑端撤销配对时带 `revoke=true`，手机清除本地令牌 |
| `welcome`                       | 电脑→手机 | 握手成功：桌面端信息、`apkVersion` 与本次会话令牌                                                |
| `icon-request`                  | 电脑→手机 | 按需请求缺失或版本变化的 App 图标                                                                |
| `icon-data`                     | 手机→电脑 | 分批返回图标 data URL，桌面端校验后缓存并增量推送界面                                            |
| `ping` / `pong`                 | 双向      | 心跳与延迟探测：`ping{t}` / `pong{t}`，桌面端据此实测链路延迟                                    |
| `status`                        | 手机→电脑 | 状态上报：`battery?`、`charging?`、`resolution?`；`fps` / `latency` 由桌面端实测                 |
| `device`                        | 手机→电脑 | 增量更新设备名称 / 系统 / 连接方式                                                               |
| `apps`                          | 手机→电脑 | 全量替换已安装 App 列表（含可选 `uninstallable` 不可卸载标记）                                   |
| `cast-request`                  | 电脑→手机 | 开始 / 停止投屏某个 App：`{appId, active}`                                                       |
| `cast-started` / `cast-stopped` | 手机→电脑 | 上报实际投屏状态：`{appId}`                                                                      |
| `storage-list`                  | 电脑→手机 | 列出目录：`{requestId, path}`，返回 `{path, root, parent, entries, usage}`                       |
| `storage-mkdir`                 | 电脑→手机 | 新建文件夹：`{requestId, path, name}`                                                            |
| `storage-rename`                | 电脑→手机 | 重命名：`{requestId, path, newName}`                                                             |
| `storage-delete`                | 电脑→手机 | 批量删除：`{requestId, paths}`                                                                   |
| `storage-open-permission`       | 电脑→手机 | 打开手机「所有文件访问权限」授权页或请求存储权限                                                 |
| `storage-upload-start`          | 电脑→手机 | 开始上传：`{requestId, transferId, dir, name, size, overwrite}`                                  |
| `storage-upload-chunk`          | 电脑→手机 | 上传分块：`{requestId, transferId, offset, data(base64)}`                                        |
| `storage-upload-finish`         | 电脑→手机 | 结束上传并落盘到目标文件                                                                         |
| `storage-upload-cancel`         | 电脑→手机 | 取消上传并清理临时文件                                                                           |
| `storage-download-start`        | 电脑→手机 | 开始下载：`{requestId, transferId, path}`，返回 `{name, size, path}`                             |
| `storage-download-chunk`        | 电脑→手机 | 请求下载分块：`{requestId, transferId, offset, length}`，返回 `{offset, data, eof}`              |
| `storage-download-end`          | 电脑→手机 | 结束下载并释放手机端文件句柄                                                                     |
| `storage-transfer-cancel`       | 电脑→手机 | 取消下载并释放手机端文件句柄                                                                     |
| `storage-response`              | 手机→电脑 | 存储请求统一响应：`{requestId, ok, data?, code?, error?}`                                        |
| `echo-host`                     | 电脑→广播 | UDP `53622` 局域网发现广播（每 3 秒）：`{name, host, port}`                                      |
| `echo-phone`                    | 手机→广播 | UDP `53622` 局域网发现广播：`{id, name, os, port}`                                               |
