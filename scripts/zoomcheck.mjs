/*
 * 局部放大验证 —— 将支柱/列车投影到屏幕并截图检查像素
 * 用法: node scripts/zoomcheck.mjs
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require('C:/Users/陈锋雷/AppData/Roaming/npm/node_modules/playwright');

const browser = await pw.chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
page.on('pageerror', e => console.log('PAGEERROR:', e.message));

await page.goto('http://localhost:8080/?view=hub&debug=1', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#loading.done', { timeout: 20000 });
await page.waitForTimeout(1200);

const info = await page.evaluate(() => {
  const M = window.__metro;
  const cam = M.camera, w = innerWidth, h = innerHeight;
  const proj = (v) => {
    const p = v.clone().project(cam);
    return { x: (p.x + 1) / 2 * w, y: (-p.y + 1) / 2 * h, visible: p.z < 1 && p.z > -1 };
  };
  // 火车东站支柱顶端(金色核心位置)
  const hub = M.stationSpheres.get('火车东站');
  const pillarTop = hub.pillar.position.clone();
  pillarTop.y += hub.pillar.scale.y / 2; // 局部→世界
  // 支柱在组内,组位置在 (x,0,z)
  const group = hub.pillar.parent;
  pillarTop.applyMatrix4(group.matrixWorld);
  const ps = proj(pillarTop);

  // 某条线的一列列车
  const train = M.lineGroups.get('2').trains[0];
  const ts = proj(train.position);

  return {
    pillarScreen: ps,
    trainScreen: ts,
    pillarWorldY: pillarTop.y,
    hubWorldPos: { x: hub.pillar.parent.position.x, z: hub.pillar.parent.position.z },
    cameraPos: { x: cam.position.x, y: cam.position.y, z: cam.position.z }
  };
});

console.log('投影坐标:', JSON.stringify(info, null, 2));

// 在支柱顶端截取 240x240 局部放大图
if (info.pillarScreen.visible) {
  const x = Math.max(0, info.pillarScreen.x - 120);
  const y = Math.max(0, info.pillarScreen.y - 120);
  await page.screenshot({ path: 'shots/pillar-zoom.png', clip: { x, y, width: 240, height: 240 } });
}
// 在列车位置截取局部放大图
if (info.trainScreen.visible) {
  const x = Math.max(0, info.trainScreen.x - 160);
  const y = Math.max(0, info.trainScreen.y - 160);
  await page.screenshot({ path: 'shots/train-zoom.png', clip: { x, y, width: 320, height: 320 } });
}

await browser.close();
