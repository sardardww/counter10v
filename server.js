// ============================================================================
//  server.js  -  DUST 1.6 ARENA multiplayer engine
//  * 3 Game Modes on Dust 2:
//      1) "bots" : FFA with easier AI bots (bots ONLY spawn in this mode)
//      2) "tdm"  : Terrorists vs Counter-Terrorists (CS-style timer, first to 50,
//                  live team picker, match end banner & auto-restart, no bots)
//      3) "ffa"  : All For Themselves PvP (no bots)
//  * 20Hz snapshots, server-authoritative hitscan & lag compensation
//  * ELO ranking with atomic JSON persistence (data/leaderboard.json)
// ============================================================================
"use strict";

const path = require("path");
const fs = require("fs");
const { pathToFileURL } = require("url");

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const LB_FILE = path.join(DATA_DIR, "leaderboard.json");

const TICK_MS = 50;             // 20Hz
const MIN_BOT_PLAYERS = 6;      // only used in "bots" mode
const RESPAWN_MS = 2500;
const PROTECT_MS = 2000;

const TDM_MATCH_MS = 10 * 60 * 1000; // 10:00 match timer
const TDM_SCORE_LIMIT = 50;          // first to 50 kills wins
const TDM_INTERMISSION_MS = 6500;    // 6.5s victory screen before next match

const MODES = ["bots", "tdm", "ffa"];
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
    fs.renameSync(tmp, LB_FILE);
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
function sanitizeMode(m) {
  return MODES.includes(m) ? m : "bots";
}
function sanitizeTeam(t) {
  return t === "CT" ? "CT" : "T";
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
  return t0 >= 0 ? t0 : null;
}

// ----------------------------------------------------------------------------
//  Room & Game State (3 isolated rooms: bots, tdm, ffa)
// ----------------------------------------------------------------------------
let nextId = 1;
const sockToPlayer = new Map();

function makeRoom(mode) {
  return {
    mode,
    key: "room:" + mode,
    players: new Map(), // id -> player
    teamScore: { T: 0, CT: 0 },
    matchPhase: "live", // "live" | "ended" (used in tdm)
    matchEndsAt: 0,     // timestamp when current live match or intermission ends
    matchWinner: "",    // "CT" | "T" | "DRAW"
    matchMvp: "",
    lastTdmSync: 0,
    rosterDirty: true,
    lastRoster: 0,
  };
}
const rooms = {
  bots: makeRoom("bots"),
  tdm: makeRoom("tdm"),
  ffa: makeRoom("ffa"),
};

function tdmPayload(room) {
  const t = now();
  const remMs = room.matchEndsAt ? Math.max(0, room.matchEndsAt - t) : TDM_MATCH_MS;
  return {
    phase: room.matchPhase,
    score: { T: room.teamScore.T, CT: room.teamScore.CT },
    limit: TDM_SCORE_LIMIT,
    remMs,
    winner: room.matchWinner,
    mvp: room.matchMvp,
  };
}

function resetTdmMatch(room, announce) {
  room.teamScore = { T: 0, CT: 0 };
  room.matchPhase = "live";
  room.matchWinner = "";
  room.matchMvp = "";
  room.matchEndsAt = roomHumanCount(room) > 0 ? now() + TDM_MATCH_MS : 0;
  for (const p of room.players.values()) {
    p.kills = 0; p.deaths = 0; p.hsKills = 0; p.streak = 0;
    p.respawnAt = 0;
    spawnPlayer(p);
  }
  room.rosterDirty = true;
  if (io) {
    io.to(room.key).emit("tdm", tdmPayload(room));
    io.to(room.key).emit("ros", roster(room));
    if (announce) {
      io.to(room.key).emit("chat", { id: 0, n: "SERVER", m: "New match started! First to " + TDM_SCORE_LIMIT + " kills or 10:00 wins.", sys: 1 });
    }
  }
}

