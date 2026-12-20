// ============================================================================
//  map.js  -  Dust 2 inspired arena: geometry data, colliders, physics,
//             spawn points, bot waypoint graph and Three.js mesh builder.
//  The data/physics half is pure JS (no DOM, no THREE) so the Node server can
//  import this very same file for authoritative hit validation and bot AI.
// ============================================================================

export const CELL = 5;
export const GRID_N = 28;
export const HALF = 70;
export const WALL_H = 8;
export const PLAT_H = 1.5;
export const ROOF_Y = 5;

export const PLAYER_R = 0.4;
export const STAND_H = 1.8;
export const CROUCH_H = 1.2;
export const EYE_STAND = 1.7;
export const EYE_CROUCH = 1.1;
export const STEP = 0.6;
export const GRAVITY = 26;
export const JUMP_V = 7.6;

// Legend: # wall | . floor | T covered tunnel | a/b/c/p raised stone (1.5) | W window wall
export const GRID = [
  "############################",
  "##bb...#.......#####aaaaaaa#",
  "##bb...#............aaaaaaa#",
  "##bb...W............aaaaaaa#",
  "##.....#.......#####aaaaaaa#",
  "##.....#####..#####caaaaaaa#",
  "##.....#####.......caaaaaaa#",
  "####TT######.......c##..####",
  "####TT######.......c##..####",
  "####TT######........##..####",
  "####TT######........##..####",
  "####TTTTTTTT........##..####",
  "####TTTTTTTT........##...p##",
  "####TT#######..#######...p##",
  "####TT#######..#######...p##",
  "####TT#######..#######..####",
  "####TT#######..#######..####",
  "##......#####..#######..####",
  "##......#####...........####",
  "##......#####..#######..####",
  "##......#####..#######..####",
  "##......#####..#######..####",
  "##......#####..#######..####",
  "##......................####",
  "##......................####",
  "##..................########",
  "##..................########",
  "############################",
];

export const cx = (c) => -HALF + CELL * c; // cell coordinate -> world x/z

// ----------------------------------------------------------------------------
//  Build static collider data
// ----------------------------------------------------------------------------
const boxes = [];
const ramps = [];
const decor = [];
const graffiti = [];

function addBox(x0, y0, z0, x1, y1, z1, tex, opt = {}) {
  boxes.push({
    x0: Math.min(x0, x1), y0, z0: Math.min(z0, z1),
    x1: Math.max(x0, x1), y1, z1: Math.max(z0, z1),
    tex, top: opt.top || tex, kind: opt.kind || "stone", fit: !!opt.fit,
  });
}
function boxC(c0, r0, c1, r1, h, tex, y0 = 0, opt = {}) {
  addBox(cx(c0), y0, cx(r0), cx(c1), y0 + h, cx(r1), tex, opt);
}
function crate(c, r, s = 2, y0 = 0, h = s) {
  const x = cx(c), z = cx(r);
  addBox(x - s / 2, y0, z - s / 2, x + s / 2, y0 + h, z + s / 2, "crate", { kind: "wood", fit: true });
}
function pillar(c, r, s, h, tex = "concrete") {
  const x = cx(c), z = cx(r);
  addBox(x - s / 2, 0, z - s / 2, x + s / 2, h, z + s / 2, tex, {});
}
function arch(cA, cB, r) {
  // archway across a tunnel: two posts + a beam
  const z = cx(r), x0 = cx(cA), x1 = cx(cB);
  addBox(x0, 0, z - 0.5, x0 + 0.9, 3.7, z + 0.5, "concrete");
  addBox(x1 - 0.9, 0, z - 0.5, x1, 3.7, z + 0.5, "concrete");
  addBox(x0, 3.7, z - 0.5, x1, 5, z + 0.5, "concrete");
}

