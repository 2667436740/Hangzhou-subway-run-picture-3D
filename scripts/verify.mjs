/*
 * 交互验证脚本 —— 校验换乘枢纽、列车动画、标签
 * 用法: node scripts/verify.mjs
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require('C:/Users/陈锋雷/AppData/Roaming/npm/node_modules/playwright');

const errors = [];
const browser = await pw.chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });

await page.goto('http://localhost:8080/?view=hub&debug=1', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#loading.done', { timeout: 20000 });
await page.waitForTimeout(1500);

const report = await page.evaluate(async () => {
  const M = window.__metro;
  if (!M) return { ok: false, reason: 'window.__metro 不存在' };

  // 1. 换乘枢纽结构
  const hubCount = [...M.stationSpheres.values()].filter(s => s.pillar).length;
  const pillarExample = [...M.stationSpheres.values()].find(s => s.pillar);
  const pillarOK = hubCount > 0 && pillarExample.pillar.scale.y > 2;

  // 2. 列车是否移动
  const anyTrains = [...M.lineGroups.values()].some(lg => lg.trains.length > 0);
  const t0 = M.lineGroups.get('1').trains[0].position.clone();
  await new Promise(r => setTimeout(r, 400));
  const t1 = M.lineGroups.get('1').trains[0].position.clone();
  const trainMoves = t0.distanceTo(t1) > 0.01;

  // 3. 标签渲染(终端常显)
  const labelDivs = [...M.labelObjs.values()];
  const termVisible = labelDivs.filter(o => o.terminal).filter(o => getComputedStyle(o.div).opacity !== '0').length;

  // 4. 相机与场景健康
  const webgl = document.querySelector('#scene canvas');

  return {
    ok: true,
    hubCount,
    pillarScaleY: pillarExample ? +pillarExample.pillar.scale.y.toFixed(2) : 0,
    anyTrains,
    trainMoves,
    terminalsTotal: labelDivs.filter(o => o.terminal).length,
    terminalsVisible: termVisible,
    linesTotal: M.lineGroups.size,
    canvasPresent: !!webgl
  };
});

await page.screenshot({ path: 'shots/hub-closeup.png' });

console.log(JSON.stringify({ ...report, errors }, null, 2));
await browser.close();
