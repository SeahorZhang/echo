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

## 目录结构

```
echo/
├── src/
│   ├── assets/
│   │   └── img/              # 图片资源目录（图标、图片等，遵循 Vue 的 src/assets 约定）
│   │       ├── icon.svg      # 应用图标矢量源文件（圆角深色底板 + 白色双屏线稿，外部透明，按 macOS 图标网格 824px 底板 / 1024 画布）
│   │       └── icon.png      # 由 icon.svg 渲染的 1024×1024 PNG，electron-builder 自动转换为 icns / ico
│   ├── main/
│   │   └── index.js          # 主进程入口：创建窗口、生命周期、外链处理
│   ├── preload/
│   │   └── index.js          # 预加载脚本：通过 contextBridge 暴露受控 API
│   └── renderer/
│       ├── index.html        # 渲染进程页面（含 CSP）
│       ├── app.css           # Tailwind CSS 入口（@import "tailwindcss"）
│       ├── styles.css        # 由 Tailwind CLI 生成的产物（勿手改）
│       └── renderer.js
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

## 常见配置说明

- **应用标识**：`electron-builder.yml` 中的 `appId`（当前为 `com.echo.desktop`），正式发布前请改为自有域名反写
- **版本号**：修改 `package.json` 的 `version`，安装包文件名会自动引用
- **代码签名**：macOS 公证与 Windows 签名需额外配置证书环境变量（如 `CSC_LINK`、`CSC_KEY_PASSWORD`、`APPLE_ID` 等），模板默认不签名，适合本地调试与内部分发
- **自动更新**：如需 `electron-updater`，需先配置 `publish` 字段并生成 `latest.yml` / `latest-mac.yml`