(function buildStatic() {
  const at = (c, r) => (c < 0 || r < 0 || c >= GRID_N || r >= GRID_N ? "#" : GRID[r][c]);

  // generic rectangle merge of cells selected by key(c,r) -> string | null
  function mergeCells(keyFn, emit) {
    const used = Array.from({ length: GRID_N }, () => new Array(GRID_N).fill(false));
    for (let r = 0; r < GRID_N; r++) {
      for (let c = 0; c < GRID_N; c++) {
        if (used[r][c]) continue;
        const k = keyFn(c, r);
        if (!k) continue;
        let c1 = c;
        while (c1 + 1 < GRID_N && !used[r][c1 + 1] && keyFn(c1 + 1, r) === k) c1++;
        let r1 = r;
        outer: while (r1 + 1 < GRID_N) {
          for (let cc = c; cc <= c1; cc++) if (used[r1 + 1][cc] || keyFn(cc, r1 + 1) !== k) break outer;
          r1++;
        }
        for (let rr = r; rr <= r1; rr++) for (let cc = c; cc <= c1; cc++) used[rr][cc] = true;
        emit(k, c, r, c1 + 1, r1 + 1);
      }
    }
  }

  // solid walls (concrete next to tunnels, sandstone brick elsewhere)
  mergeCells((c, r) => {
    if (at(c, r) !== "#") return null;
    const near = [at(c - 1, r), at(c + 1, r), at(c, r - 1), at(c, r + 1)].includes("T");
    return near ? "concrete" : "brick";
  }, (k, c0, r0, c1, r1) => boxC(c0, r0, c1, r1, WALL_H, k, 0, { top: "plaster" }));

  // tunnel roofs
  mergeCells((c, r) => (at(c, r) === "T" ? "roof" : null),
    (k, c0, r0, c1, r1) => boxC(c0, r0, c1, r1, WALL_H - ROOF_Y, "concrete", ROOF_Y, { top: "plaster" }));

  // raised stone platforms
  mergeCells((c, r) => ("abcp".includes(at(c, r)) ? "plat" : null),
    (k, c0, r0, c1, r1) => boxC(c0, r0, c1, r1, PLAT_H, "stone", 0, { top: "tile" }));

  // window walls (peekable opening between y=1.3 and y=3.1)
  for (let r = 0; r < GRID_N; r++) for (let c = 0; c < GRID_N; c++) {
    if (at(c, r) !== "W") continue;
    addBox(cx(c), 0, cx(r), cx(c + 1), 1.3, cx(r + 1), "brick");
    addBox(cx(c), 3.1, cx(r), cx(c + 1), WALL_H, cx(r + 1), "brick");
    // window frame
    addBox(cx(c) - 0.15, 1.3, cx(r) + 0.6, cx(c + 1) + 0.15, 1.5, cx(r + 1) - 0.6, "stone");
  }

  // ---- Ramps -------------------------------------------------------------
  const ramp = (c0, r0, c1, r1, dir, h = PLAT_H) =>
    ramps.push({ x0: cx(c0), z0: cx(r0), x1: cx(c1), z1: cx(r1), dir, h });
  ramp(22, 7, 24, 8, "-z");     // A ramp (from Long up to A site)
  ramp(19, 2, 20, 4, "+x");     // CT -> A ramp
  ramp(2, 4, 4, 5, "-z");       // B back-platform ramp
  ramp(24, 12, 25, 15, "+x");   // Pit ramp

  // ---- Catwalk stairs (cell 19,9) rising north ----------------------------
  for (let i = 1; i <= 4; i++) {
    const zTop = cx(9) + 5 - 1.25 * i, zBot = cx(9) + 5 - 1.25 * (i - 1);
    addBox(cx(19), 0, zTop, cx(20), 0.375 * i, zBot, "stone", { top: "tile" });
  }
  // catwalk parapet (low wall on the west edge, gap at the Xbox jump)
  addBox(cx(19), PLAT_H, cx(5), cx(19) + 0.5, PLAT_H + 1.1, cx(7), "stone", { top: "tile" });

  // ---- Mid double doors (cell 13..15, 13) with a peekable crack -------------
  const dz0 = cx(13) + 2.2, dz1 = cx(13) + 3.0;
  addBox(cx(13), 0, dz0, cx(14) - 0.25, 4.2, dz1, "door", { kind: "wood", fit: true });
  addBox(cx(14) + 0.25, 0, dz0, cx(14) + 2.8, 4.2, dz1, "door", { kind: "wood", fit: true });
  addBox(cx(13), 4.2, dz0 - 0.2, cx(15), WALL_H, dz1 + 0.2, "brick");
  addBox(cx(13), 0, dz0 - 0.2, cx(13) + 0.35, 4.2, dz1 + 0.2, "stone");
  addBox(cx(15) - 0.35, 0, dz0 - 0.2, cx(15), 4.2, dz1 + 0.2, "stone");
  // open third leaf swung against the wall (visual only)
  decor.push({ x: cx(15) - 0.7, y: 2.1, z: dz0 - 0.9, w: 0.3, h: 4.2, d: 1.8, tex: "door", rotY: 0, fit: true });

  // ---- Long doors (open, cells 20-21 / rows 23-24) ---------------------------
  addBox(cx(20) + 3.5, 5, cx(23), cx(20) + 5.5, WALL_H, cx(25), "brick");
  addBox(cx(20) + 3.5, 4.2, cx(23), cx(20) + 5.5, 5, cx(25), "stone");
  decor.push({ x: 34.5, y: 2.2, z: cx(23) + 0.25, w: 4.4, h: 4.4, d: 0.35, tex: "door", rotY: 0, fit: true });
  decor.push({ x: 34.5, y: 2.2, z: cx(25) - 0.25, w: 4.4, h: 4.4, d: 0.35, tex: "door", rotY: 0, fit: true });

  // ---- Long A ----------------------------------------------------------------
  boxC(22, 10, 22.65, 11.5, 3.4, "brick");               // long corner wall
  crate(22.55, 20.5, 2); crate(22.55, 20.5, 1.6, 2);
  crate(23.3, 20.1, 2);
  crate(23.3, 16.6, 2);
  crate(22.5, 14.4, 2.2); crate(22.9, 14.4, 2.2); crate(22.7, 14.4, 2.2, 2.2);
  crate(23.6, 9.4, 2); crate(22.4, 9.0, 1.4);
  crate(25.5, 13.5, 1.6, PLAT_H);                         // pit cover
  crate(24.3, 20.5, 2, 0);
  // ---- A site ------------------------------------------------------------------
  crate(24.3, 3.5, 2, PLAT_H); crate(24.7, 3.5, 2, PLAT_H); crate(24.5, 3.5, 2, PLAT_H + 2); // iconic stack
  crate(26.4, 1.5, 2, PLAT_H); crate(26.4, 1.9, 2, PLAT_H); crate(26.4, 1.7, 2, PLAT_H + 2); // goose
  crate(21.4, 5.3, 2, PLAT_H);
  crate(22.4, 2.0, 3, PLAT_H);
  crate(23.0, 5.4, 1.2, PLAT_H);
  // ---- B site ----------------------------------------------------------------
  crate(5.2, 3.0, 2); crate(5.6, 3.0, 2); crate(5.4, 3.0, 2, 2);
  crate(3.2, 6.5, 2); crate(3.6, 6.5, 2);
  crate(5.6, 1.5, 3);
  crate(2.3, 1.4, 2, PLAT_H);
  crate(4.9, 6.5, 1.4);
  // ---- CT hall -----------------------------------------------------------------
  crate(10, 3, 2.5); crate(13.4, 1.5, 2); crate(9.2, 1.7, 1.6);
  // ---- Top mid + Xbox ------------------------------------------------------------
  crate(15.5, 8.5, 2); crate(17.0, 7.0, 2); crate(13.4, 10.4, 1.6);
  crate(18.8, 7.8, 2, 0, 1.0);  // XBOX crate: jump on it, then up to Catwalk
  // ---- Mid corridor -----------------------------------------------------------------
  crate(13.4, 17.2, 2); crate(14.6, 20.7, 2); crate(13.5, 22.2, 1.6);
  // ---- T spawn --------------------------------------------------------------------------
  crate(8, 25, 2); crate(8.4, 25, 2); crate(12, 24, 2.4); crate(16.5, 25.6, 2);
  crate(5, 23.7, 2); crate(3.4, 25.6, 3); crate(18.2, 23.6, 1.6);
  // ---- Tunnel mouth + suicide -----------------------------------------------------------------
  crate(5, 19, 2); crate(3.2, 21, 2); crate(6.4, 21.8, 1.4);
  crate(17, 18.2, 1.2);
  // ---- Tunnels: pillars & archways -------------------------------------------------------------
  pillar(5.0, 9.4, 1.4, ROOF_Y);
  pillar(5.0, 15.3, 1.4, ROOF_Y);
  pillar(8.5, 11.9, 1.2, ROOF_Y);
  arch(4, 6, 7.15);
  arch(4, 6, 13.2);
  arch(4, 6, 16.9);
  // ---- Graffiti ----------------------------------------------------------------------------------
  graffiti.push({ c: 24, r: 7, face: "W", tex: "grafA" });
  graffiti.push({ c: 24, r: 9, face: "W", tex: "grafA" });
  graffiti.push({ c: 24, r: 20, face: "W", tex: "grafA" });
  graffiti.push({ c: 7, r: 5, face: "W", tex: "grafB" });
  graffiti.push({ c: 8, r: 19, face: "W", tex: "grafB" });
  graffiti.push({ c: 6, r: 14, face: "W", tex: "grafB" });
})();

