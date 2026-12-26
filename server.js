// ============================================================================
//  server.js  -  COUNTER 10V / DUST CS2 ARENA multiplayer engine
//  * 4 Game Modes on Dust 2:
//      1) "bomb" : CS2 Bomb Defusal (MR12 First to 13, Halftime swap, Plant &
//                  Defuse C4 on Site A / B, Dropped C4 pickup, Spectator mode)
//      2) "tdm"  : Terrorists vs Counter-Terrorists Deathmatch (First to 50)
//      3) "ffa"  : All For Themselves PvP (no bots)
//      4) "bots" : Practice FFA with AI bots (bots ONLY spawn in this mode)
//  * Mandatory nickname entry (no accounts/email required, up to 20+ friends)
//  * WebRTC P2P Voice Chat signaling (Team Radio + All/Enemy Voice Chat)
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
const MAX_BOTS_BY_MODE = { bomb: 20, tdm: 20, ffa: 30, bots: 30, "1v1": 6 };
const DEFAULT_BOTS_BY_MODE = { bomb: 0, tdm: 0, ffa: 0, bots: 5, "1v1": 0 };
const RESPAWN_MS = 2500;
const PROTECT_MS = 2000;
const MAX_ROOM_HUMANS = 24;     // easily handles 10-20 friend lobbies

// TDM constants
const TDM_MATCH_MS = 10 * 60 * 1000; // 10:00 match timer
const TDM_SCORE_LIMIT = 50;          // first to 50 kills wins
const TDM_INTERMISSION_MS = 6500;    // 6.5s victory screen before next match

// CS2 Bomb Defusal constants (MR12)
const BOMB_ROUNDS_TO_WIN = 13;       // first to 13 rounds wins
const BOMB_HALFTIME_ROUNDS = 12;     // side swap after 12 rounds
const BOMB_FREEZE_MS = 4500;         // 4.5s round start freeze time
const BOMB_ROUND_MS = 115 * 1000;    // 1:55 round clock
const BOMB_C4_MS = 40 * 1000;        // 40s C4 detonation countdown
const BOMB_PLANT_MS = 3200;          // 3.2s hold E to plant
const BOMB_DEFUSE_MS = 5000;         // 5.0s hold E to defuse
const BOMB_POST_ROUND_MS = 5000;     // 5.0s post-round banner
const BOMB_INTERMISSION_MS = 8000;   // 8.0s match end celebration

const MODES = ["bomb", "1v1", "tdm", "ffa", "bots"];
const DUEL_ROUNDS_TO_WIN = 9;
const DUEL_FREEZE_MS = 2000;
const DUEL_ROUND_MS = 60 * 1000;
const DUEL_POST_ROUND_MS = 2800;
const DUEL_INTERMISSION_MS = 5500;
const BOT_NAMES = [
  "Sandstorm", "Rusty", "Nomad", "Scorpion", "Dune", "Mirage",
  "Tuco", "Cactus", "Bedouin", "Camel", "Oasis", "Pharaoh",
  "Viper", "Kestrel", "Jackal", "Falcon", "Raptor", "Cobra",
  "Golem", "Valkyrie", "Bandit", "Striker", "Mantis", "Hawk",
  "Dagger", "Reaper", "Warden", "Titan", "Specter", "Ghost",
  "Cipher", "Vector", "Anubis", "Sphinx",
];
const WEAPON_ORDER = ["ak47", "m4a1", "awp", "deagle", "knife", "c4", "xm1014", "rpg", "frag", "drone"];
const SELECTABLE_WEAPONS = WEAPON_ORDER.filter((id) => id !== "c4");

let MAPLIB = null;
let MAP1V1 = null;
let W = null; // WEAPONS
let RANKLIB = null;
let PROJLIB = null;
let io = null;
let ready = null;

function mapFor(room) {
  return room && room.mode === "1v1" && MAP1V1 ? MAP1V1 : MAPLIB;
}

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

