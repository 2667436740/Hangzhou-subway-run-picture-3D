/*
 * 层级功能验证 —— 分类 / 筛选 / 层间分解 / 高度切面
 * 用法: node scripts/level.mjs
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require('C:/Users/陈锋雷/AppData/Roaming/npm/node_modules/playwright');

const browser = await pw.chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });

await page.goto('http://localhost:8080/?view=overview&debug=1', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#loading.done', { timeout: 20000 });
await page.waitForTimeout(1200);

const out = {};

// 1. 层级分类结构
out.levels = await page.evaluate(() =>
  window.__metro.LEVELS.map(lv => ({ id: lv.id, name: lv.name, lines: lv.lineIds.join(',') }))
);

// 2. 层级筛选:关闭 L1
await page.evaluate(() => window.__metro.setLevelVisible(1, false));
await page.waitForTimeout(150);
out.level1Off = await page.evaluate(() => {
  const M = window.__metro;
  return M.LEVELS[0].lineIds.every(id => !M.lineGroups.get(id).visible);
});

// 3. 层间分解:EXPLODE=2.2,重建
const beforeY = await page.evaluate(() => window.__metro.stationWorld.get('龙翔桥')['1'].y);
await page.evaluate(() => window.__metro.setExplode(2.2));
await page.waitForTimeout(300);
const after = await page.evaluate(() => {
  const M = window.__metro;
  const y = M.stationWorld.get('龙翔桥')['1'].y;
  const pillarY = M.stationSpheres.get('火车东站').pillar.scale.y;
  let meshes = 0; M.lineGroups.get('1').group.traverse(o => { if (o.isMesh) meshes++; });
  return { y, pillarY, meshes };
});
out.explode = { beforeY, afterY: after.y, pillarScaleY: after.pillarY, tubeMeshesInLine1: after.meshes };

// 4. 高度切面:窗口 [4, 11](alt 单位)
await page.evaluate(() => window.__metro.setSlice(4, 11));
await page.waitForTimeout(200);
out.slice = await page.evaluate(() => {
  const M = window.__metro;
  const ws = M.getWorldSlice();
  const mat = M.lineGroups.get('19').curves[0].mat;   // L4 深层,在窗口上方
  const matLow = M.lineGroups.get('1').curves[0].mat; // L1 浅层
  return {
    worldSlice: { low: +ws.worldLow.toFixed(2), high: +ws.worldHigh.toFixed(2) },
    altSlice: { low: ws.altLow, high: ws.altHigh },
    line19Planes: mat.clippingPlanes.length,
    line1Planes: matLow.clippingPlanes.length,
    labelAboveWindow: M.labelObjs.get('永盛路').div.style.opacity // 19号线终端,应在窗口外隐藏
  };
});
await page.screenshot({ path: 'shots/level-slice.png' });

// 5. 恢复全显示 + 贴近低斜视角分解截图(凸显纵向分层)
await page.evaluate(() => {
  const M = window.__metro;
  M.setSlice(0, 18); M.setLevelVisible(1, true);
  M.setExplode(3.4);
  M.camera.position.set(62, 54, 108);
  M.controls.target.set(0, 24, 0);
  M.controls.update();
});
await page.waitForTimeout(500);
await page.screenshot({ path: 'shots/level-explode.png' });

console.log(JSON.stringify({ ...out, errors }, null, 2));
await browser.close();
