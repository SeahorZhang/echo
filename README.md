# Echo

Echo 是一款将 Android 手机 App 画面投屏到电脑的桌面软件，基于 Electron 构建，桌面端支持 macOS、Windows 与 Linux，手机端仅支持 Android。

## 项目简介

Echo 的目标是让手机上的 App 画面实时、清晰地呈现在电脑上：在手机上打开任意 App 并发起投屏后，电脑端以独立卡片 / 窗口显示该 App 画面，便于演示、办公、直播或在大屏上操作手机应用。

> 当前已完成桌面端界面、手机连接与投屏控制链路（局域网发现、握手、设备状态同步、投屏指令下发）；画面视频流传输尚未接入。
>
> 剩余待办与后续规划见 [docs/ROADMAP.md](docs/ROADMAP.md)。

### 规划中的能力

- 手机与电脑在同一局域网内自动发现并建立连接
- 实时投屏 App 画面，支持窗口缩放、全屏与置顶
- 在电脑端选择投屏手机，并在 App 列表中点选要投屏的 App；每台手机可同时投屏多个 App，每个 App 可单独断开
- 最近投屏记录，一键重新投屏之前投过的 App
- 画面截图与录制
- 深色 / 浅色界面主题自适应

## 技术栈

| 类别     | 选型                                                                          |
| -------- | ----------------------------------------------------------------------------- |
| 桌面框架 | Electron 45                                                                   |
| 界面框架 | Vue 3（单文件组件）                                                           |
| 组件库   | reka-ui（Dialog / Select / Tooltip 无头组件）                                 |
| 图标     | @iconify/vue（离线注册 @iconify-json/lucide 图标集）                          |
| 动画     | motion-v（视图切换、弹窗、胶囊、轻提示动效）                                  |
| 二维码   | uqr（手机扫码下载 / 连接二维码）                                              |
| 构建工具 | electron-vite 6 + Vite 8                                                      |
| 应用打包 | electron-builder 26（dmg / nsis / AppImage / deb）                            |
| 自动更新 | 跨平台自更新（GitHub Release `latest*.yml` + SHA-512 校验 + 各平台安装流程）  |
| 视频画面 | scrcpy 4+（项目自带 scrcpy / adb 与动态库，独立画面窗口，按投屏状态自动启停） |
| 样式方案 | Tailwind CSS v4（@tailwindcss/vite 插件）                                     |
| 代码规范 | Prettier 3 + prettier-plugin-tailwindcss                                      |
| 包管理   | pnpm                                                                          |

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
| macOS   | 打开 DMG，将 Echo 拖入「应用程序」文件夹；`arm64` 适用于 Apple Silicon，`x64` 适用于 Intel，ZIP 包供应用内自更新使用    |
| Windows | 运行对应架构的 `Echo-Setup-<version>-<arch>.exe`，安装时可自选安装目录，并可选是否创建桌面与开始菜单快捷方式            |
| Linux   | 为 AppImage 添加可执行权限后直接运行，或使用发行版包管理器安装 deb，例如 `sudo apt install ./Echo-<version>-<arch>.deb` |

客户端统一使用内置自更新器：从 GitHub Releases 读取对应平台的 `latest*.yml`，下载完整安装包并校验 SHA-512。macOS 替换 `Echo.app`；Windows 静默运行 NSIS 安装器；Linux AppImage 直接替换当前 AppImage 文件，deb 通过 `pkexec dpkg -i` 安装（需要管理员授权）。

> **注意**
>
> - **macOS**：未配置 Apple Developer ID 证书时，产物为 ad-hoc 签名且未经公证，Gatekeeper 可能拦截从浏览器下载的 Echo；但应用内自更新已改为内置更新器（下载 Release ZIP + SHA-512 校验 + 退出后替换 `Echo.app`），**不依赖 Developer ID，也不会再出现 Squirrel.Mac 签名校验失败**，更新后会自动清理隔离属性。配置仓库 Secrets `CSC_LINK`、`CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID` 后，工作流会自动签名并公证，首次下载安装也可免 `xattr`。未配置证书时首次安装可手动将 Echo 拖入 `/Applications` 后执行 `xattr -cr /Applications/Echo.app` 清除隔离属性，或使用一键安装/更新脚本（自动退出旧进程、替换 `/Applications/Echo.app`、清理隔离属性并启动）：
>
>   ```bash
>   pnpm install:mac                                        # 安装最近一次本地构建 dist/*/Echo.app
>   bash scripts/install-mac.sh ~/Downloads/Echo-0.2.2-arm64.dmg  # 从下载的 DMG 或 ZIP 安装并清理隔离属性
>   bash scripts/install-mac.sh --no-open                   # 安装后不自动启动
>   ```
>
>   脚本每次替换后都会重新执行 `xattr -cr`，因此之后通过该脚本安装的新版本无需再手动处理隔离属性。
>
> - **Windows**：`.exe` 安装包当前未签名，Windows Defender SmartScreen 可能提示风险，选择「更多信息」→「仍然运行」继续安装；应用内更新会静默运行安装器，由安装器覆盖当前版本。
>
> - **Linux**：AppImage 直接运行即可应用内更新（替换当前 AppImage 文件）；deb 安装版更新时会弹出 Polkit 管理员授权窗口执行 `pkexec dpkg -i`。

## 目录结构

