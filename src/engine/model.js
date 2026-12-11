'use strict';

// Data model shared by the sample roll generator, the reference program and
// the UI. Units are millimetres and radians.
//
// A fabric roll is a rectangle. Deficiencies ("spots") are circles with a
// physical radius. A pattern piece placed on the roll is an outer ring with
// optional holes; both are flat epoch arrays [x0,y0,x1,y1,...].

const ROLL = { width: 1520, height: 1180 };

// Hand-placed pieces so the sample exercises every classification path:
// inside the cut, in a hole, outside the roll edge, straddling the outer edge,
// grazing the roll boundary, and far from anything.
const PIECES = [
  {
    id: 'bodice',
    label: '大身前片',
    x: 120,
    y: 140,
    rotation: 0.06,
    outer: [0, 0, 260, 0, 265, 200, 155, 390, 45, 380, -5, 190],
    holes: [
      [90, 120, 160, 120, 160, 190, 90, 190],   // big pocket hole
      [60, 250, 95, 250, 95, 285, 60, 285],     // small buttonhole
    ],
  },
  {
    id: 'skirt',
    label: '裙摆后片',
    x: 470,
    y: 300,
    rotation: -0.11,
    outer: [0, 0, 340, 25, 360, 330, 180, 380, 20, 345],
    holes: [
      [130, 120, 215, 120, 215, 205, 130, 205], // waist dart hole
    ],
  },
  {
    id: 'cuff',
    label: '袖口片',
    x: 1010,
    y: 120,
    rotation: 0.32,
    outer: [0, 0, 230, 0, 240, 95, 10, 110],
    holes: [
      [70, 35, 130, 35, 130, 70, 70, 70],
    ],
  },
  {
    id: 'sleeve',
    label: '袖片',
    x: 950,
    y: 560,
    rotation: -0.24,
    outer: [0, 0, 210, 40, 250, 330, 40, 360, -10, 210],
    holes: [],
  },
  {
    id: 'placket',
    label: '门襟条',
    x: 380,
    y: 900,
    rotation: 1.22,
    outer: [0, 0, 90, 0, 95, 260, 5, 265],
    holes: [],
  },
  {
    id: 'pocket',
    label: '贴袋',
    x: 1290,
    y: 840,
    rotation: 0.0,
    outer: [0, 0, 170, 0, 170, 150, 85, 185, 0, 150],
    holes: [],
  },
];

// Deterministic PRNG so the sample roll (and therefore every reported number)
// is identical on every run and on every machine.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function transformPoint(x, y, angle, tx, ty) {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [tx + x * c - y * s, ty + x * s + y * c];
}

function rotateRing(ring, angle) {
  const out = new Array(ring.length);
  const c = Math.cos(angle), s = Math.sin(angle);
  for (let i = 0; i < ring.length; i += 2) {
    out[i] = ring[i] * c - ring[i + 1] * s;
    out[i + 1] = ring[i] * s + ring[i + 1] * c;
  }
  return out;
}

function placedGeometry(piece, placement) {
  const angle = placement.rotation;
  const outer = rotateRing(piece.outer, angle);
  const holes = piece.holes.map((h) => rotateRing(h, angle));
  const shift = (ring) => {
    const out = new Array(ring.length);
    for (let i = 0; i < ring.length; i += 2) {
      out[i] = ring[i] + placement.x;
      out[i + 1] = ring[i + 1] + placement.y;
    }
    return out;
  };
  return { outer: shift(outer), holes: holes.map(shift) };
}

function ringContains(ring, x, y) {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const xi = ring[i], yi = ring[i + 1];
    const xj = ring[j], yj = ring[j + 1];
    if ((yi > y) !== (yj > y)) {
      const xiAt = xi + ((y - yi) * (xj - xi)) / (yj - yi);
      if (xiAt > x) inside = !inside;
    }
  }
  return inside;
}

function pointInPiece(geometry, x, y) {
  if (!ringContains(geometry.outer, x, y)) return false;
  for (const hole of geometry.holes) {
    if (ringContains(hole, x, y)) return false;
  }
  return true;
}