function isTeamMode(m) {
  return m === "bomb" || m === "tdm" || m === "1v1";
}
function validateMandatoryName(n) {
  return String(n || "").replace(/[^\p{L}\p{N} _\-.]/gu, "").replace(/\s+/g, " ").trim().slice(0, 16);
}
function uniqueRoomName(room, base) {
  const exists = (cand) => {
    const low = cand.toLowerCase();
    for (const q of room.players.values()) if (q.name.toLowerCase() === low) return true;
    return false;
  };
  if (!exists(base)) return base;
  for (let i = 2; i <= 99; i++) {
    const sfx = "_" + i;
    const cand = base.slice(0, 16 - sfx.length) + sfx;
    if (!exists(cand)) return cand;
  }
  return base;
}
function sanitizeMode(m) {
  return MODES.includes(m) ? m : "bomb";
}
function sanitizeTeam(t) {
  return t === "CT" ? "CT" : "T";
}
function autoBalanceTeam(room, requested) {
  if (requested === "CT" || requested === "T") return requested;
  let ct = 0, tt = 0;
  for (const p of room.players.values()) {
    if (p.team === "CT") ct++;
    else if (p.team === "T") tt++;
  }
  return ct <= tt ? "CT" : "T";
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
//  Room & Game State (4 isolated rooms: bomb, tdm, ffa, bots)
// ----------------------------------------------------------------------------
let nextId = 1;
const sockToPlayer = new Map();

function freshBombState() {
  return {
    round: 1,
    phase: "waiting",       // "waiting" | "freeze" | "live" | "planted" | "round_end" | "match_end"
    endsAt: 0,
    bothTeamsActive: false, // true when round started with >=1 CT and >=1 T
    carrierId: 0,
    carrierTurn: 0,
    dropped: null,          // { x, y, z, dropBy, dropAt }
    planted: null,          // { x, y, z, site, planterId, planterName, plantedAt, explodesAt }
    planting: null,         // { id, name, site, x, z, startedAt, endsAt }
    defusing: null,         // { id, name, startedAt, endsAt }
    roundWinner: "",
    roundReason: "",
    halftimeSwapped: false,
  };
}

function makeRoom(mode) {
  return {
    mode,
    key: "room:" + mode,
    players: new Map(), // id -> player
    targetBots: DEFAULT_BOTS_BY_MODE[mode] ?? 0,
    maxBots: MAX_BOTS_BY_MODE[mode] ?? 20,
    teamScore: { T: 0, CT: 0 },
    matchPhase: "live", // used in tdm
    matchEndsAt: 0,
    matchWinner: "",
    matchMvp: "",
    lastTdmSync: 0,
    bomb: mode === "bomb" ? freshBombState() : null,
    lastBombSync: 0,
    rosterDirty: true,
    lastRoster: 0,
    projectiles: [],
    nextProjId: 1,
    allowedWeapons: null, // null = all weapons; otherwise non-empty array from SELECTABLE_WEAPONS
    infAmmo: false,       // true = unlimited reserve ammo (auto-enabled when weapons are restricted)
  };
}
const rooms = {
  bomb: makeRoom("bomb"),
  "1v1": makeRoom("1v1"),
  tdm: makeRoom("tdm"),
  ffa: makeRoom("ffa"),
  bots: makeRoom("bots"),
};

function roomHumanCount(room) { let n = 0; for (const p of room.players.values()) if (!p.bot && p.sock) n++; return n; }
function roomBotCount(room) { let n = 0; for (const p of room.players.values()) if (p.bot) n++; return n; }

function teamCounts(room) {
  let ctTotal = 0, tTotal = 0, ctAlive = 0, tAlive = 0;
  for (const p of room.players.values()) {
    if (p.team === "CT") { ctTotal++; if (p.alive) ctAlive++; }
    else if (p.team === "T") { tTotal++; if (p.alive) tAlive++; }
  }
  return { ctTotal, tTotal, ctAlive, tAlive };
}

// ----------------------------------------------------------------------------
//  TDM Mode Helpers
// ----------------------------------------------------------------------------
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
  clearRoomProjectiles(room);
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

// ----------------------------------------------------------------------------
//  CS2 Bomb Defusal Mode Engine
// ----------------------------------------------------------------------------
function bombPayload(room) {
  const b = room.bomb;
  const t = now();
  const remMs = b.endsAt ? Math.max(0, b.endsAt - t) : BOMB_ROUND_MS;
  const tc = teamCounts(room);
  return {
    round: b.round,
    phase: b.phase,
    score: { CT: room.teamScore.CT, T: room.teamScore.T },
    limit: BOMB_ROUNDS_TO_WIN,
    remMs,
    ctAlive: tc.ctAlive,
    tAlive: tc.tAlive,
    ctTotal: tc.ctTotal,
    tTotal: tc.tTotal,
    bothTeamsActive: b.bothTeamsActive,
    carrierId: b.carrierId,
    dropped: b.dropped ? { x: b.dropped.x, y: b.dropped.y, z: b.dropped.z } : null,
    planted: b.planted ? { x: b.planted.x, y: b.planted.y, z: b.planted.z, site: b.planted.site, by: b.planted.planterName } : null,
    planting: b.planting ? { id: b.planting.id, n: b.planting.name, site: b.planting.site, p: clamp((t - b.planting.startedAt) / BOMB_PLANT_MS, 0, 1) } : null,
    defusing: b.defusing ? { id: b.defusing.id, n: b.defusing.name, p: clamp((t - b.defusing.startedAt) / BOMB_DEFUSE_MS, 0, 1) } : null,
    roundWinner: b.roundWinner,
    roundReason: b.roundReason,
    matchWinner: room.matchWinner,
    mvp: room.matchMvp,
  };
}

function broadcastBomb(room) {
  if (!io || room.mode !== "bomb") return;
  room.lastBombSync = now();
  io.to(room.key).emit("bomb", bombPayload(room));
}

function assignBombCarrier(room) {
  const b = room.bomb;
  for (const p of room.players.values()) p.hasBomb = false;
  const aliveTs = [...room.players.values()].filter((p) => p.team === "T" && p.alive);
  if (!aliveTs.length) {
    b.carrierId = 0;
    return;
  }
  const chosen = aliveTs[b.carrierTurn % aliveTs.length];
  b.carrierTurn++;
  b.carrierId = chosen.id;
  chosen.hasBomb = true;
}

function startBombRound(room, announceText) {
  const b = room.bomb;
  if (roomHumanCount(room) === 0) {
    clearRoomProjectiles(room);
    room.teamScore = { CT: 0, T: 0 };
    Object.assign(b, freshBombState());
    return;
  }
  clearRoomProjectiles(room);
  const t = now();
  const tc = teamCounts(room);
  b.phase = "freeze";
  b.endsAt = t + BOMB_FREEZE_MS;
  b.bothTeamsActive = tc.ctTotal > 0 && tc.tTotal > 0;
  b.carrierId = 0;
  b.dropped = null;
  b.planted = null;
  b.planting = null;
  b.defusing = null;
  b.roundWinner = "";
  b.roundReason = "";

  // Spawn all players cleanly across their team spawn slots without overlap
  let ctIdx = 0, tIdx = 0;
  for (const p of room.players.values()) {
    p.respawnAt = 0;
    p.hasBomb = false;
    if (p.wep === "c4") p.wep = p.team === "CT" ? "m4a1" : "ak47";
    const slotIdx = p.team === "CT" ? ctIdx++ : tIdx++;
    spawnPlayer(p, slotIdx);
  }
  assignBombCarrier(room);
  room.rosterDirty = true;
  broadcastBomb(room);
  if (io) {
    io.to(room.key).emit("ros", roster(room));
    io.to(room.key).emit("bomb:event", { type: "round_freeze", round: b.round, carrierId: b.carrierId });
    if (announceText) {
      io.to(room.key).emit("chat", { id: 0, n: "SERVER", m: announceText, sys: 1 });
    }
  }
}

function resetBombMatch(room, announceText) {
  room.teamScore = { CT: 0, T: 0 };
  room.matchWinner = "";
  room.matchMvp = "";
  const turn = room.bomb ? room.bomb.carrierTurn : 0;
  room.bomb = freshBombState();
  room.bomb.carrierTurn = turn;
  for (const p of room.players.values()) {
    p.kills = 0; p.deaths = 0; p.hsKills = 0; p.streak = 0;
  }
  startBombRound(room, announceText || `CS2 Bomb Defusal LIVE! First to ${BOMB_ROUNDS_TO_WIN} rounds wins.`);
}

function dropBombFromPlayer(p, intentional) {
  const room = p.room;
  if (!room || room.mode !== "bomb") return;
  const b = room.bomb;
  if (b.carrierId !== p.id) return;
  p.hasBomb = false;
  if (b.planting && b.planting.id === p.id) b.planting = null;
  if (p.wep === "c4") {
    p.wep = "ak47";
    if (p.sock && p.alive) p.sock.emit("forceWep", { w: "ak47" });
  }
  b.carrierId = 0;
  if (b.phase === "freeze" || b.phase === "live") {
    const gy = round2(MAPLIB.groundAt(p.x, p.z, p.y));
    b.dropped = { x: round2(p.x), y: gy, z: round2(p.z), dropBy: intentional ? p.id : 0, dropAt: now() };
    if (io) io.to(room.key).emit("bomb:event", { type: "dropped", by: p.name, x: b.dropped.x, y: b.dropped.y, z: b.dropped.z });
  }
  broadcastBomb(room);
}

function endBombRound(room, winner, reason) {
  const b = room.bomb;
  if (!b || b.phase === "round_end" || b.phase === "match_end" || b.phase === "waiting") return;
  const t = now();
  b.planting = null;
  b.defusing = null;
  b.roundWinner = winner;
  b.roundReason = reason;
  if (winner === "CT" || winner === "T") {
    room.teamScore[winner]++;
  }

  let mvp = null;
  for (const p of room.players.values()) {
    if (!mvp || p.kills > mvp.kills || (p.kills === mvp.kills && p.deaths < mvp.deaths)) mvp = p;
  }
  room.matchMvp = mvp ? `${mvp.name} (${mvp.kills}K / ${mvp.deaths}D)` : "";

  if (room.teamScore.CT >= BOMB_ROUNDS_TO_WIN || room.teamScore.T >= BOMB_ROUNDS_TO_WIN) {
    b.phase = "match_end";
    b.endsAt = t + BOMB_INTERMISSION_MS;
    room.matchWinner = room.teamScore.CT > room.teamScore.T ? "CT" : "T";
    const winTxt = room.matchWinner === "CT" ? "COUNTER-TERRORISTS WIN THE MATCH!" : "TERRORISTS WIN THE MATCH!";
    if (io) io.to(room.key).emit("chat", { id: 0, n: "SERVER", m: `${winTxt} (${room.teamScore.CT} - ${room.teamScore.T})`, sys: 1 });
  } else {
    b.phase = "round_end";
    b.endsAt = t + BOMB_POST_ROUND_MS;
    const winTxt = winner === "CT" ? "Counter-Terrorists win the round" : "Terrorists win the round";
    if (io) io.to(room.key).emit("chat", { id: 0, n: "SERVER", m: `[Round ${b.round}] ${winTxt} — ${reason}`, sys: 1 });
  }
  if (io) io.to(room.key).emit("bomb:event", { type: "round_end", winner, reason, score: { ...room.teamScore } });
  broadcastBomb(room);
}

function checkBombElimination(room) {
  if (!room || room.mode !== "bomb") return;
  const b = room.bomb;
  if (b.phase !== "live" && b.phase !== "planted" && b.phase !== "freeze") return;
  const tc = teamCounts(room);
  // Only end on elimination when both teams are populated in the match
  if (!b.bothTeamsActive && !(tc.ctTotal > 0 && tc.tTotal > 0)) {
    // If solo team was practicing and every player on that solo team died (e.g. fall damage / C4 blast), respawn round!
    if (tc.ctAlive + tc.tAlive === 0 && (tc.ctTotal + tc.tTotal) > 0 && b.phase !== "planted") {
      endBombRound(room, tc.tTotal > 0 ? "CT" : "T", "Round reset");
    }
    return;
  }
  if (b.phase === "planted") {
    // When bomb is planted, killing all Ts does NOT end the round (CTs must still defuse!).
    // Killing all CTs wins immediately for Terrorists!
    if (tc.ctTotal > 0 && tc.ctAlive === 0) {
      endBombRound(room, "T", "Counter-Terrorists eliminated!");
    }
  } else {
    if (tc.ctTotal > 0 && tc.ctAlive === 0) {
      endBombRound(room, "T", "Counter-Terrorists eliminated!");
    } else if (tc.tTotal > 0 && tc.tAlive === 0) {
      endBombRound(room, "CT", "Terrorists eliminated!");
    }
  }
}

// ----------------------------------------------------------------------------
//  Player Creation & Spawning
// ----------------------------------------------------------------------------
function eyeOf(p) { return p.crouch ? 1.1 : 1.7; }

function freshAmmo() {
  const a = {};
  for (const id of WEAPON_ORDER) a[id] = { mag: W[id].mag, res: W[id].reserve };
  return a;
}

function isWeaponAllowed(room, id) {
  if (id === "c4") return true;
  if (!room || !room.allowedWeapons) return true;
  return room.allowedWeapons.includes(id);
}

function defaultWeaponFor(room, team) {
  const pref = team === "CT" ? "m4a1" : "ak47";
  if (!room || !room.allowedWeapons) return pref;
  if (room.allowedWeapons.includes(pref)) return pref;
  return room.allowedWeapons[0] || pref;
}

function roomWeaponsPayload(room) {
  return {
    mode: room.mode,
    allowed: room.allowedWeapons ? [...room.allowedWeapons] : null,
    infAmmo: !!room.infAmmo,
  };
}

function setRoomWeapons(room, allowed, infAmmo, actorName = "") {
  if (!room) return { mode: "", allowed: null, infAmmo: false };
  if (allowed === null) {
    room.allowedWeapons = null;
  } else if (Array.isArray(allowed)) {
    const clean = SELECTABLE_WEAPONS.filter((id) => allowed.includes(id));
    if (clean.length >= SELECTABLE_WEAPONS.length) {
      room.allowedWeapons = null;
    } else if (clean.length > 0) {
      room.allowedWeapons = clean;
    }
  }
  if (typeof infAmmo === "boolean") {
    room.infAmmo = infAmmo;
  } else if (room.allowedWeapons !== null) {
    room.infAmmo = true;
  }

  for (const q of room.players.values()) {
    if (q.wep !== "c4" && !isWeaponAllowed(room, q.wep)) {
      releasePlayerDrone(q);
      q.wep = q.bot ? botPickWeapon(q, 20) : defaultWeaponFor(room, q.team);
      q.reloadEnd = 0;
      if (q.sock) q.sock.emit("forceWep", { w: q.wep });
    }
    if (room.infAmmo) {
      for (const id of SELECTABLE_WEAPONS) {
        if (q.ammo[id]) q.ammo[id].res = Math.max(q.ammo[id].res, W[id].reserve);
      }
    }
    if (q.sock && q.ammo[q.wep]) {
      q.sock.emit("ammo", { w: q.wep, mag: q.ammo[q.wep].mag, res: q.ammo[q.wep].res });
    }
  }

  const payload = roomWeaponsPayload(room);
  if (io) {
    io.to(room.key).emit("weapons:sync", payload);
    if (actorName) {
      const names = payload.allowed ? payload.allowed.map((id) => W[id] ? W[id].name : id).join(", ") : "ALL weapons";
      const infTxt = payload.infAmmo ? " (∞ ammo)" : "";
      io.to(room.key).emit("chat", { id: 0, n: "SERVER", m: `${actorName} set weapons: ${names}${infTxt}`, sys: 1 });
    }
  }
  return payload;
}

function makePlayer(room, { name, skin, bot, sock, team }) {
  const cleanTeam = isTeamMode(room.mode) ? sanitizeTeam(team) : "";
  const defaultWep = defaultWeaponFor(room, cleanTeam);
  const p = {
    id: nextId++, room, mode: room.mode, team: cleanTeam,
    name, skin: clamp(skin | 0, 0, 5), bot: !!bot, sock: sock || null,
    x: 0, y: 0, z: 0, yaw: 0, pitch: 0, crouch: false, wep: defaultWep,
    hp: 100, armor: 100, alive: false, kills: 0, deaths: 0, hsKills: 0, streak: 0, best: 0,
    elo: 1000, ping: 0, protUntil: 0, respawnAt: 0, ammo: freshAmmo(),
    reloadEnd: 0, reloadWep: null, nextFire: 0, hist: [], lastState: now(), budget: 3, lastCorr: 0, lastChat: 0,
    stat: null, ai: null, vx: 0, vy: 0, vz: 0, onGround: true, h: 1.8, lastShotAt: 0,
    hasBomb: false, spawnPos: { x: 0, y: 0, z: 0 },
    activeDroneId: 0,
    voiceReady: false, voiceCh: "",
  };
  if (!bot) { p.stat = statFor(name); p.elo = p.stat.elo; }
  room.players.set(p.id, p);
  return p;
}

function isSameTeam(a, b) {
  return !!(a && b && isTeamMode(a.mode) && a.team && a.team === b.team);
}

function pickSpawn(room, self, slotIndex) {
  const ML = mapFor(room);
  if ((room.mode === "bomb" || room.mode === "1v1") && self.team && ML.MAP.teamSpawns && ML.MAP.teamSpawns[self.team]) {
    const tPool = ML.MAP.teamSpawns[self.team];
    if (typeof slotIndex === "number") return tPool[slotIndex % tPool.length];
    let best = tPool[0], bestD = -1;
    for (const s of tPool) {
      let minD = Infinity;
      for (const q of room.players.values()) {
        if (!q.alive || q === self) continue;
        minD = Math.min(minD, Math.hypot(q.x - s.x, q.z - s.z));
      }
      if (minD > bestD) { bestD = minD; best = s; }
    }
    return best;
  }

  const spawns = ML.MAP.spawns;
  let pool = spawns;
  if (room.mode === "tdm" && self.team) {
    const side = (MAPLIB.MAP.teamSpawns && MAPLIB.MAP.teamSpawns[self.team]) ||
      spawns.filter((s) => (self.team === "T" ? s.z > 0 : s.z <= 0));
    if (side.length >= 3) pool = side;
  }
  const enemies = [];
  for (const q of room.players.values()) {
    if (!q.alive || q === self) continue;
    if (isTeamMode(room.mode) && isSameTeam(self, q)) continue;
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

function spawnPlayer(p, slotIndex) {
  const room = p.room;
  const s = pickSpawn(room, p, slotIndex);
  p.x = s.x; p.y = s.y; p.z = s.z;
  p.spawnPos = { x: s.x, y: s.y, z: s.z };
  p.vx = p.vy = p.vz = 0; p.onGround = true; p.crouch = false; p.h = 1.8;
  // Face toward map center / objectives (T faces North 0, CT faces South PI)
  p.yaw = (room.mode === "bomb" || room.mode === "1v1") ? (p.team === "CT" ? Math.PI : 0) : Math.atan2(s.x, s.z);
  p.pitch = 0;
  p.hp = 100; p.armor = 100; p.alive = true;
  p.protUntil = (room.mode === "bomb" || room.mode === "1v1") ? 0 : now() + PROTECT_MS;
  p.ammo = freshAmmo();
  p.reloadEnd = 0; p.reloadWep = null;
  p.nextFire = now() + 300;
  p.hist = [];
  p.budget = 3.5; p.lastState = now();
  p.activeDroneId = 0;
  if (p.wep === "c4" && !p.hasBomb) p.wep = defaultWeaponFor(room, p.team);
  else if (p.wep !== "c4" && !isWeaponAllowed(room, p.wep)) p.wep = defaultWeaponFor(room, p.team);
  if (p.bot) { p.wep = botPickWeapon(p, 20); initBotAI(p); }
  if (io) io.to(room.key).emit("spawn", { id: p.id, x: round2(p.x), y: round2(p.y), z: round2(p.z), yaw: round2(p.yaw) });
  if (p.sock) {
    p.sock.emit("you", { x: p.x, y: p.y, z: p.z, yaw: p.yaw, hp: p.hp, armor: p.armor, ammo: p.ammo, wep: p.wep, team: p.team, alive: true });
  }
}

function syncRoomBots(room) {
  if (!room) return;
  const want = clamp(room.targetBots | 0, 0, room.maxBots);
  room.targetBots = want;
  let have = roomBotCount(room);
  const removed = have > want;
  const added = have < want;

  while (have > want) {
    const preferTeam = isTeamMode(room.mode)
      ? (() => {
          const tc = teamCounts(room);
          return tc.ctTotal > tc.tTotal ? "CT" : tc.tTotal > tc.ctTotal ? "T" : null;
        })()
      : null;
    let victim = null;
    for (const p of room.players.values()) {
      if (!p.bot) continue;
      if (!victim) { victim = p; continue; }
      const pMatch = preferTeam && p.team === preferTeam ? 1 : 0;
      const vMatch = preferTeam && victim.team === preferTeam ? 1 : 0;
      if (pMatch > vMatch || (pMatch === vMatch && !p.alive && victim.alive)) {
        victim = p;
      }
    }
    if (!victim) break;
    if (room.mode === "bomb" && room.bomb) {
      if (room.bomb.carrierId === victim.id) dropBombFromPlayer(victim, false);
      if (room.bomb.planting && room.bomb.planting.id === victim.id) room.bomb.planting = null;
      if (room.bomb.defusing && room.bomb.defusing.id === victim.id) room.bomb.defusing = null;
    }
    room.players.delete(victim.id);
    if (io) io.to(room.key).emit("leave", { id: victim.id });
    have--;
  }

  while (have < want) {
    const used = new Set([...room.players.values()].map((p) => p.name));
    const pool = BOT_NAMES.filter((n) => !used.has(n));
    const name = pool.length ? pool[Math.floor(Math.random() * pool.length)] : "Bot" + nextId;
    const team = isTeamMode(room.mode) ? autoBalanceTeam(room, null) : "";
    const b = makePlayer(room, { name, skin: Math.floor(Math.random() * 6), bot: true, team });
    b.ping = 0;
    spawnPlayer(b);
    have++;
  }

  if (removed) {
    if (room.mode === "bomb" && room.bomb) {
      if (!room.bomb.carrierId && !room.bomb.dropped && !room.bomb.planted && (room.bomb.phase === "freeze" || room.bomb.phase === "live")) {
        assignBombCarrier(room);
      }
      checkBombElimination(room);
      broadcastBomb(room);
    } else if (room.mode === "1v1") {
      if (room.matchPhase === "live") {
        const tc = teamCounts(room);
        if (tc.ctTotal > 0 && tc.tTotal > 0 && (tc.ctAlive === 0 || tc.tAlive === 0)) {
          endDuelRound(room, tc.ctAlive > 0 ? "CT" : "T", "Opponent eliminated");
        } else if (io) {
          io.to(room.key).emit("duel", duelPayload(room));
        }
      } else if (io) {
        io.to(room.key).emit("duel", duelPayload(room));
      }
    }
  }

  if (added) {
    if (room.mode === "bomb" && room.bomb && roomHumanCount(room) > 0) {
      const tc = teamCounts(room);
      if (!room.bomb.bothTeamsActive && tc.ctTotal > 0 && tc.tTotal > 0) {
        resetBombMatch(room, "Both teams ready! Match LIVE — Round 1!");
      } else if ((room.bomb.phase === "freeze" || room.bomb.phase === "live") && !room.bomb.carrierId && !room.bomb.dropped && !room.bomb.planted) {
        assignBombCarrier(room);
        broadcastBomb(room);
      } else {
        broadcastBomb(room);
      }
    } else if (room.mode === "1v1" && io && roomHumanCount(room) > 0) {
      io.to(room.key).emit("duel", duelPayload(room));
    }
  }

  room.rosterDirty = true;
  if (io) io.to(room.key).emit("ros", roster(room));
}

function setRoomBots(room, nextCount, actorName = "") {
  if (!room) return { mode: "", count: 0, max: 0 };
  const clamped = clamp(Math.trunc(Number(nextCount) || 0), 0, room.maxBots);
  const prev = room.targetBots;
  room.targetBots = clamped;
  syncRoomBots(room);
  const payload = { mode: room.mode, count: room.targetBots, max: room.maxBots };
  if (io) {
    io.to(room.key).emit("bots:sync", payload);
    if (actorName && clamped !== prev) {
      io.to(room.key).emit("chat", { id: 0, n: "SERVER", m: `${actorName} set AI bots to ${clamped}/${room.maxBots}`, sys: 1 });
    }
  }
  return payload;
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
function canFightInRoom(room) {
  if (room.mode === "tdm") return room.matchPhase !== "ended";
  if (room.mode === "1v1") return room.matchPhase !== "freeze" && room.matchPhase !== "match_end";
  if (room.mode === "bomb") {
    const ph = room.bomb.phase;
    return ph === "live" || ph === "planted" || ph === "round_end";
  }
  return true;
}

// ----------------------------------------------------------------------------
//  1v1 AIM Duel Helpers (First to 9 rounds)
// ----------------------------------------------------------------------------
function duelPayload(room) {
  const t = now();
  const tc = teamCounts(room);
  return {
    round: room.duelRound || 1,
    phase: room.matchPhase === "ended" ? "match_end" : (room.matchPhase || "live"),
    score: { CT: room.teamScore.CT, T: room.teamScore.T },
    limit: DUEL_ROUNDS_TO_WIN,
    remMs: room.matchEndsAt ? Math.max(0, room.matchEndsAt - t) : DUEL_ROUND_MS,
    winner: room.matchWinner || "",
    mvp: room.matchMvp || "",
    ctAlive: tc.ctAlive,
    tAlive: tc.tAlive,
    ctTotal: tc.ctTotal,
    tTotal: tc.tTotal,
  };
}
function startDuelRound(room, announce) {
  if (roomHumanCount(room) === 0) {
    room.teamScore = { CT: 0, T: 0 };
    room.duelRound = 1;
    room.matchPhase = "waiting";
    room.matchEndsAt = 0;
    return;
  }
  room.matchPhase = "freeze";
  room.matchEndsAt = now() + DUEL_FREEZE_MS;
  room.matchWinner = "";
  clearRoomProjectiles(room);
  let ctI = 0, tI = 0;
  for (const p of room.players.values()) {
    p.respawnAt = 0;
    spawnPlayer(p, p.team === "CT" ? ctI++ : tI++);
  }
  io.to(room.key).emit("duel", duelPayload(room));
  if (announce) io.to(room.key).emit("chat", { id: 0, n: "SERVER", m: announce, sys: 1 });
}
function endDuelRound(room, winner, reason) {
  if (room.matchPhase === "round_end" || room.matchPhase === "match_end") return;
  if (winner === "CT" || winner === "T") room.teamScore[winner]++;
  room.matchWinner = winner;
  room.matchMvp = reason;
  if (room.teamScore.CT >= DUEL_ROUNDS_TO_WIN || room.teamScore.T >= DUEL_ROUNDS_TO_WIN) {
    room.matchPhase = "match_end";
    room.matchEndsAt = now() + DUEL_INTERMISSION_MS;
  } else {
    room.matchPhase = "round_end";
    room.matchEndsAt = now() + DUEL_POST_ROUND_MS;
  }
  io.to(room.key).emit("duel", duelPayload(room));
}

function applyDamage(victim, attacker, dmg, hs, weaponId, dist) {
  if (!victim.alive) return 0;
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
  releasePlayerDrone(victim);

  // If bomb carrier or defuser dies in Bomb mode, drop C4 / stop defuse
  if (room.mode === "bomb") {
    if (room.bomb.carrierId === victim.id) dropBombFromPlayer(victim, false);
    if (room.bomb.planting && room.bomb.planting.id === victim.id) { room.bomb.planting = null; broadcastBomb(room); }
    if (room.bomb.defusing && room.bomb.defusing.id === victim.id) { room.bomb.defusing = null; broadcastBomb(room); }
  }

  victim.alive = false; victim.hp = 0;
  victim.deaths++; victim.streak = 0;
  victim.respawnAt = (room.mode === "bomb" || room.mode === "1v1") ? 0 : now() + RESPAWN_MS;
  victim.reloadEnd = 0;

  const isC4Blast = weaponId === "c4";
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
  if (!victim.bot && !isC4Blast) {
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
    ts: isTeamMode(room.mode) ? { ...room.teamScore } : null,
  });
  if (victim.sock) {
    victim.sock.emit("dead", {
      k: self ? 0 : killer.id, kn: self ? "" : killer.name, w: weaponId, d: Math.round(dist || 0), hs: !!hs,
      kx: self ? victim.x : killer.x, kz: self ? victim.z : killer.z,
      ms: room.mode === "bomb" ? 0 : RESPAWN_MS,
      spectate: room.mode === "bomb",
      elo: victim.elo, delta: vDelta,
    });
  }
  if (!self && killer.sock) killer.sock.emit("elo", { elo: killer.elo, delta: eloDelta });

  if (room.mode === "tdm" && room.matchPhase === "live") {
    io.to(room.key).emit("tdm", tdmPayload(room));
    if (room.teamScore.CT >= TDM_SCORE_LIMIT || room.teamScore.T >= TDM_SCORE_LIMIT) {
      endTdmMatch(room, "Score limit reached.");
    }
  } else if (room.mode === "1v1") {
    const tc = teamCounts(room);
    if (tc.ctAlive === 0 || tc.tAlive === 0) {
      const winSide = tc.ctAlive === 0 ? "T" : "CT";
      endDuelRound(room, winSide, self ? "Fall damage" : `${killer.name} won the duel!`);
    } else if (io) {
      io.to(room.key).emit("duel", duelPayload(room));
    }
  } else if (room.mode === "bomb") {
    checkBombElimination(room);
    broadcastBomb(room);
  }
}

function cancelProtection(p) { p.protUntil = 0; }

function fireBullet(shooter, dir, weaponId, pelletIdx = 0) {
  const room = shooter.room;
  const wdef = W[weaponId];
  const eye = eyeOf(shooter);
  const ox = shooter.x, oy = shooter.y + eye, oz = shooter.z;
  const [dx, dy, dz] = dir;
  const t = now();
  const rewind = shooter.bot ? 0 : clamp(shooter.ping / 2 + 100, 0, 300);
  const world = mapFor(room).rayWorld(ox, oy, oz, dx, dy, dz, wdef.range);
  let bestT = world ? world.t : wdef.range;
  let hit = null;
  for (const v of room.players.values()) {
    if (v === shooter || !v.alive || v.protUntil > t) continue;
    if (isSameTeam(shooter, v)) continue; // No friendly fire in team modes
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
  // Mid-air drone shoot-down counterplay
  for (let i = 0; i < room.projectiles.length; i++) {
    const pr = room.projectiles[i];
    if (pr.k !== "drone") continue;
    if (pr.owner === shooter || (pr.owner && isSameTeam(shooter, pr.owner))) continue;
    const td = rayAABB(
      ox, oy, oz, dx, dy, dz,
      [pr.x - 0.42, pr.y - 0.32, pr.z - 0.42],
      [pr.x + 0.42, pr.y + 0.32, pr.z + 0.42],
      bestT
    );
    if (td !== null && td < bestT) { bestT = td; hit = { drone: pr }; }
  }
  const ex = ox + dx * bestT, ey = oy + dy * bestT, ez = oz + dz * bestT;
  const msg = {
    a: shooter.id, w: weaponId, o: [round2(ox), round2(oy), round2(oz)], e: [round2(ex), round2(ey), round2(ez)],
    n: world && !hit ? [world.nx, world.ny, world.nz] : [0, 1, 0], k: (hit && hit.v) ? "player" : (hit && hit.drone) ? "stone" : world ? world.kind : "none",
  };
  if (pelletIdx) msg.pi = pelletIdx;
  let destroyedDrone = null;
  if (hit && hit.drone) {
    let raw = wdef.dmg;
    if (wdef.falloff) {
      raw = Math.round(raw * clamp(1 - Math.max(0, bestT - wdef.falloff[0]) / wdef.falloff[1], 0.2, 1));
    }
    hit.drone.hp -= raw;
    msg.dh = { id: hit.drone.id, hp: Math.max(0, hit.drone.hp), dmg: raw };
    if (hit.drone.hp <= 0) destroyedDrone = hit.drone;
  } else if (hit) {
    let raw = hit.hs ? wdef.hs : wdef.dmg;
    if (wdef.falloff) {
      raw = Math.round(raw * clamp(1 - Math.max(0, bestT - wdef.falloff[0]) / wdef.falloff[1], 0.2, 1));
    }
    const dmg = applyDamage(hit.v, shooter, raw, hit.hs, weaponId, bestT);
    msg.h = { v: hit.v.id, hs: hit.hs, dmg, hp: Math.max(0, hit.v.hp) };
  }
  io.to(room.key).emit("shot", msg);
  if (destroyedDrone) {
    const idx = room.projectiles.indexOf(destroyedDrone);
    if (idx >= 0) {
      room.projectiles.splice(idx, 1);
      if (destroyedDrone.owner && destroyedDrone.owner.activeDroneId === destroyedDrone.id) {
        destroyedDrone.owner.activeDroneId = 0;
      }
      if (!shooter.bot && shooter.stat) {
        shooter.stat.elo += 10;
        shooter.elo = shooter.stat.elo;
        scheduleSave();
        if (shooter.sock) shooter.sock.emit("elo", { elo: shooter.elo, delta: 10 });
      }
      explodeProjectile(room, destroyedDrone, true, shooter.name);
    }
  }
  shooter.lastShotAt = t;
  if (pelletIdx === 0) {
    for (const b of room.players.values()) {
      if (!b.bot || !b.alive || b === shooter || !b.ai) continue;
      if (isSameTeam(b, shooter)) continue;
      if (Math.hypot(b.x - shooter.x, b.z - shooter.z) < 35 && !b.ai.target) b.ai.heard = { x: shooter.x, y: shooter.y, z: shooter.z, t };
    }
  }
}

function clearRoomProjectiles(room) {
  if (!room) return;
  const had = room.projectiles.length > 0;
  room.projectiles.length = 0;
  for (const q of room.players.values()) q.activeDroneId = 0;
  if (had && io) io.to(room.key).emit("proj:clear");
}

function releasePlayerDrone(p) {
  if (!p || !p.activeDroneId) return;
  const pr = p.room.projectiles.find((x) => x.id === p.activeDroneId);
  if (pr) pr.steered = false;
  p.activeDroneId = 0;
}

function spawnProjectile(p, dir, k, opt) {
  const def = PROJLIB.PROJ[k];
  const room = p.room;
  const t = now();
  const launch = PROJLIB.calcProjLaunch(
    k, p.x, p.y + eyeOf(p), p.z, dir,
    opt ? opt.pvx : 0, opt ? opt.pvz : 0
  );
  const pr = {
    id: room.nextProjId++,
    ...launch,
    owner: p,
    born: t,
    fuseAt: t + def.fuse * 1000,
    hp: def.hp || 0,
    directId: 0,
    bonked: new Set(),
  };
  if (k === "drone") p.activeDroneId = pr.id;
  room.projectiles.push(pr);
  const msg = {
    id: pr.id, k, a: p.id,
    x: round2(pr.x), y: round2(pr.y), z: round2(pr.z),
    vx: round2(pr.vx), vy: round2(pr.vy), vz: round2(pr.vz),
  };
  if (k === "drone") {
    msg.yaw = round2(pr.yaw);
    msg.pitch = round2(pr.pitch);
    msg.hp = pr.hp;
  }
  io.to(room.key).emit("proj", msg);
  p.lastShotAt = t;
}

function explodeProjectile(room, pr, shotDown = false, byName = "") {
  const def = PROJLIB.PROJ[pr.k];
  const ML = mapFor(room);
  const t = now();
  const owner = pr.owner && room.players.get(pr.owner.id) === pr.owner ? pr.owner : null;
  if (pr.owner && pr.owner.activeDroneId === pr.id) pr.owner.activeDroneId = 0;
  const nx = pr.nx || 0, ny = pr.ny ?? 1, nz = pr.nz || 0;
  const radius = shotDown ? 2.6 : def.radius;
  const maxDmg = shotDown ? 55 : def.dmg;
  const boomMsg = {
    id: pr.id, k: pr.k, a: owner ? owner.id : 0, t: owner ? owner.team : "",
    x: round2(pr.x), y: round2(pr.y), z: round2(pr.z),
    nx: round2(nx), ny: round2(ny), nz: round2(nz),
  };
  if (shotDown) {
    boomMsg.shotDown = 1;
    boomMsg.by = byName;
  }
  io.to(room.key).emit("boom", boomMsg);
  // Alert nearby enemy bots to the explosion sound
  for (const b of room.players.values()) {
    if (!b.bot || !b.alive || !b.ai) continue;
    if (owner && b !== owner && isSameTeam(owner, b)) continue;
    if (Math.hypot(b.x - pr.x, b.z - pr.z) < 48 && !b.ai.target) {
      b.ai.heard = { x: pr.x, y: pr.y, z: pr.z, t };
    }
  }
  const knockR = radius * 1.15;
  for (const v of [...room.players.values()]) {
    if (!v.alive || v.protUntil > t) continue;
    if (owner && v !== owner && isSameTeam(owner, v)) continue;
    const dx = v.x - pr.x, dy = v.y + 0.9 - pr.y, dz = v.z - pr.z;
    const d = Math.hypot(dx, dy, dz);
    if (d <= knockR) {
      // Allow blast knockback / rocket-jumping without anti-speedhack rubber-banding
      v.budget = Math.max(v.budget, 7.5);
      if (v.bot) {
        const kf = (1 - d / knockR) * (shotDown ? 5 : (def.knock || 10));
        const dl = d || 1;
        v.vx += (dx / dl) * kf * 0.7;
        v.vz += (dz / dl) * kf * 0.7;
        v.vy = Math.max(v.vy, 3.2 * (1 - d / knockR));
        v.onGround = false;
      }
    }
    let dmg = 0;
    if (v.id === pr.directId && !shotDown) {
      dmg = maxDmg;
    } else if (d <= radius) {
      if (ML.lineOfSight(pr.x, pr.y + 0.25, pr.z, v.x, v.y + 1.0, v.z) ||
          ML.lineOfSight(pr.x, pr.y + 0.25, pr.z, v.x, v.y + 1.6, v.z)) {
        dmg = Math.round(maxDmg * Math.pow(1 - d / radius, 0.85));
      }
    }
    if (v === owner) dmg = Math.round(dmg * 0.42);
    if (dmg > 0) applyDamage(v, owner, dmg, false, pr.k, d);
  }
}

function stepProjectiles(room, dt, t) {
  if (!room.projectiles.length) return;
  const ML = mapFor(room);
  const bounds = room.mode === "1v1" ? { x: 17.4, z: 11.4 } : { x: 68.4, z: 68.4 };
  const droneSync = [];
  for (let i = room.projectiles.length - 1; i >= 0; i--) {
    const pr = room.projectiles[i];
    const ox = pr.x, oy = pr.y, oz = pr.z;
    let boom = PROJLIB.stepProjectile(pr, dt, ML.rayWorld, null, bounds) || t >= pr.fuseAt;
    const sx = pr.x - ox, sy = pr.y - oy, sz = pr.z - oz;
    const segLen = Math.hypot(sx, sy, sz);
    const ux = segLen > 1e-4 ? sx / segLen : 0;
    const uy = segLen > 1e-4 ? sy / segLen : 0;
    const uz = segLen > 1e-4 ? sz / segLen : 0;

    if (pr.k === "rpg" || pr.k === "drone") {
      const hr = pr.k === "drone" ? 0.52 : 0.48;
      let bestT = segLen + 1;
      let hitV = null;
      for (const v of room.players.values()) {
        if (!v.alive || v === pr.owner || v.protUntil > t) continue;
        if (pr.owner && isSameTeam(pr.owner, v)) continue;
        const h = v.crouch ? 1.25 : 1.88;
        const bMin = [v.x - hr, v.y, v.z - hr];
        const bMax = [v.x + hr, v.y + h, v.z + hr];
        const inside = ox >= bMin[0] && ox <= bMax[0] && oy >= bMin[1] && oy <= bMax[1] && oz >= bMin[2] && oz <= bMax[2];
        const th = inside ? 0 : (segLen > 1e-4 ? rayAABB(ox, oy, oz, ux, uy, uz, bMin, bMax, segLen) : null);
        if (th !== null && th < bestT) { bestT = th; hitV = v; }
      }
      if (hitV) {
        pr.x = ox + ux * bestT;
        pr.y = oy + uy * bestT;
        pr.z = oz + uz * bestT;
        pr.directId = hitV.id;
        pr.nx = 0; pr.ny = 1; pr.nz = 0;
        boom = true;
      }
    } else if (!boom && pr.k === "frag" && segLen > 1e-4) {
      for (const v of room.players.values()) {
        if (!v.alive || v === pr.owner || v.protUntil > t || pr.bonked.has(v.id)) continue;
        if (pr.owner && isSameTeam(pr.owner, v)) continue;
        const h = v.crouch ? 1.25 : 1.88;
        const bMin = [v.x - 0.48, v.y, v.z - 0.48];
        const bMax = [v.x + 0.48, v.y + h, v.z + 0.48];
        const th = rayAABB(ox, oy, oz, ux, uy, uz, bMin, bMax, segLen);
        if (th !== null) {
          pr.bonked.add(v.id);
          const owner = pr.owner && room.players.get(pr.owner.id) === pr.owner ? pr.owner : null;
          applyDamage(v, owner, 4, false, "frag", Math.hypot(v.x - ox, v.z - oz));
          const bt = Math.max(0, th - 0.14);
          pr.x = ox + ux * bt;
          pr.y = oy + uy * bt;
          pr.z = oz + uz * bt;
          pr.vx *= -0.35;
          pr.vz *= -0.35;
          pr.vy = Math.min(pr.vy, 1.5);
          io.to(room.key).emit("proj:sync", {
            id: pr.id,
            x: round2(pr.x), y: round2(pr.y), z: round2(pr.z),
            vx: round2(pr.vx), vy: round2(pr.vy), vz: round2(pr.vz),
          });
          break;
        }
      }
    }

    if (boom) {
      room.projectiles.splice(i, 1);
      explodeProjectile(room, pr);
    } else if (pr.k === "drone") {
      droneSync.push([
        pr.id, round2(pr.x), round2(pr.y), round2(pr.z),
        round2(pr.yaw), round2(pr.pitch), pr.thr | 0,
        Math.max(0, Math.round(pr.hp)), pr.steered === false ? 0 : 1,
      ]);
    }
  }
  if (droneSync.length && io) {
    io.to(room.key).volatile.emit("drone:sync", droneSync);
  }
}

function tryShoot(p, dir, opt) {
  const t = now();
  if (!p.alive || !canFightInRoom(p.room)) return false;
  if (p.activeDroneId && p.room.projectiles.some((x) => x.id === p.activeDroneId)) return false;
  if (p.mode === "bomb" && p.room.bomb.defusing && p.room.bomb.defusing.id === p.id) {
    p.room.bomb.defusing = null;
    broadcastBomb(p.room);
  }
  const wdef = W[p.wep];
  if (!wdef || wdef.melee || wdef.utility || !isWeaponAllowed(p.room, p.wep)) return false;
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
  if (wdef.projectile) {
    spawnProjectile(p, dir, wdef.projectile, opt);
  } else if (wdef.pellets) {
    const pSpread = (opt && opt.zoomed && wdef.scopedPelletSpread) ? wdef.scopedPelletSpread : wdef.pelletSpread;
    for (let i = 0; i < wdef.pellets; i++) {
      const dx = dir[0] + gaussish() * pSpread;
      const dy = dir[1] + gaussish() * pSpread * 0.7;
      const dz = dir[2] + gaussish() * pSpread;
      const l = Math.hypot(dx, dy, dz) || 1;
      fireBullet(p, [dx / l, dy / l, dz / l], p.wep, i);
    }
  } else {
    fireBullet(p, dir, p.wep);
  }
  return true;
}

function startReload(p) {
  const t = now();
  if (!p.alive) return;
  const wdef = W[p.wep];
  if (!wdef || wdef.melee || wdef.utility || !isWeaponAllowed(p.room, p.wep)) return;
  const am = p.ammo[p.wep];
  if (p.reloadEnd > t || am.mag >= wdef.mag || (am.res <= 0 && !p.room.infAmmo)) return;
  p.reloadEnd = t + wdef.reload * 1000; p.reloadWep = p.wep;
  io.to(p.room.key).emit("reloading", { id: p.id, w: p.wep });
}
function finishReload(p) {
  const am = p.ammo[p.reloadWep];
  const wdef = W[p.reloadWep];
  p.reloadEnd = 0;
  if (!am || p.wep !== p.reloadWep) return;
  const need = wdef.mag - am.mag;
  const unlimited = p.bot || p.room.infAmmo;
  const take = unlimited ? need : Math.min(need, am.res);
  am.mag += take;
  if (!unlimited) am.res -= take;
  else am.res = Math.max(am.res, wdef.reserve);
  if (p.sock) p.sock.emit("ammo", { w: p.reloadWep, mag: am.mag, res: am.res });
}

function doMelee(p, kind) {
  const t = now();
  if (!p.alive || p.wep !== "knife" || !canFightInRoom(p.room) || !isWeaponAllowed(p.room, "knife")) return;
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
    if (!mapFor(room).lineOfSight(ex, ey, ez, v.x, v.y + 1.0, v.z)) continue;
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
//  Easier Smart AI bots (available in ALL modes)
// ----------------------------------------------------------------------------
const BOT_SPEED = 5.2;

function initBotAI(b) {
  const r = Math.random();
  b.ai = {
    pref: r < 0.38 ? "ak47" : r < 0.74 ? "m4a1" : r < 0.80 ? "awp" : "deagle",
    skill: rnd(1.45, 2.25),
    react: rnd(0.55, 0.95),
    target: null, reactT: 0, seenT: 0, lastSeen: null, senseT: rnd(0, 0.25),
    strafeDir: Math.random() < 0.5 ? -1 : 1, strafeT: rnd(0.6, 1.6),
    burst: 0, burstPause: 0, aimHead: false,
    goal: -1, cur: -1, stuckT: 0, lastX: b.x, lastZ: b.z, stuckN: 0, wanderT: 0,
    heard: null, switchT: 0, yawGoal: b.yaw,
  };
  const ML = mapFor(b.room);
  b.ai.cur = ML.nearestWaypoint(b.x, b.y, b.z);
  botNewGoal(b);
}

function botNewGoal(b) {
  const ML = mapFor(b.room);
  const wps = ML.MAP.waypoints;
  const ai = b.ai;
  const minD = b.room.mode === "1v1" ? 6 : 14;
  for (let tries = 0; tries < 12; tries++) {
    const g = Math.floor(Math.random() * wps.length);
    if (g !== ai.cur && ML.waypointReachable(ai.cur, g) && Math.hypot(wps[g].x - b.x, wps[g].z - b.z) > minD) { ai.goal = g; return; }
  }
  ai.goal = Math.floor(Math.random() * wps.length);
}

function botPickWeapon(b, dist) {
  const a = b.ammo, ai = b.ai;
  const room = b.room;
  const has = (id) => a[id] && (a[id].mag + a[id].res > 0 || room.infAmmo);
  const botCapable = ["ak47", "m4a1", "awp", "deagle", "xm1014", "knife"].filter((id) => isWeaponAllowed(room, id));
  if (!botCapable.length) {
    return (room.allowedWeapons && room.allowedWeapons[0]) || "ak47";
  }
  let want = ai && botCapable.includes(ai.pref) ? ai.pref : botCapable[0];
  if (dist > 55 && botCapable.includes("awp") && has("awp") && ai && ai.pref === "awp") want = "awp";
  if (dist < 3 && botCapable.includes("knife") && Math.random() < 0.12) want = "knife";
  if (!has(want) && want !== "knife") {
    want = botCapable.includes("deagle") && has("deagle") ? "deagle" : botCapable[0];
  }
  if (want === "awp" && dist < 10 && botCapable.includes("deagle") && has("deagle")) want = "deagle";
  return want;
}

function gaussish() { return (Math.random() + Math.random() + Math.random() - 1.5) / 1.5; }

function botSense(b, t) {
  const ai = b.ai;
  const room = b.room;
  const ML = mapFor(room);
  const eye = [b.x, b.y + 1.6, b.z];
  let best = null, bd = Infinity;
  const fwd = [-Math.sin(b.yaw), -Math.cos(b.yaw)];
  for (const v of room.players.values()) {
    if (v === b || !v.alive || v.protUntil > t) continue;
    if (isSameTeam(b, v)) continue;
    const dx = v.x - b.x, dz = v.z - b.z, d = Math.hypot(dx, dz);
    if (d > 62 || d < 1e-3) continue;
    const dot = (dx * fwd[0] + dz * fwd[1]) / d;
    const recentlyHurt = b.lastShotAt && t - b.lastShotAt < 1200;
    if (dot < 0.42 && !(ai.target === v.id) && !recentlyHurt && d > 8) continue;
    if (d >= bd) continue;
    const vh = v.crouch ? 1.2 : 1.8;
    if (ML.lineOfSight(eye[0], eye[1], eye[2], v.x, v.y + vh * 0.62, v.z) ||
        ML.lineOfSight(eye[0], eye[1], eye[2], v.x, v.y + vh - 0.15, v.z)) { best = v; bd = d; }
  }
  if (best) {
    if (ai.target !== best.id) { ai.target = best.id; ai.reactT = ai.react * rnd(0.85, 1.25); ai.burst = 0; ai.burstPause = 0; }
    ai.lastSeen = { x: best.x, y: best.y, z: best.z, t };
    ai.seenT = t;
  } else if (ai.target) {
    const tv = room.players.get(ai.target);
    if (!tv || !tv.alive || isSameTeam(b, tv) || t - ai.seenT > 2200) ai.target = null;
  }
}

function botStep(b, dt, t) {
  const ai = b.ai;
  const room = b.room;
  const ML = mapFor(room);
  if (!ai) return;
  if ((room.mode === "bomb" && room.bomb && room.bomb.phase === "freeze") || (room.mode === "1v1" && room.matchPhase === "freeze")) {
    b.vx = 0; b.vz = 0;
    return;
  }
  const canFight = canFightInRoom(room);
  ai.senseT -= dt;
  if (ai.senseT <= 0) { ai.senseT = rnd(0.18, 0.3) * (room.targetBots > 12 ? 1.6 : 1); botSense(b, t); }

  const target = ai.target ? room.players.get(ai.target) : null;
  const visible = !!target && target.alive && !isSameTeam(b, target) && t - ai.seenT < 300;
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
    if (canFight && ai.reactT <= 0 && yawErr < 0.15 && t >= b.nextFire && !(b.reloadEnd > t)) {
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
      ai.goal = ML.nearestWaypoint(ai.heard.x, ai.heard.y, ai.heard.z);
      ai.heard = null;
    } else if (ai.lastSeen && t - ai.lastSeen.t < 3000 && !ai.chasing) {
      ai.goal = ML.nearestWaypoint(ai.lastSeen.x, ai.lastSeen.y, ai.lastSeen.z);
      ai.chasing = true;
    }
    if (t - (ai.lastSeen ? ai.lastSeen.t : 0) > 3500) ai.chasing = false;
    const wps = ML.MAP.waypoints;
    if (ai.cur < 0 || ai.cur >= wps.length) ai.cur = ML.nearestWaypoint(b.x, b.y, b.z);
    if (ai.goal < 0 || ai.goal >= wps.length) botNewGoal(b);
    let next = ai.cur === ai.goal ? ai.goal : ML.nextWaypointToward(ai.cur, ai.goal);
    if (next < 0 || next >= wps.length) { ai.cur = ML.nearestWaypoint(b.x, b.y, b.z); botNewGoal(b); next = ai.cur; }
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
      if (ai.stuckN > 2) { ai.cur = ML.nearestWaypoint(b.x, b.y, b.z); botNewGoal(b); ai.stuckN = 0; }
    } else ai.stuckN = 0;
    ai.stuckT = 0; ai.lastX = b.x; ai.lastZ = b.z;
  }

  const wl = Math.hypot(wishX, wishZ) || 1;
  const sp = speedBase * moveMul * Math.min(1, wl);
  b.vx = (wishX / wl) * sp * (wishX || wishZ ? 1 : 0);
  b.vz = (wishZ / wl) * sp * (wishX || wishZ ? 1 : 0);
  b.h = 1.8;
  for (let i = 0; i < 2; i++) ML.moveEntity(b, dt / 2);
  const limX = room.mode === "1v1" ? 17.4 : 68.5;
  const limZ = room.mode === "1v1" ? 11.4 : 68.5;
  b.x = clamp(b.x, -limX, limX); b.z = clamp(b.z, -limZ, limZ);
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
//  CS2 Bomb Tick Step
// ----------------------------------------------------------------------------
function stepBombRoom(room, t) {
  const b = room.bomb;
  const hasHumans = roomHumanCount(room) > 0;
  if (!hasHumans) {
    if (b.phase !== "waiting") {
      room.teamScore = { CT: 0, T: 0 };
      room.matchWinner = "";
      room.matchMvp = "";
      room.bomb = freshBombState();
    }
    return false;
  }

  if (b.phase === "waiting") {
    startBombRound(room, "Round 1 starting!");
  } else if (b.phase === "freeze" && t >= b.endsAt) {
    b.phase = "live";
    b.endsAt = t + BOMB_ROUND_MS;
    io.to(room.key).emit("bomb:event", { type: "round_live", round: b.round });
    broadcastBomb(room);
  } else if (b.phase === "live") {
    // Dropped C4 auto-pickup by alive Terrorists
    if (b.dropped) {
      for (const p of room.players.values()) {
        if (!p.alive || p.team !== "T") continue;
        if (b.dropped.dropBy === p.id && t - b.dropped.dropAt < 1300) continue;
        if (Math.hypot(p.x - b.dropped.x, p.z - b.dropped.z) <= 1.9 && Math.abs(p.y - b.dropped.y) <= 1.8) {
          b.carrierId = p.id;
          p.hasBomb = true;
          b.dropped = null;
          io.to(room.key).emit("bomb:event", { type: "pickup", id: p.id, n: p.name });
          broadcastBomb(room);
          break;
        }
      }
    }
    // Planting progress validation & completion
    if (b.planting) {
      const planter = room.players.get(b.planting.id);
      const curSite = planter ? MAPLIB.bombsiteAt(planter.x, planter.z) : "";
      const moved = planter ? Math.hypot(planter.x - b.planting.x, planter.z - b.planting.z) : 99;
      if (!planter || !planter.alive || planter.team !== "T" || b.carrierId !== planter.id || curSite !== b.planting.site || moved > 1.35) {
        b.planting = null;
        broadcastBomb(room);
      } else if (t >= b.planting.endsAt) {
        // BOMB PLANTED!
        const site = b.planting.site;
        planter.hasBomb = false;
        if (planter.wep === "c4") {
          planter.wep = "ak47";
          if (planter.sock) planter.sock.emit("forceWep", { w: "ak47" });
        }
        b.carrierId = 0;
        b.planting = null;
        const gy = round2(MAPLIB.groundAt(planter.x, planter.z, planter.y));
        b.planted = {
          x: round2(planter.x), y: gy, z: round2(planter.z),
          site, planterId: planter.id, planterName: planter.name,
          plantedAt: t, explodesAt: t + BOMB_C4_MS,
        };
        b.phase = "planted";
        b.endsAt = t + BOMB_C4_MS;
        if (planter.stat) {
          planter.stat.elo += 15;
          planter.elo = planter.stat.elo;
          scheduleSave();
          if (planter.sock) planter.sock.emit("elo", { elo: planter.elo, delta: 15 });
        }
        io.to(room.key).emit("bomb:event", { type: "planted", site, by: planter.name, x: b.planted.x, y: b.planted.y, z: b.planted.z });
        io.to(room.key).emit("chat", { id: 0, n: "SERVER", m: `THE BOMB HAS BEEN PLANTED AT SITE ${site} by ${planter.name}! (40s)`, sys: 1 });
        broadcastBomb(room);
      }
    }
    // Round clock expired before plant -> Counter-Terrorists win!
    if (b.phase === "live" && t >= b.endsAt) {
      endBombRound(room, "CT", "Time expired — Bomb sites defended!");
    }
  } else if (b.phase === "planted" && b.planted) {
    // Defusing progress validation & completion
    if (b.defusing) {
      const def = room.players.get(b.defusing.id);
      const dist = def ? Math.hypot(def.x - b.planted.x, def.z - b.planted.z) : 99;
      const dy = def ? Math.abs(def.y - b.planted.y) : 99;
      if (!def || !def.alive || def.team !== "CT" || dist > 3.2 || dy > 2.2) {
        b.defusing = null;
        broadcastBomb(room);
      } else if (t >= b.defusing.endsAt) {
        // BOMB DEFUSED!
        const defName = def.name;
        const site = b.planted.site;
        const px = b.planted.x, py = b.planted.y, pz = b.planted.z;
        b.defusing = null;
        if (def.stat) {
          def.stat.elo += 25;
          def.elo = def.stat.elo;
          scheduleSave();
          if (def.sock) def.sock.emit("elo", { elo: def.elo, delta: 25 });
        }
        io.to(room.key).emit("bomb:event", { type: "defused", site, by: defName, x: px, y: py, z: pz });
        endBombRound(room, "CT", `Bomb defused by ${defName}!`);
      }
    }
    // C4 Detonation!
    if (b.phase === "planted" && t >= b.endsAt) {
      const px = b.planted.x, py = b.planted.y, pz = b.planted.z, site = b.planted.site;
      b.defusing = null;
      io.to(room.key).emit("bomb:event", { type: "exploded", site, x: px, y: py, z: pz });
      // End round FIRST as T victory, then apply lethal blast damage around the bombsite
      endBombRound(room, "T", `Site ${site} destroyed — Target bombed!`);
      for (const v of room.players.values()) {
        if (!v.alive) continue;
        const d = Math.hypot(v.x - px, v.y - py, v.z - pz);
        if (d < 42) {
          const blastDmg = Math.max(15, Math.round(280 * (1 - d / 42)));
          applyDamage(v, null, blastDmg, true, "c4", d);
        }
      }
    }
  } else if (b.phase === "round_end" && t >= b.endsAt) {
    // Check CS2 MR12 Halftime team swap at 12 rounds
    if (room.teamScore.CT + room.teamScore.T === BOMB_HALFTIME_ROUNDS && !b.halftimeSwapped) {
      b.halftimeSwapped = true;
      const tmp = room.teamScore.CT;
      room.teamScore.CT = room.teamScore.T;
      room.teamScore.T = tmp;
      for (const p of room.players.values()) {
        p.team = p.team === "CT" ? "T" : "CT";
        p.wep = p.team === "CT" ? "m4a1" : "ak47";
      }
      b.round++;
      startBombRound(room, "HALFTIME! Teams have swapped sides!");
    } else {
      b.round++;
      startBombRound(room);
    }
  } else if (b.phase === "match_end" && t >= b.endsAt) {
    resetBombMatch(room, "New CS2 Bomb Defusal match started!");
  }

  // Periodic sync (faster while planting/defusing so progress bars stay smooth)
  const syncInterval = (b.planting || b.defusing) ? 200 : 1000;
  if (t - room.lastBombSync >= syncInterval) {
    broadcastBomb(room);
  }
  return true;
}

// ----------------------------------------------------------------------------
//  Main tick (updates all 4 rooms independently)
// ----------------------------------------------------------------------------
function tick() {
  const t = now();
  const dt = TICK_MS / 1000;

  for (const mode of MODES) {
    const room = rooms[mode];
    const hasHumans = roomHumanCount(room) > 0;
    if (!hasHumans && room.players.size === 0) continue;

    if (mode === "bomb") {
      if (!stepBombRoom(room, t)) continue;
    } else if (mode === "1v1") {
      if (!hasHumans) {
        room.teamScore = { CT: 0, T: 0 };
        room.duelRound = 1;
        room.matchPhase = "waiting";
        room.matchEndsAt = 0;
        continue;
      }
      if (room.matchPhase === "waiting") {
        room.duelRound = 1;
        startDuelRound(room, "AIM 1v1 Duel LIVE — First to " + DUEL_ROUNDS_TO_WIN + " rounds!");
      } else if (room.matchPhase === "freeze" && t >= room.matchEndsAt) {
        room.matchPhase = "live";
        room.matchEndsAt = t + DUEL_ROUND_MS;
        io.to(room.key).emit("duel", duelPayload(room));
      } else if (room.matchPhase === "live" && t >= room.matchEndsAt) {
        const tc = teamCounts(room);
        endDuelRound(room, tc.ctAlive >= tc.tAlive ? "CT" : "T", "Time expired");
      } else if (room.matchPhase === "round_end" && t >= room.matchEndsAt) {
        room.duelRound = (room.duelRound || 1) + 1;
        startDuelRound(room);
      } else if (room.matchPhase === "match_end" && t >= room.matchEndsAt) {
        room.teamScore = { CT: 0, T: 0 };
        room.duelRound = 1;
        startDuelRound(room, "New 1v1 Duel started!");
      }
      if (t - room.lastTdmSync >= 1000) {
        room.lastTdmSync = t;
        io.to(room.key).emit("duel", duelPayload(room));
      }
    } else if (mode === "tdm") {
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

    if (hasHumans) stepProjectiles(room, dt, t);
    else room.projectiles.length = 0;

    for (const p of room.players.values()) {
      if (p.reloadEnd && p.reloadEnd <= t) finishReload(p);
      if (!p.alive) {
        if (mode !== "bomb" && mode !== "1v1" && p.respawnAt && t >= p.respawnAt && (p.bot || p.sock)) {
          p.respawnAt = 0;
          spawnPlayer(p);
        }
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
      const flags = (p.alive ? 1 : 0) | (p.crouch ? 2 : 0) | (p.protUntil > t ? 4 : 0) | (p.reloadEnd > t ? 8 : 0) | (p.hasBomb ? 16 : 0);
      list.push([p.id, round2(p.x), round2(p.y), round2(p.z), round2(p.yaw), round2(p.pitch), flags, Math.max(0, WEAPON_ORDER.indexOf(p.wep)), Math.max(0, Math.round(p.hp))]);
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
      a: p.alive ? 1 : 0, c4: p.hasBomb ? 1 : 0, vc: p.voiceCh || "",
    });
  }
  return out;
}

function teamRoomList(room) {
  const CT = [], T = [];
  for (const p of room.players.values()) {
    const item = { id: p.id, n: p.name, elo: p.elo, k: p.kills, d: p.deaths };
    if (p.team === "CT") CT.push(item);
    else T.push(item);
  }
  CT.sort((a, b) => b.k - a.k || a.d - b.d);
  T.sort((a, b) => b.k - a.k || a.d - b.d);
  return { CT, T };
}

function lobbyInfo() {
  const modeBots = (r) => ({ bots: roomBotCount(r), targetBots: r.targetBots, maxBots: r.maxBots });
  const bombH = roomHumanCount(rooms.bomb);
  const duelH = roomHumanCount(rooms["1v1"]);
  const tdmH = roomHumanCount(rooms.tdm);
  const ffaH = roomHumanCount(rooms.ffa);
  const botsH = roomHumanCount(rooms.bots);
  const totalBots = MODES.reduce((acc, m) => acc + roomBotCount(rooms[m]), 0);
  return {
    humans: bombH + duelH + tdmH + ffaH + botsH,
    bots: totalBots,
    modes: {
      bomb: { humans: bombH, ...modeBots(rooms.bomb), ...teamRoomList(rooms.bomb), ...bombPayload(rooms.bomb) },
      "1v1": { humans: duelH, ...modeBots(rooms["1v1"]), ...teamRoomList(rooms["1v1"]), ...duelPayload(rooms["1v1"]) },
      tdm: { humans: tdmH, ...modeBots(rooms.tdm), ...teamRoomList(rooms.tdm), ...tdmPayload(rooms.tdm) },
      ffa: { humans: ffaH, ...modeBots(rooms.ffa) },
      bots: { humans: botsH, ...modeBots(rooms.bots) },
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
    const cleanBase = validateMandatoryName(data.name);
    if (cleanBase.length < 2) {
      if (typeof cb === "function") cb({ err: "Please enter your nickname (2-16 characters)!" });
      return;
    }
    const mode = sanitizeMode(data.mode);
    const room = rooms[mode];
    if (roomHumanCount(room) >= MAX_ROOM_HUMANS) {
      if (typeof cb === "function") cb({ err: "Room is full (max " + MAX_ROOM_HUMANS + " players)!" });
      return;
    }
    const name = uniqueRoomName(room, cleanBase);
    const team = isTeamMode(mode) ? autoBalanceTeam(room, data.team) : "";
    const wasEmpty = roomHumanCount(room) === 0;

    p = makePlayer(room, { name, skin: num(data.skin, 0), bot: false, sock, team });
    sockToPlayer.set(sock.id, p);
    sock.join(room.key);

    if (mode === "bots") {
      syncRoomBots(room);
      spawnPlayer(p);
    } else if (mode === "1v1") {
      // Auto-assign opposite faction if both are picked
      const tc = teamCounts(room);
      if (tc.ctTotal > 0 && tc.tTotal === 0) p.team = "T";
      else if (tc.tTotal > 0 && tc.ctTotal === 0) p.team = "CT";
      p.wep = p.team === "CT" ? "m4a1" : "ak47";
      if (wasEmpty || room.matchPhase === "waiting") {
        room.duelRound = 1;
        startDuelRound(room, "1v1 Aim Arena ready! Waiting for opponent...");
      } else {
        startDuelRound(room, `${p.name} joined! 1v1 Duel starting!`);
      }
    } else if (mode === "tdm") {
      if (wasEmpty || !room.matchEndsAt) {
        room.matchPhase = "live";
        room.matchEndsAt = now() + TDM_MATCH_MS;
        room.matchWinner = "";
        room.matchMvp = "";
      }
      spawnPlayer(p);
    } else if (mode === "bomb") {
      const b = room.bomb;
      const tc = teamCounts(room);
      if (wasEmpty || b.phase === "waiting") {
        startBombRound(room, "Round 1 starting!");
      } else if (!b.bothTeamsActive && tc.ctTotal > 0 && tc.tTotal > 0) {
        // Second side just got its first player — launch real 0-0 match!
        resetBombMatch(room, "Both teams ready! Match LIVE — Round 1!");
      } else if (b.phase === "freeze") {
        spawnPlayer(p);
        if (p.team === "T" && !b.carrierId && !b.dropped && !b.planted) {
          b.carrierId = p.id;
          p.hasBomb = true;
        }
        broadcastBomb(room);
      } else {
        // Round is already live/planted: join as spectator until next round starts
        const sp = pickSpawn(room, p);
        p.x = sp.x; p.y = sp.y; p.z = sp.z;
        p.alive = false; p.hp = 0; p.respawnAt = 0;
        broadcastBomb(room);
      }
    } else {
      spawnPlayer(p);
    }

    if (typeof cb === "function") {
      cb({
        id: p.id, name: p.name, mode, team: p.team, t: now(),
        roster: roster(room),
        bots: { count: room.targetBots, max: room.maxBots },
        weapons: roomWeaponsPayload(room),
        tdm: mode === "tdm" ? tdmPayload(room) : null,
        duel: mode === "1v1" ? duelPayload(room) : null,
        bomb: mode === "bomb" ? bombPayload(room) : null,
        you: { x: p.x, y: p.y, z: p.z, yaw: p.yaw, hp: p.hp, armor: p.armor, ammo: p.ammo, wep: p.wep, team: p.team, alive: p.alive },
      });
    }
    const tag = p.team ? ` [${p.team}]` : "";
    const specNote = (mode === "bomb" && !p.alive) ? " (spectating current round)" : "";
    io.to(room.key).emit("chat", { id: 0, n: "SERVER", m: p.name + tag + " joined the match" + specNote, sys: 1 });
    room.rosterDirty = true;
  });

  sock.on("bots:set", (d, cb) => {
    d = d || {};
    const targetRoom = p ? p.room : (MODES.includes(d.mode) ? rooms[d.mode] : null);
    if (!targetRoom) return;
    let next;
    if (typeof d.delta === "number" && isFinite(d.delta)) next = targetRoom.targetBots + Math.trunc(d.delta);
    else if (typeof d.count === "number" && isFinite(d.count)) next = Math.trunc(d.count);
    else return;
    const res = setRoomBots(targetRoom, next, p ? p.name : "");
    if (typeof cb === "function") cb({ ok: true, ...res });
  });

  sock.on("weapons:set", (d, cb) => {
    if (!p || !p.room || !d) return;
    const res = setRoomWeapons(p.room, d.allowed, d.infAmmo, p.name);
    if (typeof cb === "function") cb({ ok: true, ...res });
  });

  sock.on("switchTeam", (d, cb) => {
    if (!p || !isTeamMode(p.mode) || !d) return;
    const nt = sanitizeTeam(d.team);
    if (nt === p.team) {
      if (typeof cb === "function") cb({ ok: true, team: p.team });
      return;
    }
    const room = p.room;
    releasePlayerDrone(p);
    if (room.mode === "bomb") {
      if (room.bomb.carrierId === p.id) dropBombFromPlayer(p, false);
      if (room.bomb.planting && room.bomb.planting.id === p.id) room.bomb.planting = null;
      if (room.bomb.defusing && room.bomb.defusing.id === p.id) room.bomb.defusing = null;
    }
    p.team = nt;
    p.streak = 0;
    p.wep = nt === "CT" ? "m4a1" : "ak47";

    if (room.mode === "bomb") {
      const b = room.bomb;
      const tc = teamCounts(room);
      if (!b.bothTeamsActive && tc.ctTotal > 0 && tc.tTotal > 0) {
        resetBombMatch(room, "Both teams ready! Match LIVE — Round 1!");
      } else if (b.phase === "freeze") {
        spawnPlayer(p);
        if (!b.carrierId && !b.dropped && !b.planted) assignBombCarrier(room);
        broadcastBomb(room);
      } else {
        p.alive = false; p.hp = 0; p.respawnAt = 0;
        if (p.sock) p.sock.emit("dead", { k: 0, kn: "", w: "fall", d: 0, hs: false, kx: p.x, kz: p.z, ms: 0, spectate: true, elo: p.elo, delta: 0 });
        checkBombElimination(room);
        broadcastBomb(room);
      }
    } else {
      spawnPlayer(p);
    }

    room.rosterDirty = true;
    io.to(room.key).emit("chat", { id: 0, n: "SERVER", m: p.name + " switched to " + (nt === "CT" ? "Counter-Terrorists" : "Terrorists"), sys: 1 });
    io.to(room.key).emit("ros", roster(room));
    if (typeof cb === "function") cb({ ok: true, team: p.team });
  });

  // ---- CS2 Bomb Actions (Plant / Defuse / Drop) ----------------------------
  sock.on("bomb:plant", (d) => {
    if (!p || !p.alive || p.mode !== "bomb" || p.team !== "T") return;
    const room = p.room, b = room.bomb;
    const act = d && d.act === "stop" ? "stop" : "start";
    if (act === "stop") {
      if (b.planting && b.planting.id === p.id) { b.planting = null; broadcastBomb(room); }
      return;
    }
    if (b.phase !== "live" || b.carrierId !== p.id || b.planted) return;
    const site = MAPLIB.bombsiteAt(p.x, p.z);
    if (!site) return;
    if (b.planting && b.planting.id === p.id) return;
    const t = now();
    b.planting = { id: p.id, name: p.name, site, x: p.x, z: p.z, startedAt: t, endsAt: t + BOMB_PLANT_MS };
    io.to(room.key).emit("bomb:event", { type: "plant_start", id: p.id, site, x: round2(p.x), y: round2(p.y), z: round2(p.z) });
    broadcastBomb(room);
  });

  sock.on("bomb:defuse", (d) => {
    if (!p || !p.alive || p.mode !== "bomb" || p.team !== "CT") return;
    const room = p.room, b = room.bomb;
    const act = d && d.act === "stop" ? "stop" : "start";
    if (act === "stop") {
      if (b.defusing && b.defusing.id === p.id) { b.defusing = null; broadcastBomb(room); }
      return;
    }
    if (b.phase !== "planted" || !b.planted) return;
    if (b.defusing && b.defusing.id !== p.id) return; // another CT is already defusing
    if (Math.hypot(p.x - b.planted.x, p.z - b.planted.z) > 3.1 || Math.abs(p.y - b.planted.y) > 2.1) return;
    if (b.defusing && b.defusing.id === p.id) return;
    const t = now();
    b.defusing = { id: p.id, name: p.name, startedAt: t, endsAt: t + BOMB_DEFUSE_MS };
    io.to(room.key).emit("bomb:event", { type: "defuse_start", id: p.id, site: b.planted.site, x: b.planted.x, y: b.planted.y, z: b.planted.z });
    broadcastBomb(room);
  });

  sock.on("bomb:drop", () => {
    if (!p || !p.alive || p.mode !== "bomb") return;
    dropBombFromPlayer(p, true);
  });

  // ---- WebRTC Voice Chat Signaling (Team & All/Enemy Voice!) ----------------
  sock.on("voice:join", (cb) => {
    if (!p) return;
    p.voiceReady = true;
    const peers = [];
    for (const q of p.room.players.values()) {
      if (q.id !== p.id && !q.bot && q.sock && q.voiceReady) {
        peers.push({ id: q.id, n: q.name, t: q.team });
      }
    }
    sock.to(p.room.key).emit("voice:peer", { id: p.id, n: p.name, t: p.team, join: true });
    if (typeof cb === "function") cb({ peers });
  });

  sock.on("voice:signal", (d) => {
    if (!p || !d || !d.to) return;
    const target = p.room.players.get(d.to);
    if (!target || target.bot || !target.sock) return;
    target.sock.emit("voice:signal", {
      from: p.id,
      sdp: d.sdp || null,
      ice: d.ice || null,
    });
  });

  sock.on("voice:talk", (d) => {
    if (!p) return;
    const on = !!(d && d.on);
    let ch = d && d.ch === "team" ? "team" : "all";
    if (!isTeamMode(p.mode)) ch = "all";
    const next = on ? ch : "";
    if (p.voiceCh === next) return;
    p.voiceCh = next;
    io.to(p.room.key).emit("voice:talk", { id: p.id, n: p.name, t: p.team, ch: p.voiceCh });
  });

  // ---- Movement & Combat ----------------------------------------------------
  sock.on("state", (s) => {
    if (!p || !p.alive || !s) return;
    const t = now();
    const dt = clamp((t - p.lastState) / 1000, 0.005, 0.3);
    p.lastState = t;

    // Freeze time lock in Bomb / 1v1 mode: allow looking & crouching, lock position at spawn
    if ((p.mode === "bomb" && p.room.bomb.phase === "freeze") || (p.mode === "1v1" && p.room.matchPhase === "freeze")) {
      p.x = p.spawnPos.x; p.y = p.spawnPos.y; p.z = p.spawnPos.z;
      p.yaw = num(s.yaw, p.yaw); p.pitch = clamp(num(s.pitch, p.pitch), -1.5, 1.5);
      p.crouch = !!s.c;
      recordHist(p, t);
      return;
    }

    p.budget = Math.min(p.budget + dt * 11.5, 3.5);
    const limX = p.mode === "1v1" ? 17.5 : 69;
    const limZ = p.mode === "1v1" ? 11.5 : 69;
    let nx = clamp(num(s.x, p.x), -limX, limX), nz = clamp(num(s.z, p.z), -limZ, limZ), ny = clamp(num(s.y, p.y), -2, 40);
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
    const opt = {
      zoomed: !!(d && d.z),
      pvx: clamp(num(d.vx), -8.5, 8.5),
      pvz: clamp(num(d.vz), -8.5, 8.5),
    };
    tryShoot(p, [dx / l, dy / l, dz / l], opt);
  });
  sock.on("melee", (d) => { if (p && d) doMelee(p, d.kind === "stab" ? "stab" : "slash"); });
  sock.on("reload", () => { if (p) startReload(p); });
  sock.on("drone:steer", (d) => {
    if (!p || !p.alive || !d || p.activeDroneId !== d.id) return;
    const pr = p.room.projectiles.find((x) => x.id === d.id);
    if (!pr || pr.k !== "drone" || pr.steered === false) return;
    pr.tYaw = num(d.yaw, pr.tYaw);
    pr.tPitch = clamp(num(d.pitch, pr.tPitch), -1.48, 1.48);
    pr.thr = clamp(Math.trunc(num(d.thr, 0)), -1, 1);
  });

  sock.on("drone:cmd", (d) => {
    if (!p || !d || p.activeDroneId !== d.id) return;
    const idx = p.room.projectiles.findIndex((x) => x.id === d.id);
    if (idx < 0) { p.activeDroneId = 0; return; }
    const pr = p.room.projectiles[idx];
    if (d.act === "exit") {
      releasePlayerDrone(p);
      io.to(p.room.key).emit("drone:link", { id: pr.id, steered: 0 });
    } else if (d.act === "detonate") {
      if (!p.alive || !canFightInRoom(p.room)) return;
      if (now() - pr.born < (PROJLIB.PROJ.drone.armMs || 350)) return;
      p.room.projectiles.splice(idx, 1);
      p.activeDroneId = 0;
      explodeProjectile(p.room, pr, false);
    }
  });

  sock.on("switch", (d) => {
    if (!p || !p.alive || !d || !W[d.w] || d.w === p.wep) return;
    if (d.w === "c4" && !p.hasBomb) return;
    if (!isWeaponAllowed(p.room, d.w)) return;
    releasePlayerDrone(p);
    p.wep = d.w; p.reloadEnd = 0;
    p.nextFire = Math.max(p.nextFire, now() + 250);
  });
  sock.on("fall", (d) => {
    if (!p || !p.alive || !d || !canFightInRoom(p.room)) return;
    const sp = clamp(num(d.speed), 0, 60);
    if (sp <= 13.5) return;
    const dmg = Math.round(clamp((sp - 13.5) * 7, 0, 95));
    if (dmg > 0) applyDamage(p, null, dmg, true, "fall", 0);
  });
  sock.on("rtt", (ms) => { if (p) p.ping = clamp(Math.round(num(ms)), 0, 999); });
  sock.on("chat", (d) => {
    if (!p || !d) return;
    const t = now();
    if (t - p.lastChat < 500) return;
    p.lastChat = t;
    const m = String(d.m || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 120);
    if (!m) return;
    const teamOnly = !!(d.team && isTeamMode(p.mode) && p.team);
    if (teamOnly) {
      for (const q of p.room.players.values()) {
        if (q.sock && q.team === p.team) q.sock.emit("chat", { id: p.id, n: p.name, s: p.skin, t: p.team, m, tc: 1 });
      }
    } else {
      io.to(p.room.key).emit("chat", { id: p.id, n: p.name, s: p.skin, t: p.team, m });
    }
  });

  sock.on("disconnect", () => {
    if (!p) return;
    const room = p.room;
    releasePlayerDrone(p);
    if (room.mode === "bomb") {
      if (room.bomb.carrierId === p.id) dropBombFromPlayer(p, false);
      if (room.bomb.planting && room.bomb.planting.id === p.id) room.bomb.planting = null;
      if (room.bomb.defusing && room.bomb.defusing.id === p.id) room.bomb.defusing = null;
    }
    if (p.voiceReady) {
      io.to(room.key).emit("voice:peer", { id: p.id, join: false });
    }
    room.players.delete(p.id);
    sockToPlayer.delete(sock.id);
    io.to(room.key).emit("leave", { id: p.id });
    io.to(room.key).emit("chat", { id: 0, n: "SERVER", m: p.name + " left the match", sys: 1 });
    room.rosterDirty = true;
    const wasBomb = room.mode === "bomb";
    p = null;
    if (wasBomb) {
      if (room.bomb && !room.bomb.carrierId && !room.bomb.dropped && !room.bomb.planted && (room.bomb.phase === "freeze" || room.bomb.phase === "live")) {
        assignBombCarrier(room);
      }
      checkBombElimination(room);
      broadcastBomb(room);
    }
  });
}

// ----------------------------------------------------------------------------
//  Boot / attach
// ----------------------------------------------------------------------------
async function boot() {
  if (G.booted) { MAPLIB = G.MAPLIB; MAP1V1 = G.MAP1V1; W = G.W; RANKLIB = G.RANKLIB; PROJLIB = G.PROJLIB; return; }
  MAPLIB = await import(pathToFileURL(path.join(ROOT, "public/js/map.js")).href);
  MAP1V1 = await import(pathToFileURL(path.join(ROOT, "public/js/map1v1.js")).href);
  const wl = await import(pathToFileURL(path.join(ROOT, "public/js/weapons.js")).href);
  W = wl.WEAPONS; RANKLIB = wl; PROJLIB = wl;
  G.MAPLIB = MAPLIB; G.MAP1V1 = MAP1V1; G.W = W; G.RANKLIB = RANKLIB; G.PROJLIB = PROJLIB;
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
        syncRoomBots(rooms.bots);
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

module.exports = { attach, getLobby, setRoomBots };

// Standalone mode: node server.js
if (require.main === module) {
  const express = require("express");
  const http = require("http");
  const app = express();
  const server = http.createServer(app);
  app.set("trust proxy", 1);
  app.use(express.json());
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
  app.post("/api/bots", async (req, res) => {
    try {
      await boot();
      const body = req.body || {};
      const mode = body.mode;
      if (!MODES.includes(mode)) return res.status(400).json({ ok: false, error: "invalid mode" });
      const room = rooms[mode];
      let next;
      if (typeof body.delta === "number" && isFinite(body.delta)) next = room.targetBots + Math.trunc(body.delta);
      else if (typeof body.count === "number" && isFinite(body.count)) next = Math.trunc(body.count);
      else return res.status(400).json({ ok: false, error: "missing delta or count" });
      const out = setRoomBots(room, next);
      res.json({ ok: true, ...out });
    } catch (err) {
      console.error("[api/bots]", err);
      res.status(500).json({ ok: false, error: "server error" });
    }
  });
  const port = parseInt(process.env.PORT || "3000", 10);
  attach(server).then(() => {
    server.listen(port, "0.0.0.0", () => console.log("COUNTER 10V - CS2 ARENA running on port " + port));
  });
}
