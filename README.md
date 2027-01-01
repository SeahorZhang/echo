# Echo

Echo 是一款将手机 App 画面投屏到电脑的桌面软件，基于 Electron 构建，支持 macOS、Windows 与 Linux。

## 项目简介

Echo 的目标是让手机上的 App 画面实时、清晰地呈现在电脑上：在手机上打开任意 App 并发起投屏后，电脑端以独立卡片 / 窗口显示该 App 画面，便于演示、办公、直播或在大屏上操作手机应用。

> 当前已完成桌面端界面、手机连接与投屏控制链路（局域网发现、握手、设备状态同步、投屏指令下发）；画面视频流传输尚未接入。

### 规划中的能力

- 手机与电脑在同一局域网内自动发现并建立连接
- 实时投屏 App 画面，支持窗口缩放、全屏与置顶
- 在电脑端选择投屏手机，并在 App 列表中点选要投屏的 App；每台手机可同时投屏多个 App，每个 App 可单独断开
- 最近投屏记录，一键重新投屏之前投过的 App
- 画面截图与录制
- 深色 / 浅色界面主题自适应

## 技术栈

| 类别     | 选型                                                 |
| -------- | ---------------------------------------------------- |
| 桌面框架 | Electron 45                                          |
| 界面框架 | Vue 3（单文件组件）                                  |
| 组件库   | reka-ui（Dialog / Select / Tooltip 无头组件）        |
| 图标     | @iconify/vue（离线注册 @iconify-json/lucide 图标集） |
| 动画     | motion-v（视图切换、弹窗、胶囊、轻提示动效）         |
| 二维码   | uqr（扫码连接配对码）                                |
| 构建工具 | electron-vite 6 + Vite 8                             |
| 应用打包 | electron-builder 26（dmg / nsis / AppImage / deb）   |
| 自动更新 | electron-updater 6（GitHub Releases 发布源）         |
| 样式方案 | Tailwind CSS v4（@tailwindcss/vite 插件）            |
| 代码规范 | Prettier 3 + prettier-plugin-tailwindcss             |
| 包管理   | pnpm                                                 |

## 环境要求

- Node.js 20.19 及以上或 22.12 及以上（当前验证版本：v22）
- pnpm 9 及以上

## 快速开始

```bash
pnpm install       # 安装依赖（postinstall 会执行 electron-builder install-app-deps）
pnpm dev           # 启动开发模式（Vite dev server + Electron，支持 HMR）
pnpm build         # 构建主进程 / 预加载 / 渲染进程产物到 out/
pnpm start         # 预览构建产物（electron-vite preview）
```

## 安装

从 GitHub Releases 下载与 CPU 架构匹配的安装包：Apple Silicon 选 `arm64`，Intel 选 `x64`；Windows 与 Linux 同样按 `x64` / `arm64` 选择对应产物。

| 平台    | 安装方式                                                                                                                |
| ------- | ----------------------------------------------------------------------------------------------------------------------- |
| macOS   | 打开 DMG，将 Echo 拖入「应用程序」文件夹；`arm64` 适用于 Apple Silicon，`x64` 适用于 Intel，ZIP 包供自动更新使用        |
| Windows | 运行对应架构的 `Echo-Setup-<version>-<arch>.exe`，安装时可自选安装目录，并可选是否创建桌面与开始菜单快捷方式            |
| Linux   | 为 AppImage 添加可执行权限后直接运行，或使用发行版包管理器安装 deb，例如 `sudo apt install ./Echo-<version>-<arch>.deb` |

客户端通过 `latest*.yml` 从 GitHub Releases 获取更新：Windows 安装包与 macOS ZIP 更新优先采用差异（增量）下载，Linux 每次下载完整包，deb 的安装或升级可能需要管理员权限。

