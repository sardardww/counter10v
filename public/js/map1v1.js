// ============================================================================
//  map1v1.js - Classic CS2 symmetric aim_map 1v1 Duel Arena
//  Pure JS physics/collider module shared by Node server and Three.js client.
//  Arena size: 36m wide (X: -18..+18) x 24m long (Z: -12..+12)
// ============================================================================

export const HALF_X = 18;
export const HALF_Z = 12;
export const HALF = 18;
export const WALL_H = 5.5;

export const PLAYER_R = 0.4;
export const STAND_H = 1.8;
export const CROUCH_H = 1.2;
export const EYE_STAND = 1.7;
export const EYE_CROUCH = 1.1;
export const STEP = 0.6;
export const GRAVITY = 26;
export const JUMP_V = 7.6;

const boxes = [];

function addBox(x0, y0, z0, x1, y1, z1, tex, opt = {}) {
  boxes.push({
    x0: Math.min(x0, x1), y0, z0: Math.min(z0, z1),
    x1: Math.max(x0, x1), y1, z1: Math.max(z0, z1),
    tex, top: opt.top || tex, kind: opt.kind || "stone", fit: !!opt.fit,
  });
}

(function buildAimMap() {
  // Perimeter walls (sandstone brick)
  addBox(-HALF_X - 2, 0, -HALF_Z - 2, HALF_X + 2, WALL_H, -HALF_Z, "brick", { top: "plaster" });
  addBox(-HALF_X - 2, 0, HALF_Z, HALF_X + 2, WALL_H, HALF_Z + 2, "brick", { top: "plaster" });
  addBox(-HALF_X - 2, 0, -HALF_Z, -HALF_X, WALL_H, HALF_Z, "brick", { top: "plaster" });
  addBox(HALF_X, 0, -HALF_Z, HALF_X + 2, WALL_H, HALF_Z, "brick", { top: "plaster" });

  // Center symmetric low wall + stacked mid cover (headglitch & peek lanes)
  addBox(-3.6, 0, -0.75, 3.6, 1.15, 0.75, "concrete", { top: "tile" });
  addBox(-1.1, 1.15, -0.7, 1.1, 2.35, 0.7, "crate", { kind: "wood", fit: true });

  // Left & Right symmetric side cover walls (mirrored across X=0 and Z=0)
  for (const sx of [-1, 1]) {
    // Mid flank pillars
    addBox(sx * 7.2 - 1.1, 0, -1.1, sx * 7.2 + 1.1, 3.2, 1.1, "concrete", { top: "plaster" });

    // Side wing head-level crates on both CT (-Z) and T (+Z) halves
    for (const sz of [-1, 1]) {
      // Spawn front cover box (left/right peek)
      addBox(sx * 4.5 - 1.0, 0, sz * 6.2 - 0.9, sx * 4.5 + 1.0, 1.25, sz * 6.2 + 0.9, "crate", { kind: "wood", fit: true });
      // Side lane tall double-stack crate
      addBox(sx * 12.6 - 1.1, 0, sz * 5.2 - 1.1, sx * 12.6 + 1.1, 2.0, sz * 5.2 + 1.1, "crate", { kind: "wood", fit: true });
      addBox(sx * 12.6 - 0.85, 2.0, sz * 5.2 - 0.85, sx * 12.6 + 0.85, 3.4, sz * 5.2 + 0.85, "crate", { kind: "wood", fit: true });
      // Back corner wide cover
      addBox(sx * 14.5 - 1.2, 0, sz * 1.6 - 0.7, sx * 14.5 + 1.2, 1.35, sz * 1.6 + 0.7, "stone", { top: "tile" });
    }
  }
})();

