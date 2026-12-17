// ============================================================================
//  server.js  -  DUST 1.6 ARENA multiplayer engine
//  * Socket.io live shared FFA room (20Hz snapshots, server-authoritative combat)
//  * Smart AI bots (waypoint graph + line of sight + strafing + reaction time)
//  * ELO ranking with atomic JSON persistence (data/leaderboard.json)
//
//  Run standalone :  node server.js           (Express + Socket.io, PORT env)
//  Or attached to another HTTP server (used by the Next.js host in this
//  workspace):  require("./server.js").attach(httpServer)
// ============================================================================
"use strict";

const path = require("path");
const fs = require("fs");
const { pathToFileURL } = require("url");

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const LB_FILE = path.join(DATA_DIR, "leaderboard.json");

const TICK_MS = 50;           // 20Hz
const MIN_PLAYERS = 6;
const RESPAWN_MS = 2500;
const PROTECT_MS = 2000;

const BOT_NAMES = ["Sandstorm", "Rusty", "Nomad", "Scorpion", "Dune", "Mirage", "Tuco", "Cactus", "Bedouin", "Camel", "Oasis", "Pharaoh"];
const WEAPON_ORDER = ["ak47", "m4a1", "awp", "deagle", "knife"];

let MAPLIB = null;
let W = null; // WEAPONS
let RANKLIB = null;
let io = null;
let ready = null;

const G = (globalThis.__dustArena = globalThis.__dustArena || {});

// ----------------------------------------------------------------------------
//  Persistence (atomic writes)
// ----------------------------------------------------------------------------
let lb = { players: {} };
let saveTimer = null;
let saving = false;

function loadLeaderboard() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(LB_FILE)) {
      const raw = JSON.parse(fs.readFileSync(LB_FILE, "utf8"));
      if (raw && typeof raw.players === "object") lb = raw;
    }
  } catch (e) {
    console.error("[lb] load failed, starting fresh:", e.message);
    lb = { players: {} };
  }
}
function flushLeaderboard() {
  if (saving) return;
  saving = true;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = LB_FILE + "." + process.pid + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(lb));
    fs.renameSync(tmp, LB_FILE); // atomic replace
  } catch (e) {
    console.error("[lb] save failed:", e.message);
  }
  saving = false;
}
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; flushLeaderboard(); }, 1500);
}
function statFor(name) {
  const key = name.toLowerCase();
  let s = lb.players[key];
  if (!s) s = lb.players[key] = { name, kills: 0, deaths: 0, hs: 0, best: 0, elo: 1000 };
  s.name = name;
  return s;
}
function topBoard(n = 15) {
  return Object.values(lb.players)
    .filter((s) => s.kills + s.deaths > 0)
    .sort((a, b) => b.elo - a.elo || b.kills - a.kills)
    .slice(0, n)
    .map((s) => ({
      name: s.name, kills: s.kills, deaths: s.deaths,
      kd: s.deaths ? +(s.kills / s.deaths).toFixed(2) : s.kills,
      hs: s.hs, hsPct: s.kills ? Math.round((s.hs / s.kills) * 100) : 0,
      best: s.best, elo: s.elo, rank: RANKLIB ? RANKLIB.rankIndex(s.elo) : 0,
    }));
}

// ----------------------------------------------------------------------------
//  Utility
// ----------------------------------------------------------------------------
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = (v, d = 0) => (typeof v === "number" && isFinite(v) ? v : d);
const round2 = (v) => Math.round(v * 100) / 100;
const now = () => Date.now();

function sanitizeName(n) {
  n = String(n || "").replace(/[^\p{L}\p{N} _\-.]/gu, "").trim().slice(0, 16);
  return n || "Player";
}
function dirFromAngles(yaw, pitch) {
  const cp = Math.cos(pitch);
  return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
}
function rayAABB(ox, oy, oz, dx, dy, dz, min, max, maxT) {
  let t0 = 0, t1 = maxT;
  const o = [ox, oy, oz], d = [dx, dy, dz];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) { if (o[i] < min[i] || o[i] > max[i]) return null; }
    else {
      let ta = (min[i] - o[i]) / d[i], tb = (max[i] - o[i]) / d[i];
      if (ta > tb) { const t = ta; ta = tb; tb = t; }
      if (ta > t0) t0 = ta;
      if (tb < t1) t1 = tb;
      if (t0 > t1) return null;
    }
  }
  return t0;
}

// ----------------------------------------------------------------------------
//  Game state
// ----------------------------------------------------------------------------
const players = new Map(); // id -> player
const sockToId = new Map();
let nextId = 1;
let rosterDirty = true;
let lastRoster = 0;
let tickCount = 0;

function eyeOf(p) { return p.crouch ? 1.1 : 1.7; }
function heightOf(p) { return p.crouch ? 1.2 : 1.8; }

function freshAmmo() {
  const a = {};
  for (const id of WEAPON_ORDER) a[id] = { mag: W[id].mag, res: W[id].reserve };
  return a;
}

