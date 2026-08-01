/*
 * 杭州地铁 · 3D 运营线路图 —— 主应用
 *
 * 模块划分:
 *   1. 基础配置与投影
 *   2. 数据模型构建(站点注册 / 换乘识别)
 *   3. 场景 / 相机 / 渲染器 / 灯光
 *   4. 地面城市网格 + 钱塘江 + 西湖
 *   5. 线路管状几何
 *   6. 站点标记与换乘枢纽
 *   7. CSS2D 站点标签
 *   8. 列车运营动画
 *   9. 交互(悬停高亮 / 点击详情 / 相机飞行)
 *  10. UI 装配(图例 / 搜索 / 视角 / 自动旋转)
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { METRO_DATA } from './metro-data.js';

/* ============================================================
 * 1. 基础配置与投影
 * ============================================================ */
const CENTER = METRO_DATA.center;
const K_LAT = 400;                                   // 每纬度 → 世界单位
const K_LON = K_LAT * Math.cos(CENTER.lat * Math.PI / 180);

function llToWorld(lat, lon) {
  return new THREE.Vector3(
    (lon - CENTER.lon) * K_LON,
    0,
    -(lat - CENTER.lat) * K_LAT
  );
}

/* 共享起伏地形波 —— 让线路在三维空间内自然起伏 */
function waveY(x, z, phase) {
  return 0.9 * Math.sin((x + phase) * 0.050 + 1.2) * Math.sin(z * 0.045 + 0.7)
       + 0.7 * Math.sin((x + phase * 0.6) * 0.028 + z * 0.015 + 2.0)
       + 0.5 * Math.sin((x + phase * 1.3) * 0.090 + 0.4) * Math.cos(z * 0.070 + 0.9);
}
/* 层级分解系数(1=紧凑,>1=层级沿纵向拉开)与地面基准 */
const FLOOR_Y = 1.2;
let EXPLODE = 3.4;                                   // 默认层级分解为最高倍
let explodeDirty = false;                            // 层间分解待重建标志
let sliceAlt = { low: 0, high: 18 };                 // 切面参数(高程带单位 0~18)
let worldSlice = { low: -Infinity, high: Infinity }; // 换算后的世界坐标 Y 窗口
const clipBelow = new THREE.Plane();                 // 保留 y >= 下界
const clipAbove = new THREE.Plane();                 // 保留 y <= 上界

function lineY(line, x, z) {
  return FLOOR_Y + (line.alt - FLOOR_Y) * EXPLODE + waveY(x, z, line.phase);
}

function haversineKm(aLat, aLon, bLat, bLon) {
  const R = 6371, rad = d => d * Math.PI / 180;
  const dlat = rad(bLat - aLat), dlon = rad(bLon - aLon);
  const x = Math.sin(dlat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dlon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

/* ============================================================
 * 2. 数据模型构建
 * ============================================================ */
const lines = METRO_DATA.lines.map((l, i) => ({ ...l, phase: i * 1.7 }));

/* 层级分类:按 alt(相对地表高度示意值)归为 4 层。
   alt 越大 = 越接近地表(越高),故 L1 浅层在最上、L4 深层在最下。
   注意:非真实地下埋深数据。 */
const LEVELS = [
  { id: 1, name: 'L1 浅层', hint: '近地表', color: '#5eead4', minAlt: 11.5, maxAlt: 99, alt: { low: 11.5, high: 17 } },
  { id: 2, name: 'L2 中层', hint: '常规隧道', color: '#86efac', minAlt: 7.5, maxAlt: 11.5, alt: { low: 7.5, high: 11.5 } },
  { id: 3, name: 'L3 中深层', hint: '深层隧道', color: '#fdba74', minAlt: 4.5, maxAlt: 7.5, alt: { low: 4.5, high: 7.5 } },
  { id: 4, name: 'L4 深层', hint: '最深 / 跨江', color: '#f9a8d4', minAlt: 0, maxAlt: 4.5, alt: { low: 0, high: 4.5 } }
];
for (const line of lines) {
  line.levelId = LEVELS.find(lv => line.alt >= lv.minAlt && line.alt < lv.maxAlt).id;
  line.level = LEVELS.find(lv => lv.id === line.levelId);
}
for (const lv of LEVELS) lv.lineIds = lines.filter(l => l.levelId === lv.id).map(l => l.id);
const stationRegistry = new Map();   // 站名 → { name, pinyin, lat, lon, lines:[lineId], segments:[...] }

for (const line of lines) {
  for (const seg of line.segments) {
    for (const [name, pinyin, lat, lon] of seg.stations) {
      if (!stationRegistry.has(name)) {
        stationRegistry.set(name, { name, pinyin, lat, lon, lines: [], on: [] });
      }
      const st = stationRegistry.get(name);
      if (!st.lines.includes(line.id)) st.lines.push(line.id);
      st.on.push({ lineId: line.id, lat, lon });
    }
  }
}
const stations = [...stationRegistry.values()];

/* 每站每线路的世界坐标 */
const stationWorld = new Map();      // name → { lineId → Vector3 }
for (const st of stations) {
  const m = {};
  for (const { lineId, lat, lon } of st.on) {
    const line = lines.find(l => l.id === lineId);
    const v = llToWorld(lat, lon);
    v.y = lineY(line, v.x, v.z);
    m[lineId] = v;
  }
  stationWorld.set(st.name, m);
}

/* 换乘识别 */
const hubs = stations.filter(s => s.lines.length >= 2);

/* 相邻站点(用于信息卡) */
const neighborsOf = new Map();
for (const line of lines) {
  for (const seg of line.segments) {
    for (let i = 0; i < seg.stations.length; i++) {
      const name = seg.stations[i][0];
      if (!neighborsOf.has(name)) neighborsOf.set(name, []);
      const prev = i > 0 ? seg.stations[i - 1][0] : null;
      const next = i < seg.stations.length - 1 ? seg.stations[i + 1][0] : null;
      neighborsOf.get(name).push({ lineId: line.id, prev, next });
    }
  }
}

/* ============================================================
 * 3. 场景 / 相机 / 渲染器
 * ============================================================ */
const mount = document.getElementById('scene');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05080f);

const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.5, 4000);
camera.position.set(210, 300, 340);

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
renderer.localClippingEnabled = true;   // 高度切面依赖局部剪裁
mount.appendChild(renderer.domElement);

