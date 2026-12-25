// ============================================================================
//  weapons.js - weapon stats (shared with the server), rank tiers, killfeed
//  icons, low-poly 3D gun models and the first-person ViewModel animator.
//  The stat tables are pure data; THREE is always passed in by the caller.
// ============================================================================

export const WEAPON_ORDER = ["ak47", "m4a1", "awp", "deagle", "knife", "c4", "xm1014", "rpg", "frag"];

function pattern(n, p0, p1, yawAmp, seedShift) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = i / Math.max(1, n - 1);
    const p = p0 + (p1 - p0) * Math.pow(t, 0.7);
    // spray drifts left, then sweeps right, then wobbles (classic "S" pattern)
    const y = yawAmp * (Math.sin(i * 0.55 + seedShift) * (0.4 + t) + (t > 0.35 && t < 0.7 ? 0.9 : -0.2));
    out.push({ p, y });
  }
  return out;
}

export const WEAPONS = {
  ak47: {
    id: "ak47", slot: 1, name: "AK-47", mag: 30, reserve: 90, rpm: 600, auto: true, reload: 2.2, speed: 0.9,
    dmg: 36, hs: 108, armorPen: 0.65, range: 300,
    spreadStand: 0.0022, spreadMove: 0.032, spreadAir: 0.09, spreadPerShot: 0.0042, spreadMax: 0.05, freeShots: 2, crouchMul: 0.55,
    recoil: pattern(30, 0.0175, 0.0085, 0.0062, 0.4), recoilRecover: 6.5, kickBack: 0.045, color: 0xffb02e,
  },
  m4a1: {
    id: "m4a1", slot: 2, name: "M4A1", mag: 30, reserve: 90, rpm: 666, auto: true, reload: 2.0, speed: 0.92,
    dmg: 30, hs: 85, armorPen: 0.7, range: 300,
    spreadStand: 0.0018, spreadMove: 0.028, spreadAir: 0.08, spreadPerShot: 0.0026, spreadMax: 0.035, freeShots: 3, crouchMul: 0.55,
    recoil: pattern(30, 0.0115, 0.0062, 0.0032, 1.3), recoilRecover: 8, kickBack: 0.03, color: 0xffd35a,
  },
  awp: {
    id: "awp", slot: 3, name: "AWP", mag: 10, reserve: 30, rpm: 43, auto: false, reload: 3.0, speed: 0.8,
    dmg: 115, hs: 300, armorPen: 1.0, range: 400, interval: 1.4,
    spreadStand: 0.045, spreadMove: 0.11, spreadAir: 0.2, spreadPerShot: 0, spreadMax: 0.2, freeShots: 0, crouchMul: 0.7,
    scopedSpread: 0.0006, scopedMove: 0.07,
    recoil: [{ p: 0.05, y: 0.004 }], recoilRecover: 4, kickBack: 0.16, zoom: [1, 2.5, 5], color: 0xfff1a0,
  },
  deagle: {
    id: "deagle", slot: 4, name: "Desert Eagle", mag: 7, reserve: 35, rpm: 250, auto: false, reload: 1.8, speed: 0.96,
    dmg: 52, hs: 130, armorPen: 0.8, range: 300,
    spreadStand: 0.003, spreadMove: 0.04, spreadAir: 0.1, spreadPerShot: 0.014, spreadMax: 0.05, freeShots: 1, crouchMul: 0.6,
    recoil: [{ p: 0.038, y: 0.006 }], recoilRecover: 7, kickBack: 0.1, color: 0xffcf5a,
  },
  knife: {
    id: "knife", slot: 5, name: "Combat Knife", mag: 0, reserve: 0, rpm: 140, auto: false, reload: 0, speed: 1.12,
    dmg: 45, hs: 45, armorPen: 1, range: 2.6, melee: true, interval: 0.45,
    stabDmg: 90, stabBack: 150, stabInterval: 1.0, stabDelay: 0.25, backstabCos: 0.35,
    spreadStand: 0, spreadMove: 0, spreadAir: 0, spreadPerShot: 0, spreadMax: 0, freeShots: 0, crouchMul: 1,
    recoil: [{ p: 0, y: 0 }], recoilRecover: 8, kickBack: 0, color: 0xffffff,
  },
  c4: {
    id: "c4", slot: 6, name: "C4 Explosive", mag: 1, reserve: 0, rpm: 60, auto: false, reload: 0, speed: 1.04,
    dmg: 0, hs: 0, armorPen: 1, range: 0, utility: true, special: true, interval: 0.5,
    spreadStand: 0, spreadMove: 0, spreadAir: 0, spreadPerShot: 0, spreadMax: 0, freeShots: 0, crouchMul: 1,
    recoil: [{ p: 0, y: 0 }], recoilRecover: 8, kickBack: 0, color: 0xff4a3a,
  },
  xm1014: {
    id: "xm1014", slot: 7, name: "XM1014 Shotgun", mag: 7, reserve: 28, rpm: 240, auto: true, reload: 2.6, speed: 0.92,
    dmg: 18, hs: 40, armorPen: 0.6, range: 60, pellets: 8, pelletSpread: 0.055, falloff: [6, 30],
    spreadStand: 0.01, spreadMove: 0.03, spreadAir: 0.08, spreadPerShot: 0, spreadMax: 0.03, freeShots: 0, crouchMul: 0.8,
    recoil: [{ p: 0.045, y: 0.006 }], recoilRecover: 6, kickBack: 0.12, color: 0xffb060,
  },
  rpg: {
    id: "rpg", slot: 8, name: "RPG-7", mag: 1, reserve: 3, rpm: 30, auto: false, reload: 2.6, speed: 0.82,
    dmg: 170, hs: 170, armorPen: 1, range: 0, projectile: "rpg", noFlash: false,
    spreadStand: 0, spreadMove: 0, spreadAir: 0.02, spreadPerShot: 0, spreadMax: 0.02, freeShots: 0, crouchMul: 1,
    recoil: [{ p: 0.06, y: 0 }], recoilRecover: 4, kickBack: 0.2, color: 0xff7a1f,
  },
  frag: {
    id: "frag", slot: 9, name: "Frag Grenade", mag: 1, reserve: 1, rpm: 50, auto: false, reload: 0.9, speed: 1.0,
    dmg: 135, hs: 135, armorPen: 1, range: 0, projectile: "frag", noFlash: true,
    spreadStand: 0, spreadMove: 0, spreadAir: 0, spreadPerShot: 0, spreadMax: 0, freeShots: 0, crouchMul: 1,
    recoil: [{ p: 0, y: 0 }], recoilRecover: 8, kickBack: 0.05, color: 0x6b8e23,
  },
};
for (const w of Object.values(WEAPONS)) if (!w.interval) w.interval = 60 / w.rpm;