function makePlayer({ name, skin, bot, sock }) {
  const p = {
    id: nextId++, name, skin: clamp(skin | 0, 0, 5), bot: !!bot, sock: sock || null,
    x: 0, y: 0, z: 0, yaw: 0, pitch: 0, crouch: false, wep: "ak47",
    hp: 100, armor: 100, alive: false, kills: 0, deaths: 0, hsKills: 0, streak: 0, best: 0,
    elo: 1000, ping: 0, protUntil: 0, respawnAt: 0, ammo: freshAmmo(),
    reloadEnd: 0, reloadWep: null, nextFire: 0, hist: [], lastState: now(), budget: 3, lastCorr: 0, lastChat: 0,
    stat: null, ai: null, vx: 0, vy: 0, vz: 0, onGround: true, h: 1.8, lastShotAt: 0,
  };
  if (!bot) { p.stat = statFor(name); p.elo = p.stat.elo; }
  players.set(p.id, p);
  return p;
}

function pickSpawn(self) {
  const spawns = MAPLIB.MAP.spawns;
  const alive = [];
  for (const q of players.values()) if (q.alive && q !== self) alive.push(q);
  let scored = spawns.map((s) => {
    let d = Infinity;
    for (const q of alive) d = Math.min(d, Math.hypot(q.x - s.x, q.z - s.z) + Math.abs(q.y - s.y));
    return { s, d };
  });
  scored.sort((a, b) => b.d - a.d);
  const top = scored.slice(0, Math.min(3, scored.length));
  return top[Math.floor(Math.random() * top.length)].s; // furthest from all living players
}

function spawnPlayer(p) {
  const s = pickSpawn(p);
  p.x = s.x; p.y = s.y; p.z = s.z; p.vx = p.vy = p.vz = 0; p.onGround = true; p.crouch = false; p.h = 1.8;
  p.yaw = Math.atan2(s.x, s.z); // face the map centre
  p.pitch = 0;
  p.hp = 100; p.armor = 100; p.alive = true;
  p.protUntil = now() + PROTECT_MS;
  p.ammo = freshAmmo();
  p.reloadEnd = 0; p.reloadWep = null;
  p.nextFire = now() + 300;
  p.hist = [];
  p.budget = 3; p.lastState = now();
  if (p.bot) { p.wep = botPickWeapon(p, 20); initBotAI(p); }
  io.to("game").emit("spawn", { id: p.id, x: round2(p.x), y: round2(p.y), z: round2(p.z), yaw: round2(p.yaw) });
  if (p.sock) {
    p.sock.emit("you", { x: p.x, y: p.y, z: p.z, yaw: p.yaw, hp: p.hp, armor: p.armor, ammo: p.ammo, wep: p.wep });
  }
}

function humanCount() { let n = 0; for (const p of players.values()) if (!p.bot && p.sock) n++; return n; }
function botCount() { let n = 0; for (const p of players.values()) if (p.bot) n++; return n; }

function balanceBots() {
  const want = Math.max(0, MIN_PLAYERS - humanCount());
  let have = botCount();
  while (have > want) {
    let victim = null;
    for (const p of players.values()) if (p.bot && (!p.alive || !victim)) { victim = p; if (!p.alive) break; }
    if (!victim) break;
    players.delete(victim.id);
    io.to("game").emit("leave", { id: victim.id });
    have--;
  }
  while (have < want) {
    const used = new Set([...players.values()].map((p) => p.name));
    const pool = BOT_NAMES.filter((n) => !used.has(n));
    const name = pool.length ? pool[Math.floor(Math.random() * pool.length)] : "Bot" + nextId;
    const b = makePlayer({ name, skin: Math.floor(Math.random() * 6), bot: true });
    b.ping = 0;
    spawnPlayer(b);
    have++;
  }
  rosterDirty = true;
}

// ----------------------------------------------------------------------------
//  Lag compensation: where was player p at time t ?
// ----------------------------------------------------------------------------
function recordHist(p, t) {
  p.hist.push({ t, x: p.x, y: p.y, z: p.z, c: p.crouch });
  while (p.hist.length > 2 && p.hist[0].t < t - 1000) p.hist.shift();
}
function posAt(p, t) {
  const h = p.hist;
  if (!h.length || t >= h[h.length - 1].t) return { x: p.x, y: p.y, z: p.z, c: p.crouch };
  if (t <= h[0].t) return h[0];
  for (let i = h.length - 1; i > 0; i--) {
    if (h[i - 1].t <= t) {
      const a = h[i - 1], b = h[i], k = (t - a.t) / Math.max(1, b.t - a.t);
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k, c: b.c };
    }
  }
  return h[0];
}