const labelRenderer = new CSS2DRenderer();
labelRenderer.setSize(innerWidth, innerHeight);
labelRenderer.domElement.style.position = 'absolute';
labelRenderer.domElement.style.top = '0';
labelRenderer.domElement.style.left = '0';
labelRenderer.domElement.style.pointerEvents = 'none';
mount.appendChild(labelRenderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 40;
controls.maxDistance = 900;
controls.maxPolarAngle = Math.PI * 0.495;
controls.target.set(0, 8, 0);

/* 后期合成(泛光) */
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.85, 0.55, 0.55);
composer.addPass(bloom);
composer.addPass(new OutputPass());

/* 灯光 */
scene.add(new THREE.HemisphereLight(0x8899cc, 0x0a0f1c, 0.5));
const dir1 = new THREE.DirectionalLight(0xffffff, 0.6); dir1.position.set(200, 400, 150); scene.add(dir1);
const dir2 = new THREE.DirectionalLight(0x4a6bff, 0.35); dir2.position.set(-250, 200, -200); scene.add(dir2);

/* ============================================================
 * 4. 地面城市网格 + 钱塘江 + 西湖
 * ============================================================ */
function buildCityGrid() {
  const SIZE = 2048, GRID = 18;
  const cv = document.createElement('canvas'); cv.width = cv.height = SIZE;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#0a1120'; ctx.fillRect(0, 0, SIZE, SIZE);
  // 街区网格
  ctx.strokeStyle = 'rgba(120,160,255,0.03)'; ctx.lineWidth = 1;
  for (let i = 0; i <= SIZE; i += GRID) { ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, SIZE); ctx.stroke(); ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(SIZE, i); ctx.stroke(); }
  // 主路
  ctx.strokeStyle = 'rgba(150,190,255,0.05)'; ctx.lineWidth = 2;
  for (let i = 0; i <= SIZE; i += GRID * 5) { ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, SIZE); ctx.stroke(); ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(SIZE, i); ctx.stroke(); }
  // 城区中心微光
  const g = ctx.createRadialGradient(SIZE * 0.42, SIZE * 0.46, 40, SIZE * 0.42, SIZE * 0.46, 520);
  g.addColorStop(0, 'rgba(60,100,220,0.14)'); g.addColorStop(1, 'rgba(60,100,220,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, SIZE, SIZE);

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(1500, 1500),
    new THREE.MeshStandardMaterial({ map: tex, color: 0x0d1526, roughness: 1, metalness: 0 })
  );
  plane.rotation.x = -Math.PI / 2;
  plane.position.y = -0.7;
  scene.add(plane);
}

function buildRiver() {
  const pts = [
    [30.196, 119.95], [30.192, 120.00], [30.186, 120.05], [30.183, 120.10],
    [30.186, 120.14], [30.197, 120.19], [30.205, 120.22], [30.212, 120.27],
    [30.222, 120.33], [30.240, 120.39], [30.262, 120.46], [30.285, 120.53]
  ].map(p => { const v = llToWorld(p[0], p[1]); v.y = -0.55; return v; });
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
  const mesh = new THREE.Mesh(
    new THREE.TubeGeometry(curve, 180, 1.0, 10, false),
    new THREE.MeshStandardMaterial({ color: 0x0c2f5c, emissive: 0x0a3f7a, emissiveIntensity: 0.8, roughness: 0.6 })
  );
  mesh.scale.y = 0.30;   // 压扁成河面带状
  scene.add(mesh);
}

function buildLake() {
  const c = llToWorld(30.245, 120.140);
  const lake = new THREE.Mesh(
    new THREE.CircleGeometry(7.2, 40),
    new THREE.MeshStandardMaterial({ color: 0x0d3566, emissive: 0x0d3f80, emissiveIntensity: 0.75, roughness: 0.6 })
  );
  lake.rotation.x = -Math.PI / 2;
  lake.position.set(c.x, -0.5, c.z);
  lake.scale.set(1, 1, 1.5);
  scene.add(lake);
}

buildCityGrid(); buildRiver(); buildLake();

/* ============================================================
 * 5. 线路管状几何
 * ============================================================ */
const lineGroups = new Map();   // lineId → { id, line, group, curves, mats, trains, visible }
const stationSpheres = new Map(); // name → { core, pillar, ring, perLine:{id:mesh}, lines, worldPos }

/* 生成一条线的某段管状几何。
   seg.shape 为可选拐点表 { 站点间隙索引: [[lat,lon], ...] },
   用于让线路贴合真实走廊(越江段、城区拐弯等)。 */