export const PROJ = {
  rpg:  { speed: 42, grav: 3,  radius: 6.5, dmg: 170, fuse: 4.0, bounce: false },
  frag: { speed: 19, grav: 22, radius: 6.0, dmg: 135, fuse: 1.8, bounce: true },
};

// Mutates pr {k,x,y,z,vx,vy,vz}; returns true if it must explode on impact (rpg)
export function stepProjectile(pr, dt, rayWorld) {
  const def = PROJ[pr.k];
  pr.vy -= def.grav * dt;
  const sx = pr.vx * dt, sy = pr.vy * dt, sz = pr.vz * dt;
  const len = Math.hypot(sx, sy, sz);
  if (len > 1e-6) {
    const ux = sx / len, uy = sy / len, uz = sz / len;
    const hit = rayWorld(pr.x, pr.y, pr.z, ux, uy, uz, len + 0.05);
    if (hit && hit.t <= len + 0.05) {
      if (!def.bounce) { pr.x += ux * hit.t; pr.y += uy * hit.t; pr.z += uz * hit.t; return true; }
      const t = Math.max(0, hit.t - 0.04);
      pr.x += ux * t; pr.y += uy * t; pr.z += uz * t;
      const dot = pr.vx * hit.nx + pr.vy * hit.ny + pr.vz * hit.nz;
      pr.vx = (pr.vx - 2 * dot * hit.nx) * 0.45;
      pr.vy = (pr.vy - 2 * dot * hit.ny) * 0.45;
      pr.vz = (pr.vz - 2 * dot * hit.nz) * 0.45;
      if (hit.ny > 0.6 && Math.abs(pr.vy) < 1.2) { pr.vy = 0; pr.vx *= 0.8; pr.vz *= 0.8; }
      if (pr.y < 0.05) pr.y = 0.05;
      return false;
    }
  }
  pr.x += sx; pr.y += sy; pr.z += sz;
  if (pr.y < 0.05) { pr.y = 0.05; if (!def.bounce) return true; pr.vy = 0; }
  return false;
}