```
echo/
├── src/
│   ├── assets/
│   │   └── img/              # 图片资源目录（图标、图片等，遵循 Vue 的 src/assets 约定）
│   │       ├── icon.svg      # 项目图标唯一矢量源（圆角深色底板 + 白色双屏线稿，外部透明，按 macOS 图标网格 824px 底板 / 1024 画布）
│   │       └── icon.png      # 由 icon.svg 渲染的 1024×1024 PNG（pnpm icons 生成），桌面端、手机端网页与打包共用
│   ├── main/
│   │   ├── index.js          # 主进程入口：创建窗口、生命周期、外链处理
│   │   ├── updater.js        # 自动更新入口：定时检查、IPC 注册与状态推送
│   │   ├── self-updater.js   # 跨平台自更新器：读取 latest*.yml、下载校验安装包，macOS / Windows / Linux 安装与重启
│   │   ├── scrcpy.js         # 视频画面：探测 scrcpy / adb、匹配 adb 序列号、按投屏状态启动 / 关闭 scrcpy 窗口
│   │   └── connection/       # 手机连接服务：TCP 服务与主动连接、UDP 局域网发现、手机端下载与信息页、协议
│   │       ├── manager.js    # 会话管理（TLS 鉴权、hello 握手、图标按需缓存、设备档案、ADB 混合在线、投屏指令转发）、HTTP 下载 / 信息页服务与 IPC
│   │       ├── mobile-page.js# 手机端网页（扫码后在手机浏览器打开，仅下载 Android App 与展示连接信息）
│   │       ├── protocol.js   # 换行分隔 JSON 消息编解码与流式解析
│   │       ├── utils.js      # 端口约定、本机局域网 IP 与子网广播地址
│   │       └── tls/          # 内置自签 TLS 证书与私钥（server.crt / server.key，桌面端与 Android 端固定校验同一证书）
│   ├── preload/
│   │   └── index.js          # 预加载脚本：通过 contextBridge 暴露受控 API
│   └── renderer/             # 渲染进程（Vue 3）
│       ├── index.html        # 页面入口（含 CSP）
│       └── src/
│           ├── main.js       # Vue 应用入口（离线注册 lucide 图标集）
│           ├── App.vue       # 根组件：侧边栏 / 视图切换动画 / 弹窗与提示
│           ├── assets/
│           │   └── app.css   # Tailwind CSS 入口（@import "tailwindcss"）与自定义组件类
│           ├── components/   # 侧边栏（投屏手机 Select、导航、更新卡片）、当前投屏条、App 列表（含搜索）、最近投屏、设置、连接手机 / 配对确认 Dialog（含 uqr 二维码）、轻提示等组件
│           ├── composables/  # useToast（轻提示）、useUpdater（自动更新状态）
│           ├── stores/       # devices：已连接 / 已发现手机 / 选中手机 / 投屏中的 App / 最近投屏的响应式状态与操作
│           └── data/         # App 图标配色工具
├── android/                  # Android 手机端 App（纯 Java，无 Gradle）、资源、清单与 build.sh
│   └── assets/               # 打包进 APK 的 TLS 证书（echo-tls.crt）与 PKCS12 私钥库（echo-tls.p12）
├── tests/                    # Vitest 自动化测试（协议、连接服务、store、组件、版本、图标、scrcpy 与协议文档同步）
├── vendor/scrcpy/            # 项目自带的视频组件（<platform>-<arch>/：scrcpy、adb、scrcpy-server、lib/*.dylib），用户电脑无需安装
├── scripts/
│   ├── mock-phone.mjs        # 模拟手机端脚本：无真机联调连接、投屏指令与状态上报
│   ├── render-icons.sh       # 图标渲染脚本：从 icon.svg 生成桌面端 PNG 与 Android ic_launcher.png
│   ├── bundle-scrcpy.mjs     # 内置视频组件打包脚本：提取 scrcpy / scrcpy-server / 动态库并下载 adb 到 vendor/scrcpy
│   └── version.mjs           # 版本号统一脚本：package.json / AndroidManifest.xml / tag 校验与更新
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

| 端口 / 协议     | 用途                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------- |
| HTTP `53623`    | 托管手机端网页（`/`，下载 App 与展示信息）、信息接口 `/api/info` 与安装包 `/app.apk`        |
| TLS TCP `53621` | 桌面端监听；手机端 App 自动发现电脑后主动连入（内置自签证书，固定校验）                     |
| TLS TCP `53620` | 手机端监听；电脑在「附近的手机」列表点击连接或「最近投屏」重连时主动连入（同一套 TLS 证书） |
| UDP `53622`     | 双向发现广播：电脑广播 `echo-host`，手机广播 `echo-phone`                                   |

### 手机端网页（仅下载 App 与展示信息）

电脑端内置了一个手机网页（`src/main/connection/mobile-page.js`），**仅用于下载 Android 手机端 App 与展示连接信息，不提供网页投屏**：

1. 启动 Echo，点击侧边栏「连接手机」，用手机相机或浏览器扫描二维码（内容为 `http://<电脑局域网 IP>:53623/`）。
2. 手机浏览器打开页面后展示：电脑端版本、手机端 App 版本与安装包大小、本页地址、投屏服务地址（`<IP>:53621`）以及下载与使用步骤。
3. 页面不建立 WebSocket / 投屏连接，不会在电脑端设备列表中出现；投屏请下载安装 Android 手机端 App。
4. 页面通过 `GET /api/info` 获取版本与地址信息，通过 `GET /app.apk` 下载带版本号的安装包；`/icon.png`、`/favicon.ico` 提供项目图标。

> 页面顶部的「下载 Echo 手机端 App」卡片仅在 Android 设备上显示，非 Android 设备（桌面浏览器等）按 UA 自动隐藏并提示改用 Android 手机扫码。
>
> 历史版本中通过网页接入的「最近投屏」记录（`via=web`）点击「重新投屏」时会提示网页已不再支持投屏，请在手机安装 App 后重新连接。

### 视频画面（scrcpy）

视频连接统一使用 **scrcpy**：Echo 负责设备连接、应用列表与投屏状态，画面的采集、编码、传输、解码与渲染由 scrcpy 完成（当前以独立窗口呈现）。