function makeLineSegment(line, seg) {
  const pts = [];
  for (let i = 0; i < seg.stations.length; i++) {
    const name = seg.stations[i][0];
    pts.push(stationWorld.get(name)[line.id].clone());
    if (i < seg.stations.length - 1) {
      const wps = (seg.shape && seg.shape[i]) || [];
      for (const [lat, lon] of wps) {
        const v = llToWorld(lat, lon);
        v.y = lineY(line, v.x, v.z);
        pts.push(v);
      }
    }
  }
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
  const geo = new THREE.TubeGeometry(curve, Math.max(pts.length * 8, 120), 0.26, 8, false);
  const mat = new THREE.MeshStandardMaterial({
    color: line.color, emissive: line.color, emissiveIntensity: 1.55,
    roughness: 0.35, metalness: 0.1
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.userData.lineId = line.id;
  return { curve, line, seg, mesh, mat };
}

function buildLineGeometry(line) {
  const group = new THREE.Group();
  const curves = [];
  for (const seg of line.segments) {
    const c = makeLineSegment(line, seg);
    group.add(c.mesh);
    curves.push(c);
  }
  scene.add(group);
  lineGroups.set(line.id, { id: line.id, line, group, curves, trains: [], visible: true });
}
for (const line of lines) buildLineGeometry(line);

/* 层间分解:按当前 EXPLODE 重算各站 Y 并重建全部管道 */
function rebuildLineGeometry() {
  for (const st of stations) {
    for (const { lineId } of st.on) {
      const v = stationWorld.get(st.name)[lineId];
      v.y = lineY(lines.find(l => l.id === lineId), v.x, v.z);
    }
  }
  for (const lg of lineGroups.values()) {
    for (const c of lg.curves) { lg.group.remove(c.mesh); c.mesh.geometry.dispose(); }
    lg.curves.length = 0;
    for (const seg of lg.line.segments) {
      const c = makeLineSegment(lg.line, seg);
      lg.group.add(c.mesh);
      lg.curves.push(c);
    }
  }
  rebuildTubeList();
  updateMarkers();
  updateLabels();
  applySlice();
  applyHighlight();
}

/* ============================================================
 * 6. 站点标记与换乘枢纽
 * ============================================================ */
const markerGroup = new THREE.Group();
scene.add(markerGroup);

const sphereGeo = new THREE.SphereGeometry(0.46, 20, 20);
const hubGeo = new THREE.SphereGeometry(0.95, 26, 26);
const pillarGeo = new THREE.CylinderGeometry(0.46, 0.46, 1, 16);
const ringGeo = new THREE.TorusGeometry(1.05, 0.12, 10, 32);

for (const st of stations) {
  const perLine = {};
  let minY = Infinity, maxY = -Infinity;
  for (const lineId of st.lines) {
    const p = stationWorld.get(st.name)[lineId];
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff, emissive: lines.find(l => l.id === lineId).color,
      emissiveIntensity: 1.9, roughness: 0.3, metalness: 0.05
    });
    const mesh = new THREE.Mesh(sphereGeo, mat);
    mesh.position.copy(p);
    mesh.userData = { station: st.name, lineId };
    markerGroup.add(mesh);
    perLine[lineId] = mesh;
  }

  let core = null, pillar = null, ring = null;
  if (st.lines.length >= 2) {
    const h = maxY - minY;
    pillar = new THREE.Mesh(pillarGeo, new THREE.MeshStandardMaterial({
      color: 0x5f6a80, emissive: 0x51452a, emissiveIntensity: 0.45, roughness: 0.55, metalness: 0.2
    }));
    pillar.scale.y = h + 1.0;
    pillar.position.set(0, (minY + maxY) / 2, 0);
    core = new THREE.Mesh(hubGeo, new THREE.MeshStandardMaterial({
      color: 0xfff6dd, emissive: 0xffe9a8, emissiveIntensity: 2.2, roughness: 0.25
    }));
    core.position.set(0, maxY + 0.55, 0);
    ring = new THREE.Mesh(ringGeo, new THREE.MeshStandardMaterial({
      color: 0xffe9a8, emissive: 0xffc94d, emissiveIntensity: 1.05, roughness: 0.3
    }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(0, maxY + 0.55, 0);
    const hub = new THREE.Group();
    hub.add(pillar); hub.add(core); hub.add(ring);
    hub.position.set(stationWorld.get(st.name)[st.lines[0]].x, 0, stationWorld.get(st.name)[st.lines[0]].z);
    hub.userData = { station: st.name, lines: st.lines };
    markerGroup.add(hub);
  }

  stationSpheres.set(st.name, {
    perLine, core, pillar, ring, lines: st.lines,
    worldPos: new THREE.Vector3(stationWorld.get(st.name)[st.lines[0]].x, 0, stationWorld.get(st.name)[st.lines[0]].z)
  });
}

/* 层间分解后重定位站点球体与换乘枢纽支柱 */
function updateMarkers() {
  for (const [name, sp] of stationSpheres) {
    const wp = stationWorld.get(name);
    let minY = Infinity, maxY = -Infinity;
    for (const lineId of sp.lines) {
      const p = wp[lineId];
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      sp.perLine[lineId].position.copy(p);
    }
    if (sp.pillar) {
      const h = maxY - minY;
      sp.pillar.scale.y = h + 1.0;
      sp.pillar.position.y = (minY + maxY) / 2;
      sp.core.position.y = maxY + 0.55;
      sp.ring.position.y = maxY + 0.55;
    }
  }
}

/* ============================================================
 * 7. CSS2D 站点标签
 * ============================================================ */
const labelObjs = new Map();   // name → { obj, div, hub, terminal, station, forcedHidden }
const terminalSet = new Set();
for (const line of lines) {
  for (const seg of line.segments) {
    terminalSet.add(seg.stations[0][0]);
    terminalSet.add(seg.stations[seg.stations.length - 1][0]);
  }
}

for (const st of stations) {
  const hub = st.lines.length >= 2;
  const div = document.createElement('div');
  div.className = 'st-label' + (hub ? ' hub' : '');
  div.innerHTML = `<span class="nm">${st.name}</span>` +
    st.lines.map(id => `<i class="d" style="background:${lines.find(l => l.id === id).color};box-shadow:0 0 6px ${lines.find(l => l.id === id).color}"></i>`).join('');
  const obj = new CSS2DObject(div);
  scene.add(obj);
  labelObjs.set(st.name, {
    obj, div, hub, terminal: terminalSet.has(st.name), station: st, forcedHidden: false
  });
}

/* 计算并刷新标签位置(不修改 stationWorld 源数据) */
function updateLabels() {
  for (const { station, obj, hub } of labelObjs.values()) {
    const wp = stationWorld.get(station.name);
    const anchor = wp[station.lines[0]];
    let topY = anchor.y;
    for (const lineId of station.lines) { const p = wp[lineId]; if (p.y > topY) topY = p.y; }
    obj.position.set(anchor.x, topY + (hub ? 1.7 : 1.3), anchor.z);
  }
}
updateLabels();

/* ============================================================
 * 7.5 地标标注(钱塘江 / 西湖)—— 增强地理参照
 * ============================================================ */
function buildLandmarkLabels() {
  const mk = (name, lat, lon, cls) => {
    const div = document.createElement('div');
    div.className = 'land-label ' + cls;
    div.textContent = name;
    const obj = new CSS2DObject(div);
    const p = llToWorld(lat, lon);
    p.y = 1.7;
    obj.position.copy(p);
    scene.add(obj);
  };
  mk('钱塘江', 30.208, 120.26, 'river');
  mk('西湖', 30.248, 120.140, 'lake');
}
buildLandmarkLabels();

/* ============================================================
 * 8. 列车运营动画
 * ============================================================ */
const trainGeo = new THREE.CapsuleGeometry(0.55, 1.8, 5, 12);
const up = new THREE.Vector3(0, 1, 0);

for (const line of lines) {
  const lg = lineGroups.get(line.id);
  const trailMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, emissive: line.color, emissiveIntensity: 1.05,
    transparent: true, opacity: 0.32, roughness: 0.4
  });
  lg.curves.forEach((c, segIndex) => {
    const length = c.curve.getLength();
    const count = (length > 320 || line.express) ? 2 : 1;
    const period = line.express ? 24 : Math.max(34, length / 3.6);
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff, emissive: line.color, emissiveIntensity: 3.0,
        roughness: 0.25, metalness: 0.1
      });
      const mesh = new THREE.Mesh(trainGeo, mat);
      mesh.userData = { lineId: line.id, segIndex, t: (i / count + 0.05) % 1, dir: i % 2 === 0 ? 1 : -1, period, isTrail: false };
      scene.add(mesh);
      lg.trains.push(mesh);

      // 拖尾光效
      const trail = new THREE.Mesh(trainGeo, trailMat);
      trail.userData = { ...mesh.userData, isTrail: true };
      scene.add(trail);
      lg.trains.push(trail);
    }
  });
}