export const SKINS = [
  { name: "Desert Tan", color: 0xd2b27a, dark: 0x8a6c3b },
  { name: "Cobalt Blue", color: 0x2f6fe0, dark: 0x1a3f8a },
  { name: "Crimson Red", color: 0xd8333a, dark: 0x8a1a22 },
  { name: "Toxic Green", color: 0x4ed13b, dark: 0x2a7a1f },
  { name: "Gold Elite", color: 0xf2c230, dark: 0xa07a10 },
  { name: "Shadow Black", color: 0x34343e, dark: 0x15151a },
];

export const RANKS = [
  { name: "Silver I", min: 0, color: "#b8c0c8" },
  { name: "Silver Elite", min: 900, color: "#d0d8e0" },
  { name: "Gold Nova", min: 1100, color: "#f2c230" },
  { name: "Master Guardian", min: 1300, color: "#6fc3ff" },
  { name: "Legendary Eagle", min: 1550, color: "#b78cff" },
  { name: "Supreme Master", min: 1850, color: "#ff8a3d" },
  { name: "Global Elite", min: 2200, color: "#ff4d4d" },
  { name: "Dust Legend", min: 2700, color: "#ffe066" },
];
export function rankIndex(elo) {
  let idx = 0;
  for (let i = 0; i < RANKS.length; i++) if (elo >= RANKS[i].min) idx = i;
  return idx;
}

// Killfeed / HUD icons: simple inline SVG silhouettes (viewBox 48x16)
export const WEAPON_ICONS = {
  ak47: '<svg class="wicon" viewBox="0 0 48 16"><path fill="currentColor" d="M1 7h8l2-2h9l1 1h10l2-1h5v2h-4l-1 1H22l-2 1h-3l-1 4h-3l1-4H8L5 11H1z"/></svg>',
  m4a1: '<svg class="wicon" viewBox="0 0 48 16"><path fill="currentColor" d="M1 6h9l1-2h6l1 2h14v2H20l-1 1h-3l-1 5h-3l1-5H9l-2 3H1z M32 6h14v2H32z"/></svg>',
  awp: '<svg class="wicon" viewBox="0 0 48 16"><path fill="currentColor" d="M0 8h12l1-1h12l1-2h6l1 2h14v2H33l-1 1H14l-1 3h-3l1-3H5L3 12H0z"/></svg>',
  deagle: '<svg class="wicon" viewBox="0 0 48 16"><path fill="currentColor" d="M14 4h24v4H25l-2 1h-4l-1 5h-5l1-5h-2z"/></svg>',
  knife: '<svg class="wicon" viewBox="0 0 48 16"><path fill="currentColor" d="M3 11 28 3l9 2 8 3-10 1-8 3H20l-3 1H5z"/></svg>',
  c4: '<svg class="wicon" viewBox="0 0 48 16"><rect x="10" y="2" width="28" height="12" rx="2" fill="currentColor"/><rect x="14" y="4" width="10" height="5" fill="#111"/><circle cx="32" cy="7" r="2.2" fill="#ff3b30"/></svg>',
  xm1014: '<svg class="wicon" viewBox="0 0 48 16"><path fill="currentColor" d="M1 7h9l2-2h10l1 1h22v2H23v2h-2l-2 1h-3l-1 4h-3l1-4H9L6 11H1z M23 9h16v2H23z"/></svg>',
  rpg: '<svg class="wicon" viewBox="0 0 48 16"><path fill="currentColor" d="M2 6h30v4H2z M32 4l6 1 6 3-6 3-6 1z M10 10h3v4h-3z M20 10h3v4h-3z"/></svg>',
  frag: '<svg class="wicon" viewBox="0 0 48 16"><circle cx="22" cy="9" r="6" fill="currentColor"/><rect x="20" y="1" width="6" height="3" fill="currentColor"/><rect x="26" y="3" width="5" height="2" fill="currentColor"/></svg>',
  fall: '<svg class="wicon" viewBox="0 0 48 16"><path fill="currentColor" d="M20 2h8v4l4 6h-6v2h-4v-2h-6l4-6z"/></svg>',
};
export const HEADSHOT_ICON = '<svg class="wicon hs" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="8" cy="8" r="1.8" fill="currentColor"/><path d="M8 0v4M8 12v4M0 8h4M12 8h4" stroke="currentColor" stroke-width="1.5"/></svg>';

