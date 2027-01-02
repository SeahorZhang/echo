# Echo

把 Android 手机上的任意 App 投屏到电脑的桌面软件，基于 Electron + Vue 3。桌面端支持 macOS / Windows / Linux，手机端仅支持 Android。

- 同一 Wi-Fi 下自动发现并连接，首次在电脑端确认，之后免确认
- 选择手机里的任意 App 投屏，每个 App 独立窗口，可同时投屏多个 App，App 声音从电脑播放
- 投屏窗口沉浸式无边框：关闭 / 最小化 / 全屏按钮默认隐藏，鼠标移到窗口顶部可拖拽区域才显示，按住顶栏可拖动窗口
- 最近投屏一键重连并恢复之前的 App
- 内置 scrcpy / adb，自动无线调试保活，手机退后台或息屏不掉线
- 电脑端支持应用内自动更新；手机端连接后由电脑通过 ADB 自动更新，无需在手机上操作

> 后续规划见 [docs/ROADMAP.md](docs/ROADMAP.md)。

## 快速开始

### 1. 安装电脑端

前往 [GitHub Releases](https://github.com/SeahorZhang/echo/releases/latest) 下载对应版本：

| 平台    | 下载文件                                 | 安装步骤                                                                               |
| ------- | ---------------------------------------- | -------------------------------------------------------------------------------------- |
| macOS   | `Echo-<版本>-arm64.dmg`（Apple Silicon） | 打开 DMG，将 Echo 拖入「应用程序」                                                     |
| macOS   | `Echo-<版本>-x64.dmg`（Intel）           | 同上；ZIP 包仅用于应用内自动更新，无需手动下载                                         |
| Windows | `Echo-Setup-<版本>-<架构>.exe`           | 运行安装包，按提示安装；未签名安装包若被 SmartScreen 拦截，点「更多信息」→「仍然运行」 |
| Linux   | `Echo-<版本>-<架构>.AppImage` 或 `.deb`  | AppImage：`chmod +x` 后直接运行；deb：`sudo apt install ./Echo-<版本>-<架构>.deb`      |

> 当前 GitHub Actions 自动发布 **macOS** 与 **Android** 安装包；Windows / Linux 可按「本地打包」自行构建。

**macOS 提示「无法验证开发者 / 已损坏」**：这是未配置 Developer ID 公证时的正常提示，执行一次即可：

```bash
xattr -cr /Applications/Echo.app
```

也可以使用一键安装脚本（自动退出旧进程、替换应用并清理隔离属性）：

```bash
bash scripts/install-mac.sh ~/Downloads/Echo-<版本>-<架构>.dmg
```

### 2. 安装手机端（Android）

1. 在电脑上打开 Echo，点击左侧「连接手机」。
2. 用手机相机或浏览器扫描弹窗中的二维码打开下载页，下载并安装 Echo 手机端 App（也可直接从 Releases 下载 `EchoPhone-<版本>.apk`）。
3. 若系统提示，请允许「安装未知来源应用」，安装后打开「Echo 手机端」。
4. 确认手机与电脑连接**同一个 Wi-Fi**。
5. 首次连接时，电脑端会弹出确认框，点击「允许并连接」；之后同一 Wi-Fi 下打开手机 App 会自动连接。

> 画面投屏与后台保活依赖无线调试：请在手机开发者选项中开启「无线调试」，并按系统提示与电脑完成一次配对（仅首次需要）。

### 3. 连接与投屏

1. 打开电脑端与手机端 App，同一 Wi-Fi 下会自动连接；也可以在电脑端「连接手机」弹窗的「附近的手机」里点击连接。
2. 在「投屏」页选择已连接的手机，点击任意 App 开始投屏，每个 App 会打开独立窗口；再次点击或点投屏胶囊上的 × 可停止。
3. 手机端 App 退到后台或断开后，电脑端会自动尝试通过无线调试（ADB）保活，此时仍可继续投屏并显示电量等信息。
4. 点击顶行「断开连接」可断开当前手机；断开后手机不会自动重连，手机端点击「重新连接」时电脑端会弹出确认框，确认后恢复连接。
5. 「最近投屏」里点击「重新投屏」会自动重连并恢复之前投屏的 App。

## 更新

- **电脑端**：应用会自动检查 GitHub Releases 更新，按提示确认并点击「重启安装」即可，后续更新不依赖 Apple Developer ID 签名。
- **手机端**：无需在手机上手动操作。连接电脑后，桌面端会自动检测版本，并通过 ADB 覆盖安装最新 APK；如正在投屏会自动延后到空闲时更新，更新期间设备卡片显示「更新手机 App」。
- 手机端开发版与正式版使用独立包名，可同时安装，互不影响；桌面端连接哪个包名就更新哪个。

## 常见问题

- **搜索不到手机**：确认手机与电脑在同一 Wi-Fi，关闭手机 VPN / 路由器 AP 隔离，并保持手机端 App 在前台；仍搜索不到时，在电脑端「连接手机」弹窗的「附近的手机」里主动点击连接。
- **手机连不上电脑**：确认手机已打开 Echo App，并允许系统防火墙放行 Echo（TCP `53621` / `53620`、UDP `53622`）。
- **投屏没有画面**：手机需开启 USB 调试或无线调试；虚拟屏幕依赖 Android 15+ 系统能力，较低版本可能无法打开独立 App 窗口。
- **Windows 提示未知发布者**：当前 Windows 安装包未签名，选择「更多信息」→「仍然运行」即可。

## 开发

环境要求：Node.js 20.19+ 或 22.12+、pnpm 9+。

```bash
pnpm install       # 安装依赖
pnpm dev           # 开发模式（支持 HMR）
pnpm test          # 运行全部自动化测试（12 个文件 / 124 个用例）
pnpm build         # 构建到 out/
pnpm start         # 预览构建产物
```

### 本地打包

> `pnpm pack` 是 pnpm 内置命令，打包本项目请使用 `pnpm run pack`。

| 命令                       | 说明                                                     |
| -------------------------- | -------------------------------------------------------- |
| `pnpm run pack`            | 生成未压缩应用目录，用于快速验证                         |
| `pnpm dist:mac`            | 生成 macOS 安装包（dmg + zip）                           |
| `pnpm dist:win`            | 生成 Windows NSIS 安装包                                 |
| `pnpm dist:linux`          | 生成 Linux AppImage + deb                                |
| `./android/build.sh`       | 构建 Android 正式版 APK → `android/EchoPhone-<版本>.apk` |
| `./android/build.sh --dev` | 构建 Android 开发版 APK（可与正式版同时安装）            |
| `pnpm format`              | 使用 Prettier 格式化代码                                 |

Android 构建仅需 Android SDK（`platforms;android-34`、`build-tools;34.0.0`）与 JDK 17，无需 Gradle。正式发布需配置 release keystore（`ECHO_APK_KEYSTORE` / `ECHO_APK_KEYSTORE_PASSWORD` 等，见 `android/build.sh` 注释）。

> 仓库当前内置的 scrcpy / adb 位于 `vendor/scrcpy/darwin-arm64`；在 Windows / Linux 打包或运行前，请先执行 `pnpm bundle:scrcpy` 或补齐对应平台的预编译组件。

### 模拟手机联调

无真机时可运行模拟手机脚本（监听 `53620`、广播局域网并连入桌面端 `53621`，首次连接在桌面端点击「允许并连接」）：

```bash
node scripts/mock-phone.mjs --name "模拟手机 Pro"
```

### 发版

桌面端与 Android 版本号互相独立：

```bash
pnpm version:bump patch          # 仅递增桌面端 package.json；tag 必须为 v<桌面端版本>
pnpm android:version:bump patch  # 仅 Android 有改动时递增 AndroidManifest.xml
./android/build.sh               # Android 有改动时重新构建 APK
git add -A && git commit -m "chore(release): 版本号升至 0.3.0"
git tag v0.3.0 && git push origin main && git push origin v0.3.0
```

推送 tag 后 GitHub Actions 自动构建并发布，当前默认只构建 macOS 与 Android；Android 源码无改动时会复用上一版本的 release 签名 APK。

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

| 端口 / 协议     | 用途                                                             |
| --------------- | ---------------------------------------------------------------- |
| HTTP `53623`    | 手机端下载页（`/`）、信息接口 `/api/info` 与安装包 `/app.apk`    |
| TLS TCP `53621` | 桌面端监听；手机 App 自动发现后主动连入                          |
| TLS TCP `53620` | 手机端监听；电脑端主动连接「附近的手机」或「最近投屏」重连时连入 |
| UDP `53622`     | 双向局域网发现广播（`echo-host` / `echo-phone`）                 |

### 协议

TLS 会话消息为换行分隔的 UTF-8 JSON，字段后带 `?` 表示可选；完整定义见 `src/main/connection/protocol.js` 顶部注释。

| 消息                            | 方向      | 说明                                                                 |
| ------------------------------- | --------- | -------------------------------------------------------------------- |
| `hello`                         | 手机→电脑 | 握手与鉴权：设备信息、App 列表、可选令牌、手动重连标记、电量与分辨率 |
| `pair-pending`                  | 电脑→手机 | 未配对，等待用户在电脑端确认连接                                     |
| `pair-rejected`                 | 电脑→手机 | 电脑端拒绝或确认超时，随后断开；手机清除旧令牌并暂停自动重连         |
| `disconnect`                    | 双向      | 任一端主动断开；另一端清理连接并暂停自动重连，手机手动重连需电脑端确认 |
| `welcome`                       | 电脑→手机 | 握手成功：桌面端信息、`apkVersion` 与本次会话令牌                    |
| `icon-request`                  | 电脑→手机 | 按需请求缺失或版本变化的 App 图标                                    |
| `icon-data`                     | 手机→电脑 | 分批返回图标 data URL，桌面端校验后缓存并增量推送界面                |
| `ping` / `pong`                 | 双向      | 心跳与延迟探测：`ping{t}` / `pong{t}`，桌面端据此实测链路延迟        |
| `status`                        | 手机→电脑 | 状态上报：`battery?`、`resolution?`；`fps` / `latency` 由桌面端实测  |
| `device`                        | 手机→电脑 | 增量更新设备名称 / 系统 / 连接方式                                   |
| `apps`                          | 手机→电脑 | 全量替换已安装 App 列表                                              |
| `cast-request`                  | 电脑→手机 | 开始 / 停止投屏某个 App：`{appId, active}`                           |
| `cast-started` / `cast-stopped` | 手机→电脑 | 上报实际投屏状态：`{appId}`                                          |
| `echo-host`                     | 电脑→广播 | UDP `53622` 局域网发现广播（每 3 秒）：`{name, host, port}`          |
| `echo-phone`                    | 手机→广播 | UDP `53622` 局域网发现广播：`{id, name, os, port}`                   |

**无真机联调**：运行 `node scripts/mock-phone.mjs` 即可走完整 TLS 连接、配对、图标按需传输、投屏与状态上报流程。
