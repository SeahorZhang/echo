// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

// 项目图标统一以 src/assets/img/icon.svg 为唯一矢量源，各端只引用其渲染产物
describe('项目图标统一', () => {
  it('图标渲染脚本以 icon.svg 为源生成桌面端与 Android 图标', () => {
    const script = read('scripts/render-icons.sh');
    expect(script).toContain('src/assets/img/icon.svg');
    expect(script).toContain('src/assets/img/icon.png');
    expect(script).toContain('android/res/mipmap-xxhdpi/ic_launcher.png');
    expect(script).toContain('android/res/mipmap-xxhdpi/ic_launcher_dev.png');
    expect(script).toContain('rsvg-convert');
    expect(script).toContain('src/assets/img/icon-dev.svg');
    expect(script).toContain('src/assets/img/icon-dev.png');

    const pkg = JSON.parse(read('package.json'));
    expect(pkg.scripts.icons).toBe('bash scripts/render-icons.sh');
  });

  it('桌面端侧边栏使用项目图标，不再使用占位图标', () => {
    const source = read('src/renderer/src/components/AppSidebar.vue');
    expect(source).toContain("import appIcon from '../../../assets/img/icon.svg'");
    expect(source).toContain(':src="appIcon"');
    expect(source).not.toContain('lucide:monitor-smartphone');
  });

  it('开发版沿用正式版配色并叠加黄色斜向 DEV 角标，与正式版图标区分且不进入打包图标', () => {
    const prodSvg = read('src/assets/img/icon.svg');
    const devSvg = read('src/assets/img/icon-dev.svg');
    expect(devSvg).toContain('DEV');
    expect(devSvg).not.toBe(prodSvg);
    expect(prodSvg).toContain('#111111');
    expect(devSvg).toContain('#111111');
    expect(devSvg).toContain('#FFFFFF');
    expect(devSvg).toContain('#F7C843');
    expect(devSvg).not.toContain('#1D4ED8');

    const prodPng = fs.readFileSync(path.join(root, 'src/assets/img/icon.png'));
    const devPng = fs.readFileSync(path.join(root, 'src/assets/img/icon-dev.png'));
    expect(prodPng.length).toBeGreaterThan(0);
    expect(devPng.length).toBeGreaterThan(0);
    expect(prodPng.equals(devPng)).toBe(false);

    // 主进程按运行环境选择图标：开发（未打包）用 DEV 图标，打包后的正式版用标准图标
    const main = read('src/main/index.js');
    expect(main).toContain("import iconPath from '../../src/assets/img/icon.png?asset'");
    expect(main).toContain("import devIconPath from '../../src/assets/img/icon-dev.png?asset'");
    expect(main).toContain('app.isPackaged ? iconPath : devIconPath');
    // 打包配置只使用正式版图标
    const builder = read('electron-builder.yml');
    expect(builder).not.toContain('icon-dev');
  });

  it('手机连接页引用 /icon.png，打包资源包含图标 PNG', () => {
    const page = read('src/main/connection/mobile-page.js');
    expect(page).toContain('href="/icon.png"');
    expect(page).toContain('<img class="logo" src="/icon.png" alt="" />');
    expect(page).not.toContain('>E</span>');

    const builder = read('electron-builder.yml');
    expect(builder).toContain('from: src/assets/img/icon.png');
    expect(builder).toContain('to: icon.png');
  });

  it('Android 应用图标与标题 Logo 使用项目图标资源', () => {
    const manifest = read('android/AndroidManifest.xml');
    expect(manifest).toContain('android:icon="@mipmap/ic_launcher"');

    const activity = read('android/src/com/echo/phone/MainActivity.java');
    expect(activity).toContain('logo.setImageResource(R.mipmap.ic_launcher)');
    expect(activity).not.toContain('logo.setText("E")');
  });
});