// ----------------------------------------------------------------------------
//  3D models (low poly, stylized, with an inverted-hull cartoon outline)
// ----------------------------------------------------------------------------
const outlineMats = new Map();
const _geo = new Map();
const _mat = new Map();
function outlineMat(THREE) {
  if (!outlineMats.has(THREE)) outlineMats.set(THREE, new THREE.MeshBasicMaterial({ color: 0x120c06, side: THREE.BackSide }));
  return outlineMats.get(THREE);
}
function boxGeo(THREE, w, h, l) {
  const k = `b${w}|${h}|${l}`;
  let g = _geo.get(k);
  if (!g) { g = new THREE.BoxGeometry(w, h, l); _geo.set(k, g); }
  return g;
}
function cylGeo(THREE, r, len, seg) {
  const k = `c${r}|${len}|${seg}`;
  let g = _geo.get(k);
  if (!g) { g = new THREE.CylinderGeometry(r, r, len, seg); _geo.set(k, g); }
  return g;
}
function lambert(THREE, color) {
  let m = _mat.get(color);
  if (!m) { m = new THREE.MeshLambertMaterial({ color, flatShading: true }); _mat.set(color, m); }
  return m;
}

export function mkBox(THREE, w, h, l, color, x = 0, y = 0, z = 0, opt = {}) {
  const g = new THREE.Group();
  const m = new THREE.Mesh(boxGeo(THREE, w, h, l), lambert(THREE, color));
  g.add(m);
  let o = null;
  if (!opt.noOutline) {
    const t = opt.outline || 0.012;
    o = new THREE.Mesh(boxGeo(THREE, w + t, h + t, l + t), outlineMat(THREE));
    o.userData.outline = true;
    g.add(o);
  }
  g.position.set(x, y, z);
  if (opt.rx) g.rotation.x = opt.rx;
  if (opt.ry) g.rotation.y = opt.ry;
  if (opt.rz) g.rotation.z = opt.rz;
  if (!opt.dynamic) {
    g.updateMatrix(); g.matrixAutoUpdate = false;
    m.matrixAutoUpdate = false;
    if (o) o.matrixAutoUpdate = false;
  }
  g.userData.mesh = m;
  return g;
}
function mkCyl(THREE, r, len, color, x, y, z, seg = 8) {
  const g = new THREE.Group();
  const m = new THREE.Mesh(cylGeo(THREE, r, len, seg), lambert(THREE, color));
  m.rotation.x = Math.PI / 2;
  m.updateMatrix(); m.matrixAutoUpdate = false;
  g.add(m);
  const o = new THREE.Mesh(cylGeo(THREE, r + 0.006, len + 0.006, seg), outlineMat(THREE));
  o.rotation.x = Math.PI / 2;
  o.updateMatrix(); o.matrixAutoUpdate = false;
  o.userData.outline = true;
  g.add(o);
  g.position.set(x, y, z);
  g.updateMatrix(); g.matrixAutoUpdate = false;
  return g;
}

