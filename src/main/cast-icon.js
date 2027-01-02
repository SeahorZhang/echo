import { nativeImage } from 'electron';
import fs from 'node:fs';

// 投屏窗口在 macOS Dock / 应用切换器中的图标：
// 主体为正在投屏的 App 图标（按 macOS 图标网格居中留白并裁圆角），右下角叠加 Echo Logo 角标。
const ICON_SIZE = 1024;
const BODY_SIZE = 824;
const BODY_OFFSET = 100;
const BODY_RADIUS = 184;

const BADGE_SIZE = 420;
const BADGE_OFFSET = 560;

const PLATE_OFFSET = 577;
const PLATE_SIZE = 386;
const PLATE_RADIUS = 100;

const PLATE_COLOR = { r: 247, g: 248, b: 250 };

function createCanvas() {
  return new Uint8ClampedArray(ICON_SIZE * ICON_SIZE * 4);
}

function pixelInRoundedRect(x, y, rect) {
  const { x: rx, y: ry, size, radius } = rect;
  if (x < rx || y < ry || x > rx + size || y > ry + size) {
    return false;
  }
  const cx = Math.min(Math.max(x, rx + radius), rx + size - radius);
  const cy = Math.min(Math.max(y, ry + radius), ry + size - radius);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

// 4x4 超采样计算像素的圆角矩形覆盖率，让圆角边缘平滑
function roundedRectCoverage(px, py, rect) {
  const x = px;
  const y = py;
  // 快速路径：大部分像素不在边缘附近
  if (
    pixelInRoundedRect(x + 0.5, y + 0.5, rect) &&
    pixelInRoundedRect(x - 0.5, y + 0.5, rect) &&
    pixelInRoundedRect(x + 0.5, y - 0.5, rect) &&
    pixelInRoundedRect(x + 1.5, y + 0.5, rect) &&
    pixelInRoundedRect(x + 0.5, y + 1.5, rect)
  ) {
    return 1;
  }
  let hits = 0;
  for (let sy = 0; sy < 4; sy += 1) {
    for (let sx = 0; sx < 4; sx += 1) {
      const sampleX = px + (sx + 0.5) / 4;
      const sampleY = py + (sy + 0.5) / 4;
      if (pixelInRoundedRect(sampleX, sampleY, rect)) {
        hits += 1;
      }
    }
  }
  return hits / 16;
}

function blendOver(canvas, di, b, g, r, alpha) {
  if (alpha <= 0) {
    return;
  }
  const da = canvas[di + 3] / 255;
  const outA = alpha + da * (1 - alpha);
  if (outA <= 0) {
    return;
  }
  canvas[di] = Math.round((b * alpha + canvas[di] * da * (1 - alpha)) / outA);
  canvas[di + 1] = Math.round((g * alpha + canvas[di + 1] * da * (1 - alpha)) / outA);
  canvas[di + 2] = Math.round((r * alpha + canvas[di + 2] * da * (1 - alpha)) / outA);
  canvas[di + 3] = Math.round(outA * 255);
}

function toBitmap(image, size) {
  if (!image || image.isEmpty()) {
    return null;
  }
  const resized = image.resize({ width: size, height: size, quality: 'best' });
  const bitmap = resized.toBitmap();
  if (!bitmap || bitmap.length !== size * size * 4) {
    return null;
  }
  return bitmap;
}

function loadLogo(logoPath) {
  if (!logoPath) {
    return null;
  }
  try {
    const buffer = fs.readFileSync(logoPath);
    const image = nativeImage.createFromBuffer(buffer);
    return image.isEmpty() ? null : image;
  } catch {
    return null;
  }
}

function loadAppIcon(appIconDataUrl) {
  if (typeof appIconDataUrl !== 'string' || !appIconDataUrl.startsWith('data:image/')) {
    return null;
  }
  const image = nativeImage.createFromDataURL(appIconDataUrl);
  return image.isEmpty() ? null : image;
}

/**
 * 生成投屏窗口的应用图标 PNG：投屏 App 图标 + Echo Logo 角标。
 * 没有投屏 App 图标时退回 Echo Logo 本身。
 */
export function composeCastIconPng(appIconDataUrl, logoPath) {
  const logoImage = loadLogo(logoPath);
  const appIcon = loadAppIcon(appIconDataUrl);
  if (!appIcon) {
    if (!logoPath) {
      return null;
    }
    try {
      return fs.readFileSync(logoPath);
    } catch {
      return null;
    }
  }

  const appBitmap = toBitmap(appIcon, BODY_SIZE);
  if (!appBitmap) {
    if (!logoPath) {
      return null;
    }
    try {
      return fs.readFileSync(logoPath);
    } catch {
      return null;
    }
  }
  const logoBitmap = logoImage ? toBitmap(logoImage, BADGE_SIZE) : null;

  const canvas = createCanvas();

  // 主体：投屏 App 图标，居中放入 824px 图标网格并裁成圆角
  const bodyRect = {
    x: BODY_OFFSET,
    y: BODY_OFFSET,
    size: BODY_SIZE,
    radius: BODY_RADIUS,
  };
  for (let y = 0; y < BODY_SIZE; y += 1) {
    for (let x = 0; x < BODY_SIZE; x += 1) {
      const si = (y * BODY_SIZE + x) * 4;
      const alpha = appBitmap[si + 3] / 255;
      if (alpha <= 0) {
        continue;
      }
      const coverage = roundedRectCoverage(x + BODY_OFFSET, y + BODY_OFFSET, bodyRect);
      if (coverage <= 0) {
        continue;
      }
      const di = ((y + BODY_OFFSET) * ICON_SIZE + (x + BODY_OFFSET)) * 4;
      canvas[di] = appBitmap[si];
      canvas[di + 1] = appBitmap[si + 1];
      canvas[di + 2] = appBitmap[si + 2];
      canvas[di + 3] = Math.round(alpha * coverage * 255);
    }
  }

  if (logoBitmap) {
    // 白色圆角底板，让 Echo 角标在深色 / 浅色 App 图标上都清晰
    const plateRect = {
      x: PLATE_OFFSET,
      y: PLATE_OFFSET,
      size: PLATE_SIZE,
      radius: PLATE_RADIUS,
    };
    for (let y = PLATE_OFFSET; y < PLATE_OFFSET + PLATE_SIZE; y += 1) {
      for (let x = PLATE_OFFSET; x < PLATE_OFFSET + PLATE_SIZE; x += 1) {
        const coverage = roundedRectCoverage(x, y, plateRect);
        if (coverage <= 0) {
          continue;
        }
        const di = (y * ICON_SIZE + x) * 4;
        blendOver(canvas, di, PLATE_COLOR.b, PLATE_COLOR.g, PLATE_COLOR.r, coverage);
      }
    }

    // Echo Logo 角标
    for (let y = 0; y < BADGE_SIZE; y += 1) {
      for (let x = 0; x < BADGE_SIZE; x += 1) {
        const si = (y * BADGE_SIZE + x) * 4;
        const alpha = logoBitmap[si + 3] / 255;
        if (alpha <= 0) {
          continue;
        }
        const di = ((y + BADGE_OFFSET) * ICON_SIZE + (x + BADGE_OFFSET)) * 4;
        blendOver(canvas, di, logoBitmap[si], logoBitmap[si + 1], logoBitmap[si + 2], alpha);
      }
    }
  }

  const png = nativeImage
    .createFromBitmap(Buffer.from(canvas.buffer), {
      width: ICON_SIZE,
      height: ICON_SIZE,
      scaleFactor: 1,
    })
    .toPNG();
  return png && png.length ? png : null;
}
