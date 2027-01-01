# Echo 后续待办（Roadmap）

> 更新于 2027-01-01。记录当前已完成范围之外仍需推进的工作，按优先级排列，完成一项可勾选或删除。

## 已完成（作为基线）

- 桌面端：连接服务（TCP 53621 / 53620、UDP 53622 发现、HTTP 53623 手机端网页）、设备会话与心跳、投屏指令下发与回报、最近投屏、真实应用与图标显示。
- 手机端（仅 Android）：Android 原生 App（`android/`，读取真实已安装应用与图标，UDP 自动发现 + 主动外连 + 监听 53620 供电脑重连）；手机端网页仅用于下载 Android App 与展示信息。
- 界面：App 列表选择与多 App 投屏胶囊、仅 App 列表内部滚动、顶行只显示实际连接方式、设置页文案已同步。
- 工程：Vitest 自动化测试（`pnpm test`，覆盖协议、连接服务、store、组件、版本脚本与协议文档同步）；Android APK 支持 release keystore 签名；版本号统一脚本与发布 tag 校验；Android App 显示版本号并检查更新；GitHub Actions 构建并上传 release 签名 APK；设备状态增量推送；App 支持按包名搜索。
- 细节：手机端网页下载 Android App 卡片按 UA 仅 Android 显示；Android 电量读取增加 `BatteryManager` 兜底；最近投屏与待恢复投屏统一按稳定设备 ID 匹配与去重；项目图标统一以 `src/assets/img/icon.svg` 为矢量源。

## P0：投屏核心（下一步主体）

- [ ] **视频流技术选型**：在 WebRTC、自研 H.264 over TCP、scrcpy/adb 思路之间定案，并写入文档。
- [ ] **Android 画面采集**：`MediaProjection` 申请录屏授权 + 前台服务通知（Android 10 需前台服务类型说明）。
- [ ] **编码与传输**：`MediaCodec` H.264 编码 / WebRTC 推流，定义与现有连接通道的复用方式（同一 TCP/WS 或独立端口）。
- [ ] **桌面端解码与渲染**：Electron 侧渲染画面（WebRTC `<video>` 或 WebCodecs + Canvas），增加投屏画面区域。
- [ ] **多 App 投屏画面**：当前同一手机可同时「投屏」多个 App，但只有一个手机屏幕；需确定多 App 画面如何布局（分屏 / 独立窗口 / 卡片）。
- [ ] **旋转 / 截图真实实现**：`CastStage` 顶行旋转、截图按钮目前仅 toast 占位（`stores/devices.js` 的 `runAction`），需操作真实画面并支持保存截图。
- [ ] **全屏 / 画面缩放**：按需恢复全屏按钮与窗口置顶能力（此前已从界面移除）。
- [ ] **真实状态指标**：`fps`、延迟目前为固定值 / ping 往返估算，替换为实际编码帧率与端到端延迟。

## P1：连接与手机端能力完善

- [ ] **Android 后台保活**：切后台 / 锁屏会被系统限制，需前台服务 + 通知；回到前台自动恢复采集。
- [ ] **应用列表实时同步**：监听安装 / 卸载广播，新装或卸载 App 后无需重开 App 即同步；当前只在启动时读取一次。
- [x] **图标传输优化**：`hello` / `apps` 仅上报 App 元数据与 `iconVersion`，桌面端按设备持久化缓存到 `userData/icon-cache.json`，仅对缺失 / 版本变化的 App 发送 `icon-request`；手机端懒加载图标并缓存到 `cacheDir/icons`（内存 + 磁盘、清理过期缓存），通过 `icon-data` 分批返回（≤20 个 / 200KB），桌面端增量推送 `connection:icons`，渲染层按设备合并。
- [x] **鉴权与安全**：桌面端每次启动生成 6 位配对码并显示在「添加手机」弹窗（不暴露在 `/api/info`）；手机首次连接输入配对码后桌面端签发 48 位会话令牌并双方持久化（`paired-devices.json` / `SharedPreferences`），后续免配对码；同一 IP 连续失败 10 次锁定 5 分钟；TCP `53621` / `53620` 改用 TLS 1.2+ 并固定校验内置自签证书（`src/main/connection/tls`、Android `assets/echo-tls.*`）。
- [ ] **USB 连接**：`adb` / USB 通道未实现；当前连接方式固定上报 `wifi`。
- [ ] **多设备管理**：可连接并切换多台手机，但缺少多台同时投屏的独立窗口 / 卡片布局。
- [x] **最近投屏按设备 ID 去重**：`state.recent` 与 `pendingCast` 统一改用稳定设备 ID（Android 为 `android-<ANDROID_ID>`）：同名不同设备分别记录，同一设备改名后仍能匹配并自动恢复投屏。
- [x] **手机端网页改为仅下载 App 与展示信息**：移除网页端 WebSocket `/ws` 会话与 `ws` 依赖，页面仅展示电脑端 / 手机端版本、安装包大小、本页与投屏服务地址、使用步骤，并提供 Android App 下载；二维码仍指向该页。
- [x] **重连体验**：Android 断线后按 1s / 2s / 4s / 8s / 16s / 30s 指数退避重连并在状态卡片显示「N 秒后重连（第 N 次）」，配对期间暂停自动重连；桌面端「最近投屏 → 重新投屏」显示「重连中…」禁用态，设备上线 / 收到 `connection:error` 清除，8 秒超时提示。
- [x] **Android 兼容性**：Android 持有 `MulticastLock` 并每 3 秒向全局 / 子网广播地址发送 `echo-phone`（电脑端可在局域网发现列表看到手机并主动连入，保留手动 IP 兜底）；桌面端 `echo-host` 同时发往全局与各网卡子网广播地址；Manifest 放开横竖屏并通过 `configChanges` 重建界面保持连接，横屏两栏布局，使用 `WindowInsets` + `DisplayCutout` 适配状态栏 / 导航栏 / 刘海屏。