// Builds a gun along -Z (barrel forward), grip near origin. Returns {group, muzzle:Vector3, parts}
export function buildGunModel(THREE, id) {
  const g = new THREE.Group();
  const parts = {};
  let muzzleZ = -0.7;
  const METAL = 0x2c2f36, DARK = 0x1a1c20, WOOD = 0x9a5a22, WOOD2 = 0x7a431a;
  if (id === "ak47") {
    g.add(mkBox(THREE, 0.07, 0.1, 0.46, METAL, 0, 0, -0.12));
    g.add(mkBox(THREE, 0.04, 0.04, 0.4, DARK, 0, 0.015, -0.52));
    g.add(mkBox(THREE, 0.065, 0.06, 0.26, WOOD, 0, -0.025, -0.4));
    g.add(mkBox(THREE, 0.055, 0.12, 0.3, WOOD2, 0, -0.01, 0.26, { rx: -0.08 }));
    g.add(mkBox(THREE, 0.045, 0.13, 0.055, WOOD2, 0, -0.11, 0.05, { rx: 0.25 }));
    const mag = mkBox(THREE, 0.05, 0.2, 0.08, 0x3a3226, 0, -0.14, -0.14, { rx: 0.35, dynamic: true });
    g.add(mag); parts.mag = mag;
    g.add(mkBox(THREE, 0.02, 0.04, 0.02, DARK, 0, 0.08, -0.62));
    g.add(mkBox(THREE, 0.03, 0.03, 0.05, DARK, 0, 0.075, -0.04));
    muzzleZ = -0.75;
  } else if (id === "m4a1") {
    g.add(mkBox(THREE, 0.07, 0.1, 0.42, 0x3a3d45, 0, 0, -0.1));
    g.add(mkBox(THREE, 0.065, 0.065, 0.3, DARK, 0, 0.0, -0.42));
    g.add(mkBox(THREE, 0.03, 0.03, 0.22, METAL, 0, 0.01, -0.68));
    g.add(mkBox(THREE, 0.05, 0.1, 0.26, DARK, 0, -0.01, 0.24, { rx: -0.05 }));
    g.add(mkBox(THREE, 0.045, 0.13, 0.055, DARK, 0, -0.11, 0.05, { rx: 0.25 }));
    const mag = mkBox(THREE, 0.05, 0.18, 0.07, 0x1d1f23, 0, -0.14, -0.12, { rx: 0.1, dynamic: true });
    g.add(mag); parts.mag = mag;
    g.add(mkBox(THREE, 0.04, 0.05, 0.16, METAL, 0, 0.075, -0.1));   // carry handle
    g.add(mkBox(THREE, 0.02, 0.035, 0.02, METAL, 0, 0.09, -0.72));
    muzzleZ = -0.82;
  } else if (id === "awp") {
    g.add(mkBox(THREE, 0.07, 0.1, 0.5, 0x3d5a3a, 0, 0, -0.1));
    g.add(mkCyl(THREE, 0.018, 0.9, DARK, 0, 0.015, -0.78));
    g.add(mkBox(THREE, 0.06, 0.14, 0.42, 0x3d5a3a, 0, -0.01, 0.34, { rx: -0.05 }));
    g.add(mkBox(THREE, 0.04, 0.12, 0.05, DARK, 0, -0.1, 0.06, { rx: 0.2 }));
    g.add(mkCyl(THREE, 0.035, 0.34, 0x181a1f, 0, 0.1, -0.12));
    g.add(mkCyl(THREE, 0.045, 0.07, 0x0b0c0e, 0, 0.1, -0.31));
    g.add(mkCyl(THREE, 0.045, 0.07, 0x0b0c0e, 0, 0.1, 0.07));
    const bolt = mkBox(THREE, 0.1, 0.025, 0.025, 0xaaaaaa, 0.055, 0.03, 0.1, { dynamic: true });
    g.add(bolt); parts.bolt = bolt;
    g.add(mkBox(THREE, 0.04, 0.1, 0.06, DARK, 0, -0.1, -0.1));
    muzzleZ = -1.25;
  } else if (id === "deagle") {
    g.add(mkBox(THREE, 0.05, 0.075, 0.34, 0xc9ced6, 0, 0.02, -0.12));
    g.add(mkBox(THREE, 0.052, 0.04, 0.3, 0x8d939c, 0, -0.03, -0.12));
    g.add(mkBox(THREE, 0.045, 0.14, 0.07, 0x20232a, 0, -0.1, 0.06, { rx: 0.22 }));
    g.add(mkBox(THREE, 0.02, 0.025, 0.02, DARK, 0, 0.065, -0.27));
    g.add(mkBox(THREE, 0.02, 0.025, 0.02, DARK, 0, 0.065, 0.03));
    muzzleZ = -0.3;
  } else if (id === "c4") {
    // CS2 C4 Explosive pack (two plastic bricks, tape bands, keypad PCB, red LED, wires)
    g.add(mkBox(THREE, 0.19, 0.08, 0.28, 0xb79f6c, 0, -0.02, -0.16));
    g.add(mkBox(THREE, 0.2, 0.085, 0.04, 0x1b1d22, 0, -0.02, -0.08));
    g.add(mkBox(THREE, 0.2, 0.085, 0.04, 0x1b1d22, 0, -0.02, -0.24));
    g.add(mkBox(THREE, 0.13, 0.03, 0.16, 0x204d2c, 0, 0.035, -0.16)); // green PCB
    g.add(mkBox(THREE, 0.09, 0.018, 0.05, 0x101812, 0, 0.052, -0.21)); // LCD screen
    g.add(mkBox(THREE, 0.08, 0.015, 0.07, 0xd8dce2, 0, 0.05, -0.13)); // keypad
    const led = mkBox(THREE, 0.028, 0.028, 0.028, 0xff2a1f, 0.05, 0.055, -0.22, { noOutline: true });
    g.add(led); parts.led = led;
    g.add(mkBox(THREE, 0.015, 0.015, 0.18, 0xd8333a, -0.07, 0.03, -0.16, { noOutline: true }));
    g.add(mkBox(THREE, 0.015, 0.015, 0.16, 0xf2c230, 0.07, 0.03, -0.15, { noOutline: true }));
    muzzleZ = -0.28;
  } else if (id === "xm1014") {
    g.add(mkBox(THREE, 0.075, 0.1, 0.4, METAL, 0, 0, -0.1));
    g.add(mkCyl(THREE, 0.022, 0.55, DARK, 0, 0.02, -0.55));
    g.add(mkCyl(THREE, 0.02, 0.45, METAL, 0, -0.035, -0.5));
    g.add(mkBox(THREE, 0.055, 0.1, 0.28, DARK, 0, -0.01, 0.24, { rx: -0.05 }));
    g.add(mkBox(THREE, 0.045, 0.13, 0.055, DARK, 0, -0.11, 0.05, { rx: 0.25 }));
    muzzleZ = -0.85;
  } else if (id === "rpg") {
    g.add(mkCyl(THREE, 0.055, 1.0, 0x4b5320, 0, 0.02, -0.25, 10));
    g.add(mkBox(THREE, 0.13, 0.13, 0.18, 0x6b4a2a, 0, 0.02, -0.84));
    g.add(mkBox(THREE, 0.08, 0.08, 0.1, 0x5a3d22, 0, 0.02, -0.98));
    g.add(mkBox(THREE, 0.04, 0.12, 0.05, DARK, 0, -0.08, 0.0, { rx: 0.2 }));
    g.add(mkBox(THREE, 0.04, 0.12, 0.05, DARK, 0, -0.08, -0.3, { rx: 0.2 }));
    g.add(mkBox(THREE, 0.02, 0.05, 0.03, DARK, 0.05, 0.1, -0.4));
    muzzleZ = -1.05;
  } else if (id === "frag") {
    g.add(mkBox(THREE, 0.09, 0.11, 0.09, 0x3d4a2a, 0, 0, -0.1));
    g.add(mkBox(THREE, 0.05, 0.03, 0.05, METAL, 0, 0.07, -0.1));
    g.add(mkBox(THREE, 0.02, 0.09, 0.03, METAL, 0.05, 0.02, -0.1));
    g.add(mkBox(THREE, 0.035, 0.035, 0.01, 0xc0c0c0, -0.04, 0.08, -0.1, { noOutline: true }));
    muzzleZ = -0.15;
  } else {
    // knife
    g.add(mkBox(THREE, 0.012, 0.07, 0.3, 0xe5ecf2, 0, 0.0, -0.22, { rx: 0 }));
    g.add(mkBox(THREE, 0.012, 0.018, 0.2, 0xb4bec8, 0, 0.032, -0.2));
    g.add(mkBox(THREE, 0.045, 0.1, 0.02, 0x222222, 0, 0, -0.06));
    g.add(mkBox(THREE, 0.034, 0.04, 0.15, 0x2b1d12, 0, 0, 0.03));
    muzzleZ = -0.4;
  }
  return { group: g, muzzle: new THREE.Vector3(0, 0.02, muzzleZ), parts };
}