> **注意**
>
> - **macOS**：未配置 Apple Developer ID 证书时，产物为 ad-hoc 签名且未经公证，Gatekeeper 可能拦截从浏览器下载的 Echo。将 Echo 拖入 `/Applications` 后执行一次以下命令清除隔离属性即可：
>
>   ```bash
>   xattr -cr /Applications/Echo.app
>   ```
>
> - **Windows**：`.exe` 安装包当前未签名，Windows Defender SmartScreen 可能提示风险，选择「更多信息」→「仍然运行」继续安装。

## 目录结构

```
echo/
├── src/
│   ├── assets/
│   │   └── img/              # 图片资源目录（图标、图片等，遵循 Vue 的 src/assets 约定）
│   │       ├── icon.svg      # 应用图标矢量源文件（圆角深色底板 + 白色双屏线稿，外部透明，按 macOS 图标网格 824px 底板 / 1024 画布）
│   │       └── icon.png      # 由 icon.svg 渲染的 1024×1024 PNG，electron-builder 自动转换为 icns / ico
│   ├── main/
│   │   ├── index.js          # 主进程入口：创建窗口、生命周期、外链处理
│   │   ├── updater.js        # 自动更新：electron-updater 检查 / 下载 / 安装与状态推送
│   │   └── connection/       # 手机连接服务：TCP 服务与主动连接、UDP 局域网发现、手机连接页与协议
│   │       ├── manager.js    # 会话管理（hello 握手、心跳超时、投屏指令转发）、HTTP/WebSocket 服务与 IPC
│   │       ├── mobile-page.js# 手机连接页（免安装，扫码后在手机浏览器打开）
│   │       ├── protocol.js   # 换行分隔 JSON 消息编解码与流式解析
│   │       └── utils.js      # 端口约定与本机局域网 IP
│   ├── preload/
│   │   └── index.js          # 预加载脚本：通过 contextBridge 暴露受控 API
│   └── renderer/             # 渲染进程（Vue 3）
│       ├── index.html        # 页面入口（含 CSP）
│       └── src/
│           ├── main.js       # Vue 应用入口（离线注册 lucide 图标集）
│           ├── App.vue       # 根组件：侧边栏 / 视图切换动画 / 弹窗与提示
│           ├── assets/
│           │   └── app.css   # Tailwind CSS 入口（@import "tailwindcss"）与自定义组件类
│           ├── components/   # 侧边栏（投屏手机 Select、导航、更新卡片）、当前投屏条、App 列表（含搜索）、最近投屏、设置、添加设备 Dialog（含 uqr 二维码）、轻提示等组件
│           ├── composables/  # useToast（轻提示）、useUpdater（自动更新状态）
│           ├── stores/       # devices：已连接 / 已发现手机 / 选中手机 / 投屏中的 App / 最近投屏的响应式状态与操作
│           └── data/         # App 图标配色工具
├── scripts/
│   └── mock-phone.mjs        # 模拟手机端脚本：无真机联调连接、投屏指令与状态上报
├── build/
│   ├── after-pack.mjs        # afterPack 钩子：未配置证书时为 macOS 产物补整包 ad-hoc 签名
│   └── entitlements.mac.plist # hardened runtime 所需的 entitlements
├── electron.vite.config.mjs  # electron-vite 配置（main / preload / renderer 三段构建）
├── electron-builder.yml      # 打包配置（macOS / Windows / Linux）
├── .prettierrc.json          # Prettier 配置（含 prettier-plugin-tailwindcss）
├── .prettierignore
├── package.json
└── .gitignore
```

## 手机连接与协议

桌面端在启动时拉起连接服务（`src/main/connection/manager.js`），与手机端通过局域网通信：

| 端口 / 协议  | 用途                                                                     |
| ------------ | ------------------------------------------------------------------------ |
| HTTP `53623` | 托管手机连接页（`/`）与信息接口（`/api/info`），WebSocket 走同端口 `/ws` |
| TCP `53621`  | 桌面端监听；手机端原生 App 扫码后主动连入                                |
| TCP `53620`  | 手机端监听；电脑在「局域网发现」或手动输入 IP 后主动连入                 |
| UDP `53622`  | 双向发现广播：电脑广播 `echo-host`，手机广播 `echo-phone`                |

