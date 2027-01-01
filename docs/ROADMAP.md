# Echo 后续待办（Roadmap）

> 更新于 2027-01-01。仅列出仍需推进的工作，已完成内容归档在「已完成基线」。

## 已完成基线

- 桌面端：连接服务（TLS TCP 53621 / 53620、UDP 53622 发现、HTTP 53623 手机端网页）、设备会话与心跳、投屏指令下发与回报、最近投屏、真实应用与图标显示；视频画面接入项目自带的 scrcpy / adb（`vendor/scrcpy/<platform>-<arch>/`，打包后 `resources/scrcpy/`，不依赖电脑本地安装；每个投屏 App 通过 `--new-display --start-app=+<包名>` 创建独立虚拟屏幕窗口，取消投屏只关闭对应窗口，界面显示画面连接状态）；支持自动无线调试（ADB）混合在线：Echo App 连接后主进程自动通过 `adb mdns services` 发现并连接手机无线调试（失败回退 5555，15 秒节流重试，无需用户选择连接方式）；Echo App 退后台 / 断开后由 adb 维持设备、投屏状态、应用与图标缓存，设备档案持久化到 `device-profiles.json`。
- 手机端（仅 Android）：原生 App（`android/`，真实应用与图标懒加载 + 磁盘缓存、UDP 自动发现 + 周期 `echo-phone` 广播 + 手动 IP、TLS 主动外连与监听 53620、前台服务 + WifiLock 保活、指数退避重连、横竖屏两栏布局与刘海屏安全区、App 内检查更新）；手机端网页仅用于下载 Android App 与展示连接信息。
- 连接与安全：电脑端弹窗确认首次配对（`pair-pending` / `pair-rejected`）+ 会话令牌（桌面端 `paired-devices.json` / 手机 `SharedPreferences` 持久化，设置页可查看 / 撤销已配对设备）、TLS 1.2+ 固定内置自签证书、图标按需传输（`icon-request` / `icon-data` + 双端本地缓存）、`status` 增量推送、最近投屏按稳定设备 ID 匹配与自动恢复、桌面端「重连中」状态。
- 界面：App 列表选择与多 App 投屏胶囊、仅 App 列表内部滚动、顶行只显示实际连接方式、单一「连接手机」弹窗（附近的手机优先展示、已配对标识、连接中状态与内联错误、扫码下载引导折叠）、配对确认弹窗、最近投屏重连状态（成功上线后才切页）、设置页文案同步。
- 工程：Vitest 自动化测试（11 个测试文件 113 个用例，含协议编解码与文档同步、TLS / 电脑端确认配对 / 图标缓存、已配对设备管理、桌面端延迟实测与 scrcpy 帧率解析、跨平台自更新器（元数据解析、版本比较、SHA-512 校验、macOS / Windows / Linux 安装流程与脚本）、store、组件（含连接手机、配对确认弹窗、RecentView 重连中状态、设置页已配对设备）、版本脚本、图标统一、Android 兼容性与 scrcpy 回归）；Android APK 支持 release keystore 签名并由 GitHub Actions 构建发布，并支持开发版 / 正式版并存（独立 applicationId、Provider authority、名称与图标）；版本号脚本（桌面端与 Android 版本独立维护，tag 与桌面端版本一致）；项目图标统一由 `src/assets/img/icon.svg` 渲染（`pnpm icons`）。

## P0：投屏核心（下一步主体）