/* ============================================================
 * 8.5 层级切面 —— 用剪裁平面只显示某一高度窗口内的网络
 * ============================================================ */
function applySlice() {
  const low = FLOOR_Y + (sliceAlt.low - FLOOR_Y) * EXPLODE;
  const high = FLOOR_Y + (sliceAlt.high - FLOOR_Y) * EXPLODE;
  const pad = 2.6;                                    // 容纳地形波起伏
  worldSlice = { low: low - pad, high: high + pad };
  const active = (sliceAlt.high - sliceAlt.low) < 17.5;   // 接近全开视为无切面
  clipBelow.set(new THREE.Vector3(0, 1, 0), -worldSlice.low);
  clipAbove.set(new THREE.Vector3(0, -1, 0), worldSlice.high);
  const planes = active ? [clipBelow, clipAbove] : [];
  const mats = [];
  for (const lg of lineGroups.values()) mats.push(...lg.curves.map(c => c.mat));
  for (const sp of stationSpheres.values()) {
    for (const m of Object.values(sp.perLine)) mats.push(m.material);
    if (sp.core) mats.push(sp.core.material, sp.pillar.material, sp.ring.material);
  }
  for (const lg of lineGroups.values()) for (const t of lg.trains) mats.push(t.material);
  for (const m of mats) m.clippingPlanes = planes;
}
applySlice();

/* 层级功能的外部入口(供 UI 与调试共用) */
function setExplode(v) { EXPLODE = v; explodeDirty = true; }
function setSlice(low, high) {
  sliceAlt.low = low; sliceAlt.high = high;
  document.getElementById('slice-low').value = low;
  document.getElementById('slice-high').value = high;
  applySlice();
}

/* ============================================================
 * 9. 交互
 * ============================================================ */
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let hoverLineId = null;
let hoverStation = null;
let pointerDown = null;
let pendingPick = false;

let tubeMeshes = [];
function rebuildTubeList() {
  tubeMeshes = [];
  for (const lg of lineGroups.values()) {
    lg.group.traverse(o => { if (o.isMesh && o.userData.lineId) tubeMeshes.push(o); });
  }
}
rebuildTubeList();
const sphereMeshes = [];
for (const sp of stationSpheres.values()) {
  for (const m of Object.values(sp.perLine)) sphereMeshes.push(m);
}

