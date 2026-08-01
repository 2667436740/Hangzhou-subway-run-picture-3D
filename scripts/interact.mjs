/*
 * 交互测试 —— 点击站点弹卡、图例开关、搜索直达
 * 用法: node scripts/interact.mjs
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

await page.goto('http://localhost:8080/?view=downtown&debug=1', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#loading.done', { timeout: 20000 });
await page.waitForTimeout(1200);

const out = {};

// 1. 点击站点
const pos = await page.evaluate(() => {
  const M = window.__metro;
  const p = M.stationWorld.get('龙翔桥')['1'].clone();
  const sp = p.clone().project(M.camera);
  return { x: (sp.x + 1) / 2 * innerWidth, y: (-sp.y + 1) / 2 * innerHeight };
});
await page.mouse.click(pos.x, pos.y);
await page.waitForTimeout(400);
out.cardVisible = await page.locator('#station-card').isVisible();
out.cardText = await page.locator('#station-card').innerText().then(t => t.slice(0, 80)).catch(() => '');
await page.screenshot({ path: 'shots/station-card.png' });

// 2. 图例开关:关闭 6 号线
await page.click('#legend-list li[data-line="6"]');
await page.waitForTimeout(300);
out.line6Hidden = await page.evaluate(() => !window.__metro.lineGroups.get('6').visible);
out.line6TubeVisible = await page.evaluate(() => window.__metro.lineGroups.get('6').group.visible);

// 3. 搜索
await page.fill('#search', '萧山');
await page.waitForTimeout(250);
out.searchItems = await page.locator('#search-drop .item').count();
out.searchText = await page.locator('#search-drop .item').first().innerText().catch(() => '');
await page.click('#search-drop .item >> nth=0');
await page.waitForTimeout(600);
out.cardAfterSearch = await page.locator('#station-card').innerText().then(t => t.slice(0, 40)).catch(() => '');

// 4. 视角按钮
await page.click('#view-controls button[data-view="airport"]');
await page.waitForTimeout(600);
out.airportTarget = await page.evaluate(() => {
  const M = window.__metro;
  const t = M.controls.target;
  return { x: +t.x.toFixed(1), z: +t.z.toFixed(1) };
});

console.log(JSON.stringify({ ...out, errors }, null, 2));
await browser.close();
