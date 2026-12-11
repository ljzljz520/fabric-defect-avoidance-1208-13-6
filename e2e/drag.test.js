'use strict';

// End-to-end acceptance in a real headless Chromium.
//
// The page runs the WASM build of the same native core. A pattern piece is
// dragged with real pointer events. We then take the exact placements the page
// ended up with, run the independent reference program over the whole roll in
// Node, and reconcile the browser engine's caught spot ids and contaminated
// areas against it, spot by spot.
//
// Asserts:
//   * a real drag moved the piece (pointer pipeline works),
//   * the WASM engine's caught id set equals the reference's, item by item,
//   * per-piece contaminated area deviation <= 0.5 mm^2,
//   * no page errors.
//
// Env: PORT (default 8137), PLAYWRIGHT_PATH, LD_LIBRARY_PATH for chromium libs.

const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const { referenceSweep } = require('../reference/reference');
const M = require('../src/engine/model');

const PORT = process.env.PORT || 8137;
const BASE = `http://localhost:${PORT}`;
const AREA_TOL = 0.5;

function fail(msg) {
  console.error('FAIL: ' + msg);
  process.exitCode = 1;
}

(async () => {
  const browser = await chromium.launch({
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  await page.goto(BASE + '/public/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__fabReady === true, { timeout: 20000 });

  // Screen point inside the bodice (from its placed centroid).
  const grab = await page.evaluate(() => {
    const f = window.__fab;
    const piece = f.sample.pieces.find((p) => p.id === 'bodice');
    const pl = f.placements['bodice'];
    const geo = window.FabModel.placedGeometry(piece, pl);
    let cx = 0, cy = 0;
    const n = geo.outer.length / 2;
    for (let i = 0; i < geo.outer.length; i += 2) { cx += geo.outer[i]; cy += geo.outer[i + 1]; }
    cx /= n; cy /= n;
    const stage = document.getElementById('stage');
    const sr = stage.getBoundingClientRect();
    const roll = f.sample.roll;
    const pad = 40;
    const scale = Math.min((sr.width - pad * 2) / roll.width, (sr.height - pad * 2) / roll.height);
    const ox = (sr.width - roll.width * scale) / 2;
    const oy = (sr.height - roll.height * scale) / 2;
    return { sx: sr.x + ox + cx * scale, sy: sr.y + oy + cy * scale, scale };
  });

  // Real drag: move the piece ~60 world mm right and ~30 down.
  const dx = 60 * grab.scale, dy = 30 * grab.scale;
  await page.mouse.move(grab.sx, grab.sy);
  await page.mouse.down();
  for (let i = 1; i <= 8; ++i) {
    await page.mouse.move(grab.sx + (dx * i) / 8, grab.sy + (dy * i) / 8);
    await page.waitForTimeout(12);
  }
  await page.mouse.up();
  await page.waitForTimeout(150);

  // Collect: final placements + engine results, all from the page.
  const snap = await page.evaluate(() => {
    const f = window.__fab;
    const r = f.getResult();
    const out = {};
    for (const k in r) {
      out[k] = { area: r[k].area, ids: r[k].spots.map((s) => s.id) };
    }
    return { placements: JSON.parse(JSON.stringify(f.placements)), result: out };
  });

  const base = M.buildSampleRoll();
  const want = {};
  for (const p of base.pieces) {
    want[p.id] = { x: base.pieces.find((q) => q.id === p.id).x, y: base.pieces.find((q) => q.id === p.id).y };
  }
  const moved =
    Math.abs(snap.placements.bodice.x - want.bodice.x) > 1 ||
    Math.abs(snap.placements.bodice.y - want.bodice.y) > 1;
  if (!moved) fail('pointer drag did not move the bodice');

  // Independent reference over the *same* final placements, whole roll.
  const ref = referenceSweep(snap.placements, base);

  let maxDiff = 0;
  let maxWhere = '';
  let idsAllMatch = true;
  const rows = [];
  for (const piece of base.pieces) {
    const id = piece.id;
    const n = snap.result[id];
    const r = ref[id];
    const nset = new Set(n.ids);
    const rset = new Set(r.caughtIds);
    const sameSet = nset.size === rset.size && [...nset].every((x) => rset.has(x));
    if (!sameSet) {
      idsAllMatch = false;
      const onlyN = [...nset].filter((x) => !rset.has(x));
      const onlyR = [...rset].filter((x) => !nset.has(x));
      fail(`${id}: id set mismatch (engine-only=${onlyN}, ref-only=${onlyR})`);
    }
    const d = Math.abs(n.area - r.contaminatedArea);
    if (d > maxDiff) { maxDiff = d; maxWhere = id; }
    if (d > AREA_TOL) fail(`${id}: area diff ${d.toFixed(6)} mm^2 > ${AREA_TOL}`);
    rows.push({ id, area: n.area, refArea: r.contaminatedArea, diff: d, ids: n.ids });
  }
  if (maxDiff > AREA_TOL) fail(`max area diff ${maxDiff} mm^2 exceeds tolerance`);
  if (errors.length) fail('page errors: ' + JSON.stringify(errors));

  await page.screenshot({ path: path.join(__dirname, 'after-drag.png') });
  await browser.close();

  console.log('dragged bodice placement:', JSON.stringify(snap.placements.bodice));
  console.log('piece        engine mm^2     ref mm^2     diff mm^2   caught ids');
  for (const row of rows) {
    console.log(
      row.id.padEnd(12) +
      row.area.toFixed(4).padStart(12) +
      row.refArea.toFixed(4).padStart(13) +
      row.diff.toFixed(6).padStart(12) +
      '   ' + row.ids.join(','),
    );
  }
  console.log('');
  console.log('ids match item-by-item:', idsAllMatch);
  console.log('max area deviation:', maxDiff.toFixed(6), 'mm^2 (' + maxWhere + ')');
  console.log('page errors:', errors.length);
  console.log('OK:', moved && idsAllMatch && maxDiff <= AREA_TOL && errors.length === 0);
  if (process.exitCode === 0 && !(moved && idsAllMatch && maxDiff <= AREA_TOL && errors.length === 0)) {
    process.exitCode = 1;
  }
})().catch((e) => { console.error(e); process.exit(1); });