// ----------------------------------------------------------------------------
//  Physics helpers (shared by client prediction and server bots)
// ----------------------------------------------------------------------------
function rampHeight(rp, x, z) {
  let t;
  switch (rp.dir) {
    case "+x": t = (x - rp.x0) / (rp.x1 - rp.x0); break;
    case "-x": t = (rp.x1 - x) / (rp.x1 - rp.x0); break;
    case "+z": t = (z - rp.z0) / (rp.z1 - rp.z0); break;
    default: t = (rp.z1 - z) / (rp.z1 - rp.z0); break;
  }
  return Math.max(0, Math.min(1, t)) * rp.h;
}

export function groundAt(x, z, y, r = PLAYER_R) {
  let best = 0;
  const lim = y + STEP + 1e-3;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (b.y1 > lim || b.y1 <= best) continue;
    if (x + r > b.x0 && x - r < b.x1 && z + r > b.z0 && z - r < b.z1) best = b.y1;
  }
  for (let i = 0; i < ramps.length; i++) {
    const rp = ramps[i];
    if (x >= rp.x0 && x <= rp.x1 && z >= rp.z0 && z <= rp.z1) {
      const h = rampHeight(rp, x, z);
      if (h <= lim && h > best) best = h;
    }
  }
  return best;
}

export function blockedAt(x, y, z, h, r = PLAYER_R) {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (b.y1 <= y + STEP + 1e-3 || b.y0 >= y + h - 1e-3) continue;
    if (x + r > b.x0 && x - r < b.x1 && z + r > b.z0 && z - r < b.z1) return true;
  }
  return false;
}