export function groundAt(x, z, y, r = PLAYER_R) {
  let best = 0;
  const lim = y + STEP + 1e-3;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (b.y1 > lim || b.y1 <= best) continue;
    if (x + r > b.x0 && x - r < b.x1 && z + r > b.z0 && z - r < b.z1) best = b.y1;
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

export function rayWorld(ox, oy, oz, dx, dy, dz, maxD = 300) {
  let bestT = maxD, nx = 0, ny = 0, nz = 0, kind = null;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    let t0 = 0, t1 = bestT, axis = -1, sgn = 0;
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
  if (dy < -1e-9) {
    const t = -oy / dy;
    if (t > 0 && t < bestT) {
      const px = ox + dx * t, pz = oz + dz * t;
      if (Math.abs(px) <= HALF_X + 20 && Math.abs(pz) <= HALF_Z + 20) {
        bestT = t; kind = "sand"; nx = 0; ny = 1; nz = 0;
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

const teamSpawns = {
  CT: [
    { x: 0, y: 0.02, z: -9.8 },
    { x: -7.5, y: 0.02, z: -9.6 },
    { x: 7.5, y: 0.02, z: -9.6 },
  ],
  T: [
    { x: 0, y: 0.02, z: 9.8 },
    { x: 7.5, y: 0.02, z: 9.6 },
    { x: -7.5, y: 0.02, z: 9.6 },
  ],
};

const spawns = [...teamSpawns.CT, ...teamSpawns.T];

const WP_COORDS = [
  // CT spawn row
  [-10.5, -9.6], [0, -9.6], [10.5, -9.6],
  // CT mid row
  [-15.5, -3.4], [-9.6, -3.4], [0, -3.4], [9.6, -3.4], [15.5, -3.4],
  // Center lane gaps
  [-10.0, 0], [-4.85, 0], [4.85, 0], [10.0, 0],
  // T mid row
  [-15.5, 3.4], [-9.6, 3.4], [0, 3.4], [9.6, 3.4], [15.5, 3.4],
  // T spawn row
  [-10.5, 9.6], [0, 9.6], [10.5, 9.6],
];

const waypoints = WP_COORDS.map(([x, z], i) => ({ id: i, x, y: 0.02, z }));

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
    if (d > 14) continue;
    if (walkable(a, b) && walkable(b, a)) { adj[i].push({ to: j, d }); adj[j].push({ to: i, d }); }
  }
}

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
    if (d < bd && (d < 5 || lineOfSight(x, y + 1, z, w.x, w.y + 1, w.z))) { bd = d; best = i; }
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

export const MAP = {
  boxes,
  ramps: [],
  decor: [],
  graffiti: [],
  spawns,
  teamSpawns,
  waypoints,
  edges: adj,
  size: HALF * 2,
};

export function drawRadarBase(ctx, ppu) {
  const S = HALF * 2 * ppu;
  ctx.fillStyle = "rgba(14, 18, 28, 0.96)";
  ctx.fillRect(0, 0, S, S);

  // Arena floor rectangle
  const fx = (HALF - HALF_X) * ppu, fz = (HALF - HALF_Z) * ppu;
  const fw = HALF_X * 2 * ppu, fh = HALF_Z * 2 * ppu;
  ctx.fillStyle = "#2b251c";
  ctx.fillRect(fx, fz, fw, fh);

  // CT / T floor tint bands
  ctx.fillStyle = "rgba(40, 171, 255, 0.16)";
  ctx.fillRect(fx, fz, fw, 3.2 * ppu);
  ctx.fillStyle = "rgba(255, 198, 0, 0.16)";
  ctx.fillRect(fx, fz + fh - 3.2 * ppu, fw, 3.2 * ppu);

  // Center line
  ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
  ctx.lineWidth = Math.max(1, ppu * 0.4);
  ctx.beginPath(); ctx.moveTo(fx, HALF * ppu); ctx.lineTo(fx + fw, HALF * ppu); ctx.stroke();

  // Boxes & walls
  for (const b of boxes) {
    ctx.fillStyle = b.tex === "crate" ? "#b58b4a" : b.tex === "brick" ? "#7a6646" : "#64748b";
    ctx.fillRect((b.x0 + HALF) * ppu, (b.z0 + HALF) * ppu, (b.x1 - b.x0) * ppu, (b.z1 - b.z0) * ppu);
  }
}

export function buildMapScene(THREE, tex, scene) {
  const mats = {};
  const mat = (name) => (mats[name] ||= new THREE.MeshLambertMaterial({ map: tex[name] }));
  const group = new THREE.Group();
  const TILE = { brick: 4, plaster: 5, concrete: 3.5, stone: 3, tile: 3, crate: 0 };

  function scaledBox(w, h, d, uvScale) {
    const g = new THREE.BoxGeometry(w, h, d);
    const uv = g.attributes.uv;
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
    const ts = b.fit ? 0 : (TILE[b.tex] ?? 3.5);
    const g = scaledBox(w, h, d, ts);
    const side = mat(b.tex), top = mat(b.top);
    const m = new THREE.Mesh(g, b.top === b.tex ? side : [side, side, top, side, side, side]);
    m.position.set((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2);
    m.castShadow = true; m.receiveShadow = true;
    group.add(m);
  }

  // Arena floor (clean tiled concrete court)
  const ft = tex.concrete.clone(); ft.needsUpdate = true; ft.repeat.set(9, 6);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(HALF_X * 2, HALF_Z * 2),
    new THREE.MeshLambertMaterial({ map: ft, color: 0xe6dcc8 })
  );
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
  group.add(floor);

  // Outer desert skirt
  const outer = new THREE.Mesh(
    new THREE.PlaneGeometry(600, 600),
    new THREE.MeshLambertMaterial({ color: 0xd9b777 })
  );
  outer.rotation.x = -Math.PI / 2; outer.position.y = -0.05;
  group.add(outer);

  // Faction spawn stripes (CT blue at -Z, T gold at +Z)
  const ctStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(HALF_X * 2, 0.45),
    new THREE.MeshBasicMaterial({ color: 0x28abff, transparent: true, opacity: 0.85 })
  );
  ctStrip.rotation.x = -Math.PI / 2; ctStrip.position.set(0, 0.025, -7.8);
  group.add(ctStrip);

  const tStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(HALF_X * 2, 0.45),
    new THREE.MeshBasicMaterial({ color: 0xffc600, transparent: true, opacity: 0.85 })
  );
  tStrip.rotation.x = -Math.PI / 2; tStrip.position.set(0, 0.025, 7.8);
  group.add(tStrip);

  // Center divider line
  const midStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(HALF_X * 2, 0.16),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4 })
  );
  midStrip.rotation.x = -Math.PI / 2; midStrip.position.set(0, 0.022, 0);
  group.add(midStrip);

  scene.add(group);
  return { group };
}