function applyHighlight() {
  for (const lg of lineGroups.values()) {
    let v;
    if (!lg.visible) v = 0;
    else if (hoverLineId) v = (lg.id === hoverLineId) ? 2.7 : 0.32;
    else v = 1.55;
    for (const c of lg.curves) c.mat.emissiveIntensity = v;
  }
  for (const { div, station } of labelObjs.values()) {
    let active = true;
    if (hoverLineId) {
      active = station.lines.includes(hoverLineId);
      div.classList.toggle('hl', active);
      div.classList.toggle('dim', !active);
    } else {
      div.classList.remove('hl', 'dim');
    }
  }
}

function pickObjects(mouseX, mouseY) {
  pointer.set(mouseX, mouseY);
  raycaster.setFromCamera(pointer, camera);
  // 先检测站点球体(它们悬于线路上方,应优先命中)
  const shits = raycaster.intersectObjects(sphereMeshes, false);
  if (shits.length) return { type: 'station', station: shits[0].object.userData.station, point: shits[0].point };
  const hits = raycaster.intersectObjects(tubeMeshes, false);
  if (hits.length) return { type: 'line', lineId: hits[0].object.userData.lineId, point: hits[0].point };
  return null;
}

renderer.domElement.addEventListener('pointermove', (e) => {
  pendingPick = true;
  pointer.x = (e.clientX / innerWidth) * 2 - 1;
  pointer.y = -(e.clientY / innerHeight) * 2 + 1;
  // 预更新悬浮提示位置
  const tt = document.getElementById('tooltip');
  if (!tt.classList.contains('hidden')) {
    tt.style.left = e.clientX + 14 + 'px';
    tt.style.top = e.clientY - 8 + 'px';
  }
});
renderer.domElement.addEventListener('pointerdown', (e) => { pointerDown = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', (e) => {
  const dist = pointerDown ? Math.hypot(e.clientX - pointerDown[0], e.clientY - pointerDown[1]) : 99;
  if (dist > 6) return; // 是拖动,忽略
  const hit = pickObjects((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  if (hit && hit.type === 'station') selectStation(hit.station);
  else if (hit && hit.type === 'line') selectStationByLine(hit.lineId, hit.point);
  else closeStationCard();
});

function doHoverPick() {
  if (!pendingPick) return;
  pendingPick = false;
  const hit = pickObjects(pointer.x, pointer.y);
  if (hit && hit.type === 'line') {
    if (hoverLineId !== hit.lineId) { hoverLineId = hit.lineId; hoverStation = null; applyHighlight(); }
    showTooltipForLine(hit.lineId);
  } else if (hit && hit.type === 'station') {
    if (hoverStation !== hit.station) { hoverStation = hit.station; hoverLineId = null; applyHighlight(); }
    showTooltipForStation(hit.station);
  } else {
    if (hoverLineId || hoverStation) { hoverLineId = null; hoverStation = null; applyHighlight(); }
    document.getElementById('tooltip').classList.add('hidden');
  }
}

function showTooltipForStation(name) {
  const st = stationRegistry.get(name);
  const tt = document.getElementById('tooltip');
  tt.innerHTML = `<div class="tt-name">${st.name}</div><div class="tt-pin">${st.pinyin} · ${st.lines.map(id => `${id}号线`).join(' / ')}</div>`;
  tt.classList.remove('hidden');
}
function showTooltipForLine(lineId) {
  const line = lines.find(l => l.id === lineId);
  const tt = document.getElementById('tooltip');
  const ep = line.segments[0].stations;
  tt.innerHTML = `<div class="tt-name" style="color:${line.color}">${line.name} ${line.nameEn}</div><div class="tt-pin">${ep[0][0]} ⇄ ${ep[ep.length - 1][0]}</div>`;
  tt.classList.remove('hidden');
}

/* ---------- 站点信息卡 ---------- */
const card = document.getElementById('station-card');
function selectStation(name) {
  const st = stationRegistry.get(name);
  const hub = st.lines.length >= 2;
  const rows = st.lines.map(lineId => {
    const line = lines.find(l => l.id === lineId);
    return `<div class="row" data-line="${lineId}"><span class="dot" style="background:${line.color};box-shadow:0 0 8px ${line.color}"></span><span class="ln">${line.name}</span></div>`;
  }).join('');
  const nb = (neighborsOf.get(name) || []).map(n => {
    const line = lines.find(l => l.id === n.lineId);
    const prev = n.prev ? n.prev : '—';
    const next = n.next ? n.next : '—';
    return `<div>${line.name}: ${prev} → <b>${name}</b> → ${next}</div>`;
  }).join('');
  card.innerHTML = `
    <button class="sc-close" title="关闭">✕</button>
    <div class="sc-name">${st.name} ${hub ? '<span class="tag">换乘站</span>' : ''}</div>
    <div class="sc-pinyin">${st.pinyin} · 坐标示意 ${st.lat.toFixed(3)}, ${st.lon.toFixed(3)}</div>
    <div class="sc-lines"><h3>途经线路</h3>${rows}</div>
    <div class="sc-neighbors">${nb}</div>`;
  card.classList.remove('hidden');
  card.querySelector('.sc-close').onclick = closeStationCard;
  card.querySelectorAll('.row').forEach(r => {
    r.onclick = () => { focusLine(r.dataset.line); };
  });
  // 相机飞到站点
  const top = stationWorld.get(name)[st.lines[0]];
  const best = st.lines.map(id => stationWorld.get(name)[id]).sort((a, b) => a.y - b.y).pop();
  flyTo(new THREE.Vector3(best.x, best.y + 12, best.z), best);
}
function selectStationByLine(lineId, point) {
  const line = lines.find(l => l.id === lineId);
  const seg = line.segments[0];
  // 找到线路上距点击点最近的车站
  let best = null, bestD = Infinity;
  for (const [name] of seg.stations) {
    const p = stationWorld.get(name)[lineId];
    const d = p.distanceTo(point);
    if (d < bestD) { bestD = d; best = name; }
  }
  if (best) selectStation(best);
}
function closeStationCard() { card.classList.add('hidden'); }

/* 聚焦某条线路:悬停高亮 + 相机飞行到线路中部 */
function focusLine(lineId) {
  hoverLineId = lineId; hoverStation = null; applyHighlight();
  const lg = lineGroups.get(lineId);
  if (!lg || !lg.curves.length) return;
  const curve = lg.curves[0].curve;
  const mid = curve.getPointAt(0.5);
  const tan = curve.getTangentAt(0.5);
  const look = mid.clone();
  const cam = mid.clone().add(tan.clone().multiplyScalar(30)).add(new THREE.Vector3(0, 46, 34));
  flyTo(cam, look);
}

/* ---------- 相机飞行 ---------- */
let fly = null;
function flyTo(pos, target, dur = 1.15) {
  const fromP = camera.position.clone(), fromT = controls.target.clone();
  fly = { fromP, fromT, toP: pos.clone(), toT: target.clone(), t: 0, dur };
}
function easeInOut(u) { return u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2; }
function updateFly(dt) {
  if (!fly) return;
  fly.t += dt / fly.dur;
  const u = Math.min(1, fly.t);
  const e = easeInOut(u);
  camera.position.lerpVectors(fly.fromP, fly.toP, e);
  controls.target.lerpVectors(fly.fromT, fly.toT, e);
  controls.update();
  if (u >= 1) fly = null;
}

/* ============================================================
 * 10. UI 装配
 * ============================================================ */
function buildLegend() {
  const list = document.getElementById('legend-list');
  const html = lines.map(line => {
    const ep = line.segments[0].stations;
    return `<li data-line="${line.id}">
      <input type="checkbox" checked />
      <span class="chip" style="background:${line.color};--chip-glow:${line.color}55"></span>
      <span class="lname">${line.name}</span>
      <span class="lmeta">${ep[0][0]}⇄${ep[ep.length - 1][0]}</span>
    </li>`;
  }).join('');
  list.innerHTML = html;
  list.querySelectorAll('li').forEach(li => {
    li.onclick = () => toggleLine(li.dataset.line);
  });
  document.getElementById('legend-all').onclick = () => {
    const allVisible = [...lineGroups.values()].every(lg => lg.visible);
    for (const line of lines) setLineVisible(line.id, allVisible ? false : true);
    refreshLegend();
  };
}
function refreshLegend() {
  document.querySelectorAll('#legend-list li').forEach(li => {
    const on = lineGroups.get(li.dataset.line).visible;
    li.classList.toggle('off', !on);
    li.querySelector('input').checked = on;
  });
}
function setLineVisible(lineId, on) {
  const lg = lineGroups.get(lineId);
  if (!lg) return;
  lg.visible = on;
  lg.group.visible = on;
  for (const t of lg.trains) t.visible = on;
  for (const [name, sp] of stationSpheres) {
    if (sp.lines.includes(lineId)) {
      const anyOn = sp.lines.some(id => lineGroups.get(id).visible);
      if (sp.pillar) sp.pillar.visible = anyOn;
      if (sp.core) sp.core.visible = anyOn;
      if (sp.ring) sp.ring.visible = anyOn;
      labelObjs.get(name).forcedHidden = !anyOn;
    }
    const m = sp.perLine[lineId];
    if (m) m.visible = on;
  }
  applyHighlight();
}
function toggleLine(lineId) {
  setLineVisible(lineId, !lineGroups.get(lineId).visible);
  refreshLegend();
}

buildLegend();   // 构建线路图例

/* ---------- 层级分类与切分面板 ---------- */
function allLevelLinesOn(levelId) {
  const lv = LEVELS.find(l => l.id === levelId);
  return lv.lineIds.every(id => lineGroups.get(id).visible);
}
function setLevelVisible(levelId, on) {
  const lv = LEVELS.find(l => l.id === levelId);
  for (const id of lv.lineIds) setLineVisible(id, on);
  refreshLegend();
  refreshLevels();
}
function refreshLevels() {
  document.querySelectorAll('#level-list li').forEach(li => {
    const on = allLevelLinesOn(+li.dataset.level);
    li.classList.toggle('off', !on);
    li.querySelector('input').checked = on;
  });
}
function focusLevel(levelId) {
  const lv = LEVELS.find(l => l.id === levelId);
  setSlice(lv.alt.low, lv.alt.high);
  const lg = lineGroups.get(lv.lineIds[0]);
  if (lg && lg.curves.length) {
    const mid = lg.curves[0].curve.getPointAt(0.5);
    flyTo(mid.clone().add(new THREE.Vector3(60, 42, 70)), mid, 1.2);
  }
}
function buildLevelPanel() {
  const list = document.getElementById('level-list');
  list.innerHTML = LEVELS.map(lv => `
    <li data-level="${lv.id}">
      <input type="checkbox" checked />
      <span class="lvl-chip" style="background:${lv.color};--chip-glow:${lv.color}55"></span>
      <div class="lvl-meta">
        <span class="lvl-name">${lv.name} <em>${lv.hint}</em></span>
        <span class="lvl-lines">${lv.lineIds.map(id => id + '号线').join(' · ')}</span>
      </div>
      <button class="lvl-cut" data-level="${lv.id}" title="切面聚焦该层级">✂</button>
    </li>`).join('');
  list.querySelectorAll('li').forEach(li => {
    li.onclick = (e) => {
      if (e.target.closest('.lvl-cut')) return;
      setLevelVisible(+li.dataset.level, !allLevelLinesOn(+li.dataset.level));
    };
  });
  list.querySelectorAll('.lvl-cut').forEach(btn => {
    btn.onclick = (e) => { e.stopPropagation(); focusLevel(+btn.dataset.level); };
  });
}
buildLevelPanel();

/* 层间分解滑杆 */
const explodeSlider = document.getElementById('explode');
explodeSlider.addEventListener('input', () => {
  setExplode(+explodeSlider.value);
  document.getElementById('explode-val').textContent = EXPLODE.toFixed(2) + '×';
});

/* 高度切面滑杆 */
const sliceLowEl = document.getElementById('slice-low');
const sliceHighEl = document.getElementById('slice-high');
sliceLowEl.addEventListener('input', () => {
  const low = +sliceLowEl.value;
  setSlice(low, Math.max(low, +sliceHighEl.value));
});
sliceHighEl.addEventListener('input', () => {
  const high = +sliceHighEl.value;
  setSlice(Math.min(+sliceLowEl.value, high), high);
});
document.getElementById('slice-reset').onclick = () => setSlice(0, 18);

/* 面板开关(打开时临时隐藏图例,避免重叠) */
const levelToggle = document.getElementById('level-toggle');
const levelPanel = document.getElementById('level-panel');
function setLevelPanel(open) {
  levelPanel.classList.toggle('hidden', !open);
  document.getElementById('legend').style.display = open ? 'none' : '';
  if (open) refreshLevels();
}
levelToggle.onclick = () => setLevelPanel(levelPanel.classList.contains('hidden'));
document.getElementById('lp-close').onclick = () => setLevelPanel(false);

/* 统计 */
(function computeStats() {
  let km = 0;
  for (const line of lines) {
    for (const seg of line.segments) {
      for (let i = 1; i < seg.stations.length; i++) {
        const a = seg.stations[i - 1], b = seg.stations[i];
        km += haversineKm(a[2], a[3], b[2], b[3]);
      }
    }
  }
  document.getElementById('stats-sub').textContent =
    `${METRO_DATA.name} · 已运营 ${lines.length} 条线路 · ${stations.length} 座车站 · 总里程约 ${km.toFixed(0)} 公里`;
  document.getElementById('note').textContent = `坐标与配色为示意图精度 · ${METRO_DATA.note}`;
})();

/* 搜索 */
const search = document.getElementById('search');
const drop = document.getElementById('search-drop');
search.addEventListener('input', () => {
  const q = search.value.trim();
  if (!q) { drop.classList.add('hidden'); return; }
  const hits = stations.filter(s => s.name.includes(q) || s.pinyin.toLowerCase().includes(q.toLowerCase())).slice(0, 9);
  drop.innerHTML = hits.map(s => {
    const chips = s.lines.map(id => { const l = lines.find(x => x.id === id); return `<i class="d" style="background:${l.color};box-shadow:0 0 5px ${l.color}"></i>`; }).join('');
    return `<div class="item" data-name="${s.name}"><span>${s.name}</span><span class="lines">${chips}</span></div>`;
  }).join('');
  drop.classList.remove('hidden');
});
drop.addEventListener('mousedown', (e) => {
  const it = e.target.closest('.item');
  if (it) { selectStation(it.dataset.name); search.blur(); }
});
search.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const first = drop.querySelector('.item');
    if (first) { selectStation(first.dataset.name); search.blur(); }
  }
  if (e.key === 'Escape') { drop.classList.add('hidden'); search.value = ''; }
});
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#search-wrap')) drop.classList.add('hidden');
});