function endTdmMatch(room, reason) {
  if (room.matchPhase === "ended") return;
  room.matchPhase = "ended";
  room.matchEndsAt = now() + TDM_INTERMISSION_MS;
  if (room.teamScore.CT > room.teamScore.T) room.matchWinner = "CT";
  else if (room.teamScore.T > room.teamScore.CT) room.matchWinner = "T";
  else room.matchWinner = "DRAW";

  // Pick MVP (most kills in room)
  let mvp = null;
  for (const p of room.players.values()) {
    if (!mvp || p.kills > mvp.kills || (p.kills === mvp.kills && p.deaths < mvp.deaths)) mvp = p;
  }
  room.matchMvp = mvp ? `${mvp.name} (${mvp.kills}K / ${mvp.deaths}D)` : "";

  const msg = room.matchWinner === "CT" ? "COUNTER-TERRORISTS WIN!"
    : room.matchWinner === "T" ? "TERRORISTS WIN!"
    : "MATCH DRAW!";
  io.to(room.key).emit("tdm", tdmPayload(room));
  io.to(room.key).emit("chat", { id: 0, n: "SERVER", m: `${msg} (${room.teamScore.CT} - ${room.teamScore.T}) ${reason}`, sys: 1 });
}

function eyeOf(p) { return p.crouch ? 1.1 : 1.7; }

function freshAmmo() {
  const a = {};
  for (const id of WEAPON_ORDER) a[id] = { mag: W[id].mag, res: W[id].reserve };
  return a;
}

function makePlayer(room, { name, skin, bot, sock, team }) {
  const cleanTeam = room.mode === "tdm" ? sanitizeTeam(team) : "";
  const p = {
    id: nextId++, room, mode: room.mode, team: cleanTeam,
    name, skin: clamp(skin | 0, 0, 5), bot: !!bot, sock: sock || null,
    x: 0, y: 0, z: 0, yaw: 0, pitch: 0, crouch: false, wep: "ak47",
    hp: 100, armor: 100, alive: false, kills: 0, deaths: 0, hsKills: 0, streak: 0, best: 0,
    elo: 1000, ping: 0, protUntil: 0, respawnAt: 0, ammo: freshAmmo(),
    reloadEnd: 0, reloadWep: null, nextFire: 0, hist: [], lastState: now(), budget: 3, lastCorr: 0, lastChat: 0,
    stat: null, ai: null, vx: 0, vy: 0, vz: 0, onGround: true, h: 1.8, lastShotAt: 0,
  };
  if (!bot) { p.stat = statFor(name); p.elo = p.stat.elo; }
  room.players.set(p.id, p);
  return p;
}

function isSameTeam(a, b) {
  return !!(a && b && a.mode === "tdm" && a.team && a.team === b.team);
}

function pickSpawn(room, self) {
  const spawns = MAPLIB.MAP.spawns;
  let pool = spawns;
  if (room.mode === "tdm" && self.team) {
    // T spawns on South side (z > 0), CT spawns on North side (z <= 0)
    const side = spawns.filter((s) => (self.team === "T" ? s.z > 0 : s.z <= 0));
    if (side.length >= 3) pool = side;
  }
  const enemies = [];
  for (const q of room.players.values()) {
    if (!q.alive || q === self) continue;
    if (room.mode === "tdm" && isSameTeam(self, q)) continue;
    enemies.push(q);
  }
  const scored = pool.map((s) => {
    let d = Infinity;
    for (const q of enemies) d = Math.min(d, Math.hypot(q.x - s.x, q.z - s.z) + Math.abs(q.y - s.y));
    return { s, d };
  });
  scored.sort((a, b) => b.d - a.d);
  const top = scored.slice(0, Math.min(3, scored.length));
  return top[Math.floor(Math.random() * top.length)].s;
}

function spawnPlayer(p) {
  const room = p.room;
  const s = pickSpawn(room, p);
  p.x = s.x; p.y = s.y; p.z = s.z; p.vx = p.vy = p.vz = 0; p.onGround = true; p.crouch = false; p.h = 1.8;
  p.yaw = Math.atan2(s.x, s.z);
  p.pitch = 0;
  p.hp = 100; p.armor = 100; p.alive = true;
  p.protUntil = now() + PROTECT_MS;
  p.ammo = freshAmmo();
  p.reloadEnd = 0; p.reloadWep = null;
  p.nextFire = now() + 300;
  p.hist = [];
  p.budget = 3; p.lastState = now();
  if (p.bot) { p.wep = botPickWeapon(p, 20); initBotAI(p); }
  io.to(room.key).emit("spawn", { id: p.id, x: round2(p.x), y: round2(p.y), z: round2(p.z), yaw: round2(p.yaw) });
  if (p.sock) {
    p.sock.emit("you", { x: p.x, y: p.y, z: p.z, yaw: p.yaw, hp: p.hp, armor: p.armor, ammo: p.ammo, wep: p.wep, team: p.team });
  }
}