function ceilingAbove(x, y, z, h, r, ny) {
  let best = Infinity;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (b.y0 < y + h - 0.02 || b.y0 >= ny + h) continue;
    if (x + r > b.x0 && x - r < b.x1 && z + r > b.z0 && z - r < b.z1 && b.y0 < best) best = b.y0;
  }
  return best;
}

// e: {x,y,z,vx,vy,vz,h,onGround}. Resolves X and Z independently (wall sliding),
// steps up stairs/ramps, handles gravity, ceiling and landing. Sets e.landSpeed.
export function moveEntity(e, dt, r = PLAYER_R) {
  const nx = e.x + e.vx * dt;
  if (!blockedAt(nx, e.y, e.z, e.h, r)) e.x = nx; else e.vx = 0;
  const nz = e.z + e.vz * dt;
  if (!blockedAt(e.x, e.y, nz, e.h, r)) e.z = nz; else e.vz = 0;

  e.landSpeed = 0;
  const g = groundAt(e.x, e.z, e.y, r);
  if (e.onGround && e.vy <= 0) {
    if (e.y - g <= STEP + 0.05) { e.y = g; e.vy = 0; return e; }
    e.onGround = false;
  }
  e.vy -= GRAVITY * dt;
  let ny = e.y + e.vy * dt;
  if (e.vy > 0) {
    const ceil = ceilingAbove(e.x, e.y, e.z, e.h, r, ny);
    if (ceil !== Infinity) { ny = ceil - e.h - 0.001; e.vy = 0; }
    e.y = ny; e.onGround = false;
  } else if (ny <= g) {
    e.landSpeed = -e.vy; e.y = g; e.vy = 0; e.onGround = true;
  } else { e.y = ny; e.onGround = false; }
  return e;
}

// Ray cast against all static geometry + the ground plane.
// Returns { t, nx, ny, nz, kind } or null. dir must be normalized.
export function rayWorld(ox, oy, oz, dx, dy, dz, maxD = 300) {
  let bestT = maxD, nx = 0, ny = 0, nz = 0, kind = null;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    let t0 = 0, t1 = bestT, axis = -1, sgn = 0;
    // X slab
    if (Math.abs(dx) < 1e-9) { if (ox < b.x0 || ox > b.x1) continue; }
    else {
      let ta = (b.x0 - ox) / dx, tb = (b.x1 - ox) / dx, s = -1;
      if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; s = 1; }
      if (ta > t0) { t0 = ta; axis = 0; sgn = s; }
      if (tb < t1) t1 = tb;
      if (t0 > t1) continue;
    }
    if (Math.abs(dy) < 1e-9) { if (oy < b.y0 || oy > b.y1) continue; }
    else {
      let ta = (b.y0 - oy) / dy, tb = (b.y1 - oy) / dy, s = -1;
      if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; s = 1; }
      if (ta > t0) { t0 = ta; axis = 1; sgn = s; }
      if (tb < t1) t1 = tb;
      if (t0 > t1) continue;
    }
    if (Math.abs(dz) < 1e-9) { if (oz < b.z0 || oz > b.z1) continue; }
    else {
      let ta = (b.z0 - oz) / dz, tb = (b.z1 - oz) / dz, s = -1;
      if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; s = 1; }
      if (ta > t0) { t0 = ta; axis = 2; sgn = s; }
      if (tb < t1) t1 = tb;
      if (t0 > t1) continue;
    }
    if (axis >= 0 && t0 > 0 && t0 < bestT) {
      bestT = t0; kind = b.kind; nx = ny = nz = 0;
      if (axis === 0) nx = sgn; else if (axis === 1) ny = sgn; else nz = sgn;
    }
  }
  // ground plane
  if (dy < -1e-9) {
    const t = -oy / dy;
    if (t > 0 && t < bestT) {
      const px = ox + dx * t, pz = oz + dz * t;
      if (Math.abs(px) <= HALF + 40 && Math.abs(pz) <= HALF + 40) { bestT = t; kind = "sand"; nx = 0; ny = 1; nz = 0; }
    }
  }
  // ramps (marched)
  for (let i = 0; i < ramps.length; i++) {
    const rp = ramps[i];
    for (let t = 0; t < bestT; t += 0.2) {
      const px = ox + dx * t, py = oy + dy * t, pz = oz + dz * t;
      if (px < rp.x0 || px > rp.x1 || pz < rp.z0 || pz > rp.z1) continue;
      if (py <= rampHeight(rp, px, pz)) {
        bestT = t; kind = "stone";
        const sl = rp.h / (rp.dir[1] === "x" ? rp.x1 - rp.x0 : rp.z1 - rp.z0);
        const n = Math.hypot(1, sl); ny = 1 / n; nx = 0; nz = 0;
        const s = rp.dir[0] === "+" ? -1 : 1;
        if (rp.dir[1] === "x") nx = (s * sl) / n; else nz = (s * sl) / n;
        break;
      }
    }
  }
  if (!kind) return null;
  return { t: bestT, nx, ny, nz, kind };
}