// ----------------------------------------------------------------------------
//  Combat
// ----------------------------------------------------------------------------
function applyDamage(victim, attacker, dmg, hs, weaponId, dist) {
  const wdef = W[weaponId];
  if (!hs && victim.armor > 0 && wdef) {
    const absorbed = Math.min(victim.armor * 2, dmg * (1 - wdef.armorPen));
    victim.armor = Math.max(0, victim.armor - absorbed / 2);
    dmg -= absorbed;
  }
  dmg = Math.max(1, Math.round(dmg));
  victim.hp -= dmg;
  if (victim.sock) {
    victim.sock.emit("hurt", { hp: Math.max(0, victim.hp), armor: Math.round(victim.armor), dmg, fx: attacker ? attacker.x : victim.x, fz: attacker ? attacker.z : victim.z });
  }
  if (victim.hp <= 0) killPlayer(victim, attacker, weaponId, hs, dist);
  return dmg;
}

function killPlayer(victim, killer, weaponId, hs, dist) {
  if (!victim.alive) return;
  victim.alive = false; victim.hp = 0;
  victim.deaths++; victim.streak = 0;
  victim.respawnAt = now() + RESPAWN_MS;
  victim.reloadEnd = 0;
  const self = !killer || killer === victim;
  let eloDelta = 0, vDelta = 0;

  if (!self) {
    killer.kills++; killer.streak++;
    if (hs) killer.hsKills++;
    if (killer.streak > killer.best) killer.best = killer.streak;
    if (!killer.bot) {
      const st = killer.stat;
      let gain = 20 + (hs ? 5 : 0) + (weaponId === "knife" ? 10 : 0);
      const scale = clamp(1 + (victim.elo - killer.elo) / 1000, 0.7, 1.3);
      gain = Math.round(gain * scale);
      if (victim.bot) gain = Math.round(gain * 0.5);
      st.elo += gain; st.kills++; if (hs) st.hs++;
      if (killer.streak > st.best) st.best = killer.streak;
      killer.elo = st.elo; eloDelta = gain;
    }
  }
  if (!victim.bot) {
    const st = victim.stat;
    const before = st.elo;
    st.elo = Math.max(0, st.elo - 12); st.deaths++;
    victim.elo = st.elo; vDelta = st.elo - before;
  }
  scheduleSave();
  rosterDirty = true;

  io.to("game").emit("kill", {
    k: self ? 0 : killer.id, v: victim.id, kn: self ? "" : killer.name, vn: victim.name,
    w: weaponId, hs: !!hs, d: Math.round(dist || 0), ks: self ? 0 : killer.streak,
  });
  if (victim.sock) {
    victim.sock.emit("dead", {
      k: self ? 0 : killer.id, kn: self ? "" : killer.name, w: weaponId, d: Math.round(dist || 0), hs: !!hs,
      kx: self ? victim.x : killer.x, kz: self ? victim.z : killer.z, ms: RESPAWN_MS, elo: victim.elo, delta: vDelta,
    });
  }
  if (!self && killer.sock) killer.sock.emit("elo", { elo: killer.elo, delta: eloDelta });
}

function cancelProtection(p) { p.protUntil = 0; }

// Fire a ranged bullet (hitscan). Origin comes from server-known position.
function fireBullet(shooter, dir, weaponId) {
  const wdef = W[weaponId];
  const eye = eyeOf(shooter);
  const ox = shooter.x, oy = shooter.y + eye, oz = shooter.z;
  const [dx, dy, dz] = dir;
  const t = now();
  const rewind = shooter.bot ? 0 : clamp(shooter.ping / 2 + 100, 0, 300);
  const world = MAPLIB.rayWorld(ox, oy, oz, dx, dy, dz, wdef.range);
  let bestT = world ? world.t : wdef.range;
  let hit = null;
  for (const v of players.values()) {
    if (v === shooter || !v.alive || v.protUntil > t) continue;
    const pos = rewind ? posAt(v, t - rewind) : { x: v.x, y: v.y, z: v.z, c: v.crouch };
    const h = pos.c ? 1.2 : 1.8;
    const headMin = [pos.x - 0.28, pos.y + h - 0.46, pos.z - 0.28], headMax = [pos.x + 0.28, pos.y + h + 0.04, pos.z + 0.28];
    const bodyMin = [pos.x - 0.4, pos.y, pos.z - 0.4], bodyMax = [pos.x + 0.4, pos.y + h - 0.46, pos.z + 0.4];
    const th = rayAABB(ox, oy, oz, dx, dy, dz, headMin, headMax, bestT);
    const tb = rayAABB(ox, oy, oz, dx, dy, dz, bodyMin, bodyMax, bestT);
    let tt = null, hs = false;
    if (th !== null && (tb === null || th <= tb + 0.05)) { tt = th; hs = true; }
    else if (tb !== null) tt = tb;
    if (tt !== null && tt < bestT) { bestT = tt; hit = { v, hs }; }
  }
  const ex = ox + dx * bestT, ey = oy + dy * bestT, ez = oz + dz * bestT;
  const msg = {
    a: shooter.id, w: weaponId, o: [round2(ox), round2(oy), round2(oz)], e: [round2(ex), round2(ey), round2(ez)],
    n: world && !hit ? [world.nx, world.ny, world.nz] : [0, 1, 0], k: hit ? "player" : world ? world.kind : "none",
  };
  if (hit) {
    const raw = hit.hs ? wdef.hs : wdef.dmg;
    const dmg = applyDamage(hit.v, shooter, raw, hit.hs, weaponId, bestT);
    msg.h = { v: hit.v.id, hs: hit.hs, dmg, hp: Math.max(0, hit.v.hp) };
  }
  io.to("game").emit("shot", msg);
  shooter.lastShotAt = t;
  // bots hear nearby shots
  for (const b of players.values()) {
    if (!b.bot || !b.alive || b === shooter || !b.ai) continue;
    if (Math.hypot(b.x - shooter.x, b.z - shooter.z) < 45 && !b.ai.target) b.ai.heard = { x: shooter.x, y: shooter.y, z: shooter.z, t };
  }
}