- **项目自带，无需电脑安装**：`vendor/scrcpy/<platform>-<arch>/` 已内置 `scrcpy`、`adb`、`scrcpy-server` 及重写为 `@loader_path` 并 ad-hoc 签名的动态库（当前仓库包含 `darwin-arm64`，约 44MB；打包后位于 `resources/scrcpy/`）。应用运行时只使用这些内置二进制，不读取系统 PATH 中安装的 scrcpy / adb；仅在开发调试时可用 `ECHO_SCRCPY_PATH` / `ECHO_ADB_PATH` 临时覆盖。
- **重新生成内置组件**：在装有 scrcpy 的开发机执行 `pnpm bundle:scrcpy`（macOS 会提取本机 scrcpy 与依赖库、从 Google platform-tools 下载或复用本地 adb，并校验产物不引用 Homebrew 路径且可独立运行）。
- **手机侧要求**：手机仍需开启 **USB 调试**（USB 连接）或 **无线调试**（`adb devices` 中已连接，序列号形如 `<手机IP>:<端口>`），这是 Android 系统对 adb 连接的要求。
- **设备匹配**：`src/main/scrcpy.js` 通过 `adb devices -l` 匹配 Echo 手机：优先 `<手机IP>:<端口>` 无线调试序列号，其次机型名（`model:`），仅一台 adb 设备时直接兜底；无法匹配时界面提示确认 USB / 无线调试。
- **按 App 创建虚拟屏幕**：每个投屏 App 启动一个独立 scrcpy 窗口，并使用 `--new-display` 创建虚拟屏幕、`--start-app=+<包名>` 在该虚拟屏幕上启动 App（不会镜像手机主屏幕，也不影响手机当前前台 App）：
  `scrcpy --serial=<序列号> --window-title="Echo · <设备名> · <App 名>" --stay-awake --no-audio --print-fps --new-display --start-app=+<App 包名>`；`--print-fps` 输出的实时编码帧率会同步到界面顶行 `fps` 指标（多个窗口取最高值，停止投屏后清空）；
  取消某个 App 投屏时只关闭它的窗口；设备断开时关闭该设备全部窗口。手动「打开窗口」会为缺失的投屏 App 补齐窗口（没有投屏 App 时回退为整机镜像窗口）。`CastStage` 的「画面连接」行显示已打开的虚拟屏幕窗口数量 / 启动中 / 错误状态，支持「打开窗口」「关闭窗口」；内置组件缺失或异常时 `CastView` 给出提示与「重新检测」按钮。
- **真实状态指标**：界面顶行 `fps` 来自 scrcpy `--print-fps` 的实际编码帧率，`latency` 来自桌面端 `ping` / `pong` 实测的链路往返耗时；手机端不再上报固定值 / 估算值。
- **限制与后续**：当前每个 App 的虚拟屏幕由独立 scrcpy 窗口呈现，尚未嵌入 Echo 窗口；`--new-display` 依赖设备系统支持（Android 15+）；手机未开启 adb 调试时 Echo 的局域网连接、应用列表与投屏状态仍可用，仅不显示视频画面。其他平台（Windows / Linux）的内置二进制与内嵌画面见 ROADMAP。

### 无线调试（ADB）混合在线（自动，无需选择连接方式）

为解决 Android 将 Echo App 切到后台 / 息屏后被系统限制导致连接断开的问题，桌面端会在 Echo App 连接后**自动**通过项目内置 adb 建立无线调试连接，不需要用户选择连接方式或输入地址：

1. **正常用 Echo App 连接**：扫码下载安装后由 App 主动连入，或从桌面端「附近的手机」列表选择连接，无需手动输入 IP。
2. **自动尝试 ADB**：Echo App 握手成功（以及后续心跳周期，按 15 秒节流）时，主进程自动调用 `scrcpy.autoConnect`：
   - 若已有匹配的 adb 设备（按 `<手机IP>:<端口>` 或机型名）直接标记已连接；
   - 否则执行 `adb mdns services`，查找该手机 IP 的 `_adb-tls-connect._tcp` 无线调试服务地址并 `adb connect <IP>:<端口>`；
   - 未发现 mDNS 服务时回退尝试 `<IP>:5555`（曾执行过 `adb tcpip 5555` 的设备）；
   - 失败时静默记录状态并按 15 秒节流重试，不弹错、不影响 Echo 连接。
3. **混合在线**：Echo App 在线时以 App 会话为准；当 App 退到后台、被系统限制或断开时，若 adb 仍在线，桌面端自动把设备转为 `via=adb` 维持在线——保留最近一次同步的应用列表与图标缓存、当前投屏状态，scrcpy 虚拟屏幕窗口继续运行，界面顶行显示「ADB 保活」标记，不会触发断开提示与最近投屏记录。
4. **档案与图标缓存**：Echo App 每次同步的设备信息与应用列表持久化到 `userData/device-profiles.json`，图标缓存在 `userData/icon-cache.json`；即使 Echo App 断开后才连上 adb，也会按档案恢复设备、应用列表与图标。Echo App 回到前台重新握手后继承 ADB 期间的投屏状态，不重复出现设备。
5. **断开**：在电脑端设备顶行点击「断开连接」会断开该设备的会话，同时执行 `adb disconnect` 并停止 scrcpy 窗口；手机收到 `disconnect` 后暂停自动重连，电脑端也会抑制该设备的自动重连，直到用户在电脑端重新发起连接。「最近投屏」中 `via=adb` 的记录点击「重新投屏」会提示确认手机已开启无线调试并在电脑端保持 ADB 连接。
6. **唯一前提与限制**：手机需在开发者选项开启「无线调试」并**曾与电脑完成一次配对**（Android 11+ 系统限制：配对码在手机端系统弹窗中输入，App 无法自动开启或代替配对）；完成一次配对后，后续均由桌面端自动发现并连接，无需再操作。后台保活状态提示显示在「设置」页，连接弹窗不再混入连接方式选择。应用列表 / 图标仍依赖 Echo App 至少同步过一次（纯 ADB 应用枚举见 ROADMAP）。

### 鉴权与传输加密

- **电脑端确认配对**：手机首次连接（或令牌失效）时发送不带有效 `token` 的 `hello`，桌面端暂不建立会话，回复 `pair-pending` 并把请求推送到桌面界面；用户在弹窗中确认手机名称与局域网地址后点击「允许并连接」才会建立会话。弹窗只展示在桌面端，不通过 HTTP 接口暴露任何配对信息。
- **会话令牌**：允许后桌面端签发 48 位十六进制会话令牌（`welcome.token`）。手机将令牌保存在 `SharedPreferences`，桌面端将 `deviceId -> token` 持久化到 `userData/paired-devices.json`，后续连接仅携带 `token` 即可免确认。
- **已配对设备管理**：桌面端「设置」页的「已配对设备」卡片列出保存的令牌（设备名 / 系统 / 局域网地址），支持逐台「撤销配对」：删除 `paired-devices.json` 中对应令牌，若该设备当前在线同时断开其会话与投屏；撤销后旧令牌再次连接会重新走电脑端配对确认。
- **失败处理**：用户点击「拒绝」或 60 秒未确认时，桌面端回复 `pair-rejected` 并断开，不建立设备会话；手机清除失效令牌并暂停自动重连，等待用户点击「重新连接」。桌面端「附近的手机」点击连接后按钮进入「连接中…」并留在弹窗内，失败时在列表下方内联显示原因，可直接重试；只有设备真正上线或进入配对确认后才关闭弹窗。
- **传输加密**：TCP `53621`（桌面监听）与 `53620`（手机监听）均使用 TLS 1.2+，两端固定校验内置自签证书（`src/main/connection/tls/server.crt`、`server.key`；Android 端打包为 `assets/echo-tls.crt` 与 `assets/echo-tls.p12`）。HTTP `53623` 手机端网页仍为局域网明文，仅用于下载安装包与展示连接信息，不参与投屏会话。
- **说明**：内置证书提供局域网传输加密与基本防篡改基线；如需更高安全等级，可在发布时替换为每台桌面端独立生成的证书并结合配对指纹校验。