export function lineOfSight(ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const d = Math.hypot(dx, dy, dz);
  if (d < 1e-4) return true;
  const hit = rayWorld(ax, ay, az, dx / d, dy / d, dz / d, d);
  return !hit || hit.t >= d - 0.05;
}

// ----------------------------------------------------------------------------
//  Spawn points & waypoint graph (cell coordinates -> world)
// ----------------------------------------------------------------------------
function groundSpawn(c, r) {
  const x = cx(c), z = cx(r);
  return { x, z, y: groundAt(x, z, 0.9) + 0.02 };
}

const T_TEAM_CELLS = [
  [5.2, 25.4], [6.6, 24.6], [9.8, 25.6], [10.6, 24.4], [13.6, 25.2],
  [14.8, 24.4], [15.2, 26.0], [18.0, 25.4], [7.0, 26.2], [12.0, 26.0],
];
const CT_TEAM_CELLS = [
  [8.6, 2.8], [10.8, 1.8], [11.8, 2.6], [12.4, 1.5], [11.2, 3.8],
  [13.2, 3.6], [14.4, 2.6], [14.4, 3.8], [8.8, 4.2], [12.2, 4.3],
];

const SPAWN_CELLS = [
  ...T_TEAM_CELLS.slice(0, 5),                                        // T spawn
  ...CT_TEAM_CELLS.slice(0, 4),                                       // CT hall
  [22, 2], [24.5, 4.8], [21, 5.8], [25.8, 1.4],                      // A site
  [4.6, 2.6], [3, 5.2], [5.8, 5.8],                                  // B site
  [15, 8], [17.6, 10.4], [13, 6.5],                                  // top mid
  [4.6, 9.5], [4.6, 14], [7.2, 12],                                  // tunnels
  [23, 12], [23, 19], [14, 17], [14, 21], [4, 19.5], [19, 18.6],     // long / mid / mouth
];

export const BOMBSITES = {
  A: { id: "A", name: "SITE A", x0: 35, x1: 58, z0: -61, z1: -40, x: 46.5, z: -50.5, y: PLAT_H },
  B: { id: "B", name: "SITE B", x0: -59, x1: -36, z0: -63, z1: -39, x: -46.5, z: -51.0, y: 0 },
};

export function bombsiteAt(x, z) {
  for (const k of ["A", "B"]) {
    const s = BOMBSITES[k];
    if (x >= s.x0 && x <= s.x1 && z >= s.z0 && z <= s.z1) return k;
  }
  return "";
}

const WP_CELLS = [
  // B site & tunnels
  [3.3, 2.3], [4.6, 1.3], [4.5, 3.6], [2.4, 5.5], [3.9, 5.5], [2.6, 4.6], [2.6, 3.5], [5.7, 5.7], [4.5, 7.6], [4.5, 9.6], [4.5, 11.5],
  [4.5, 14.6], [4.5, 17.6], [3.6, 20.4], [6.0, 20.4],
  // lower tunnel branch + top mid
  [7.2, 12.0], [10.0, 12.0], [12.6, 11.6],
  [13.6, 8.6], [16.6, 8.6], [15.2, 11.6], [17.6, 11.4], [13.5, 6.4], [16.6, 6.4],
  [18.4, 10.0], [12.4, 7.4],
  // CT hall
  [10.0, 2.6], [12.5, 2.6], [9.8, 1.2], [13.0, 4.2], [13.0, 5.4], [16.4, 2.8], [18.8, 2.8],
  // catwalk
  [19.5, 9.6], [19.5, 7.6], [19.5, 5.6], [19.5, 10.8],
  // mid corridor + doors
  [14.8, 12.4], [14.8, 14.6], [14.0, 16.4], [14.0, 19.5], [14.0, 22.4],
  // T spawn
  [14.0, 24.4], [9.5, 24.4], [4.5, 24.4], [18.5, 24.4], [6.5, 26.0], [11.5, 26.0], [16.0, 26.0],
  // long
  [20.5, 23.4], [23.0, 22.8], [23.0, 19.6], [23.0, 16.4], [23.0, 13.0], [23.0, 10.6], [23.0, 8.8],
  [23.0, 7.5], [24.5, 13.0], [25.5, 13.0],
  // suicide
  [14.0, 18.5], [16.0, 18.5], [19.0, 18.5], [21.4, 18.5],
  // A site
  [23.0, 5.6], [21.5, 3.6], [25.0, 3.0], [24.0, 1.4], [21.2, 1.4], [26.0, 5.6], [20.8, 5.6], [19.5, 2.8],
];