function tryShoot(p, dir) {
  const t = now();
  if (!p.alive) return false;
  const wdef = W[p.wep];
  if (!wdef || wdef.melee) return false;
  if (t < p.nextFire - 40) return false;
  if (p.reloadEnd && p.reloadEnd > t) return false;
  const am = p.ammo[p.wep];
  if (am.mag <= 0) {
    if (p.sock) p.sock.emit("ammo", { w: p.wep, mag: am.mag, res: am.res });
    return false;
  }
  am.mag--;
  p.nextFire = Math.max(t, p.nextFire) + wdef.interval * 1000;
  cancelProtection(p);
  fireBullet(p, dir, p.wep);
  return true;
}

function startReload(p) {
  const t = now();
  if (!p.alive) return;
  const wdef = W[p.wep];
  if (!wdef || wdef.melee) return;
  const am = p.ammo[p.wep];
  if (p.reloadEnd > t || am.mag >= wdef.mag || am.res <= 0) return;
  p.reloadEnd = t + wdef.reload * 1000; p.reloadWep = p.wep;
  io.to("game").emit("reloading", { id: p.id, w: p.wep });
}
function finishReload(p) {
  const am = p.ammo[p.reloadWep];
  const wdef = W[p.reloadWep];
  p.reloadEnd = 0;
  if (!am || p.wep !== p.reloadWep) return;
  const need = wdef.mag - am.mag;
  const take = p.bot ? need : Math.min(need, am.res);
  am.mag += take; if (!p.bot) am.res -= take;
  if (p.sock) p.sock.emit("ammo", { w: p.reloadWep, mag: am.mag, res: am.res });
}

function doMelee(p, kind) {
  const t = now();
  if (!p.alive || p.wep !== "knife") return;
  const wd = W.knife;
  const interval = kind === "stab" ? wd.stabInterval : wd.interval;
  if (t < p.nextFire - 40) return;
  p.nextFire = Math.max(t, p.nextFire) + interval * 1000;
  cancelProtection(p);
  const fwd = [-Math.sin(p.yaw), -Math.cos(p.yaw)];
  const ex = p.x, ey = p.y + eyeOf(p), ez = p.z;
  let best = null, bd = Infinity;
  for (const v of players.values()) {
    if (v === p || !v.alive || v.protUntil > t) continue;
    const dx = v.x - p.x, dz = v.z - p.z, d = Math.hypot(dx, dz);
    if (d > wd.range + 0.4 || d < 1e-3) continue;
    if ((dx * fwd[0] + dz * fwd[1]) / d < 0.45) continue;
    if (Math.abs(v.y - p.y) > 1.6) continue;
    if (!MAPLIB.lineOfSight(ex, ey, ez, v.x, v.y + 1.0, v.z)) continue;
    if (d < bd) { bd = d; best = v; }
  }
  const msg = { a: p.id, kind, h: null };
  if (best) {
    let dmg = kind === "stab" ? wd.stabDmg : wd.dmg;
    let back = false;
    if (kind === "stab") {
      const vf = [-Math.sin(best.yaw), -Math.cos(best.yaw)];
      if (vf[0] * fwd[0] + vf[1] * fwd[1] > wd.backstabCos) { dmg = wd.stabBack; back = true; }
    }
    const real = applyDamage(best, p, dmg, false, "knife", bd);
    msg.h = { v: best.id, dmg: real, hp: Math.max(0, best.hp), back, x: round2(best.x), y: round2(best.y + 1.1), z: round2(best.z) };
  }
  io.to("game").emit("melee", msg);
}

// ----------------------------------------------------------------------------
//  Smart AI bots
// ----------------------------------------------------------------------------
const BOT_SPEED = 6.4;

function initBotAI(b) {
  const r = Math.random();
  b.ai = {
    pref: r < 0.36 ? "ak47" : r < 0.7 ? "m4a1" : r < 0.82 ? "awp" : "deagle",
    skill: rnd(0.75, 1.35),            // aim error multiplier (higher = worse)
    react: rnd(0.28, 0.5),
    target: null, reactT: 0, seenT: 0, lastSeen: null, senseT: rnd(0, 0.2),
    strafeDir: Math.random() < 0.5 ? -1 : 1, strafeT: rnd(0.4, 1.2),
    burst: 0, burstPause: 0, aimHead: false,
    goal: -1, cur: -1, stuckT: 0, lastX: b.x, lastZ: b.z, stuckN: 0, wanderT: 0,
    heard: null, switchT: 0, yawGoal: b.yaw,
  };
  b.ai.cur = MAPLIB.nearestWaypoint(b.x, b.y, b.z);
  botNewGoal(b);
}