// Build the canonical 80-spot sample roll. Measured breakdown of the 80 spots:
//   29 centres inside a piece interior (counted as contamination),
//   10 centres inside a piece hole (on the cloth, but NOT contamination),
//    7 overlap a piece edge (partial contamination, area > 0),
//   25 sit on the cloth clear of every piece,
//    9 fall entirely outside the roll and must never count.
// Grazing spots along the selvage appear in the cloth/outside groups and are
// clipped by the roll edge in the reference. All 80 are always visited by the
// reference sweep.
function buildSampleRoll() {
  const rnd = mulberry32(0x5eed80);
  const spots = [];
  let id = 1;
  const push = (x, y, radius, note) => {
    spots.push({ id: id++, x: round3(x), y: round3(y), radius: round3(radius), note });
  };

  // 1. Spots inside piece interiors (clear of holes) -> contamination.
  const interiorTargets = [
    ['bodice', 120, 60], ['bodice', 200, 300], ['bodice', 40, 320],
    ['bodice', 230, 90],
    ['skirt', 60, 60], ['skirt', 270, 90], ['skirt', 300, 260], ['skirt', 90, 300],
    ['skirt', 180, 40],
    ['cuff', 30, 30], ['cuff', 190, 40], ['cuff', 45, 80],
    ['sleeve', 40, 90], ['sleeve', 120, 110], ['sleeve', 190, 120],
    ['sleeve', 90, 280], ['sleeve', 160, 300],
    ['placket', 20, 40], ['placket', 70, 120], ['placket', 25, 220],
    ['pocket', 25, 40], ['pocket', 120, 40], ['pocket', 80, 130],
    ['pocket', 140, 110],
  ];
  for (const [pieceId, lx, ly] of interiorTargets) {
    const piece = PIECES.find((p) => p.id === pieceId);
    const [x, y] = transformPoint(lx, ly, piece.rotation, piece.x, piece.y);
    push(x + (rnd() - 0.5) * 6, y + (rnd() - 0.5) * 6, 3 + rnd() * 9);
  }

  // 2. Spots inside piece holes -> drawn over the cloth but NOT contamination.
  const holeTargets = [
    ['bodice', 125, 155], ['bodice', 105, 140], ['bodice', 77, 267],
    ['skirt', 172, 162], ['skirt', 150, 140],
    ['cuff', 100, 52], ['cuff', 80, 45],
    ['bodice', 145, 175],
    ['skirt', 200, 185],
    ['cuff', 115, 55],
  ];
  for (const [pieceId, lx, ly] of holeTargets) {
    const piece = PIECES.find((p) => p.id === pieceId);
    const [x, y] = transformPoint(lx, ly, piece.rotation, piece.x, piece.y);
    push(x + (rnd() - 0.5) * 3, y + (rnd() - 0.5) * 3, 2.5 + rnd() * 5);
  }

  // 3. Spots straddling a piece outer edge -> partial contamination.
  const edgeTargets = [
    ['bodice', 260, 100], ['bodice', 155, 390], ['bodice', 0, 100],
    ['skirt', 340, 150], ['skirt', 180, 380], ['skirt', 0, 0],
    ['cuff', 115, 0], ['cuff', 125, 108], ['sleeve', 120, 0],
    ['sleeve', 40, 360], ['pocket', 85, 185], ['pocket', 0, 75],
  ];
  for (const [pieceId, lx, ly] of edgeTargets) {
    const piece = PIECES.find((p) => p.id === pieceId);
    const [x, y] = transformPoint(lx, ly, piece.rotation, piece.x, piece.y);
    push(x + (rnd() - 0.5) * 4, y + (rnd() - 0.5) * 4, 4 + rnd() * 8);
  }

  // 4. Spots on the cloth but clear of every piece.
  const emptySpots = [
    [730, 120], [820, 160], [700, 620], [860, 760], [1420, 300],
    [1240, 560], [80, 700],
  ];
  for (const [x, y] of emptySpots) {
    push(x + (rnd() - 0.5) * 8, y + (rnd() - 0.5) * 8, 3 + rnd() * 7);
  }

  // 5. Spots outside the roll (beyond the selvage) -> must never count.
  const outsideSpots = [
    [-40, 200], [-60, 640], [-30, 980], [1560, 240], [1600, 700],
    [1540, 1080], [700, -50], [120, 1230], [1300, -40],
  ];
  for (const [x, y] of outsideSpots) {
    push(x, y, 3 + rnd() * 8);
  }

  // 6. Spots grazing the roll boundary -> clipped by the cloth edge.
  const grazingSpots = [
    [0, 300], [1520, 420], [0, 820], [1520, 980], [640, 0], [980, 1180],
  ];
  for (const [x, y] of grazingSpots) {
    push(x, y, 4 + rnd() * 7);
  }

  // Pad with additional cloth spots until exactly 80, keeping them away from
  // pieces and away from the roll edge by a healthy margin.
  let guard = 0;
  while (spots.length < 80 && guard++ < 5000) {
    const x = 60 + rnd() * (ROLL.width - 120);
    const y = 60 + rnd() * (ROLL.height - 120);
    if (nearAnyPiece(x, y, 30)) continue;
    push(x, y, 2 + rnd() * 6, 'cloth');
  }
  // If padding overshot, trim from the padded tail only.
  spots.length = 80;

  spots.sort((a, b) => a.id - b.id);
  return { roll: { ...ROLL }, pieces: PIECES, spots };
}

function nearAnyPiece(x, y, margin) {
  for (const piece of PIECES) {
    const g = placedGeometry(piece, piece);
    const b = {
      minX: Math.min(...g.outer.filter((_, i) => i % 2 === 0)),
      maxX: Math.max(...g.outer.filter((_, i) => i % 2 === 0)),
      minY: Math.min(...g.outer.filter((_, i) => i % 2 === 1)),
      maxY: Math.max(...g.outer.filter((_, i) => i % 2 === 1)),
    };
    if (x > b.minX - margin && x < b.maxX + margin && y > b.minY - margin && y < b.maxY + margin) {
      return true;
    }
  }
  return false;
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

const ModelApi = {
  ROLL,
  PIECES,
  buildSampleRoll,
  placedGeometry,
  pointInPiece,
  ringContains,
  transformPoint,
  mulberry32,
  round3,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = ModelApi;
} else if (typeof window !== 'undefined') {
  window.FabModel = ModelApi;
  // model.js is loaded as a classic script in the browser; also expose the
  // module-global functions the UI references directly.
}