// ----------------------------------------------------------------------------
//  First person view model (arms + gun) with bob, sway, recoil and reload anims
// ----------------------------------------------------------------------------
export class ViewModel {
  constructor(THREE, scene, skinColor, flashTex) {
    this.THREE = THREE;
    this.root = new THREE.Group();
    scene.add(this.root);
    this.models = {};
    this.current = null;
    this.id = null;
    this.t = 0;
    this.bob = 0;
    this.kick = 0;         // z recoil
    this.kickRot = 0;      // x rotation recoil
    this.swayX = 0; this.swayY = 0;
    this.reloadT = -1; this.reloadDur = 1;
    this.drawT = 1;
    this.slashT = -1; this.slashKind = "slash"; this.slashDur = 0.3;
    this.flashT = 0;
    const skin = 0xf0c090;
    for (const id of WEAPON_ORDER) {
      const holder = new THREE.Group();
      const gun = buildGunModel(THREE, id);
      holder.add(gun.group);
      // arms
      const rArm = mkBox(THREE, 0.085, 0.085, 0.5, skinColor, 0.05, -0.16, 0.34, { rx: -0.35, ry: -0.12 });
      const rHand = mkBox(THREE, 0.075, 0.08, 0.1, skin, 0.0, -0.06, 0.07);
      holder.add(rArm, rHand);
      if (id === "c4") {
        const lArm = mkBox(THREE, 0.085, 0.085, 0.48, skinColor, -0.16, -0.18, 0.22, { rx: -0.28, ry: 0.28 });
        const lHand = mkBox(THREE, 0.075, 0.08, 0.1, skin, -0.08, -0.06, -0.1);
        holder.add(lArm, lHand);
      } else if (id !== "knife" && id !== "deagle" && id !== "frag") {
        const lz = id === "awp" ? -0.4 : -0.36;
        const lArm = mkBox(THREE, 0.085, 0.085, 0.55, skinColor, -0.17, -0.2, lz + 0.35, { rx: -0.18, ry: 0.4 });
        const lHand = mkBox(THREE, 0.075, 0.08, 0.1, skin, -0.035, -0.05, lz);
        holder.add(lArm, lHand);
      } else if (id === "deagle" || id === "frag") {
        const lHand = mkBox(THREE, 0.075, 0.08, 0.1, skin, -0.01, -0.09, 0.08);
        holder.add(lHand);
      }
      const flash = new THREE.Mesh(
        new THREE.PlaneGeometry(0.42, 0.42),
        new THREE.MeshBasicMaterial({ map: flashTex, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending })
      );
      flash.position.copy(gun.muzzle); flash.position.z -= 0.04; flash.visible = false; flash.renderOrder = 10;
      holder.add(flash);
      holder.userData = { gun, flash };
      holder.visible = false;
      this.root.add(holder);
      this.models[id] = holder;
    }
  }