### 图标按需传输与本地缓存

- 手机 `hello` / `apps` 只上报 App 元数据（`id`、`name`、`iconVersion`），不再随连接全量上传图标（旧版客户端内联 `icon` 字段仍兼容）。
- 桌面端按设备缓存图标到 `userData/icon-cache.json`（含 `iconVersion`）；仅对缓存缺失或 `iconVersion` 变化的 App 发送 `icon-request`，手机收到后按需生成 72×72 PNG（内存 + `cacheDir/icons` 磁盘缓存，带版本号文件名并清理过期缓存），通过 `icon-data` 分批返回（每批 ≤20 个且 ≤200KB）。
- 桌面端校验后增量推送给渲染层（`connection:icons` 只含新增 / 变化项，渲染层按设备合并），避免每次连接全量传输与重建图标对象。

### 重连体验

- **手机端**：前台服务 + WifiLock 保活，切到其他 App（如 scrcpy 投屏画面）或息屏时保持连接；断线后按 1s、2s、4s、8s、16s、30s（上限）指数退避自动重连，状态卡片只显示静态「电脑端已断开，正在等待重新连接…」（首次尚未连上时显示「正在搜索电脑…」），不再展示倒计时 / 重试次数；连接成功或点击「重新连接」后重置退避计数；已连接时隐藏手机端「重新连接」按钮避免误触断开；电脑端主动断开、拒绝或确认超时时暂停自动重连并提示点击「重新连接」。
- **桌面端**：「最近投屏」点击「重新投屏」后按钮进入「重连中…」禁用状态，设备上线或收到 `connection:error` 后清除，8 秒未连上会提示超时。

### Android 兼容性

- **广播接收**：Android 端持有 `WifiManager.MulticastLock`（需 `CHANGE_WIFI_MULTICAST_STATE` 权限）提高部分厂商 ROM 下的局域网广播接收成功率；同时每 3 秒向全局与各网卡子网广播地址发送 `echo-phone`，即使手机收不到电脑的 `echo-host`，电脑端也能在「附近的手机」列表看到手机并主动连入。
- **桌面端广播**：`echo-host` 同时发往 `255.255.255.255` 与各网卡子网定向广播地址。
- **横竖屏与刘海屏**：Manifest 不再锁定竖屏，通过 `configChanges` 在旋转时重建界面而不重建 Activity（保持连接与后台线程），横屏采用左右两栏布局（左：状态与连接，右：应用列表）；通过 `WindowInsets` 与 `DisplayCutout` 安全区为状态栏、导航栏与刘海屏留出内边距，并设置浅色状态栏 / 导航栏配色。
- **后台保活**：Android 端启动 `EchoKeepAliveService` 前台服务（`foregroundServiceType="connectedDevice"` + 常驻通知）并持有 `WifiManager.WIFI_MODE_FULL_HIGH_PERF` WifiLock；scrcpy 启动投屏 App 使 Echo 切到后台、或息屏时，系统不会冻结连接线程或让 Wi-Fi 休眠，关闭 scrcpy 镜像窗口也不会断开 Echo 连接。

### 协议（桌面端与 Android 手机端）

- **配对二维码**：内容为手机端网页地址 `http://<电脑局域网 IP>:53623/`，弹窗中由 `uqr` 实时生成，扫码后可下载 Android App 并查看连接信息。
- **消息格式**：UTF-8 JSON，走 TLS over TCP 连接，为换行分隔的 JSON 流（`protocol.js` 负责编解码与流式解析）。字段后带 `?` 表示可选，完整字段定义以 `src/main/connection/protocol.js` 顶部注释为准。
- **同步约定**：新增或修改消息类型时，需同时更新 `protocol.js` 注释、本表、桌面端 `manager.js`、Android 端 `MainActivity.java` 与 `scripts/mock-phone.mjs`；`tests/protocol-docs.test.js` 会校验各处消息类型是否一致。

