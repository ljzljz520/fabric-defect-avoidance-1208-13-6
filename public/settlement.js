'use strict';

// Inspector workbench wiring: checkbox-driven downgrade settlement, live
// reconciliation, invariant strip, canvas visualization and JSON export.
// Geometry is adjudicated by window.ClipReference (the same independent JS
// reference used by the Node acceptance); this file only renders and books.

(function () {
  const M = window.SettlementModel;
  const $ = (id) => document.getElementById(id);
  if (!M) {
    const banner = $('banner');
    banner.style.display = 'block';
    banner.textContent = 'settlement-model.js 未加载，工作台无法运行。';
    return;
  }

  const state = {
    allTags: [],
    tagMap: new Map(),
    defs: [],
    pricedAll: [],
    checked: new Set(),
    uiMode: { bag: 'parent', lost: 'full' },
    selectedId: null,
    invariants: [],
    summary: null,
  };

  const fmtMoney = (v) => (Math.round((Number(v) || 0) * 100) / 100).toFixed(2);
  function fmtArea(v) {
    if (!v) return '0';
    if (v < 0.01) return v.toExponential(2);
    return v.toFixed(3);
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  async function loadTags() {
    try {
      const res = await fetch('../data/negotiation-tags.json', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const tags = await res.json();
      if (!Array.isArray(tags) || tags.length !== 60) throw new Error(`tags length ${tags && tags.length}`);
      state.allTags = tags;
      state.tagMap = new Map(tags.map((t) => [t.tagId, t]));
      $('tag-status').textContent = `已载入 ${tags.length} 张议价签 · 几何 ${M.SEGMENTS} 段 · 参照内核`;
    } catch (e) {
      const entries = Object.entries(M.ANCHOR_TAGS);
      state.allTags = entries.map(([tagId, t]) => ({ tagId, ...t }));
      state.tagMap = new Map(entries);
      $('tag-status').textContent = '议价签 JSON 载入失败，使用内置锚点签';
      const banner = $('banner');
      banner.style.display = 'block';
      banner.textContent = `无法载入 ../data/negotiation-tags.json（请用 node scripts/serve.js 打开本页）：${e.message}`;
    }
  }

  function visiblePriced() {
    return state.pricedAll.filter((r) => M.isVisible(r, state.uiMode));
  }

  function taskCard(r) {
    const checked = state.checked.has(r.id);
    const zero = r.area <= 1e-10;
    const badge = !checked
      ? '<span class="t-badge badge-off">未勾选</span>'
      : zero
        ? '<span class="t-badge badge-zero">核验零扣</span>'
        : '<span class="t-badge badge-pos">降等改作暗袋</span>';
    const dedExact = checked && r.area > 1e-10 ? r.area * r.rate : 0;
    const dedText = dedExact > 0 && dedExact < 0.01 ? `¥${dedExact.toFixed(4)}` : `¥${fmtMoney(dedExact)}`;
    return `
      <div class="task ${state.selectedId === r.id ? 'selected' : ''}" data-id="${r.id}">
        <input type="checkbox" ${checked ? 'checked' : ''} data-id="${r.id}" aria-label="勾选降等改作暗袋" />
        <div>
          <div class="t-label">${escapeHtml(r.label)}</div>
          <div class="t-meta">${escapeHtml(r.tagId)} · ${escapeHtml(r.supplier)} · 单价 ¥${r.rate}/mm²</div>
          <div class="t-note">${escapeHtml(r.spot.note)}</div>
          ${badge}
        </div>
        <div class="t-nums">
          <div class="t-area">${fmtArea(r.area)} mm²</div>
          <div class="t-ded">${dedText}</div>
        </div>
      </div>`;
  }

  function renderQueue() {
    const host = $('queue');
    const rows = visiblePriced();
    const groups = [];
    const byGroup = new Map();
    for (const r of rows) {
      if (!byGroup.has(r.group)) { byGroup.set(r.group, []); groups.push(r.group); }
      byGroup.get(r.group).push(r);
    }
    host.innerHTML = groups.map((g) =>
      `<div class="group-title">${escapeHtml(g)}</div>` +
      byGroup.get(g).map(taskCard).join('')).join('');
  }

  function renderSummary() {
    state.summary = M.summarize(state.pricedAll, state.checked, state.uiMode);
    const s = state.summary;
    $('summary-cards').innerHTML = `
      <div class="metric warn"><div class="k">勾选核减货款合计</div><div class="v">¥${fmtMoney(s.deductionCny)}</div></div>
      <div class="metric"><div class="k">涉及签原价款合计</div><div class="v">¥${fmtMoney(s.originalTotalCny)}</div></div>
      <div class="metric ok"><div class="k">同口径实收货款</div><div class="v">¥${fmtMoney(s.payableCny)}</div></div>
      <div class="metric"><div class="k">正扣片 / 零扣片</div><div class="v">${s.positiveChecked} / ${s.zeroRows}</div></div>`;
    $('recon-table').querySelector('tbody').innerHTML = s.tags.map((t) => `
      <tr>
        <td>${escapeHtml(t.tagId)}<div class="t-meta">${escapeHtml(t.supplier)}</div></td>
        <td class="r">${t.rows}</td>
        <td class="r">${t.areaSum.toFixed(3)}</td>
        <td class="r">${fmtMoney(t.deductionCny)}</td>
        <td class="r">${fmtMoney(t.payableCny)}</td>
      </tr>`).join('');
  }

  function renderInvariants() {
    const host = $('invariants');
    host.innerHTML = '';
    for (const c of state.invariants) {
      const chip = document.createElement('span');
      chip.className = `inv ${c.ok ? 'pass' : 'fail'}`;
      chip.title = JSON.stringify(c.detail);
      const mark = document.createElement('span');
      mark.className = 'mark';
      mark.textContent = c.ok ? '✓' : '✗';
      chip.appendChild(mark);
      chip.appendChild(document.createTextNode(c.name));
      host.appendChild(chip);
    }
  }

  function renderAllTags() {
    $('all-tags-body').innerHTML = state.allTags.map((t) => `
      <tr>
        <td>${escapeHtml(t.tagId)}</td>
        <td>${escapeHtml(t.supplier || '')}</td>
        <td class="r">${Number(t.rate).toFixed(4)}</td>
        <td class="r">${fmtMoney(t.originalAmount)}</td>
      </tr>`).join('');
  }

  // ---------------- Canvas ----------------
  const cv = $('cv');
  const ctx = cv.getContext('2d');
  const view = { scale: 1, ox: 0, oy: 0 };

  function resizeCanvas() {
    const wrap = cv.parentElement;
    const dpr = window.devicePixelRatio || 1;
    const w = wrap.clientWidth || 800;
    const h = wrap.clientHeight || 500;
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cv._cssW = w; cv._cssH = h;
  }

  function pathRing(ring, X, Y) {
    ctx.beginPath();
    for (let i = 0; i < ring.length; i += 2) {
      const px = X(ring[i]);
      const py = Y(ring[i + 1]);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }

  function drawRow(r, X, Y) {
    const selected = state.selectedId === r.id;

    pathRing(r.contour.outer, X, Y);
    ctx.fillStyle = r.checked ? 'rgba(77,163,255,0.12)' : 'rgba(154,160,168,0.06)';
    ctx.fill();

    if (r.shareRing && r.shareRing.length >= 6 && r.area > 1e-10) {
      pathRing(r.shareRing, X, Y);
      ctx.fillStyle = 'rgba(255,193,7,0.32)';
      ctx.fill();
    }

    for (const hole of r.contour.holes || []) {
      pathRing(hole, X, Y);
      ctx.fillStyle = '#14161a';
      ctx.fill();
      ctx.strokeStyle = '#3a3f47';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    pathRing(r.contour.outer, X, Y);
    ctx.strokeStyle = selected ? '#ffc107' : '#4da3ff';
    ctx.lineWidth = selected ? 2.4 : 1.4;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(X(r.spot.x), Y(r.spot.y), Math.max(2, r.spot.r * view.scale), 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,93,93,0.10)';
    ctx.fill();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = 'rgba(255,93,93,0.85)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);

    let cx = 0, cy = 0;
    const n = r.contour.outer.length / 2;
    for (let i = 0; i < r.contour.outer.length; i += 2) { cx += r.contour.outer[i]; cy += r.contour.outer[i + 1]; }
    const lx = X(cx / n), ly = Y(cy / n);
    const label = r.label.length > 16 ? `${r.label.slice(0, 16)}…` : r.label;
    ctx.font = '11px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(20,22,26,0.78)';
    ctx.fillRect(lx - tw / 2 - 5, ly - 9, tw + 10, 16);
    ctx.fillStyle = selected ? '#ffc107' : '#e8eaed';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, lx, ly + 0.5);
  }

  function drawCanvas() {
    const w = cv._cssW || cv.clientWidth;
    const h = cv._cssH || cv.clientHeight;
    ctx.clearRect(0, 0, w, h);
    const rows = state.summary ? state.summary.rows : [];
    if (!rows.length) return;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const eat = (x, y) => { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); };
    for (const r of rows) {
      for (let i = 0; i < r.contour.outer.length; i += 2) eat(r.contour.outer[i], r.contour.outer[i + 1]);
      eat(r.spot.x - r.spot.r, r.spot.y - r.spot.r);
      eat(r.spot.x + r.spot.r, r.spot.y + r.spot.r);
    }
    const pad = 58;
    const bw = Math.max(maxX - minX, 1);
    const bh = Math.max(maxY - minY, 1);
    const scale = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh);
    const ox = (w - bw * scale) / 2 - minX * scale;
    const oy = (h - bh * scale) / 2 - minY * scale;
    view.scale = scale; view.ox = ox; view.oy = oy;
    const X = (x) => ox + x * scale;
    const Y = (y) => oy + y * scale;
    for (const r of rows) drawRow(r, X, Y);
  }

  function pointInRing(x, y, ring) {
    let inside = false;
    const n = ring.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = ring[2 * i], yi = ring[2 * i + 1];
      const xj = ring[2 * j], yj = ring[2 * j + 1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function hitRow(wx, wy) {
    const rows = state.summary ? state.summary.rows : [];
    for (let i = rows.length - 1; i >= 0; --i) {
      const r = rows[i];
      if (pointInRing(wx, wy, r.contour.outer) &&
          !(r.contour.holes || []).some((h) => pointInRing(wx, wy, h))) return r;
    }
    return null;
  }

  // ---------------- Events / export ----------------
  function refresh() {
    renderQueue();
    renderSummary();
    drawCanvas();
  }

  function bindEvents() {
    $('queue').addEventListener('change', (e) => {
      const cb = e.target.closest('input[type=checkbox][data-id]');
      if (!cb) return;
      if (cb.checked) state.checked.add(cb.dataset.id);
      else state.checked.delete(cb.dataset.id);
      refresh();
    });
    $('queue').addEventListener('click', (e) => {
      if (e.target.tagName === 'INPUT') return;
      const card = e.target.closest('.task');
      if (!card) return;
      state.selectedId = state.selectedId === card.dataset.id ? null : card.dataset.id;
      renderQueue();
      drawCanvas();
    });
    document.querySelectorAll('.seg button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode;
        state.uiMode[mode] = btn.dataset.variant;
        document.querySelectorAll(`.seg button[data-mode="${mode}"]`)
          .forEach((b) => b.classList.toggle('active', b === btn));
        state.selectedId = null;
        refresh();
      });
    });
    $('reset-btn').addEventListener('click', () => {
      state.checked = M.defaultCheckedIds(state.pricedAll);
      refresh();
    });
    $('export-btn').addEventListener('click', exportDetails);

    cv.addEventListener('click', (e) => {
      const rect = cv.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const wx = (px - view.ox) / view.scale;
      const wy = (py - view.oy) / view.scale;
      const hit = hitRow(wx, wy);
      state.selectedId = hit ? hit.id : null;
      renderQueue();
      drawCanvas();
    });
    cv.addEventListener('mousemove', (e) => {
      const rect = cv.getBoundingClientRect();
      const wx = (e.clientX - rect.left - view.ox) / view.scale;
      const wy = (e.clientY - rect.top - view.oy) / view.scale;
      cv.style.cursor = hitRow(wx, wy) ? 'pointer' : 'default';
    });
    window.addEventListener('resize', () => { resizeCanvas(); drawCanvas(); });
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => { resizeCanvas(); drawCanvas(); }).observe(cv.parentElement);
    }
  }

  function buildExport() {
    const s = state.summary;
    return {
      schema: 'fab-inspector-workbench/v1',
      generatedAt: new Date().toISOString(),
      sourceTags: '/data/negotiation-tags.json',
      segments: M.SEGMENTS,
      uiMode: { ...state.uiMode },
      invariants: state.invariants,
      summary: {
        deductionCny: s.deductionCny,
        originalTotalCny: s.originalTotalCny,
        payableCny: s.payableCny,
        positiveChecked: s.positiveChecked,
        zeroRows: s.zeroRows,
      },
      tags: s.tags,
      rows: s.rows.map((r) => ({
        id: r.id, caseId: r.caseId, group: r.group, label: r.label,
        tagId: r.tagId, supplier: r.supplier, ratePerMm2Cny: r.rate,
        spotId: r.spot.id, spotX: r.spot.x, spotY: r.spot.y, spotRadius: r.spot.r,
        contaminatedAreaMm2: r.area, outerAreaMm2: r.outerArea, holeDeductionMm2: r.holeArea,
        checked: r.checked, deductionCny: r.deductionCny, decision: r.decision,
        contour: r.contour, spot: r.spot,
      })),
    };
  }

  function exportDetails() {
    const payload = buildExport();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `settlement-workbench-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  async function init() {
    await loadTags();
    state.defs = M.buildRowDefs();
    state.pricedAll = M.evaluate(state.defs, state.tagMap);
    state.invariants = M.computeInvariants(state.pricedAll);
    state.checked = M.defaultCheckedIds(state.pricedAll);
    bindEvents();
    resizeCanvas();
    renderInvariants();
    renderAllTags();
    renderQueue();
    renderSummary();
    drawCanvas();
    window.__settlement = { M, state, refresh, exportPayload: buildExport };
  }

  init();
})();
