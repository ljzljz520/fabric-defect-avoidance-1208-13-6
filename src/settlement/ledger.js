'use strict';

// Settlement ledger for inspector downgrade-to-hidden-pocket decisions.
//
// Money flow:
//   * An inspection callback (验布回传) carries piece items and the spots the
//     inspector logged (possibly misclassified). The ledger NEVER trusts the
//     reported areas: every item x spot pair is re-adjudicated piece by piece
//     through the injected polygon clipper (native batch kernel in production,
//     JS clipping reference in audits).
//   * A checked (downgrade-pocket) item with positive verified intersection
//     becomes one canonical deduction claim keyed by
//       batch | tagId | pieceRowId | spotId
//     The same physical stain split across two pieces yields TWO keys with
//     disjoint geometric shares — that is not double counting. Re-delivery of
//     the same callback or a second callback re-confirming the same claim merges
//     into the existing claim instead of appending another deduction.
//   * Splitting a parent contour into same-version child contours supersedes the
//     parent claim and opens child claims; the transition delta is booked at
//     the tag's original unit price (按原价款追差额). A genuine fabric loss
//     replaces the contour the same way with a non-partition delta.
//   * reconcileTags() re-audits every negotiation tag:
//       actualPayable = originalAmount - sum(active claim area * tag rate)

const { tagRate, tagOriginalAmount } = require('./tags');

const MONEY_EPS = 1e-9;