### 手机连接页（免安装，扫码即用）

电脑端内置了一个手机网页（`src/main/connection/mobile-page.js`），任何 Android / iPhone 无需安装 App：

1. 启动 Echo，点击侧边栏「添加手机」，用手机相机或浏览器扫描二维码（内容为 `http://<电脑局域网 IP>:53623/`）。
2. 手机浏览器打开页面后自动通过 WebSocket 连上电脑：页面上可修改手机名称、开关允许投屏的 App，并实时看到电脑正在投屏哪些 App。
3. 电脑端设备列表随即出现该手机，可直接点选 App 开始 / 停止投屏。
4. 请保持页面在前台并让屏幕常亮；切到后台或锁屏后桌面端 30 秒会判定断线，回到页面后页面会自动重连。

> 通过网页接入的设备在「最近投屏」中点击「重新投屏」不会由电脑主动回连，需要手机重新扫码打开连接页。

### 协议（手机端 App / 连接页共用）

- **配对二维码**：内容为手机连接页地址 `http://<电脑局域网 IP>:53623/`，弹窗中由 `uqr` 实时生成。
- **消息格式**：UTF-8 JSON。TCP 连接为换行分隔的 JSON 流（`protocol.js` 负责编解码与流式解析）；WebSocket 每条消息为一条 JSON。

| 消息                            | 方向      | 说明                                                                 |
| ------------------------------- | --------- | -------------------------------------------------------------------- |
| `hello`                         | 手机→电脑 | 握手：`device{id,name,os,platform,connection}`、`apps[]`、电量       |
| `welcome`                       | 电脑→手机 | 握手应答：桌面端名称与版本                                           |
| `ping` / `pong`                 | 双向      | 心跳；桌面端 30 秒无消息即判定断线                                   |
| `status`                        | 手机→电脑 | 可选状态上报：电量、分辨率、帧率、延迟（未上报时界面显示「—」）      |
| `device`                        | 手机→电脑 | 增量更新设备名称 / 系统（连接页修改名称时发送）                      |
| `apps`                          | 手机→电脑 | 增量更新已安装 App 列表（连接页开关 App 时发送，电脑端同步裁剪列表） |
| `cast-request`                  | 电脑→手机 | 投屏指令：`{appId, active}` 开始 / 停止投屏某 App                    |
| `cast-started` / `cast-stopped` | 手机→电脑 | 手机端实际投屏状态回报                                               |

**无真机联调**：也可以运行模拟手机脚本走 TCP 链路，验证发现、握手、投屏与状态上报：

```bash
node scripts/mock-phone.mjs --name "模拟手机 Pro"
```

脚本会监听 `53620`、广播 `echo-phone` 并主动连入桌面端 `53621`，可在弹窗的「局域网发现的手机」中看到并连接；断开脚本后设备从列表移除，投屏记录写入「最近投屏」。

## 样式与格式化

- **Tailwind CSS v4**：样式入口为 `src/renderer/src/assets/app.css`，由 `@tailwindcss/vite` 插件在构建时自动处理，无需单独的 CLI 编译步骤，也不再有生成的 `styles.css`。
- **Vue 3**：渲染进程采用单文件组件，Vue 插件与 Tailwind 插件均在 `electron.vite.config.mjs` 的 `renderer.plugins` 中注册；`pnpm dev` 下支持组件热更新（HMR）。
- **Prettier**：`pnpm format` 格式化全项目，`pnpm format:check` 仅校验。`prettier-plugin-tailwindcss` 会按 Tailwind 推荐的类名顺序自动排序，并读取 `tailwindStylesheet` 指向的入口以识别自定义工具类。
- **深色模式**：Tailwind v4 默认使用 `prefers-color-scheme` 媒体查询，模板已使用 `dark:` 变体适配系统主题；如需手动切换，可在 `app.css` 中启用 `@custom-variant dark`。