function botNewGoal(b) {
  const wps = MAPLIB.MAP.waypoints;
  const ai = b.ai;
  for (let tries = 0; tries < 12; tries++) {
    const g = Math.floor(Math.random() * wps.length);
    if (g !== ai.cur && MAPLIB.waypointReachable(ai.cur, g) && Math.hypot(wps[g].x - b.x, wps[g].z - b.z) > 14) { ai.goal = g; return; }
  }
  ai.goal = Math.floor(Math.random() * wps.length);
}

function botPickWeapon(b, dist) {
  const a = b.ammo, ai = b.ai;
  const has = (id) => a[id].mag + a[id].res > 0;
  let want = ai ? ai.pref : "ak47";
  if (dist > 55 && has("awp") && ai && ai.pref === "awp") want = "awp";
  if (dist < 3 && Math.random() < 0.15) want = "knife";
  if (!has(want) && want !== "knife") want = has("deagle") ? "deagle" : "knife";
  if (want === "awp" && dist < 8 && has("deagle")) want = "deagle";
  return want;
}

function gaussish() { return (Math.random() + Math.random() + Math.random() - 1.5) / 1.5; }

function botSense(b, t) {
  const ai = b.ai;
  const eye = [b.x, b.y + 1.6, b.z];
  let best = null, bd = Infinity;
  const fwd = [-Math.sin(b.yaw), -Math.cos(b.yaw)];
  for (const v of players.values()) {
    if (v === b || !v.alive || v.protUntil > t) continue;
    const dx = v.x - b.x, dz = v.z - b.z, d = Math.hypot(dx, dz);
    if (d > 75 || d < 1e-3) continue;
    const dot = (dx * fwd[0] + dz * fwd[1]) / d;
    const recentlyHurt = b.lastShotAt && t - b.lastShotAt < 1500;
    if (dot < 0.3 && !(ai.target === v.id) && !recentlyHurt && d > 10) continue; // outside ~145 deg FOV
    if (d >= bd) continue;
    const vh = v.crouch ? 1.2 : 1.8;
    if (MAPLIB.lineOfSight(eye[0], eye[1], eye[2], v.x, v.y + vh * 0.62, v.z) ||
        MAPLIB.lineOfSight(eye[0], eye[1], eye[2], v.x, v.y + vh - 0.15, v.z)) { best = v; bd = d; }
  }
  if (best) {
    if (ai.target !== best.id) { ai.target = best.id; ai.reactT = ai.react * rnd(0.8, 1.2); ai.burst = 0; ai.burstPause = 0; }
    ai.lastSeen = { x: best.x, y: best.y, z: best.z, t };
    ai.seenT = t;
  } else if (ai.target) {
    const tv = players.get(ai.target);
    if (!tv || !tv.alive || t - ai.seenT > 2500) ai.target = null;
  }
}

