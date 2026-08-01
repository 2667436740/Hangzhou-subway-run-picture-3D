/*
 * 无头截图脚本 —— 用于视觉验证 3D 地铁图
 * 用法: node scripts/shot.mjs [name] [viewport] [waitMs]
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require('C:/Users/陈锋雷/AppData/Roaming/npm/node_modules/playwright');

const name = process.argv[2] || 'overview';
const viewport = (process.argv[3] || '1600x1000').split('x').map(Number);
const extraWait = Number(process.argv[4] || 1200);

const errors = [];
const browser = await pw.chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
});
const page = await browser.newPage({ viewport: { width: viewport[0], height: viewport[1] } });
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));

await page.goto('http://localhost:8080/', { waitUntil: 'domcontentloaded' });
// 等加载遮罩淡出
await page.waitForSelector('#loading.done', { timeout: 20000 });
await page.waitForTimeout(extraWait);

const webglOk = await page.evaluate(() => {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch { return false; }
});
const canvasInfo = await page.evaluate(() => {
  const cv = document.querySelector('#scene canvas');
  return cv ? { w: cv.width, h: cv.height } : null;
});

const out = `shots/${name}.png`;
await page.screenshot({ path: out });

console.log(JSON.stringify({ webglOk, canvasInfo, errors, screenshot: out }, null, 2));
await browser.close();