| 命令                | 说明                                       |
| ------------------- | ------------------------------------------ |
| `pnpm dev`          | 启动开发模式（HMR）                        |
| `pnpm build`        | 构建 `out/` 下的主进程 / 预加载 / 渲染产物 |
| `pnpm format`       | 使用 Prettier 格式化项目（含类名排序）     |
| `pnpm format:check` | 检查格式是否符合规范                       |

## 打包

> `pnpm pack` 是 pnpm 内置命令（打包 npm 包），执行本项目打包脚本请使用 `pnpm run pack`。

| 命令              | 说明                                                                 |
| ----------------- | -------------------------------------------------------------------- |
| `pnpm run pack`   | 仅生成未压缩的应用目录（`dist/mac-arm64/` 等），用于快速验证打包结果 |
| `pnpm dist`       | 按当前操作系统生成安装包                                             |
| `pnpm dist:mac`   | 生成 macOS 产物（dmg + zip）                                         |
| `pnpm dist:win`   | 生成 Windows 产物（NSIS 安装包，建议在 Windows 上执行或使用 Wine）   |
| `pnpm dist:linux` | 生成 Linux 产物（AppImage + deb）                                    |

所有 `pack` / `dist` / `release` 脚本都会先自动执行 `pnpm build`；产物默认输出到 `dist/`，打包仅包含 `out/` 构建产物与 `package.json`。

## 安全默认项

- 渲染进程启用 `contextIsolation: true`、`sandbox: true`，关闭 `nodeIntegration`
- 预加载脚本仅通过 `contextBridge` 暴露 `window.echo.versions`，不暴露 `ipcRenderer`
- 页面设置 CSP，仅允许加载本地脚本与样式
- `window.open` / 外链交由系统浏览器打开，不在应用内新建窗口

## 自动更新

自动更新由 electron-builder 与 electron-updater 配合完成：electron-builder 负责在发布构建时生成 `latest.yml` / `latest-mac.yml` 等更新元数据并上传产物；客户端运行时由 `electron-updater` 读取元数据、下载并安装更新（electron-builder 本身不包含运行时更新逻辑）。

- **发布源**：`electron-builder.yml` 的 `publish` 已配置为 GitHub Releases（`SeahorZhang/echo`），打包时会自动写入 `app-update.yml` 供客户端读取。
- **主进程**（`src/main/updater.js`）：应用启动 3 秒后检查一次，之后每 4 小时检查一次；发现新版本自动下载，退出应用时自动安装；检查、下载进度、下载完成、错误等状态通过 IPC 推送到渲染进程。
- **渲染进程**：页面底部展示更新状态，提供「检查更新」与「重启并安装」按钮；开发模式（未打包）下显示“开发模式下不检查更新”。
- **安全边界**：预加载脚本仅暴露 `window.echo.updater` 的 `getStatus` / `check` / `install` / `onStatus`，渲染进程不直接接触 `ipcRenderer`。

### 发版流程

已配置 GitHub Actions 工作流 `.github/workflows/release.yml`，打标签即可自动完成多平台构建与发布：

1. 修改 `package.json` 中的 `version`（需大于线上版本，如 `0.1.1`）并提交。
2. 创建与版本号一致的标签并推送：

   ```bash
   git tag v0.1.1
   git push origin v0.1.1
   ```

3. Actions 自动在 macOS / Windows / Linux 三个平台依次执行：安装依赖 → 构建安装包 → 生成 `latest*.yml` → 创建正式 Release 并上传产物。令牌使用 Actions 内置的 `secrets.GITHUB_TOKEN`，无需手动配置 `GH_TOKEN`。
4. 已安装旧版本的用户下次启动或手动点击「检查更新」即可收到更新。