/* 自动取景:临时移动真实相机,迭代调整距离让全部站点占满约 87% 的屏幕 */
function computeFitCamera() {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const st of stations) {
    for (const lineId of st.lines) {
      const p = stationWorld.get(st.name)[lineId];
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
      if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
    }
  }
  const center = new THREE.Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
  const dir = new THREE.Vector3(0.58, 0.82, 1).normalize();
  const TARGET = 0.82;   // 留 ~9% 边距,保证最边缘站点不贴边
  const tmp = new THREE.Vector3();
  let dist = 420;

  for (let iter = 0; iter < 3; iter++) {
    camera.position.copy(center).addScaledVector(dir, dist);
    camera.lookAt(center);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
    let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity, valid = 0;
    for (const st of stations) {
      for (const lineId of st.lines) {
        tmp.copy(stationWorld.get(st.name)[lineId]).project(camera);
        if (tmp.z > 1 || tmp.z < -1) continue;   // 视锥外(含背后)忽略
        if (tmp.x < a) a = tmp.x; if (tmp.x > b) b = tmp.x;
        if (tmp.y < c) c = tmp.y; if (tmp.y > d) d = tmp.y;
        valid++;
      }
    }
    if (!valid) break;
    const f = Math.max((b - a) / 2, (d - c) / 2);
    dist *= f / TARGET;
    if (Math.abs(f - TARGET) < 0.004) break;
  }
  return { pos: center.clone().addScaledVector(dir, dist), target: center.clone() };
}

