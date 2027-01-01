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
    expect(script).toContain('rsvg-convert');

    const pkg = JSON.parse(read('package.json'));
    expect(pkg.scripts.icons).toBe('bash scripts/render-icons.sh');
  });

  it('桌面端侧边栏与设置页使用项目图标，不再使用占位图标', () => {
    for (const file of [
      'src/renderer/src/components/AppSidebar.vue',
      'src/renderer/src/components/SettingsView.vue',
    ]) {
      const source = read(file);
      expect(source).toContain("import appIcon from '../../../assets/img/icon.svg'");
      expect(source).toContain(':src="appIcon"');
      expect(source).not.toContain('lucide:monitor-smartphone');
    }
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