function botStep(b, dt, t) {
  const ai = b.ai;
  if (!ai) return;
  ai.senseT -= dt;
  if (ai.senseT <= 0) { ai.senseT = rnd(0.12, 0.22); botSense(b, t); }

  const target = ai.target ? players.get(ai.target) : null;
  const visible = !!target && target.alive && t - ai.seenT < 300;
  let wishX = 0, wishZ = 0, moveMul = 1;
  const speedBase = BOT_SPEED * W[b.wep].speed;

  // weapon management
  ai.switchT -= dt;
  if (visible && ai.switchT <= 0) {
    const dist = Math.hypot(target.x - b.x, target.z - b.z);
    const want = botPickWeapon(b, dist);
    if (want !== b.wep && !(b.reloadEnd > t)) {
      b.wep = want; b.nextFire = Math.max(b.nextFire, t + 350); ai.switchT = 4;
    } else ai.switchT = 1.5;
  }
  const am = b.ammo[b.wep];
  if (b.reloadEnd && b.reloadEnd <= t) finishReload(b);
  if (!W[b.wep].melee && am.mag <= 0 && !(b.reloadEnd > t)) {
    if (am.res > 0 || b.bot) { am.res = Math.max(am.res, 1); startReload(b); }
  }

  let goalYaw = b.yaw, goalPitch = 0;

  if (visible) {
    const dx = target.x - b.x, dz = target.z - b.z, dist = Math.hypot(dx, dz);
    const aimY = target.y + (ai.aimHead ? (target.crouch ? 1.05 : 1.62) : (target.crouch ? 0.7 : 1.15));
    goalYaw = Math.atan2(-dx, -dz);
    goalPitch = Math.atan2(aimY - (b.y + 1.6), Math.max(0.1, dist));
    ai.heard = null;

    // strafe while fighting; close the distance if far away
    ai.strafeT -= dt;
    if (ai.strafeT <= 0) { ai.strafeDir = -ai.strafeDir; ai.strafeT = rnd(0.45, 1.4); if (Math.random() < 0.25) ai.strafeDir = Math.random() < 0.5 ? -1 : 1; }
    const nx = dx / (dist || 1), nz = dz / (dist || 1);
    wishX = -nz * ai.strafeDir * 0.8; wishZ = nx * ai.strafeDir * 0.8;
    if (dist > 28 && !W[b.wep].melee && b.wep !== "awp") { wishX += nx * 0.6; wishZ += nz * 0.6; }
    else if (dist < 7 && !W[b.wep].melee) { wishX -= nx * 0.5; wishZ -= nz * 0.5; }
    if (W[b.wep].melee) { wishX = nx; wishZ = nz; }
    moveMul = b.wep === "awp" ? 0.15 : 0.75;

    // shooting
    ai.reactT -= dt;
    ai.burstPause -= dt;
    const wd = W[b.wep];
    const yawErr = Math.abs(((goalYaw - b.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    if (ai.reactT <= 0 && yawErr < 0.12 && t >= b.nextFire && !(b.reloadEnd > t)) {
      if (wd.melee) {
        if (dist < 2.3) doMelee(b, Math.random() < 0.3 ? "stab" : "slash");
      } else if (am.mag > 0 && dist < 90) {
        if (wd.auto) {
          if (ai.burst <= 0 && ai.burstPause <= 0) { ai.burst = 2 + Math.floor(Math.random() * 5); ai.aimHead = Math.random() < 0.18; }
          if (ai.burst > 0) { botShoot(b, target, dist); ai.burst--; if (ai.burst <= 0) ai.burstPause = rnd(0.25, 0.7); }
        } else if (ai.burstPause <= 0) {
          botShoot(b, target, dist);
          ai.burstPause = b.wep === "awp" ? rnd(0.1, 0.5) : rnd(0.05, 0.3);
          ai.aimHead = Math.random() < 0.2;
        }
      }
    }
  } else {
    // investigate sounds / last seen position, otherwise patrol the waypoint graph
    if (ai.heard && t - ai.heard.t < 4000 && ai.goal !== -2) {
      ai.goal = MAPLIB.nearestWaypoint(ai.heard.x, ai.heard.y, ai.heard.z);
      ai.heard = null;
    } else if (ai.lastSeen && t - ai.lastSeen.t < 3500 && !ai.chasing) {
      ai.goal = MAPLIB.nearestWaypoint(ai.lastSeen.x, ai.lastSeen.y, ai.lastSeen.z);
      ai.chasing = true;
    }
    if (t - (ai.lastSeen ? ai.lastSeen.t : 0) > 4000) ai.chasing = false;
    const wps = MAPLIB.MAP.waypoints;
    if (ai.cur < 0) ai.cur = MAPLIB.nearestWaypoint(b.x, b.y, b.z);
    let next = ai.cur === ai.goal ? ai.goal : MAPLIB.nextWaypointToward(ai.cur, ai.goal);
    if (next < 0) { ai.cur = MAPLIB.nearestWaypoint(b.x, b.y, b.z); botNewGoal(b); next = ai.cur; }
    const w = wps[next];
    const dx = w.x - b.x, dz = w.z - b.z, d = Math.hypot(dx, dz);
    if (d < 1.4) {
      ai.cur = next;
      if (ai.cur === ai.goal) { botNewGoal(b); ai.chasing = false; }
    } else {
      wishX = dx / d; wishZ = dz / d;
      goalYaw = Math.atan2(-dx, -dz);
    }
    // reload when idle & low
    if (!W[b.wep].melee && am.mag < W[b.wep].mag * 0.4 && !(b.reloadEnd > t)) startReload(b);
    // return to preferred weapon
    if (b.wep !== ai.pref && !(b.reloadEnd > t) && b.ammo[ai.pref].mag + b.ammo[ai.pref].res > 0 && Math.random() < dt) { b.wep = ai.pref; b.nextFire = Math.max(b.nextFire, t + 400); }
  }

  // turn toward goal yaw smoothly
  let dyaw = ((goalYaw - b.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  const maxTurn = (visible ? 7 : 4.5) * dt;
  b.yaw += clamp(dyaw, -maxTurn, maxTurn);
  b.pitch += clamp(goalPitch - b.pitch, -3 * dt, 3 * dt);

  // stuck detection
  ai.stuckT += dt;
  if (ai.stuckT > 1) {
    const moved = Math.hypot(b.x - ai.lastX, b.z - ai.lastZ);
    if (moved < 0.8 && (wishX || wishZ)) {
      ai.stuckN++;
      if (b.onGround) b.vy = 7.6;
      if (ai.stuckN > 2) { ai.cur = MAPLIB.nearestWaypoint(b.x, b.y, b.z); botNewGoal(b); ai.stuckN = 0; }
    } else ai.stuckN = 0;
    ai.stuckT = 0; ai.lastX = b.x; ai.lastZ = b.z;
  }

  const wl = Math.hypot(wishX, wishZ) || 1;
  const sp = speedBase * moveMul * Math.min(1, wl);
  b.vx = (wishX / wl) * sp * (wishX || wishZ ? 1 : 0);
  b.vz = (wishZ / wl) * sp * (wishX || wishZ ? 1 : 0);
  b.h = 1.8;
  for (let i = 0; i < 2; i++) MAPLIB.moveEntity(b, dt / 2);
  b.x = clamp(b.x, -68.5, 68.5); b.z = clamp(b.z, -68.5, 68.5);
  b.crouch = false;
}

function botShoot(b, target, dist) {
  const ai = b.ai;
  const wd = W[b.wep];
  const moving = Math.hypot(b.vx, b.vz) > 2;
  const tx = target.x, tz = target.z;
  const ty = target.y + (ai.aimHead ? (target.crouch ? 1.05 : 1.62) : (target.crouch ? 0.7 : 1.1));
  let dx = tx - b.x, dy = ty - (b.y + 1.7), dz = tz - b.z;
  const d = Math.hypot(dx, dy, dz) || 1;
  dx /= d; dy /= d; dz /= d;
  // gaussian-ish aim error grows with distance & movement
  const err = (0.017 + dist * 0.0009) * ai.skill * (moving ? 1.5 : 1) * (b.wep === "awp" ? 0.5 : 1) * (b.wep === "deagle" ? 1.1 : 1);
  dx += gaussish() * err; dy += gaussish() * err * 0.8; dz += gaussish() * err;
  const l = Math.hypot(dx, dy, dz);
  tryShoot(b, [dx / l, dy / l, dz / l]);
}

// ----------------------------------------------------------------------------
//  Main tick
// ----------------------------------------------------------------------------
function tick() {
  const t = now();
  const dt = TICK_MS / 1000;
  tickCount++;

  for (const p of players.values()) {
    if (p.reloadEnd && p.reloadEnd <= t) finishReload(p);
    if (!p.alive) {
      if (p.respawnAt && t >= p.respawnAt && (p.bot || p.sock)) { p.respawnAt = 0; spawnPlayer(p); }
      continue;
    }
    if (p.bot) {
      botStep(p, dt, t);
      recordHist(p, t);
    }
  }

  const list = [];
  for (const p of players.values()) {
    const flags = (p.alive ? 1 : 0) | (p.crouch ? 2 : 0) | (p.protUntil > t ? 4 : 0) | (p.reloadEnd > t ? 8 : 0);
    list.push([p.id, round2(p.x), round2(p.y), round2(p.z), round2(p.yaw), round2(p.pitch), flags, WEAPON_ORDER.indexOf(p.wep), Math.max(0, Math.round(p.hp))]);
  }
  io.to("game").emit("snap", { t, p: list });

  if (rosterDirty || t - lastRoster > 1500) {
    rosterDirty = false; lastRoster = t;
    io.to("game").emit("ros", roster());
  }
}

function roster() {
  const out = [];
  for (const p of players.values()) {
    out.push({ id: p.id, n: p.name, s: p.skin, k: p.kills, d: p.deaths, hs: p.hsKills, elo: p.elo, ping: p.bot ? 0 : p.ping, b: p.bot ? 1 : 0, st: p.streak });
  }
  return out;
}

function lobbyInfo() {
  return { humans: humanCount(), bots: botCount(), top: topBoard(15) };
}

// ----------------------------------------------------------------------------
//  Socket handlers
// ----------------------------------------------------------------------------
function onConnection(sock) {
  let p = null;

  sock.on("pingc", (cb) => { if (typeof cb === "function") cb(); });
  sock.on("lobby", (cb) => { if (typeof cb === "function") cb(lobbyInfo()); });

  sock.on("join", (data, cb) => {
    if (p) return;
    data = data || {};
    const name = sanitizeName(data.name);
    p = makePlayer({ name, skin: num(data.skin, 0), bot: false, sock });
    sockToId.set(sock.id, p.id);
    sock.join("game");
    balanceBots();
    spawnPlayer(p);
    if (typeof cb === "function") {
      cb({ id: p.id, t: now(), roster: roster(), you: { x: p.x, y: p.y, z: p.z, yaw: p.yaw, ammo: p.ammo, wep: p.wep } });
    }
    io.to("game").emit("chat", { id: 0, n: "SERVER", m: name + " joined the match", sys: 1 });
    rosterDirty = true;
  });

  sock.on("state", (s) => {
    if (!p || !p.alive || !s) return;
    const t = now();
    const dt = clamp((t - p.lastState) / 1000, 0.005, 0.3);
    p.lastState = t;
    p.budget = Math.min(p.budget + dt * 11.5, 3.5);
    let nx = clamp(num(s.x, p.x), -69, 69), nz = clamp(num(s.z, p.z), -69, 69), ny = clamp(num(s.y, p.y), -2, 40);
    const dist = Math.hypot(nx - p.x, nz - p.z);
    if (dist > p.budget) {
      const k = p.budget / dist;
      nx = p.x + (nx - p.x) * k; nz = p.z + (nz - p.z) * k;
      if (t - p.lastCorr > 400) { p.lastCorr = t; sock.emit("corr", { x: p.x, y: p.y, z: p.z }); nx = p.x; nz = p.z; p.budget = 0; }
    }
    p.budget = Math.max(0, p.budget - dist);
    if (Math.abs(ny - p.y) > 60 * dt + 1.5) ny = p.y + clamp(ny - p.y, -60 * dt - 1.5, 60 * dt + 1.5);
    p.x = nx; p.y = ny; p.z = nz;
    p.yaw = num(s.yaw, p.yaw); p.pitch = clamp(num(s.pitch, p.pitch), -1.5, 1.5);
    p.crouch = !!s.c;
    recordHist(p, t);
  });

  sock.on("shoot", (d) => {
    if (!p || !d) return;
    let dx = num(d.dx), dy = num(d.dy), dz = num(d.dz);
    const l = Math.hypot(dx, dy, dz);
    if (l < 0.5) return;
    tryShoot(p, [dx / l, dy / l, dz / l]);
  });
  sock.on("melee", (d) => { if (p && d) doMelee(p, d.kind === "stab" ? "stab" : "slash"); });
  sock.on("reload", () => { if (p) startReload(p); });
  sock.on("switch", (d) => {
    if (!p || !p.alive || !d || !W[d.w] || d.w === p.wep) return;
    p.wep = d.w; p.reloadEnd = 0;
    p.nextFire = Math.max(p.nextFire, now() + 250);
  });
  sock.on("fall", (d) => {
    if (!p || !p.alive || !d) return;
    const sp = clamp(num(d.speed), 0, 60);
    if (sp <= 13.5) return;
    const dmg = Math.round(clamp((sp - 13.5) * 7, 0, 95));
    if (dmg > 0) applyDamage(p, null, dmg, true, "fall", 0);
  });
  sock.on("rtt", (ms) => { if (p) p.ping = clamp(Math.round(num(ms)), 0, 999); });
  sock.on("chat", (d) => {
    if (!p || !d) return;
    const t = now();
    if (t - p.lastChat < 600) return;
    p.lastChat = t;
    const m = String(d.m || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 120);
    if (!m) return;
    io.to("game").emit("chat", { id: p.id, n: p.name, s: p.skin, m });
  });

  sock.on("disconnect", () => {
    if (!p) return;
    players.delete(p.id);
    sockToId.delete(sock.id);
    io.to("game").emit("leave", { id: p.id });
    io.to("game").emit("chat", { id: 0, n: "SERVER", m: p.name + " left the match", sys: 1 });
    p = null;
    balanceBots();
  });
}

// ----------------------------------------------------------------------------
//  Boot / attach
// ----------------------------------------------------------------------------
async function boot() {
  if (G.booted) { MAPLIB = G.MAPLIB; W = G.W; RANKLIB = G.RANKLIB; return; }
  MAPLIB = await import(pathToFileURL(path.join(ROOT, "public/js/map.js")).href);
  const wl = await import(pathToFileURL(path.join(ROOT, "public/js/weapons.js")).href);
  W = wl.WEAPONS; RANKLIB = wl;
  G.MAPLIB = MAPLIB; G.W = W; G.RANKLIB = RANKLIB;
  loadLeaderboard();
  G.booted = true;
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { flushLeaderboard(); process.exit(0); });
  process.on("exit", () => { try { flushLeaderboard(); } catch (e) { /* ignore */ } });
}

async function attach(httpServer) {
  if (!ready) {
    ready = (async () => {
      await boot();
      if (!G.io) {
        const { Server } = require("socket.io");
        G.io = new Server(httpServer, { cors: { origin: "*" }, pingInterval: 10000, pingTimeout: 20000, maxHttpBufferSize: 1e5 });
        G.io.on("connection", onConnection);
        G.httpServer = httpServer;
        io = G.io;
        balanceBots();
        G.timer = setInterval(() => { try { tick(); } catch (e) { console.error("[tick]", e); } }, TICK_MS);
      }
      io = G.io;
      return true;
    })();
  }
  await ready;
  return { io: G.io, lobby: lobbyInfo };
}

async function getLobby() { await boot(); return lobbyInfo(); }

module.exports = { attach, getLobby };

// Standalone mode: node server.js
if (require.main === module) {
  const express = require("express");
  const http = require("http");
  const app = express();
  const server = http.createServer(app);
  app.set("trust proxy", 1);
  app.use(express.static(path.join(ROOT, "public")));
  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.get("/api/lobby", async (_req, res) => {
    try {
      res.set("Cache-Control", "no-store");
      res.json(await getLobby());
    } catch (err) {
      console.error("[lobby]", err);
      res.status(500).json({ humans: 0, bots: 0, top: [], error: "server error" });
    }
  });
  const port = parseInt(process.env.PORT || "3000", 10);
  attach(server).then(() => {
    server.listen(port, "0.0.0.0", () => console.log("DUST 1.6 ARENA running on port " + port));
  });
}