| 消息                            | 方向      | 说明                                                                                                                                                                                                                                                           |
| ------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hello`                         | 手机→电脑 | 握手与鉴权：`device{id,name,os,platform,connection}`、`apps[{id,name,iconVersion?,icon?,category?}]`、`token?`、`battery?`、`resolution?`；`token` 为已配对令牌，无有效令牌时等待电脑端确认；`apps[].icon` 仅兼容旧版客户端内联上报（`data:image/` 且 ≤256KB） |
| `pair-pending`                  | 电脑→手机 | 未配对：`{message?}`，提示手机等待用户在电脑端确认连接                                                                                                                                                                                                         |
| `pair-rejected`                 | 电脑→手机 | 电脑端拒绝或确认超时：`{message?}`，随后断开连接；手机清除旧令牌并暂停自动重连，等待「重新连接」                                                                                                                                                               |
| `disconnect`                    | 电脑→手机 | 电脑端用户主动断开连接：`{message?}`，随后断开连接；手机暂停自动重连，等待用户点击「重新连接」或在电脑端重新连接                                                                                                                                               |
| `welcome`                       | 电脑→手机 | 握手应答：`desktop{name,version}`、`apkVersion`（桌面端携带的手机端 APK 版本，供 App 检查更新）、`token`（首次配对签发的会话令牌，手机持久化保存）                                                                                                             |
| `icon-request`                  | 电脑→手机 | 图标按需请求：`apps[pkg...]`，仅请求桌面端缓存缺失或 `iconVersion` 变化的 App                                                                                                                                                                                  |
| `icon-data`                     | 手机→电脑 | 图标应答：`icons{[pkg]: dataUrl}`，手机分批返回（每批 ≤20 个且 ≤200KB），桌面端校验后写入本地缓存并增量推送界面                                                                                                                                                |
| `ping` / `pong`                 | 双向      | 心跳与延迟探测：`ping{t}` / `pong{t}` 原样带回时间戳；手机每 5 秒发送心跳，桌面端握手后及每 10 秒主动发 `ping` 并据 `pong` 实测链路延迟；桌面端 30 秒无消息即判定断线                                                                                          |
| `status`                        | 手机→电脑 | 可选状态上报：`battery?`、`resolution?`；`fps` 由桌面端解析 scrcpy `--print-fps` 实际编码帧率，`latency` 由桌面端 ping/pong 实测（无数据时界面显示「—」）；桌面端仅把变化字段增量推送给界面                                                                    |
| `device`                        | 手机→电脑 | 增量更新设备信息：`device{name?,os?,connection?}`（手机端修改名称时发送）                                                                                                                                                                                      |
| `apps`                          | 手机→电脑 | 全量替换已安装 App 列表：`apps[{id,name,iconVersion?,icon?,category?}]`（电脑端同步裁剪已不存在的投屏项，并仅为缺失 / 变化的图标发起 `icon-request`）                                                                                                          |
| `cast-request`                  | 电脑→手机 | 投屏指令：`{appId, active}` 开始 / 停止投屏某 App                                                                                                                                                                                                              |
| `cast-started` / `cast-stopped` | 手机→电脑 | 手机端实际投屏状态回报：`{appId}`                                                                                                                                                                                                                              |
| `echo-host`                     | 电脑→广播 | UDP 53622 局域网发现广播（每 3 秒）：`{name, host, port}`，`port` 为桌面端 TCP 端口                                                                                                                                                                            |
| `echo-phone`                    | 手机→广播 | UDP 53622 局域网发现广播：`{id, name, os, port}`，`port` 为手机端监听端口                                                                                                                                                                                      |

**无真机联调**：也可以运行模拟手机脚本走 TLS 链路，验证发现、配对、图标按需传输、投屏与状态上报（首次连接时在桌面端弹窗点击「允许并连接」，脚本收到 `welcome.token` 后会打印令牌供后续 `--token` 复用）：

```bash
node scripts/mock-phone.mjs --name "模拟手机 Pro" --code 123456
```

脚本会监听 `53620`、广播 `echo-phone` 并主动连入桌面端 `53621`，可在弹窗的「局域网发现的手机」中看到并连接；断开脚本后设备从列表移除，投屏记录写入「最近投屏」。

## 样式与格式化

- **Tailwind CSS v4**：样式入口为 `src/renderer/src/assets/app.css`，由 `@tailwindcss/vite` 插件在构建时自动处理，无需单独的 CLI 编译步骤，也不再有生成的 `styles.css`。
- **Vue 3**：渲染进程采用单文件组件，Vue 插件与 Tailwind 插件均在 `electron.vite.config.mjs` 的 `renderer.plugins` 中注册；`pnpm dev` 下支持组件热更新（HMR）。
- **Prettier**：`pnpm format` 格式化全项目，`pnpm format:check` 仅校验。`prettier-plugin-tailwindcss` 会按 Tailwind 推荐的类名顺序自动排序，并读取 `tailwindStylesheet` 指向的入口以识别自定义工具类。
- **深色模式**：Tailwind v4 默认使用 `prefers-color-scheme` 媒体查询，模板已使用 `dark:` 变体适配系统主题；如需手动切换，可在 `app.css` 中启用 `@custom-variant dark`。

| 命令                        | 说明                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `pnpm dev`                  | 启动开发模式（HMR）                                                                                                |
| `pnpm build`                | 构建 `out/` 下的主进程 / 预加载 / 渲染产物                                                                         |
| `pnpm test`                 | 运行 Vitest 自动化测试                                                                                             |
| `pnpm test:watch`           | 监听模式运行测试                                                                                                   |
| `pnpm icons`                | 从 `src/assets/img/icon.svg` 重新生成各端 PNG 图标（需 `rsvg-convert`）                                            |
| `pnpm bundle:scrcpy`        | 重新生成 `vendor/scrcpy/<platform>-<arch>/` 内置 scrcpy / adb（macOS 需本机已安装 scrcpy，adb 自动下载或复用本地） |
| `pnpm format`               | 使用 Prettier 格式化项目（含类名排序）                                                                             |
| `pnpm format:check`         | 检查格式是否符合规范                                                                                               |
| `pnpm version:check`        | 校验桌面端版本、Android 版本格式与发布 tag 是否匹配（两端版本独立）                                                |
| `pnpm version:set`          | 仅设置桌面端版本号（`package.json`）                                                                               |
| `pnpm version:bump`         | 仅递增桌面端版本号（`patch` / `minor` / `major`）                                                                  |
| `pnpm android:version:set`  | 仅设置 Android 版本号（`AndroidManifest.xml`，`versionCode` 自动加 1）                                             |
| `pnpm android:version:bump` | 仅递增 Android 版本号（`patch` / `minor` / `major`）                                                               |

## 自动化测试

测试基于 Vitest + happy-dom + `@vue/test-utils`，配置见 `vitest.config.mjs`，用例位于 `tests/`：

| 文件                    | 覆盖内容                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `protocol.test.js`      | 协议编解码：多消息、分包 / 逐字节投喂（含中文多字节字符）、空行、非法 JSON 行容错                                                                                                                                                                                                                                                                                                                                                                      |
| `protocol-docs.test.js` | 协议文档同步：各端实现（`manager.js` / Android `MainActivity.java` / `mock-phone.mjs`）引用的消息类型与 `protocol.js` 注释、README 协议表完全一致                                                                                                                                                                                                                                                                                                      |
| `manager.test.js`       | 连接服务集成：模拟 electron 并以随机端口启动真实 TLS 服务，覆盖电脑端确认配对 / 会话令牌鉴权与持久化 / 已配对设备查看与撤销、图标按需请求与本地缓存、ADB 混合在线（设备上线回调、Echo 断开后由 ADB 维持设备 / 投屏 / 缓存、重连继承投屏、设备档案恢复）、`status` 增量补丁、桌面端 `ping`/`pong` 延迟实测、`device` / `apps` / `ping`、重复设备重连、投屏指令与回报、HTTP 手机端网页、`/api/info`、`/icon.png` 与 `/app.apk`、UDP 发现、主动外连与断开 |
| `store.test.js`         | `stores/devices.js`：设备同步与图标增量合并、状态增量更新（不重建 App 列表）、已配对设备列表推送与撤销、断开写入最近投屏（按设备 ID 去重）、重连与 `pendingCast` 按设备 ID 自动恢复（含改名后恢复）、重连中状态与失败清理、投屏 / 名称与包名搜索 / 局域网连接操作与提示                                                                                                                                                                                |
| `components.test.js`    | `CastStage` 顶行只展示实际连接方式与投屏胶囊图标回退；`AppPicker` 真实图标 / 首字母回退、点击投屏、按名称 / 包名搜索与空状态；`RecentView`「重连中…」禁用与恢复；`SettingsView` 已配对设备展示与撤销；连接手机 / 配对确认弹窗                                                                                                                                                                                                                          |
| `version.test.js`       | 版本号统一脚本：桌面端与 Android 版本一致、tag 校验通过 / 失败                                                                                                                                                                                                                                                                                                                                                                                         |
| `icons.test.js`         | 项目图标统一：`render-icons.sh` 以 `icon.svg` 为源、桌面端侧边栏 / 设置页引用图标、手机端网页 `/icon.png` 与打包资源、Android 图标与标题 Logo 均使用同一图标                                                                                                                                                                                                                                                                                           |
| `install-mac.test.js`   | macOS 一键安装/更新脚本：校验 `install:mac` 命令、本地构建 / DMG / ZIP 安装源、自动退出旧进程、替换 `/Applications/Echo.app` 并清理隔离属性                                                                                                                                                                                                                                                                                                            |
| `scrcpy.test.js`        | 视频画面：`scrcpy.js` 版本 / adb 设备解析、IP / 机型 / 单设备序列号匹配、虚拟屏幕启动参数（`--print-fps --new-display --start-app=+pkg`）、`--print-fps` 实际编码帧率解析与会话更新、多 App 独立窗口与按 App 关闭、异常退出保留错误状态、ADB 自动无线调试（mDNS 发现、5555 回退、节流重试、已匹配免尝试）、手动配对 / 连接 / 断开接口、内置二进制与打包配置                                                                                            |

组件测试通过 `vitest.config.mjs` 的别名将 `@iconify/vue`、`motion-v` 替换为 `tests/stubs/` 下的轻量桩，不依赖网络与动画 API。运行 `pnpm test` 即可执行全部用例（约 1 秒）。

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

electron-builder 在发布构建时生成 `latest.yml` / `latest-mac.yml` / `latest-linux.yml` 等更新元数据并上传到 GitHub Releases。客户端由 `src/main/updater.js` 统一调度：应用启动 3 秒后检查一次，之后每 4 小时检查一次；检查、下载进度、下载完成、错误等状态通过 IPC 推送到渲染进程。**所有桌面平台统一使用内置自更新器（`src/main/self-updater.js`），不再依赖 electron-updater**。

- **发布源**：`electron-builder.yml` 的 `publish` 已配置为 GitHub Releases（`SeahorZhang/echo`）。
- **元数据与资产**：按平台读取 `latest-mac.yml` / `latest.yml` / `latest-linux.yml`（Linux 非 x64 架构为 `latest-linux-<arch>.yml`），按当前架构匹配安装包并校验 `sha512`；下载完整包，不采用增量更新。
- **macOS**：选择 `Echo-<版本>-<arch>.zip`；点击「重启安装」后退出 Echo，临时脚本用 `ditto` 解压到 `/Applications/Echo.app.installing.*`、`codesign --verify` 校验签名、备份旧版本并替换、`xattr -cr` 清除隔离属性后重新打开；失败自动回滚。不依赖 Developer ID。更新日志位于 `~/Library/Logs/Echo/update.log`。
- **Windows**：选择 `Echo-Setup-<版本>-<arch>.exe`；点击「重启安装」后以 `--updated /S --force-run` 静默启动 NSIS 安装器，由安装器覆盖更新并重新打开 Echo。
- **Linux**：AppImage 运行时选择 `.AppImage`，退出后用脚本备份并替换当前 AppImage 文件、`chmod +x` 后重新启动，失败自动回滚；deb 安装运行时选择 `.deb`，退出后通过 `pkexec dpkg -i` 请求管理员授权安装并重新打开 Echo。日志写入 Electron 日志目录的 `update.log`（Linux 通常为 `~/.config/Echo/logs/update.log`）。
- **渲染进程**：页面底部展示更新状态，提供「检查更新」与「重启安装」按钮；开发模式（未打包）下显示“开发模式下不检查更新”。
- **安全边界**：预加载脚本仅暴露 `window.echo.updater` 的 `getStatus` / `check` / `install` / `onStatus`，渲染进程不直接接触 `ipcRenderer`。

### 发版流程

已配置 GitHub Actions 工作流 `.github/workflows/release.yml`，打标签即可自动完成构建与发布。**桌面端版本与 Android 版本彼此独立**：

- 桌面端版本位于 `package.json`，由 `pnpm version:bump` / `pnpm version:set` 维护，发布 tag 为 `v<桌面端版本>`；
- Android 版本位于 `android/AndroidManifest.xml` 的 `versionName` / `versionCode`，由 `pnpm android:version:bump` / `pnpm android:version:set` 单独维护，只在 Android 端有改动时递增。

发版步骤：

1. 递增桌面端版本号（不会修改 Android 版本号）：

   ```bash
   pnpm version:bump patch   # 或 minor / major；也可 pnpm version:set 0.2.0 指定版本
   ```

2. 仅当 Android 端有改动时，递增 Android 版本号并重建安装包（`android/EchoPhone-<Android版本>.apk`）：

   ```bash
   pnpm android:version:bump patch   # 或 pnpm android:version:set 0.3.0
   ./android/build.sh
   ```

   Android 没有改动时不需要改 `AndroidManifest.xml`，也不用重新构建 APK：发布工作流会自动复用上一版本 GitHub Release 中已签名的 APK，并跳过 Android 构建。

3. 提交改动并创建与桌面端版本一致的标签推送：

   ```bash
   git add -A && git commit -m "chore(release): 版本号升至 0.2.0"
   git tag v0.2.0
   git push origin v0.2.0
   ```

4. Actions 依次执行以下 job，令牌使用内置的 `secrets.GITHUB_TOKEN`，无需手动配置 `GH_TOKEN`：
   - `android`：校验 `tag` 与桌面端版本一致 → 对比上一个 tag 判断 `android/`（含 `AndroidManifest.xml` 版本号，排除仓库内 APK 文件）是否有改动：无改动时直接从上一版本 GitHub Release 下载已发布的 release 签名 APK 复用并跳过 JDK / Android SDK 安装与构建；有改动或无法复用时才安装 JDK 17 与 Android SDK 34（缓存 Android 34 平台与 build-tools）→ 从 Secrets 解码 release keystore → 以 `ECHO_APK_REQUIRE_RELEASE=1` 运行 `android/build.sh` 构建 release 签名 APK，并上传 `android-apk` 构建产物；
   - `release`（目前仅 macOS；Windows / Linux 安装包构建暂时从工作流矩阵中注释屏蔽，需要时取消注释即可恢复）：校验版本 → 安装依赖（缓存 pnpm store、Electron 与 electron-builder 下载）→ 用 `android` job 产出的 release 签名 APK 替换仓库中的调试签名包（随 `extraResources` 打入安装包）→ 以 `--publish never` 构建安装包并生成 `latest*.yml` → 上传构建产物；
   - `publish`：等 `android` 与桌面端构建全部完成后，由一个 job 统一创建 / 更新 GitHub Release，上传桌面端产物与 `EchoPhone-<version>.apk`。
5. 已安装旧版本的用户下次启动或手动点击「检查更新」即可收到更新；Android 手机端连接后若发现电脑端携带更新版本的 APK，会在状态卡片提示「发现新版本…点击更新」，点击后在 App 内直接下载并拉起系统安装界面（首次需允许 Echo 安装未知应用）。

也可在 GitHub 仓库的 Actions 页面手动触发 `Release` 工作流（`workflow_dispatch`）。如需在本地发版，仍可设置 `GH_TOKEN` 后执行 `pnpm release`（等价于 `electron-builder --publish always`）。

> 注意：应用内自动更新在所有桌面平台均使用内置自更新器（读取 `latest*.yml` + 下载安装包 + SHA-512 校验 + 平台安装流程），**macOS 不要求 Developer ID 签名**；未配置证书时 `build/after-pack.mjs` 会为产物补整包 ad-hoc 签名（`codesign --verify --deep --strict` 可通过），从浏览器首次下载安装后仍需清除隔离属性：`xattr -cr /Applications/Echo.app`，之后通过应用内更新不会再带隔离属性。配置仓库 Secrets `CSC_LINK`、`CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID` 后工作流会自动签名并公证，首次安装可免 `xattr`。Windows 未签名安装包更新后运行仍可能触发 SmartScreen 提示；Linux deb 更新需要 Polkit 管理员授权。首次正式发布前请同步修改 `appId` 与 GitHub 仓库地址。
>
> 工作流依赖仓库 Settings → Actions → General 中允许工作流写入仓库内容（`GITHUB_TOKEN` 已在工作流内声明 `contents: write` 权限）；如仓库策略限制为只读，需要改为读写。

## 常见配置说明

- **应用图标**：正式版使用 `src/assets/img/icon.svg` 渲染的深色图标；开发模式 / 未打包运行（`pnpm dev`、`pnpm start`）使用 `src/assets/img/icon-dev.svg` 渲染的蓝色 + 橙色「DEV」标记图标，便于与已安装的正式版区分；`pnpm icons` 会同时生成 `icon.png`、`icon-dev.png` 与 Android 图标
- **应用标识**：`electron-builder.yml` 中的 `appId`（当前为 `com.echo.desktop`），正式发布前请改为自有域名反写
- **版本号**：桌面端（`package.json`）与 Android（`AndroidManifest.xml`）版本号完全独立；`pnpm version:bump` / `pnpm version:set` 只修改桌面端版本，`pnpm android:version:bump` / `pnpm android:version:set` 只修改 Android 版本（`versionCode` 自动加 1）。桌面端安装包文件名使用桌面端版本，APK 文件名与 `/api/info` 的 `apkVersion` 使用 Android 版本；Android 端有改动时请同步递增 Android 版本，否则手机端不会提示更新
- **代码签名**：macOS 公证与 Windows 签名需额外配置证书环境变量（如 `CSC_LINK`、`CSC_KEY_PASSWORD`、`APPLE_ID` 等）；未配置时 macOS 产物默认做 ad-hoc 签名兜底（见 `build/after-pack.mjs`），签名完整但首次运行仍需 `xattr -cr`，适合本地调试与内部分发
- **自动更新**：所有桌面平台统一使用内置自更新器（macOS 不依赖 Developer ID），详见上文「自动更新」章节

### Android 手机端 App（同步真实已安装应用）

手机端网页仅用于下载 Android App 与展示信息，不读取手机应用也不参与投屏。安装 `android/` 目录下的 Echo 手机端 App 后，会通过 `PackageManager` 读取真实已安装应用并同步到电脑：

1. 手机扫描电脑端二维码打开手机端网页 `http://<电脑局域网IP>:53623/`，点击「下载 Echo 手机端 App（Android）」，下载并安装带版本号的安装包（如 `EchoPhone-0.2.0.apk`，需允许浏览器安装未知来源应用）。
2. 打开「Echo 手机端」，标题下方显示当前 App 版本号（`vX.Y.Z`）；首次连接时手机发送 `hello` 后等待电脑端确认，在桌面端弹窗点击「允许并连接」即完成配对并保存会话令牌（后续连接免确认）；App 会监听 UDP `53622` 的 `echo-host` 广播自动发现电脑并通过 TLS 连接 `53621`，同时通过 TLS 监听 `53620` 供电脑主动连入（「附近的手机」列表优先展示，支持已配对标识、连接中状态与失败内联重试；最近投屏「重新投屏」在当前页显示重连进度，设备上线后再自动切到投屏页并恢复之前的投屏 App）；电脑端主动连接前会先探测手机监听端口，确认手机端 App 已安装并运行后才发起连接，否则不连接并提示检查手机端 App 与同一 Wi-Fi；连接后发送 `hello`（设备信息 + 真实应用列表元数据与图标版本，图标按电脑端 `icon-request` 按需分批传输）。
3. 电脑端设备列表随即显示该手机的真实应用与图标（包名作为 App id，图标为 72×72 PNG data URL，按需请求并缓存在桌面端 `userData/icon-cache.json` 与手机 `cacheDir/icons`，经 `connection:icons` 增量推送，不随心跳重复传输）；在电脑端点选 App 时手机会显示「电脑正在投屏」，并回报 `cast-started` / `cast-stopped`。App 监听系统安装 / 卸载 / 更新广播，新装或卸载 App 后无需重开 Echo 即自动重新读取并同步应用列表。断线后 App 按指数退避自动重连，状态卡片只显示静态等待提示，旋转屏幕 / 刘海屏下保持连接并自适应布局。
4. 升级 App：连接电脑后点击 App 右上角的「升级」按钮，会向电脑端 `/api/info` 查询最新 `apkVersion`——有新版本时在 App 内下载 `http://<电脑IP>:53623/app.apk` 到私有目录并显示下载进度，完成后通过 `UpdateFileProvider` 授权系统安装程序直接拉起安装界面（覆盖安装即可，同一签名保留数据；Android 8+ 首次需在系统设置中允许 Echo「安装未知应用」，系统出于安全限制仍需用户点一次「安装」）；已是最新则提示当前版本；未连接电脑时会提示先连接。另外连接后电脑端 `welcome` 消息携带 `apkVersion`，若比手机当前版本新，状态卡片也会显示「发现新版本 vX.Y.Z（当前 vA.B.C），点击更新」，点击同样走 App 内下载安装；也可以重新打开手机端网页手动下载。

