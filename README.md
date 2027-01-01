# Echo

Echo 是一款将手机 App 画面投屏到电脑的桌面软件，基于 Electron 构建，支持 macOS、Windows 与 Linux。

## 项目简介

Echo 的目标是让手机上的 App 画面实时、清晰地呈现在电脑上：手机端发起投屏后，电脑端以独立窗口显示画面，便于演示、办公、直播或在大屏上操作手机应用。

> 当前仓库处于初始化阶段，已完成桌面端工程骨架、构建打包、界面样式与图标配置；投屏核心功能尚未接入。

### 规划中的能力

- 手机与电脑在同一局域网内自动发现并建立连接
- 实时投屏画面显示，支持窗口缩放、全屏与置顶
- 多设备连接与切换
- 画面截图与录制
- 深色 / 浅色界面主题自适应

## 技术栈

| 类别     | 选型                                               |
| -------- | -------------------------------------------------- |
| 桌面框架 | Electron 45                                        |
| 应用打包 | electron-builder 26（dmg / nsis / AppImage / deb） |
| 自动更新 | electron-updater 6（GitHub Releases 发布源）       |
| 样式方案 | Tailwind CSS v4（@tailwindcss/cli 编译）           |
| 代码规范 | Prettier 3 + prettier-plugin-tailwindcss           |
| 包管理   | pnpm                                               |

## 环境要求

- Node.js 20 及以上（当前验证版本：v22）
- pnpm 9 及以上

## 快速开始

```bash
pnpm install       # 安装依赖（postinstall 会执行 electron-builder install-app-deps）
pnpm start         # 启动开发模式，直接运行 Electron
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
│   │   └── updater.js        # 自动更新：electron-updater 检查 / 下载 / 安装与状态推送
│   ├── preload/
│   │   └── index.js          # 预加载脚本：通过 contextBridge 暴露受控 API
│   └── renderer/
│       ├── index.html        # 渲染进程页面（含 CSP）
│       ├── app.css           # Tailwind CSS 入口（@import "tailwindcss"）
│       ├── styles.css        # 由 Tailwind CLI 生成的产物（勿手改）
│       └── renderer.js
├── build/
│   ├── after-pack.mjs        # afterPack 钩子：未配置证书时为 macOS 产物补整包 ad-hoc 签名
│   └── entitlements.mac.plist # hardened runtime 所需的 entitlements
├── electron-builder.yml      # 打包配置（macOS / Windows / Linux）
├── .prettierrc.json          # Prettier 配置（含 prettier-plugin-tailwindcss）
├── .prettierignore
├── package.json
└── .gitignore
```

## 样式与格式化

- **Tailwind CSS v4**：在 `src/renderer/app.css` 中编写 `@import "tailwindcss"` 与自定义样式，通过 `@tailwindcss/cli` 编译为 `src/renderer/styles.css`。`pnpm start`、`pnpm dev` 及所有打包命令都会先自动执行 `css:build`。
- **开发时监听**：`pnpm css:watch` 持续编译样式；另开终端执行 `pnpm dev` 即可。
- **Prettier**：`pnpm format` 格式化全项目，`pnpm format:check` 仅校验。`prettier-plugin-tailwindcss` 会按 Tailwind 推荐的类名顺序自动排序，并读取 `tailwindStylesheet` 指向的入口以识别自定义工具类。
- **深色模式**：Tailwind v4 默认使用 `prefers-color-scheme` 媒体查询，模板已使用 `dark:` 变体适配系统主题；如需手动切换，可在 `app.css` 中启用 `@custom-variant dark`。

| 命令                | 说明                                    |
| ------------------- | --------------------------------------- |
| `pnpm css:build`    | 编译并压缩 Tailwind 样式到 `styles.css` |
| `pnpm css:watch`    | 监听源文件变化并实时编译                |
| `pnpm format`       | 使用 Prettier 格式化项目（含类名排序）  |
| `pnpm format:check` | 检查格式是否符合规范                    |

## 打包

| 命令              | 说明                                                                 |
| ----------------- | -------------------------------------------------------------------- |
| `pnpm pack`       | 仅生成未压缩的应用目录（`dist/mac-arm64/` 等），用于快速验证打包结果 |
| `pnpm dist`       | 按当前操作系统生成安装包                                             |
| `pnpm dist:mac`   | 生成 macOS 产物（dmg + zip）                                         |
| `pnpm dist:win`   | 生成 Windows 产物（NSIS 安装包，建议在 Windows 上执行或使用 Wine）   |
| `pnpm dist:linux` | 生成 Linux 产物（AppImage + deb）                                    |

产物默认输出到 `dist/`。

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