- [x] **视频流技术选型**：确定使用 **scrcpy**（桌面端调用 scrcpy + adb 负责画面采集 / 编码 / 传输 / 解码 / 渲染，Echo 负责设备连接、应用列表与投屏状态联动）。
- [x] **Android 画面采集**：由 scrcpy-server 负责，无需 Echo App 内接入 `MediaProjection` 与前台服务录屏。
- [x] **编码与传输**：由 scrcpy 内置协议与视频流完成，独立于 Echo 的 TLS 连接通道。
- [x] **桌面端解码与渲染**：当前以独立 scrcpy 窗口呈现，随投屏状态自动启停，并在界面显示画面连接状态。
- [x] **多 App 投屏画面**：每个投屏 App 通过 `--new-display` 创建独立虚拟屏幕并在其中启动该 App（独立 scrcpy 窗口），取消投屏只关闭对应窗口；不再镜像整机主屏幕（无投屏 App 手动打开窗口时回退整机镜像）。
- [ ] **其他平台内置视频组件**：当前仓库仅包含 `vendor/scrcpy/darwin-arm64`；需在 Windows / Linux 上运行 `pnpm bundle:scrcpy` 或补充预编译 scrcpy / adb 并纳入 release 打包流程（Windows 可直接使用官方 scrcpy 发行包 + platform-tools）。
- [ ] **旋转 / 截图真实实现**：`CastStage` 顶行旋转、截图按钮目前仅 toast 占位（`stores/devices.js` 的 `runAction`），需操作真实画面并支持保存截图。
- [ ] **全屏 / 画面缩放**：按需恢复全屏按钮与窗口置顶能力（此前已从界面移除）。
- [x] **真实状态指标**：`fps` 来自 scrcpy `--print-fps` 实际编码帧率（多个投屏窗口取最高值，停止投屏清空）；`latency` 由桌面端通过 TLS 链路 `ping` / `pong` 实测往返延迟（握手后立即探测，之后每 10 秒一次，超时无响应清空）。

## P1：连接与手机端能力完善

- [x] **Android 后台保活**：新增 `EchoKeepAliveService` 前台服务（`connectedDevice` 类型 + 常驻通知，Android 13+ 请求通知权限）并持有 `WIFI_MODE_FULL_HIGH_PERF` WifiLock；scrcpy 启动投屏 App 或息屏时保持连接不断开，关闭 scrcpy 镜像窗口不影响 Echo 连接。
- [x] **应用列表实时同步**：Android 端动态注册 `PACKAGE_ADDED` / `PACKAGE_REMOVED` / `PACKAGE_REPLACED` 广播（忽略覆盖安装的中间态，300ms 防抖），重新读取应用列表并刷新界面，已连接时立即通过 `apps` 消息同步到桌面端。
- [x] **无线调试（ADB）混合在线（自动）**：Echo App 连接后桌面端自动通过内置 adb 的 `mdns services` 发现并 `adb connect` 手机无线调试地址（回退 `<IP>:5555`，15 秒节流静默重试），无需手动选择连接方式或输入地址；Echo App 退后台或断开后，若 adb 在线则设备自动转为 `via=adb` 维持在线，保留应用列表与图标缓存、投屏状态与 scrcpy 窗口；设备档案持久化并在重连 adb 时恢复；Echo App 重连继承投屏状态。首次需在手机端开启无线调试并完成一次系统配对。
- [ ] **USB 连接**：`adb` / USB 通道未实现；当前连接方式固定上报 `wifi`（scrcpy 画面已支持 USB 调试下的 adb 设备）。
- [ ] **多设备管理**：可连接并切换多台手机，但缺少多台同时投屏的独立窗口 / 卡片布局。
- [x] **已配对设备管理**：设置页「已配对设备」卡片列出已保存令牌的设备名 / 系统 / 地址，支持撤销配对（删除 `paired-devices.json` 令牌，在线设备同步断开当前会话与投屏；旧令牌再次连接需重新确认）。
- [x] **配对方式增强**：已改为电脑端弹窗确认首次配对，并移除手机端 6 位配对码与电脑/手机端手动输入 IP。
- [ ] **证书体系升级**：当前两端固定校验仓库内置自签证书；正式发布可改为每台桌面端独立生成证书并结合配对指纹校验。

## P2：工程与发布

- [x] **界面组件测试补充**：已补充 `RecentView`「重连中…」状态与恢复测试、`SettingsView` 已配对设备展示与撤销测试；`AddDeviceModal` 与 `PairRequestModal` 已覆盖。