构建 APK（无需 Gradle，仅用 Android SDK 命令行工具）：

```bash
./android/build.sh         # 正式版（com.echo.phone）→ android/EchoPhone-<version>.apk
./android/build.sh --dev   # 开发版（com.echo.phone.dev）→ android/dev/EchoPhone-dev-<version>.apk（等价于 pnpm android:dev）
```

- 两个版本使用不同的 `applicationId`（`com.echo.phone` / `com.echo.phone.dev`）与 `UpdateFileProvider` authority（`com.echo.phone.updates` / `com.echo.phone.dev.updates`），**可以在同一台手机上同时安装**；开发版启动器名称为「Echo 手机端 Dev」、使用蓝色 +「DEV」标记图标，正式版保持「Echo 手机端」与标准图标。
- 正式版产物输出到 `android/EchoPhone-<Android版本>.apk`（版本号取自 `AndroidManifest.xml` 的 `versionName`，与桌面端版本独立，重建时自动清理旧版本），桌面端打包时通过 `extraResources` 携带，并由连接服务 `/app.apk` 以带版本号的文件名提供下载；开发版位于 `android/dev/`（已忽略不入库），桌面端未打包运行时（`pnpm dev` / `pnpm start`）的 `/app.apk` 会优先提供开发版，方便开发版 App 在 App 内直接升级；打包后的正式版只提供正式版 APK。