## P2：工程与发布

- [x] **自动化测试**：已接入 Vitest + happy-dom + `@vue/test-utils`，`pnpm test` 覆盖协议编解码（`protocol.js`）、协议文档同步（`protocol-docs.test.js`）、连接服务集成（`manager.js`，含 TLS、配对码 / 令牌鉴权、图标按需传输与本地缓存、HTTP / UDP / 投屏指令 / 状态增量推送）、store 交互（`stores/devices.js`）、关键组件（`CastStage`、`AppPicker`）、版本脚本与图标统一（`icons.test.js`）。
- [x] **CI 构建 Android APK**：`.github/workflows/release.yml` 新增 `android` job（JDK 17 + Android SDK 34，`ECHO_APK_KEYSTORE_BASE64` / 密码 / 别名 Secrets，`ECHO_APK_REQUIRE_RELEASE=1` 构建 release 签名 APK 并上传 `android-apk` artifact）；桌面端 `release` job 依赖它并用其替换仓库内调试签名 APK（随 `extraResources` 打包）；新增 `upload-apk` job 在所有平台发布后把 `EchoPhone-<version>.apk` 上传为 Release 资产。
- [x] **APK 正式签名**：`android/build.sh` 支持 `ECHO_APK_KEYSTORE` / `ECHO_APK_KEYSTORE_PASSWORD` / `ECHO_APK_KEY_ALIAS` / `ECHO_APK_KEY_PASSWORD` 环境变量进行 release 签名，未配置时回退本地调试签名并提示；`ECHO_APK_REQUIRE_RELEASE=1` 可强制要求正式签名；keystore 已加入 `.gitignore`，密钥管理说明见 README。待发布前生成并备份正式 keystore，并在仓库 Secrets 中配置 `ECHO_APK_KEYSTORE_BASE64` 等项。
- [x] **版本号统一**：新增 `scripts/version.mjs`（`pnpm version:check` / `version:set` / `version:bump`）统一维护 `package.json`、`AndroidManifest.xml`（`versionName`，`versionCode` 自动递增）与 git tag；当前统一为 `0.2.0`，`release.yml` 在构建前校验 tag 与版本一致；Android App 标题显示版本号，连接后根据 `welcome.apkVersion` 提示新版本并可点击下载更新。
- [x] **协议文档同步**：`protocol.js` 顶部注释补全全部消息字段与 UDP 发现消息；README 协议表同步（`hello` / `welcome` / `ping` / `pong` / `status` / `device` / `apps` / `cast-request` / `cast-started` / `cast-stopped` / `echo-host` / `echo-phone`）；新增 `tests/protocol-docs.test.js` 自动比对 `manager.js`、Android `MainActivity.java`、`mock-phone.mjs` 引用的消息类型与注释、README 表格是否一致。
- [x] **性能**：`status` 状态消息改为增量通道：`manager.js` 只收集发生变化的 `battery` / `resolution` / `fps` / `latency` 字段，经 `connection:status` 推送（无变化不推送）；preload 暴露 `onStatus`，store 仅更新对应设备字段，不再每 5 秒全量下发设备列表或重建 141 个 App 对象；`device` / `apps` / 连接与投屏状态仍走 `connection:devices`。
- [x] **搜索增强**：`filteredApps` 同时匹配 App 名称、包名（`app.id`）与分类，忽略大小写；`AppPicker` 占位文案更新为「搜索 App 名称或包名」，并补充 store 与组件测试。
- [ ] **推送远端**：本地 `main` 可能领先 `origin/main`，合并前记得 `git push`。

## 已知小问题（可随手修）

- [x] 手机端网页的「下载 Android App」卡片在非 Android 设备上也会显示，可按 UA 隐藏：下载卡片增加 `id="downloadCard"`，按 `detectOs()`（UA）仅 Android 显示并提示改用 Android 手机扫码。
- [x] 部分设备电量通过 sticky `BATTERY_CHANGED` 广播读取可能为 0，需兜底 `BatteryManager`：`readBattery()` 在广播值 ≤ 0 时改用 `BatteryManager.BATTERY_PROPERTY_CAPACITY` 读取。
- [x] 最近投屏记录按名称匹配 `pendingCast` 自动恢复投屏，设备改名后无法匹配，建议统一改用设备 ID：`recordRecent` / `reconnect` / `syncDevices` 与 `RecentView` key 均已改用设备 ID。
- [x] 手机端网页不再作为免安装投屏客户端：已移除 WebSocket 会话，网页只用于下载 Android App 与展示信息，不会与原生 App 同时产生两台设备。