function roomHumanCount(room) { let n = 0; for (const p of room.players.values()) if (!p.bot && p.sock) n++; return n; }
function roomBotCount(room) { let n = 0; for (const p of room.players.values()) if (p.bot) n++; return n; }

// Bots ONLY exist inside the "bots" room!
function balanceBots() {
  const room = rooms.bots;
  const humans = roomHumanCount(room);
  const want = humans > 0 ? Math.max(0, MIN_BOT_PLAYERS - humans) : 5;
  let have = roomBotCount(room);
  while (have > want) {
    let victim = null;
    for (const p of room.players.values()) if (p.bot && (!p.alive || !victim)) { victim = p; if (!p.alive) break; }
    if (!victim) break;
    room.players.delete(victim.id);
    io.to(room.key).emit("leave", { id: victim.id });
    have--;
  }
  while (have < want) {
    const used = new Set([...room.players.values()].map((p) => p.name));
    const pool = BOT_NAMES.filter((n) => !used.has(n));
    const name = pool.length ? pool[Math.floor(Math.random() * pool.length)] : "Bot" + nextId;
    const b = makePlayer(room, { name, skin: Math.floor(Math.random() * 6), bot: true, team: "" });
    b.ping = 0;
    spawnPlayer(b);
    have++;
  }
  room.rosterDirty = true;
}

// ----------------------------------------------------------------------------
//  Lag compensation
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
  const room = victim.room;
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
    if (room.mode === "tdm" && room.matchPhase === "live" && (killer.team === "T" || killer.team === "CT")) {
      room.teamScore[killer.team]++;
    }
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
  room.rosterDirty = true;

  io.to(room.key).emit("kill", {
    k: self ? 0 : killer.id, v: victim.id,
    kn: self ? "" : killer.name, vn: victim.name,
    kt: self ? "" : killer.team, vt: victim.team,
    w: weaponId, hs: !!hs, d: Math.round(dist || 0), ks: self ? 0 : killer.streak,
    ts: room.mode === "tdm" ? { ...room.teamScore } : null,
  });
  if (victim.sock) {
    victim.sock.emit("dead", {
      k: self ? 0 : killer.id, kn: self ? "" : killer.name, w: weaponId, d: Math.round(dist || 0), hs: !!hs,
      kx: self ? victim.x : killer.x, kz: self ? victim.z : killer.z, ms: RESPAWN_MS, elo: victim.elo, delta: vDelta,
    });
  }
  if (!self && killer.sock) killer.sock.emit("elo", { elo: killer.elo, delta: eloDelta });

  if (room.mode === "tdm" && room.matchPhase === "live") {
    io.to(room.key).emit("tdm", tdmPayload(room));
    if (room.teamScore.CT >= TDM_SCORE_LIMIT || room.teamScore.T >= TDM_SCORE_LIMIT) {
      endTdmMatch(room, "Score limit reached.");
    }
  }
}

function cancelProtection(p) { p.protUntil = 0; }