/* 视角预设 */
const VIEWS = {
  overview: computeFitCamera(),
  downtown: { pos: new THREE.Vector3(120, 105, 150), target: new THREE.Vector3(-4, 8, -14) },
};
VIEWS.airport = (() => {
  const st = stationRegistry.get('萧山国际机场');
  const p = llToWorld(st.lat, st.lon); p.y = 6;
  return { pos: p.clone().add(new THREE.Vector3(70, 55, 85)), target: p };
})();
// 枢纽近景(火车东站 —— 四线换乘),用于展示 3D 支柱结构
VIEWS.hub = (() => {
  const st = stationRegistry.get('火车东站');
  const p = llToWorld(st.lat, st.lon); p.y = 10;
  return { pos: p.clone().add(new THREE.Vector3(70, 34, 88)), target: p };
})();

// 支持 ?view=overview|downtown|airport|hub 设定初始视角;未指定时用"全景适配"取景
{
  const v = new URLSearchParams(location.search).get('view');
  const targetView = (v && VIEWS[v]) ? VIEWS[v] : VIEWS.overview;
  camera.position.copy(targetView.pos);
  controls.target.copy(targetView.target);
  controls.update();
  if (!v) ensureFit();   // 默认全景:以真实相机做一次精确适配
}

/* 后校正:基于真实相机投影,把仍超出屏幕的站点按比例拉远,确保全部可见 */
function ensureFit(frac = 0.80) {
  const tmp = new THREE.Vector3();
  for (let k = 0; k < 3; k++) {
    let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity, behind = 0;
    for (const st of stations) {
      for (const lineId of st.lines) {
        tmp.copy(stationWorld.get(st.name)[lineId]).project(camera);
        if (tmp.z > 1 || tmp.z < -1) { behind = 1e9; continue; }
        if (tmp.x < a) a = tmp.x; if (tmp.x > b) b = tmp.x;
        if (tmp.y < c) c = tmp.y; if (tmp.y > d) d = tmp.y;
      }
    }
    const f = Math.max((b - a) / 2, (d - c) / 2, behind);
    if (f <= frac) break;
    const dir = new THREE.Vector3().subVectors(camera.position, controls.target).normalize();
    const dist = camera.position.distanceTo(controls.target);
    camera.position.copy(controls.target).addScaledVector(dir, dist * (f / frac));
    controls.update();
  }
}