const spawns = SPAWN_CELLS.map(([c, r]) => groundSpawn(c, r));
const teamSpawns = {
  T: T_TEAM_CELLS.map(([c, r]) => groundSpawn(c, r)),
  CT: CT_TEAM_CELLS.map(([c, r]) => groundSpawn(c, r)),
};
const waypoints = WP_CELLS.map(([c, r], i) => ({ id: i, ...groundSpawn(c, r) }));

function walkable(a, b) {
  const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz);
  let y = a.y;
  const n = Math.ceil(d / 0.4);
  for (let i = 1; i <= n; i++) {
    const x = a.x + (dx * i) / n, z = a.z + (dz * i) / n;
    const g = groundAt(x, z, y);
    if (y - g > STEP + 0.01) return false;
    y = g;
    if (blockedAt(x, y, z, STAND_H)) return false;
  }
  return true;
}

const WP_N = waypoints.length;
const adj = Array.from({ length: WP_N }, () => []);
for (let i = 0; i < WP_N; i++) {
  for (let j = i + 1; j < WP_N; j++) {
    const a = waypoints[i], b = waypoints[j];
    const d = Math.hypot(a.x - b.x, a.z - b.z);
    if (d > 26) continue;
    if (walkable(a, b) && walkable(b, a)) { adj[i].push({ to: j, d }); adj[j].push({ to: i, d }); }
  }
}
// Floyd-Warshall next-hop table
const INF = 1e9;
const dist = Array.from({ length: WP_N }, (_, i) => Array.from({ length: WP_N }, (_, j) => (i === j ? 0 : INF)));
const nextHop = Array.from({ length: WP_N }, () => new Array(WP_N).fill(-1));
for (let i = 0; i < WP_N; i++) for (const e of adj[i]) { dist[i][e.to] = e.d; nextHop[i][e.to] = e.to; }
for (let k = 0; k < WP_N; k++) for (let i = 0; i < WP_N; i++) for (let j = 0; j < WP_N; j++) {
  if (dist[i][k] + dist[k][j] < dist[i][j]) { dist[i][j] = dist[i][k] + dist[k][j]; nextHop[i][j] = nextHop[i][k]; }
}

export function nearestWaypoint(x, y, z) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < WP_N; i++) {
    const w = waypoints[i];
    const d = Math.hypot(w.x - x, w.z - z) + Math.abs(w.y - y) * 2;
    if (d < bd && (d < 6 || lineOfSight(x, y + 1, z, w.x, w.y + 1, w.z))) { bd = d; best = i; }
  }
  if (bd === Infinity) {
    for (let i = 0; i < WP_N; i++) {
      const w = waypoints[i], d = Math.hypot(w.x - x, w.z - z);
      if (d < bd) { bd = d; best = i; }
    }
  }
  return best;
}
export function nextWaypointToward(from, to) { return from === to ? to : nextHop[from][to]; }
export function waypointReachable(from, to) { return from === to || nextHop[from][to] >= 0; }

export const MAP = { boxes, ramps, decor, graffiti, spawns, teamSpawns, bombsites: BOMBSITES, waypoints, edges: adj, size: HALF * 2 };