#### APK 签名与密钥管理

默认情况下 `android/build.sh` 使用本地调试签名（`android/echo-debug.keystore`，已忽略不入库），仅用于本地测试与内部分发。**正式发布必须使用 release keystore**，否则无法覆盖升级且应用商店 / 系统会视为不同签名：

```bash
# 1. 生成 release keystore（只做一次，务必妥善备份；丢失后无法对已安装用户覆盖升级）
keytool -genkeypair -keystore echo-release.keystore -alias echo \
  -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Echo, O=Echo, C=CN"

# 2. 用环境变量提供签名信息（密码不要写进仓库或命令行历史）
export ECHO_APK_KEYSTORE=/path/to/echo-release.keystore
export ECHO_APK_KEYSTORE_PASSWORD='<keystore 密码>'
export ECHO_APK_KEY_ALIAS=echo            # 默认 echo
export ECHO_APK_KEY_PASSWORD='<key 密码>' # 默认与 keystore 密码相同（PKCS12 格式两者必须一致）
./android/build.sh
```

- 构建日志会输出 `release 签名` 与证书主体（`Signer #1 certificate DN`），可据此确认签名身份。
- 发布流水线可设置 `ECHO_APK_REQUIRE_RELEASE=1`：缺少 release keystore 或密码时构建直接失败，避免误发调试签名包。
- 密钥管理：`*.keystore` / `*.jks` / `keystore.properties` 已在 `.gitignore` 中忽略，切勿提交到仓库；keystore 与密码务必离线备份（丢失后无法对已安装用户覆盖升级）。
- 发布工作流 `.github/workflows/release.yml` 的 `android` job 从仓库 Secrets 读取以下配置，解码到 Runner 临时目录后通过环境变量传给 `android/build.sh`：

| Secret                       | 必填 | 说明                                                                                                                  |
| ---------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------- |
| `ECHO_APK_KEYSTORE_BASE64`   | 是   | release keystore 文件的 Base64（macOS：`base64 -i echo-release.keystore`；Linux：`base64 -w0 echo-release.keystore`） |
| `ECHO_APK_KEYSTORE_PASSWORD` | 是   | keystore 密码                                                                                                         |
| `ECHO_APK_KEY_ALIAS`         | 否   | key 别名，默认 `echo`                                                                                                 |
| `ECHO_APK_KEY_PASSWORD`      | 否   | key 密码，默认与 keystore 密码相同（PKCS12 格式两者必须一致）                                                         |

CI 构建出的 release 签名 APK 一方面作为 `android-apk` artifact 传给三个桌面端平台替换仓库内的调试签名包，另一方面在所有平台发布完成后由 `upload-apk` job 上传到 GitHub Release。未配置上述 Secrets 时发布流程会直接失败并给出缺失项提示。