// ?debug=1 时暴露内部状态,便于自动化验证
if (new URLSearchParams(location.search).has('debug')) {
  window.__metro = {
    camera, controls, scene, lineGroups, labelObjs, stationSpheres, stationWorld, lines,
    LEVELS, sliceAlt, worldSlice, EXPLODE,
    applySlice, rebuildLineGeometry, updateMarkers, updateLabels,
    setExplode, setSlice,
    getWorldSlice: () => ({ altLow: sliceAlt.low, altHigh: sliceAlt.high, worldLow: worldSlice.low, worldHigh: worldSlice.high }),
    allLevelLinesOn, setLevelVisible, focusLevel
  };
}

document.querySelectorAll('#view-controls button[data-view]').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('#view-controls button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const v = VIEWS[btn.dataset.view];
    flyTo(v.pos, v.target, 1.3);
  };
});
document.getElementById('btn-rotate').onclick = (e) => {
  controls.autoRotate = !controls.autoRotate;
  controls.autoRotateSpeed = 0.7;
  e.target.classList.toggle('active', controls.autoRotate);
};

/* 缩放与窗口 */
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  labelRenderer.setSize(innerWidth, innerHeight);
});

/* ============================================================
 * 动画主循环
 * ============================================================ */
const clock = new THREE.Clock();
const tempV = new THREE.Vector3();

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);

  // 列车前进
  for (const lg of lineGroups.values()) {
    if (!lg.visible) continue;
    for (const t of lg.trains) {
      const curve = lg.curves[t.userData.segIndex].curve;
      t.userData.t += t.userData.dir * dt / t.userData.period;   // 参数匀速 → 沿曲线匀速
      if (t.userData.t > 1) t.userData.t -= 1;
      if (t.userData.t < 0) t.userData.t += 1;
      const u = t.userData.t;
      const cu = t.userData.isTrail ? (((u - 0.02) % 1) + 1) % 1 : u;
      const pos = curve.getPointAt(cu, tempV);
      t.position.copy(pos);
      const tan = curve.getTangentAt(cu);
      t.quaternion.setFromUnitVectors(up, tan.normalize());
      if (t.userData.isTrail) t.scale.set(1, 3.4, 1);
    }
  }

  // 换乘枢纽脉冲
  const pulse = 1 + Math.sin(clock.elapsedTime * 2.2) * 0.12;
  for (const sp of stationSpheres.values()) {
    if (sp.core) {
      sp.core.scale.setScalar(pulse);
      sp.core.material.emissiveIntensity = 2.2 + Math.sin(clock.elapsedTime * 2.2) * 0.7;
      if (sp.ring) sp.ring.rotation.z = clock.elapsedTime * 0.6;
    }
  }

  // 层间分解重建(节流到每帧一次)
  if (explodeDirty) { explodeDirty = false; rebuildLineGeometry(); }

  // 交互拾取
  doHoverPick();
  // 标签可见性:始末站常显 / 换乘站中距 / 普通站近距 / 需在切面窗口内
  for (const { obj, div, forcedHidden, hub, terminal } of labelObjs.values()) {
    let show;
    if (forcedHidden) show = false;
    else {
      const inSlice = obj.position.y >= worldSlice.low && obj.position.y <= worldSlice.high;
      if (!inSlice) show = false;
      else if (terminal) show = true;
      else if (hub) show = camera.position.distanceTo(obj.position) < 520;
      else show = camera.position.distanceTo(obj.position) < 280;
    }
    div.style.opacity = show ? '' : '0';
    div.style.transition = 'opacity .18s';
  }

  updateFly(dt);
  controls.update();

  composer.render();
  labelRenderer.render(scene, camera);
}

/* 就绪 */
const loading = document.getElementById('loading');
setTimeout(() => { loading.classList.add('done'); }, 150);
animate();