function fireBullet(shooter, dir, weaponId) {
  const room = shooter.room;
  const wdef = W[weaponId];
  const eye = eyeOf(shooter);
  const ox = shooter.x, oy = shooter.y + eye, oz = shooter.z;
  const [dx, dy, dz] = dir;
  const t = now();
  const rewind = shooter.bot ? 0 : clamp(shooter.ping / 2 + 100, 0, 300);
  const world = MAPLIB.rayWorld(ox, oy, oz, dx, dy, dz, wdef.range);
  let bestT = world ? world.t : wdef.range;
  let hit = null;
  for (const v of room.players.values()) {
    if (v === shooter || !v.alive || v.protUntil > t) continue;
    if (isSameTeam(shooter, v)) continue; // No friendly fire in TDM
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
  io.to(room.key).emit("shot", msg);
  shooter.lastShotAt = t;
  if (room.mode === "bots") {
    for (const b of room.players.values()) {
      if (!b.bot || !b.alive || b === shooter || !b.ai) continue;
      if (Math.hypot(b.x - shooter.x, b.z - shooter.z) < 35 && !b.ai.target) b.ai.heard = { x: shooter.x, y: shooter.y, z: shooter.z, t };
    }
  }
}

function tryShoot(p, dir) {
  const t = now();
  if (!p.alive) return false;
  if (p.mode === "tdm" && p.room.matchPhase === "ended") return false;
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
  io.to(p.room.key).emit("reloading", { id: p.id, w: p.wep });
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
  if (p.mode === "tdm" && p.room.matchPhase === "ended") return;
  const room = p.room;
  const wd = W.knife;
  const interval = kind === "stab" ? wd.stabInterval : wd.interval;
  if (t < p.nextFire - 40) return;
  p.nextFire = Math.max(t, p.nextFire) + interval * 1000;
  cancelProtection(p);
  const fwd = [-Math.sin(p.yaw), -Math.cos(p.yaw)];
  const ex = p.x, ey = p.y + eyeOf(p), ez = p.z;
  let best = null, bd = Infinity;
  for (const v of room.players.values()) {
    if (v === p || !v.alive || v.protUntil > t) continue;
    if (isSameTeam(p, v)) continue;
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
  io.to(room.key).emit("melee", msg);
}

// ----------------------------------------------------------------------------
//  Easier Smart AI bots (ONLY in "bots" mode)
// ----------------------------------------------------------------------------
const BOT_SPEED = 5.2;

function initBotAI(b) {
  const r = Math.random();
  b.ai = {
    pref: r < 0.38 ? "ak47" : r < 0.74 ? "m4a1" : r < 0.80 ? "awp" : "deagle",
    skill: rnd(1.45, 2.25),            // looser aim (higher = easier)
    react: rnd(0.55, 0.95),            // slower reaction (550-950ms)
    target: null, reactT: 0, seenT: 0, lastSeen: null, senseT: rnd(0, 0.25),
    strafeDir: Math.random() < 0.5 ? -1 : 1, strafeT: rnd(0.6, 1.6),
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
  if (dist < 3 && Math.random() < 0.12) want = "knife";
  if (!has(want) && want !== "knife") want = has("deagle") ? "deagle" : "knife";
  if (want === "awp" && dist < 10 && has("deagle")) want = "deagle";
  return want;
}

function gaussish() { return (Math.random() + Math.random() + Math.random() - 1.5) / 1.5; }

function botSense(b, t) {
  const ai = b.ai;
  const room = b.room;
  const eye = [b.x, b.y + 1.6, b.z];
  let best = null, bd = Infinity;
  const fwd = [-Math.sin(b.yaw), -Math.cos(b.yaw)];
  for (const v of room.players.values()) {
    if (v === b || !v.alive || v.protUntil > t) continue;
    const dx = v.x - b.x, dz = v.z - b.z, d = Math.hypot(dx, dz);
    if (d > 62 || d < 1e-3) continue;
    const dot = (dx * fwd[0] + dz * fwd[1]) / d;
    const recentlyHurt = b.lastShotAt && t - b.lastShotAt < 1200;
    if (dot < 0.42 && !(ai.target === v.id) && !recentlyHurt && d > 8) continue;
    if (d >= bd) continue;
    const vh = v.crouch ? 1.2 : 1.8;
    if (MAPLIB.lineOfSight(eye[0], eye[1], eye[2], v.x, v.y + vh * 0.62, v.z) ||
        MAPLIB.lineOfSight(eye[0], eye[1], eye[2], v.x, v.y + vh - 0.15, v.z)) { best = v; bd = d; }
  }
  if (best) {
    if (ai.target !== best.id) { ai.target = best.id; ai.reactT = ai.react * rnd(0.85, 1.25); ai.burst = 0; ai.burstPause = 0; }
    ai.lastSeen = { x: best.x, y: best.y, z: best.z, t };
    ai.seenT = t;
  } else if (ai.target) {
    const tv = room.players.get(ai.target);
    if (!tv || !tv.alive || t - ai.seenT > 2200) ai.target = null;
  }
}

function botStep(b, dt, t) {
  const ai = b.ai;
  const room = b.room;
  if (!ai) return;
  ai.senseT -= dt;
  if (ai.senseT <= 0) { ai.senseT = rnd(0.18, 0.3); botSense(b, t); }

  const target = ai.target ? room.players.get(ai.target) : null;
  const visible = !!target && target.alive && t - ai.seenT < 300;
  let wishX = 0, wishZ = 0, moveMul = 1;
  const speedBase = BOT_SPEED * W[b.wep].speed;

  ai.switchT -= dt;
  if (visible && ai.switchT <= 0) {
    const dist = Math.hypot(target.x - b.x, target.z - b.z);
    const want = botPickWeapon(b, dist);
    if (want !== b.wep && !(b.reloadEnd > t)) {
      b.wep = want; b.nextFire = Math.max(b.nextFire, t + 450); ai.switchT = 4.5;
    } else ai.switchT = 1.8;
  }
  const am = b.ammo[b.wep];
  if (b.reloadEnd && b.reloadEnd <= t) finishReload(b);
  if (!W[b.wep].melee && am.mag <= 0 && !(b.reloadEnd > t)) {
    if (am.res > 0 || b.bot) { am.res = Math.max(am.res, 1); startReload(b); }
  }

  let goalYaw = b.yaw, goalPitch = 0;

  if (visible) {
    const dx = target.x - b.x, dz = target.z - b.z, dist = Math.hypot(dx, dz);
    const aimY = target.y + (ai.aimHead ? (target.crouch ? 1.05 : 1.62) : (target.crouch ? 0.7 : 1.12));
    goalYaw = Math.atan2(-dx, -dz);
    goalPitch = Math.atan2(aimY - (b.y + 1.6), Math.max(0.1, dist));
    ai.heard = null;

    ai.strafeT -= dt;
    if (ai.strafeT <= 0) { ai.strafeDir = -ai.strafeDir; ai.strafeT = rnd(0.6, 1.6); if (Math.random() < 0.25) ai.strafeDir = Math.random() < 0.5 ? -1 : 1; }
    const nx = dx / (dist || 1), nz = dz / (dist || 1);
    wishX = -nz * ai.strafeDir * 0.65; wishZ = nx * ai.strafeDir * 0.65;
    if (dist > 28 && !W[b.wep].melee && b.wep !== "awp") { wishX += nx * 0.55; wishZ += nz * 0.55; }
    else if (dist < 7 && !W[b.wep].melee) { wishX -= nx * 0.45; wishZ -= nz * 0.45; }
    if (W[b.wep].melee) { wishX = nx; wishZ = nz; }
    moveMul = b.wep === "awp" ? 0.15 : 0.65;

    ai.reactT -= dt;
    ai.burstPause -= dt;
    const wd = W[b.wep];
    const yawErr = Math.abs(((goalYaw - b.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    if (ai.reactT <= 0 && yawErr < 0.15 && t >= b.nextFire && !(b.reloadEnd > t)) {
      if (wd.melee) {
        if (dist < 2.2) doMelee(b, Math.random() < 0.2 ? "stab" : "slash");
      } else if (am.mag > 0 && dist < 80) {
        if (wd.auto) {
          if (ai.burst <= 0 && ai.burstPause <= 0) { ai.burst = 2 + Math.floor(Math.random() * 3); ai.aimHead = Math.random() < 0.07; }
          if (ai.burst > 0) { botShoot(b, target, dist); ai.burst--; if (ai.burst <= 0) ai.burstPause = rnd(0.55, 1.15); }
        } else if (ai.burstPause <= 0) {
          botShoot(b, target, dist);
          ai.burstPause = b.wep === "awp" ? rnd(0.45, 0.95) : rnd(0.25, 0.6);
          ai.aimHead = Math.random() < 0.08;
        }
      }
    }
  } else {
    if (ai.heard && t - ai.heard.t < 3500 && ai.goal !== -2) {
      ai.goal = MAPLIB.nearestWaypoint(ai.heard.x, ai.heard.y, ai.heard.z);
      ai.heard = null;
    } else if (ai.lastSeen && t - ai.lastSeen.t < 3000 && !ai.chasing) {
      ai.goal = MAPLIB.nearestWaypoint(ai.lastSeen.x, ai.lastSeen.y, ai.lastSeen.z);
      ai.chasing = true;
    }
    if (t - (ai.lastSeen ? ai.lastSeen.t : 0) > 3500) ai.chasing = false;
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
    if (!W[b.wep].melee && am.mag < W[b.wep].mag * 0.4 && !(b.reloadEnd > t)) startReload(b);
    if (b.wep !== ai.pref && !(b.reloadEnd > t) && b.ammo[ai.pref].mag + b.ammo[ai.pref].res > 0 && Math.random() < dt) { b.wep = ai.pref; b.nextFire = Math.max(b.nextFire, t + 450); }
  }

  let dyaw = ((goalYaw - b.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  const maxTurn = (visible ? 4.2 : 3.4) * dt;
  b.yaw += clamp(dyaw, -maxTurn, maxTurn);
  b.pitch += clamp(goalPitch - b.pitch, -2.5 * dt, 2.5 * dt);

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
  const moving = Math.hypot(b.vx, b.vz) > 1.8;
  const tx = target.x, tz = target.z;
  const ty = target.y + (ai.aimHead ? (target.crouch ? 1.05 : 1.62) : (target.crouch ? 0.7 : 1.1));
  let dx = tx - b.x, dy = ty - (b.y + 1.7), dz = tz - b.z;
  const d = Math.hypot(dx, dy, dz) || 1;
  dx /= d; dy /= d; dz /= d;
  const err = (0.032 + dist * 0.0014) * ai.skill * (moving ? 1.55 : 1) * (b.wep === "awp" ? 0.85 : 1) * (b.wep === "deagle" ? 1.2 : 1);
  dx += gaussish() * err; dy += gaussish() * err * 0.85; dz += gaussish() * err;
  const l = Math.hypot(dx, dy, dz);
  tryShoot(b, [dx / l, dy / l, dz / l]);
}

// ----------------------------------------------------------------------------
//  Main tick (updates all 3 rooms independently)
// ----------------------------------------------------------------------------
function tick() {
  const t = now();
  const dt = TICK_MS / 1000;

  for (const mode of MODES) {
    const room = rooms[mode];
    const hasHumans = roomHumanCount(room) > 0;
    if (!hasHumans && room.players.size === 0) continue;

    // TDM match timer & intermission management
    if (mode === "tdm") {
      if (!hasHumans) {
        if (room.matchEndsAt !== 0 || room.teamScore.CT || room.teamScore.T) {
          room.teamScore = { T: 0, CT: 0 };
          room.matchPhase = "live";
          room.matchEndsAt = 0;
          room.matchWinner = "";
          room.matchMvp = "";
        }
        continue;
      }
      if (!room.matchEndsAt) room.matchEndsAt = t + TDM_MATCH_MS;
      if (room.matchPhase === "live" && t >= room.matchEndsAt) {
        endTdmMatch(room, "Time expired.");
      } else if (room.matchPhase === "ended" && t >= room.matchEndsAt) {
        resetTdmMatch(room, true);
      }
      if (t - room.lastTdmSync >= 1000) {
        room.lastTdmSync = t;
        io.to(room.key).emit("tdm", tdmPayload(room));
      }
    }

    for (const p of room.players.values()) {
      if (p.reloadEnd && p.reloadEnd <= t) finishReload(p);
      if (!p.alive) {
        if (p.respawnAt && t >= p.respawnAt && (p.bot || p.sock)) { p.respawnAt = 0; spawnPlayer(p); }
        continue;
      }
      if (p.bot && hasHumans) {
        botStep(p, dt, t);
        recordHist(p, t);
      }
    }

    if (!hasHumans) continue;

    const list = [];
    for (const p of room.players.values()) {
      const flags = (p.alive ? 1 : 0) | (p.crouch ? 2 : 0) | (p.protUntil > t ? 4 : 0) | (p.reloadEnd > t ? 8 : 0);
      list.push([p.id, round2(p.x), round2(p.y), round2(p.z), round2(p.yaw), round2(p.pitch), flags, WEAPON_ORDER.indexOf(p.wep), Math.max(0, Math.round(p.hp))]);
    }
    io.to(room.key).emit("snap", { t, p: list });

    if (room.rosterDirty || t - room.lastRoster > 1500) {
      room.rosterDirty = false; room.lastRoster = t;
      io.to(room.key).emit("ros", roster(room));
    }
  }
}

function roster(room) {
  const out = [];
  for (const p of room.players.values()) {
    out.push({
      id: p.id, n: p.name, s: p.skin, t: p.team,
      k: p.kills, d: p.deaths, hs: p.hsKills, elo: p.elo,
      ping: p.bot ? 0 : p.ping, b: p.bot ? 1 : 0, st: p.streak,
    });
  }
  return out;
}

function tdmTeamList() {
  const CT = [], T = [];
  for (const p of rooms.tdm.players.values()) {
    const item = { id: p.id, n: p.name, elo: p.elo, k: p.kills, d: p.deaths };
    if (p.team === "CT") CT.push(item);
    else T.push(item);
  }
  CT.sort((a, b) => b.k - a.k || a.d - b.d);
  T.sort((a, b) => b.k - a.k || a.d - b.d);
  return { CT, T, ...tdmPayload(rooms.tdm) };
}

function lobbyInfo() {
  const botsH = roomHumanCount(rooms.bots);
  const botsB = roomBotCount(rooms.bots);
  const tdmH = roomHumanCount(rooms.tdm);
  const ffaH = roomHumanCount(rooms.ffa);
  return {
    humans: botsH + tdmH + ffaH,
    bots: botsB,
    modes: {
      bots: { humans: botsH, bots: botsB },
      tdm: { humans: tdmH, ...tdmTeamList() },
      ffa: { humans: ffaH },
    },
    top: topBoard(15),
  };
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
    const mode = sanitizeMode(data.mode);
    const room = rooms[mode];
    const team = mode === "tdm" ? sanitizeTeam(data.team) : "";
    const wasEmpty = roomHumanCount(room) === 0;
    p = makePlayer(room, { name, skin: num(data.skin, 0), bot: false, sock, team });
    sockToPlayer.set(sock.id, p);
    sock.join(room.key);
    if (mode === "bots") balanceBots();
    if (mode === "tdm" && (wasEmpty || !room.matchEndsAt)) {
      room.matchPhase = "live";
      room.matchEndsAt = now() + TDM_MATCH_MS;
      room.matchWinner = "";
      room.matchMvp = "";
    }
    spawnPlayer(p);
    if (typeof cb === "function") {
      cb({
        id: p.id, mode, team: p.team, t: now(),
        roster: roster(room),
        tdm: mode === "tdm" ? tdmPayload(room) : null,
        you: { x: p.x, y: p.y, z: p.z, yaw: p.yaw, ammo: p.ammo, wep: p.wep, team: p.team },
      });
    }
    const tag = team ? ` [${team}]` : "";
    io.to(room.key).emit("chat", { id: 0, n: "SERVER", m: name + tag + " joined the match", sys: 1 });
    room.rosterDirty = true;
  });

  sock.on("switchTeam", (d, cb) => {
    if (!p || p.mode !== "tdm" || !d) return;
    const nt = sanitizeTeam(d.team);
    if (nt === p.team) {
      if (typeof cb === "function") cb({ ok: true, team: p.team });
      return;
    }
    p.team = nt;
    p.streak = 0;
    spawnPlayer(p);
    p.room.rosterDirty = true;
    io.to(p.room.key).emit("chat", { id: 0, n: "SERVER", m: p.name + " switched to " + (nt === "CT" ? "Counter-Terrorists" : "Terrorists"), sys: 1 });
    io.to(p.room.key).emit("ros", roster(p.room));
    if (typeof cb === "function") cb({ ok: true, team: p.team });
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
    io.to(p.room.key).emit("chat", { id: p.id, n: p.name, s: p.skin, t: p.team, m });
  });

  sock.on("disconnect", () => {
    if (!p) return;
    const room = p.room;
    room.players.delete(p.id);
    sockToPlayer.delete(sock.id);
    io.to(room.key).emit("leave", { id: p.id });
    io.to(room.key).emit("chat", { id: 0, n: "SERVER", m: p.name + " left the match", sys: 1 });
    room.rosterDirty = true;
    const wasBots = room.mode === "bots";
    p = null;
    if (wasBots) balanceBots();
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