// ----------------------------------------------------------------------------
//  Radar base layer (2D canvas) - 1 world unit = ppu pixels
// ----------------------------------------------------------------------------
export function drawRadarBase(ctx, ppu) {
  const S = HALF * 2 * ppu;
  ctx.fillStyle = "rgba(20,16,8,0.9)";
  ctx.fillRect(0, 0, S, S);
  const cs = CELL * ppu;
  for (let r = 0; r < GRID_N; r++) for (let c = 0; c < GRID_N; c++) {
    const ch = GRID[r][c];
    let col = null;
    if (ch === "#") col = "#8d7650";
    else if (ch === "T") col = "#4a4a58";
    else if ("abcp".includes(ch)) col = "#c9a86a";
    else if (ch === "W") col = "#7fb7d6";
    else col = "#3a3020";
    ctx.fillStyle = col;
    ctx.fillRect(c * cs, r * cs, cs + 0.5, cs + 0.5);
  }
  ctx.fillStyle = "#b58b4a";
  for (const b of boxes) {
    if (b.tex !== "crate") continue;
    ctx.fillRect((b.x0 + HALF) * ppu, (b.z0 + HALF) * ppu, (b.x1 - b.x0) * ppu, (b.z1 - b.z0) * ppu);
  }
  // Bombsite A & B zones on radar
  for (const k of ["A", "B"]) {
    const s = BOMBSITES[k];
    const rx = (s.x0 + HALF) * ppu, rz = (s.z0 + HALF) * ppu;
    const rw = (s.x1 - s.x0) * ppu, rh = (s.z1 - s.z0) * ppu;
    ctx.fillStyle = "rgba(255, 68, 48, 0.22)";
    ctx.fillRect(rx, rz, rw, rh);
    ctx.strokeStyle = "rgba(255, 196, 60, 0.85)";
    ctx.lineWidth = Math.max(1.5, ppu * 0.6);
    ctx.strokeRect(rx, rz, rw, rh);
    ctx.font = `900 ${Math.round(ppu * 7.5)}px 'Arial Black', Impact, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#ffd23a";
    ctx.strokeStyle = "#000";
    ctx.lineWidth = Math.max(2, ppu * 0.9);
    ctx.strokeText(k, rx + rw / 2, rz + rh / 2);
    ctx.fillText(k, rx + rw / 2, rz + rh / 2);
  }
}

// ----------------------------------------------------------------------------
//  Three.js mesh builder (browser only)
// ----------------------------------------------------------------------------
const TILE = { brick: 4, plaster: 5, concrete: 4, stone: 3, tile: 3, crate: 0, door: 0 };

export function buildMapScene(THREE, tex, scene) {
  const mats = {};
  const mat = (name) => (mats[name] ||= new THREE.MeshLambertMaterial({ map: tex[name] }));
  const group = new THREE.Group();
  const meshes = [];

  function scaledBox(w, h, d, uvScale) {
    const g = new THREE.BoxGeometry(w, h, d);
    const uv = g.attributes.uv;
    // face order: +x,-x,+y,-y,+z,-z (4 verts each)
    const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
    for (let f = 0; f < 6; f++) {
      const [a, b] = dims[f];
      const sa = uvScale === 0 ? 1 : a / uvScale, sb = uvScale === 0 ? 1 : b / uvScale;
      for (let v = 0; v < 4; v++) {
        const i = f * 4 + v;
        uv.setXY(i, uv.getX(i) * sa, uv.getY(i) * sb);
      }
    }
    return g;
  }

  for (const b of boxes) {
    const w = b.x1 - b.x0, h = b.y1 - b.y0, d = b.z1 - b.z0;
    const ts = b.fit ? 0 : (TILE[b.tex] ?? 4);
    const g = scaledBox(w, h, d, ts);
    const side = mat(b.tex), top = mat(b.top);
    const m = new THREE.Mesh(g, b.top === b.tex ? side : [side, side, top, side, side, side]);
    m.position.set((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2);
    m.castShadow = h < WALL_H * 0.99 || w < 20; m.receiveShadow = true;
    group.add(m); meshes.push(m);
  }

  // ground
  const gt = tex.ground;
  gt.repeat.set((HALF * 2) / 14, (HALF * 2) / 14);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(HALF * 2, HALF * 2), new THREE.MeshLambertMaterial({ map: gt }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true;
  group.add(ground);
  const outer = new THREE.Mesh(new THREE.PlaneGeometry(1400, 1400), new THREE.MeshLambertMaterial({ color: 0xd9b777 }));
  outer.rotation.x = -Math.PI / 2; outer.position.y = -0.05; group.add(outer);

  // tunnel floors
  const tf = tex.concrete.clone(); tf.needsUpdate = true; tf.repeat.set(1.2, 1.2);
  const tfm = new THREE.MeshLambertMaterial({ map: tf, color: 0xbbbbbb });
  for (let r = 0; r < GRID_N; r++) for (let c = 0; c < GRID_N; c++) {
    if (GRID[r][c] !== "T") continue;
    const p = new THREE.Mesh(new THREE.PlaneGeometry(CELL, CELL), tfm);
    p.rotation.x = -Math.PI / 2; p.position.set(cx(c) + CELL / 2, 0.02, cx(r) + CELL / 2); p.receiveShadow = true;
    group.add(p);
  }

  // ramps (extruded wedges)
  const rampTex = tex.stone.clone(); rampTex.needsUpdate = true; rampTex.repeat.set(1 / 3, 1 / 3);
  const rampMat = new THREE.MeshLambertMaterial({ map: rampTex });
  for (const rp of ramps) {
    const alongX = rp.dir[1] === "x";
    const L = alongX ? rp.x1 - rp.x0 : rp.z1 - rp.z0;
    const W = alongX ? rp.z1 - rp.z0 : rp.x1 - rp.x0;
    const shape = new THREE.Shape();
    shape.moveTo(0, 0); shape.lineTo(L, 0); shape.lineTo(L, rp.h); shape.lineTo(0, 0);
    const g = new THREE.ExtrudeGeometry(shape, { depth: W, bevelEnabled: false });
    g.translate(-L / 2, 0, -W / 2);
    const m = new THREE.Mesh(g, rampMat);
    m.position.set((rp.x0 + rp.x1) / 2, 0, (rp.z0 + rp.z1) / 2);
    m.rotation.y = { "+x": 0, "-x": Math.PI, "+z": -Math.PI / 2, "-z": Math.PI / 2 }[rp.dir];
    m.castShadow = true; m.receiveShadow = true;
    group.add(m);
  }

  // visual-only decor (open door leaves)
  for (const dcr of decor) {
    const g = scaledBox(dcr.w, dcr.h, dcr.d, 0);
    const side = mat(dcr.tex);
    const m = new THREE.Mesh(g, side);
    m.position.set(dcr.x, dcr.y, dcr.z); m.rotation.y = dcr.rotY; m.castShadow = true;
    group.add(m);
  }

  // iron hinges for the long doors (little dark cubes)
  const iron = new THREE.MeshLambertMaterial({ color: 0x25262b });
  for (const [x, z] of [[36.8, cx(23) + 0.2], [36.8, cx(25) - 0.2]]) {
    for (const y of [0.7, 3.6]) {
      const hm = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.5, 0.4), iron);
      hm.position.set(x, y, z); group.add(hm);
    }
  }

  // graffiti decals
  for (const gr of graffiti) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(7.5, 3.75),
      new THREE.MeshBasicMaterial({ map: tex[gr.tex], transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
    );
    const x0 = cx(gr.c), z0 = cx(gr.r);
    const off = 0.03;
    if (gr.face === "W") { m.position.set(x0 - off, 3.3, z0 + CELL / 2); m.rotation.y = -Math.PI / 2; }
    else if (gr.face === "E") { m.position.set(x0 + CELL + off, 3.3, z0 + CELL / 2); m.rotation.y = Math.PI / 2; }
    else if (gr.face === "N") { m.position.set(x0 + CELL / 2, 3.3, z0 - off); m.rotation.y = Math.PI; }
    else { m.position.set(x0 + CELL / 2, 3.3, z0 + CELL + off); }
    group.add(m);
  }

  // CS2-style Bombsite A & B painted ground border markings
  const sitePaintMat = new THREE.MeshBasicMaterial({ color: 0xffb830, transparent: true, opacity: 0.72, depthWrite: false });
  const siteRedMat = new THREE.MeshBasicMaterial({ color: 0xff3b2f, transparent: true, opacity: 0.55, depthWrite: false });
  for (const k of ["A", "B"]) {
    const s = BOMBSITES[k];
    const y = s.y + 0.035;
    const bw = 0.24;
    const w = s.x1 - s.x0, d = s.z1 - s.z0;
    const nEdge = new THREE.Mesh(new THREE.PlaneGeometry(w, bw), sitePaintMat);
    nEdge.rotation.x = -Math.PI / 2; nEdge.position.set((s.x0 + s.x1) / 2, y, s.z0); group.add(nEdge);
    const sEdge = new THREE.Mesh(new THREE.PlaneGeometry(w, bw), sitePaintMat);
    sEdge.rotation.x = -Math.PI / 2; sEdge.position.set((s.x0 + s.x1) / 2, y, s.z1); group.add(sEdge);
    const wEdge = new THREE.Mesh(new THREE.PlaneGeometry(bw, d), sitePaintMat);
    wEdge.rotation.x = -Math.PI / 2; wEdge.position.set(s.x0, y, (s.z0 + s.z1) / 2); group.add(wEdge);
    const eEdge = new THREE.Mesh(new THREE.PlaneGeometry(bw, d), sitePaintMat);
    eEdge.rotation.x = -Math.PI / 2; eEdge.position.set(s.x1, y, (s.z0 + s.z1) / 2); group.add(eEdge);
    // central target X cross on plant spot
    const cxSpot = k === "A" ? 44.5 : -45.5;
    const czSpot = k === "A" ? -49.5 : -48.5;
    const gy = groundAt(cxSpot, czSpot, s.y + 0.5) + 0.04;
    for (const rot of [Math.PI / 4, -Math.PI / 4]) {
      const xBar = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.36), siteRedMat);
      xBar.rotation.order = "YXZ";
      xBar.rotation.x = -Math.PI / 2;
      xBar.rotation.y = rot;
      xBar.position.set(cxSpot, gy, czSpot);
      group.add(xBar);
    }
  }

  scene.add(group);
  return { group, meshes };
}