也可在 GitHub 仓库的 Actions 页面手动触发 `Release` 工作流（`workflow_dispatch`）。如需在本地发版，仍可设置 `GH_TOKEN` 后执行 `pnpm release`（等价于 `electron-builder --publish always`）。

> 注意：macOS 自动更新要求应用已完成代码签名（Developer ID）；未签名时下载与校验会失败。Windows 未签名安装包可以更新，但会触发 SmartScreen 提示。macOS 签名与公证凭据可在仓库 Secrets 中配置 `CSC_LINK`、`CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`，工作流已预留对应环境变量。首次正式发布前请同步修改 `appId` 与 GitHub 仓库地址。
>
> 未配置 `CSC_LINK` 时，`build/after-pack.mjs` 会对 macOS 产物补一次整包 ad-hoc 签名（`codesign --verify --deep --strict` 可通过，`Info.plist` 已绑定、`_CodeSignature/CodeResources` 齐全），避免出现「Echo.app 已损坏，无法打开」。但 ad-hoc 不是 Developer ID，从浏览器下载后首次运行仍需清除隔离属性：`xattr -cr /Applications/Echo.app`；且 macOS 自动更新依旧不可用。
>
> 工作流依赖仓库 Settings → Actions → General 中允许工作流写入仓库内容（`GITHUB_TOKEN` 已在工作流内声明 `contents: write` 权限）；如仓库策略限制为只读，需要改为读写。

## 常见配置说明

- **应用标识**：`electron-builder.yml` 中的 `appId`（当前为 `com.echo.desktop`），正式发布前请改为自有域名反写
- **版本号**：修改 `package.json` 的 `version`，安装包文件名会自动引用
- **代码签名**：macOS 公证与 Windows 签名需额外配置证书环境变量（如 `CSC_LINK`、`CSC_KEY_PASSWORD`、`APPLE_ID` 等）；未配置时 macOS 产物默认做 ad-hoc 签名兜底（见 `build/after-pack.mjs`），签名完整但首次运行仍需 `xattr -cr`，适合本地调试与内部分发
- **自动更新**：已接入 electron-updater，详见上文「自动更新」章节

### Android 手机端 App（同步真实已安装应用）

手机浏览器连接页只能显示示例 App（浏览器无法读取已安装应用）。安装 `android/` 目录下的 Echo 手机端 App 后，会通过 `PackageManager` 读取真实已安装应用并同步到电脑：

1. 手机打开连接页 `http://<电脑局域网IP>:53623/`，点击「下载 Echo 手机端 App（Android）」，下载并安装 `EchoPhone.apk`（需允许浏览器安装未知来源应用）。
2. 打开「Echo 手机端」，App 会监听 UDP `53622` 的 `echo-host` 广播自动发现电脑并连接 `53621`，发送 `hello`（设备信息 + 真实应用列表 + 每个应用的图标）；也可在页面手动输入电脑 IP 连接。
3. 电脑端「添加手机」弹窗与 App 列表随即显示该手机的真实应用与图标（包名作为 App id，图标为 72×72 PNG data URL，经 `connection:icons` 独立通道推送，不随心跳重复传输）；在电脑端点选 App 时手机会显示「电脑正在投屏」，并回报 `cast-started` / `cast-stopped`。
4. 请关闭之前的网页连接页，避免同一台手机同时出现网页与原生 App 两条连接。
5. 升级 App：重新打开连接页下载安装新版 `EchoPhone.apk` 覆盖安装即可（同一签名，保留数据）。

构建 APK（无需 Gradle，仅用 Android SDK 命令行工具）：

```bash
./android/build.sh   # 需要 Android SDK platforms;android-34 与 build-tools;34.0.0
```

产物输出到 `android/EchoPhone.apk`，桌面端构建时通过 `?asset` 打包，并由连接服务 `/app.apk` 提供下载。