function round2(v) {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

function claimKey(batchNo, tagId, pieceRowId, spotId) {
  return `${batchNo || 'BATCH'}|${tagId}|${pieceRowId}|${spotId}`;
}

function asSpotList(item) {
  if (Array.isArray(item.spots) && item.spots.length) return item.spots;
  if (item.x !== undefined && item.y !== undefined && item.r !== undefined) {
    return [{ id: item.spotId || item.itemId, x: item.x, y: item.y, r: item.r }];
  }
  return [];
}

class SettlementLedger {
  constructor(options = {}) {
    this.tags = new Map((options.tags || []).map((t) => [t.tagId, t]));
    this.clipper = options.clipper || null;
    this.batchNo = options.batchNo || 'BATCH-60-TAGS';
    this.claims = new Map();       // key -> canonical active/superseded claim
    this.reports = new Map();      // reportId -> receipt (idempotent delivery)
    this.events = [];              // full audit timeline
    this.adjustments = [];         // split / loss / reverify money deltas
    this.rejections = [];          // verified zero-area misclassifications
    this._eventSeq = 0;
  }

  _event(type, payload) {
    const ev = { seq: ++this._eventSeq, type, at: new Date().toISOString(), ...payload };
    this.events.push(ev);
    return ev;
  }

  tagOf(tagId) {
    return this.tags.get(tagId) || null;
  }

  _rateFor(tagId) {
    const tag = this.tags.get(tagId);
    if (!tag) throw new Error(`台账引用了未知议价签: ${tagId}`);
    return tagRate(tag);
  }

  // Ingest one inspector callback. Synchronous because the native addon is sync.
  ingestReport(report) {
    if (!report || !report.reportId) throw new Error('验布回传缺少 reportId');
    if (this.reports.has(report.reportId)) {
      return { ...this.reports.get(report.reportId), duplicateDelivery: true };
    }

    const items = report.items || [];
    const records = [];
    const pairs = [];
    for (const item of items) {
      if (!item.outer) throw new Error(`回传 ${report.reportId} 的条目 ${item.itemId} 缺少轮廓 outer`);
      for (const spot of asSpotList(item)) {
        const recordId = `${item.itemId}#${spot.id}`;
        records.push({
          id: recordId,
          outer: item.outer,
          holes: item.holes || [],
          x: Number(spot.x),
          y: Number(spot.y),
          r: Number(spot.r),
          segments: item.segments || report.segments || 128,
        });
        pairs.push({ item, spot, recordId });
      }
    }

    if (!this.clipper) throw new Error('SettlementLedger 未注入几何裁切器 clipper');
    const rows = this.clipper.clip(records) || [];
    const areaByRecord = new Map(rows.map((r) => [r.recordId, r]));

    const receipt = {
      reportId: report.reportId,
      inspector: report.inspector || null,
      submittedAt: report.submittedAt || null,
      items: items.length,
      pairs: pairs.length,
      checkedPairs: 0,
      positiveClaims: 0,
      merged: 0,
      revisions: 0,
      rejectedZero: 0,
      newKeys: [],
    };

    for (const { item, spot, recordId } of pairs) {
      const row = areaByRecord.get(recordId);
      const area = row && Number.isFinite(row.area) ? Math.max(0, row.area) : 0;
      const checked = item.checked === true || item.decision === 'downgrade-pocket';
      if (checked) receipt.checkedPairs += 1;

      const key = claimKey(this.batchNo, item.tagId, item.pieceRowId, spot.id);

      if (area <= 1e-10) {
        receipt.rejectedZero += 1;
        const rejection = {
          reportId: report.reportId, itemId: item.itemId, tagId: item.tagId,
          pieceRowId: item.pieceRowId, spotId: spot.id, key,
          reason: 'spot-outside-contour-or-hole',
          transmitted: { x: spot.x, y: spot.y, r: spot.r },
        };
        this.rejections.push(rejection);
        this._event('verify-reject', rejection);
        // A prior active claim for the same key (corrected re-transmission that
        // now verifies zero) is revised down to zero rather than duplicated.
        const existing = this.claims.get(key);
        if (existing && existing.status === 'active') {
          this._reviseClaim(existing, 0, report.reportId, 'reverify-zero');
          receipt.revisions += 1;
        }
        continue;
      }

      if (!checked) {
        this._event('verify-only', { reportId: report.reportId, key, area });
        continue;
      }

      const rate = this._rateFor(item.tagId);
      const existing = this.claims.get(key);
      if (existing) {
        if (!existing.sources.includes(report.reportId)) existing.sources.push(report.reportId);
        if (Math.abs(existing.area - area) > 1e-6) {
          this._reviseClaim(existing, area, report.reportId, 'reverify');
          receipt.revisions += 1;
        } else {
          receipt.merged += 1;
          this._event('claim-merge', { key, reportId: report.reportId, area });
        }
        continue;
      }

      const claim = {
        key,
        tagId: item.tagId,
        supplier: (this.tags.get(item.tagId) || {}).supplier || null,
        batchNo: this.batchNo,
        pieceRowId: item.pieceRowId,
        pieceCode: item.pieceCode || null,
        contourVersion: item.contourVersion || null,
        spotId: spot.id,
        spot: { x: Number(spot.x), y: Number(spot.y), r: Number(spot.r) },
        area,
        rate,
        amountExact: area * rate,
        amountCny: round2(area * rate),
        status: 'active',
        lineage: item.lineage || null,
        sources: [report.reportId],
        createdAt: report.submittedAt || new Date().toISOString(),
      };
      this.claims.set(key, claim);
      receipt.newKeys.push(key);
      receipt.positiveClaims += 1;
      this._event('claim-open', { key, area, amountExact: claim.amountExact, reportId: report.reportId });
    }

    this.reports.set(report.reportId, receipt);
    this._event('report-ingested', { ...receipt });
    return receipt;
  }

  _reviseClaim(claim, newArea, reportId, kind) {
    const oldArea = claim.area;
    const oldAmount = claim.amountExact;
    claim.area = newArea;
    claim.amountExact = newArea * claim.rate;
    claim.amountCny = round2(claim.amountExact);
    claim.status = newArea > 1e-10 ? 'active' : 'superseded';
    const deltaAmount = claim.amountExact - oldAmount;
    const adj = {
      seq: ++this._eventSeq,
      kind: kind || 'reverify',
      key: claim.key,
      tagId: claim.tagId,
      pieceRowId: claim.pieceRowId,
      spotId: claim.spotId,
      reportId,
      oldArea,
      newArea,
      deltaArea: newArea - oldArea,
      rate: claim.rate,
      deltaAmount,
      signedDeltaCny: round2(deltaAmount),
      at: new Date().toISOString(),
    };
    this.adjustments.push(adj);
    this.events.push({ ...adj, type: 'adjustment' });
    return adj;
  }

  // Replace a parent piece contour by partition children (two hidden-pocket
  // pieces). Geometry is re-adjudicated for every affected spot; the parent
  // claim is superseded and child claims are opened at the child tags/rates.
  applySplit(split) {
    const { parentPieceRowId, parentTagId, children, spotIds, reportId = null } = split;
    const affected = [...this.claims.values()].filter(
      (c) => c.pieceRowId === parentPieceRowId && c.tagId === parentTagId &&
        c.status === 'active' && (!spotIds || spotIds.includes(c.spotId)),
    );
    if (!affected.length) throw new Error(`拆片找不到母片有效扣款: ${parentPieceRowId}`);

    const records = [];
    const plan = [];
    for (const parentClaim of affected) {
      for (const child of children) {
        const rec = {
          id: `split|${parentClaim.key}|${child.pieceRowId}|${parentClaim.spotId}`,
          outer: child.contour.outer,
          holes: child.contour.holes || [],
          x: parentClaim.spot.x,
          y: parentClaim.spot.y,
          r: parentClaim.spot.r,
          segments: split.segments || 256,
        };
        records.push(rec);
        plan.push({ parentClaim, child, recId: rec.id });
      }
    }
    const rows = this.clipper.clip(records) || [];
    const areaByRecord = new Map(rows.map((r) => [r.recordId, r]));

    const childAreasByParent = new Map(affected.map((c) => [c.key, 0]));
    const opened = [];
    for (const step of plan) {
      const row = areaByRecord.get(step.recId);
      const area = row ? row.area : 0;
      childAreasByParent.set(step.parentClaim.key, childAreasByParent.get(step.parentClaim.key) + area);

      const childRate = this._rateFor(step.child.tagId);
      const key = claimKey(this.batchNo, step.child.tagId, step.child.pieceRowId, step.parentClaim.spotId);
      const existing = this.claims.get(key);
      if (existing) {
        existing.area = area;
        existing.amountExact = area * childRate;
        existing.amountCny = round2(existing.amountExact);
        existing.rate = childRate;
        existing.status = 'active';
        if (reportId && !existing.sources.includes(reportId)) existing.sources.push(reportId);
        opened.push(existing);
        continue;
      }
      const claim = {
        key,
        tagId: step.child.tagId,
        supplier: (this.tags.get(step.child.tagId) || {}).supplier || null,
        batchNo: this.batchNo,
        pieceRowId: step.child.pieceRowId,
        pieceCode: step.child.pieceCode || step.child.code || null,
        contourVersion: step.child.version || null,
        spotId: step.parentClaim.spotId,
        spot: { ...step.parentClaim.spot },
        area,
        rate: childRate,
        amountExact: area * childRate,
        amountCny: round2(area * childRate),
        status: area > 1e-10 ? 'active' : 'superseded',
        lineage: { splitOf: parentPieceRowId, parentTagId, kind: 'partition-split' },
        sources: reportId ? [reportId] : ['split-operator'],
        createdAt: new Date().toISOString(),
      };
      this.claims.set(key, claim);
      opened.push(claim);
    }

    const deltas = [];
    for (const parentClaim of affected) {
      const childAreaSum = childAreasByParent.get(parentClaim.key);
      const childAmountSum = opened
        .filter((c) => c.lineage && c.lineage.splitOf === parentPieceRowId && c.spotId === parentClaim.spotId)
        .reduce((s, c) => s + c.amountExact, 0);
      parentClaim.status = 'superseded';
      parentClaim.supersededBy = opened
        .filter((c) => c.lineage && c.lineage.splitOf === parentPieceRowId && c.spotId === parentClaim.spotId)
        .map((c) => c.key);
      const deltaAmount = childAmountSum - parentClaim.amountExact;
      const adj = {
        seq: ++this._eventSeq,
        kind: 'split',
        parentKey: parentClaim.key,
        parentPieceRowId,
        parentTagId,
        spotId: parentClaim.spotId,
        parentArea: parentClaim.area,
        childAreaSum,
        deltaArea: childAreaSum - parentClaim.area,
        parentAmountExact: parentClaim.amountExact,
        childAmountExact: childAmountSum,
        deltaAmount,
        signedDeltaCny: round2(deltaAmount),
        conservationError: Math.abs(childAreaSum - parentClaim.area),
        at: new Date().toISOString(),
      };
      this.adjustments.push(adj);
      this.events.push({ type: 'split', ...adj });
      deltas.push(adj);
    }
    return { split: true, parentCount: affected.length, childClaims: opened.length, deltas };
  }

  // Replace a piece contour with a genuinely smaller one (fabric lost). The
  // active claim for the piece/spot is moved to the new tag/version and the
  // money difference is booked at the original negotiated rate.
  applyFabricLoss(loss) {
    const { pieceRowId, oldTagId, newTagId, contour, version, spotIds, reason = 'fabric-lost' } = loss;
    const affected = [...this.claims.values()].filter(
      (c) => c.pieceRowId === pieceRowId && c.tagId === oldTagId && c.status === 'active' &&
        (!spotIds || spotIds.includes(c.spotId)),
    );
    if (!affected.length) throw new Error(`丢布替换找不到有效扣款: ${pieceRowId}/${oldTagId}`);

    const records = affected.map((c) => ({
      id: `loss|${c.key}`,
      outer: contour.outer,
      holes: contour.holes || [],
      x: c.spot.x, y: c.spot.y, r: c.spot.r,
      segments: loss.segments || 256,
    }));
    const rows = this.clipper.clip(records) || [];
    const areaByRecord = new Map(rows.map((r) => [r.recordId, r]));

    const results = [];
    for (const c of affected) {
      const row = areaByRecord.get(`loss|${c.key}`);
      const newArea = row ? row.area : 0;
      const newRate = this._rateFor(newTagId);
      const newKey = claimKey(this.batchNo, newTagId, pieceRowId, c.spotId);
      const oldAmount = c.amountExact;

      c.status = 'superseded';
      c.supersededBy = [newKey];

      const existing = this.claims.get(newKey);
      let next;
      if (existing) {
        existing.area = newArea;
        existing.rate = newRate;
        existing.amountExact = newArea * newRate;
        existing.amountCny = round2(existing.amountExact);
        existing.status = 'active';
        next = existing;
      } else {
        next = {
          key: newKey,
          tagId: newTagId,
          supplier: (this.tags.get(newTagId) || {}).supplier || null,
          batchNo: this.batchNo,
          pieceRowId,
          pieceCode: c.pieceCode,
          contourVersion: version || null,
          spotId: c.spotId,
          spot: { ...c.spot },
          area: newArea,
          rate: newRate,
          amountExact: newArea * newRate,
          amountCny: round2(newArea * newRate),
          status: 'active',
          lineage: { lossOf: c.key, reason },
          sources: ['loss-operator'],
          createdAt: new Date().toISOString(),
        };
        this.claims.set(newKey, next);
      }

      const newAmount = next.amountExact;
      const deltaAmount = newAmount - oldAmount;
      const adj = {
        seq: ++this._eventSeq,
        kind: 'fabric-loss',
        oldKey: c.key,
        newKey,
        pieceRowId,
        oldTagId,
        newTagId,
        spotId: c.spotId,
        oldArea: c.area,
        newArea,
        deltaArea: newArea - c.area,
        rate: newRate,
        oldAmountExact: oldAmount,
        newAmountExact: newAmount,
        deltaAmount,
        signedDeltaCny: round2(deltaAmount),
        recoveredDifferenceCny: round2(Math.max(0, oldAmount - newAmount)),
        reason,
        at: new Date().toISOString(),
      };
      this.adjustments.push(adj);
      this.events.push({ type: 'fabric-loss', ...adj });
      results.push(adj);
    }
    return { loss: true, replacements: results };
  }

  activeClaims() {
    return [...this.claims.values()].filter((c) => c.status === 'active');
  }

  // Aggregate verified shares per physical spot. For disjoint cut contours the
  // sum is the stain's total contaminated share and must never exceed the
  // physical disk; a duplicate attribution would show up as an over-count.
  stainAggregate() {
    const bySpot = new Map();
    for (const c of this.activeClaims()) {
      if (!bySpot.has(c.spotId)) {
        bySpot.set(c.spotId, { spotId: c.spotId, spot: c.spot, shares: [], areaSum: 0 });
      }
      const agg = bySpot.get(c.spotId);
      agg.shares.push({ key: c.key, tagId: c.tagId, pieceRowId: c.pieceRowId, area: c.area });
      agg.areaSum += c.area;
    }
    for (const agg of bySpot.values()) {
      const diskArea = Math.PI * agg.spot.r * agg.spot.r;
      agg.diskArea = diskArea;
      agg.overDisk = agg.areaSum > diskArea + 0.1;
    }
    return [...bySpot.values()];
  }

  // Re-audit every negotiation tag against the canonical active claims.
  reconcileTags() {
    const byTag = new Map();
    for (const tag of this.tags.values()) {
      byTag.set(tag.tagId, {
        tagId: tag.tagId,
        supplier: tag.supplier,
        batchNo: tag.batchNo || null,
        styleCode: tag.styleCode || null,
        contourVersion: tag.contourVersion || null,
        rate: tagRate(tag),
        originalAmount: tagOriginalAmount(tag),
        claimCount: 0,
        deductionExact: 0,
        deductionCny: 0,
        payableExact: 0,
        payableCny: 0,
      });
    }
    const unknown = [];
    for (const c of this.activeClaims()) {
      const row = byTag.get(c.tagId);
      if (!row) { unknown.push(c.tagId); continue; }
      row.claimCount += 1;
      row.deductionExact += c.amountExact;
    }
    let totalOriginal = 0, totalDeduction = 0;
    for (const row of byTag.values()) {
      row.deductionCny = round2(row.deductionExact);
      row.payableExact = row.originalAmount - row.deductionExact;
      row.payableCny = round2(row.payableExact);
      totalOriginal += row.originalAmount;
      totalDeduction += row.deductionExact;
    }
    return {
      rows: [...byTag.values()],
      tagCount: byTag.size,
      unknownTagIds: [...new Set(unknown)],
      totalOriginalCny: round2(totalOriginal),
      totalDeductionExact: totalDeduction,
      totalDeductionCny: round2(totalDeduction),
      totalPayableCny: round2(totalOriginal - totalDeduction),
    };
  }

  // Complete compensation detail (one row per canonical deduction claim).
  exportDetails() {
    const details = this.activeClaims()
      .map((c) => ({
        key: c.key,
        tagId: c.tagId,
        supplier: c.supplier,
        batchNo: c.batchNo,
        pieceRowId: c.pieceRowId,
        pieceCode: c.pieceCode,
        contourVersion: c.contourVersion,
        spotId: c.spotId,
        spotX: c.spot.x,
        spotY: c.spot.y,
        spotRadius: c.spot.r,
        contaminatedAreaMm2: round6(c.area),
        ratePerMm2Cny: c.rate,
        deductionCny: c.amountCny,
        amountExactCny: c.amountExact,
        sources: c.sources,
        lineage: c.lineage,
      }))
      .sort((a, b) => (a.tagId === b.tagId ? a.pieceRowId.localeCompare(b.pieceRowId) || a.spotId.localeCompare(b.spotId) : a.tagId.localeCompare(b.tagId)));
    const recon = this.reconcileTags();
    return {
      batchNo: this.batchNo,
      generatedAt: new Date().toISOString(),
      tagCount: recon.tagCount,
      detailCount: details.length,
      totalDeductionCny: recon.totalDeductionCny,
      totalPayableCny: recon.totalPayableCny,
      adjustments: this.adjustments,
      rejections: this.rejections,
      details,
    };
  }
}

function round6(v) {
  return Math.round(v * 1e6) / 1e6;
}

module.exports = {
  SettlementLedger,
  claimKey,
  round2,
  asSpotList,
  MONEY_EPS,
};