  setWeapon(id) {
    if (this.id === id) return;
    if (this.current) this.current.visible = false;
    this.id = id;
    this.current = this.models[id];
    this.current.visible = true;
    this.drawT = 0;
    this.reloadT = -1; this.slashT = -1;
  }
  setVisible(v) { this.root.visible = v; }
  fire(weapon) {
    const w = WEAPONS[weapon];
    this.kick = Math.min(this.kick + w.kickBack, w.kickBack * 2.2);
    this.kickRot = Math.min(this.kickRot + w.kickBack * 5, 0.5);
    if (!w.noFlash) {
      this.flashT = 0.055;
      const f = this.current.userData.flash;
      f.visible = true; f.rotation.z = Math.random() * 6.28; f.scale.setScalar(0.8 + Math.random() * 0.6);
    }
  }
  startReload(dur) { this.reloadT = 0; this.reloadDur = dur; }
  cancelReload() { this.reloadT = -1; }
  slash(kind) { this.slashKind = kind; this.slashT = 0; this.slashDur = kind === "stab" ? 0.5 : 0.3; }

  update(dt, s) {
    const T = this.THREE;
    this.t += dt;
    const sp = Math.min(1, s.speed / 7);
    if (s.onGround) this.bob += dt * (6 + sp * 8) * (s.crouch ? 0.7 : 1) * (sp > 0.05 ? 1 : 0.25);
    const bobAmt = (s.onGround ? 1 : 0.2) * (0.004 + sp * 0.012);
    const bx = Math.sin(this.bob) * bobAmt;
    const by = Math.abs(Math.cos(this.bob)) * bobAmt * 0.9;

    // sway follows mouse movement
    this.swayX += (-s.lookDX * 0.0006 - this.swayX) * Math.min(1, dt * 10);
    this.swayY += (s.lookDY * 0.0006 - this.swayY) * Math.min(1, dt * 10);
    const swx = Math.max(-0.05, Math.min(0.05, this.swayX)), swy = Math.max(-0.05, Math.min(0.05, this.swayY));

    this.kick += (0 - this.kick) * Math.min(1, dt * 14);
    this.kickRot += (0 - this.kickRot) * Math.min(1, dt * 12);

    let px = 0.2 + bx + swx, py = -0.2 + by + swy - (s.crouch ? 0.01 : 0), pz = -0.42 + this.kick;
    let rx = this.kickRot, ry = 0, rz = 0;
    if (s.airborne) { py += 0.012; }

    // draw animation
    if (this.drawT < 1) {
      this.drawT = Math.min(1, this.drawT + dt / 0.35);
      const e = 1 - Math.pow(1 - this.drawT, 3);
      py -= (1 - e) * 0.35; rx -= (1 - e) * 0.8;
    }
    // reload animation: dip, tilt, mag swap wobble
    if (this.reloadT >= 0) {
      this.reloadT += dt;
      const k = Math.min(1, this.reloadT / this.reloadDur);
      const env = k < 0.15 ? k / 0.15 : k > 0.85 ? (1 - k) / 0.15 : 1;
      py -= 0.12 * env; rx += 0.55 * env; rz += -0.5 * env; px -= 0.03 * env;
      const mag = this.current.userData.gun.parts.mag;
      if (mag) mag.position.y = -0.14 - (k > 0.3 && k < 0.5 ? Math.sin((k - 0.3) / 0.2 * Math.PI) * 0.18 : 0);
      if (this.reloadT >= this.reloadDur) this.reloadT = -1;
    }
    // knife swing
    if (this.slashT >= 0) {
      this.slashT += dt;
      const k = Math.min(1, this.slashT / this.slashDur);
      const s2 = Math.sin(k * Math.PI);
      if (this.slashKind === "slash") { rz += (k - 0.5) * -2.4; px += (0.5 - k) * 0.25; pz -= s2 * 0.12; ry += (k - 0.5) * 0.9; }
      else { pz -= s2 * 0.45; py += s2 * 0.05; rx -= s2 * 0.25; }
      if (k >= 1) this.slashT = -1;
    }
    // scope hides the model
    this.root.visible = !s.hidden;

    // muzzle flash timer
    if (this.flashT > 0) {
      this.flashT -= dt;
      if (this.flashT <= 0) this.current.userData.flash.visible = false;
    }
    this.root.position.set(px, py, pz);
    this.root.rotation.set(rx, ry, rz);
  }
}
