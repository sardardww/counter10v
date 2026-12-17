// ============================================================================
//  game.js - DUST 1.6 ARENA client: Three.js scene, FPS physics, networking,
//  interpolation, HUD, input handling, lobby.
// ============================================================================
import * as THREE from "three";
import { io } from "/vendor/socket.io.esm.min.js";
import { createTextures } from "./textures.js";
import { AudioEngine } from "./audio.js";
import * as MAP from "./map.js";
import { WEAPONS, WEAPON_ORDER, SKINS, RANKS, rankIndex, WEAPON_ICONS, HEADSHOT_ICON, ViewModel } from "./weapons.js";
import { Effects } from "./effects.js";
import { createPlayerModel } from "./models.js";

// ----------------------------------------------------------------------------
//  helpers
// ----------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const lerpAngle = (a, b, t) => { let d = ((b - a + Math.PI * 3) % (Math.PI * 2)) - Math.PI; return a + d * t; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const hex = (n) => "#" + n.toString(16).padStart(6, "0");

// ----------------------------------------------------------------------------
//  settings (persisted)
// ----------------------------------------------------------------------------
const DEFAULTS = { sens: 1, fov: 85, volume: 70, chColor: "#33ff66", chSize: 9, chGap: 4, chThick: 2, name: "", skin: 0 };
let settings = { ...DEFAULTS };
try { settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem("dust16.settings") || "{}") }; } catch (e) { /* ignore */ }
const saveSettings = () => { try { localStorage.setItem("dust16.settings", JSON.stringify(settings)); } catch (e) { /* ignore */ } };
try { const old = localStorage.getItem("dust16.nick"); if (old && !settings.name) settings.name = old; } catch (e) { /* ignore */ }

// ----------------------------------------------------------------------------
//  renderer / scene
// ----------------------------------------------------------------------------
const canvas = $("game");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.autoClear = false;

const scene = new THREE.Scene();
const FOG_COLOR = 0xeed3a2;
scene.fog = new THREE.Fog(FOG_COLOR, 110, 420);
const camera = new THREE.PerspectiveCamera(settings.fov, 1, 0.08, 1500);
camera.rotation.order = "YXZ";
scene.add(camera);

const viewScene = new THREE.Scene();
const viewCam = new THREE.PerspectiveCamera(62, 1, 0.01, 10);
viewScene.add(viewCam);
viewScene.add(new THREE.HemisphereLight(0xffffff, 0xcfa56f, 2.6));
const vdl = new THREE.DirectionalLight(0xfff0d0, 2.0); vdl.position.set(1, 2, 1.5); viewScene.add(vdl);

const tex = createTextures(THREE);
const audio = new AudioEngine();
audio.volume = settings.volume / 100;

// lights
scene.add(new THREE.HemisphereLight(0xb9ddff, 0xd9b27a, 2.1));
const sunDirV = new THREE.Vector3(0.55, 0.7, 0.38).normalize();
const sun = new THREE.DirectionalLight(0xfff0d2, 2.3);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -52, right: 52, top: 52, bottom: -52, near: 1, far: 320 });
sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.04;
scene.add(sun, sun.target);

// sky dome + sun disc + blocky clouds
const sky = new THREE.Mesh(new THREE.SphereGeometry(700, 24, 16), new THREE.MeshBasicMaterial({ map: tex.sky, side: THREE.BackSide, fog: false, depthWrite: false }));
sky.renderOrder = -10; scene.add(sky);
const sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex.sun, fog: false, depthWrite: false, transparent: true }));
sunSprite.scale.setScalar(190); sunSprite.position.copy(sunDirV).multiplyScalar(560); scene.add(sunSprite);
const clouds = [];
{
  const cm = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
  const cm2 = new THREE.MeshBasicMaterial({ color: 0xdde9f5, fog: false });
  for (let i = 0; i < 14; i++) {
    const g = new THREE.Group();
    const n = 3 + Math.floor(Math.random() * 4);
    for (let k = 0; k < n; k++) {
      const w = 14 + Math.random() * 18, h = 5 + Math.random() * 5, d = 10 + Math.random() * 12;
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), k % 2 ? cm : cm2);
      b.position.set(k * 13 - n * 6, (k % 2) * 2.5, (Math.random() - 0.5) * 8);
      g.add(b);
    }
    const a = Math.random() * 6.28, r = 180 + Math.random() * 320;
    g.position.set(Math.cos(a) * r, 95 + Math.random() * 60, Math.sin(a) * r);
    g.userData.v = 1.2 + Math.random() * 2;
    scene.add(g); clouds.push(g);
  }
}

buildWorld();
function buildWorld() { MAP.buildMapScene(THREE, tex, scene); }

const fx = new Effects(THREE, scene, tex);
let viewModel = null;
let viewSkin = -1;
function makeViewModel(skin) {
  if (viewModel) viewScene.remove(viewModel.root);
  viewModel = new ViewModel(THREE, viewScene, SKINS[skin].color, tex.flash);
  viewModel.setVisible(false);
  viewSkin = skin;
}
makeViewModel(settings.skin | 0);

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  viewCam.aspect = w / h; viewCam.updateProjectionMatrix();
}
window.addEventListener("resize", resize);
resize();

// ----------------------------------------------------------------------------
//  state
// ----------------------------------------------------------------------------
const S = {
  playing: false, joined: false, paused: false, myId: 0, mode: "bots", team: "", tdm: null, tdmRecvAt: 0,
  teamModalOpen: false, roster: new Map(), clockOff: 0, clockInit: false,
  kills: 0, deaths: 0, multi: 0, lastKillT: 0, hsStreak: 0, chatOpen: false, ping: 0, lastSnapFlags: 0,
  sbShown: false, lastPopT: 0, lobbyInfo: { humans: 0, bots: 0, top: [], modes: null },
};
const P = {
  x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, onGround: true, h: 1.8, crouchT: 0, alive: false, hp: 100, armor: 100,
  wep: "ak47", prevWep: "m4a1", ammo: {}, reloading: false, reloadEnd: 0, nextFire: 0, lastShot: 0, shotIdx: 0, zoom: 0,
  speedH: 0, stepDist: 0, prot: false, deadT: 0, killer: null, camY: 0, bobT: 0, spreadViz: 0, rec: { p: 0, y: 0 },
};
for (const id of WEAPON_ORDER) P.ammo[id] = { mag: WEAPONS[id].mag, res: WEAPONS[id].reserve };

const remotes = new Map();
const keys = new Set();
let mouseDown = false, latch = false, mdx = 0, mdy = 0;
let socket = null;
let lastStateSend = 0;

// ----------------------------------------------------------------------------
//  rank badge SVG
// ----------------------------------------------------------------------------
function rankBadge(i, size = 26) {
  const c = RANKS[i].color;
  const chev = [1, 2, 1, 2, 3, 3, 2, 3][i];
  let inner = "";
  for (let k = 0; k < chev; k++) inner += `<path d="M10 ${22 + k * 5} L20 ${27 + k * 5} L30 ${22 + k * 5}" fill="none" stroke="${c}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>`;
  if (i >= 2) inner += `<path d="M20 6 l2.2 4.5 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5-3.6-3.5 5-.7z" fill="${c}"/>`;
  if (i >= 4) inner += `<path d="M6 16 Q2 20 4 27 Q7 22 9 21z M34 16 Q38 20 36 27 Q33 22 31 21z" fill="${c}" opacity=".85"/>`;
  if (i >= 6) inner += `<circle cx="20" cy="17" r="3.2" fill="none" stroke="${c}" stroke-width="1.6"/>`;
  if (i === 7) inner += `<path d="M11 8 l3 4 3-6 3 6 3-6 3 6 3-4 -1 8 h-16z" fill="${c}" stroke="#7a4a00" stroke-width=".8"/>`;
  return `<svg class="rbadge" width="${size}" height="${size * 1.1}" viewBox="0 0 40 44" title="${RANKS[i].name}"><title>${RANKS[i].name}</title><path d="M20 2 L37 8 V24 Q37 36 20 42 Q3 36 3 24 V8z" fill="#1b1710" stroke="${c}" stroke-width="2.4"/>${inner}</svg>`;
}

// ----------------------------------------------------------------------------
//  lobby
// ----------------------------------------------------------------------------
const nickInput = $("nick");
nickInput.value = settings.name || "";
let selSkin = settings.skin | 0;
let selMode = settings.mode || "bots";
let selTeam = settings.team === "T" ? "T" : "CT";

function fmtTime(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(sec / 60), s = sec % 60;
  return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
}

function updateModeUI() {
  document.querySelectorAll("#modePicker .mode-btn").forEach((b) => {
    b.classList.toggle("sel", b.dataset.mode === selMode);
  });
  const isTdm = selMode === "tdm";
  $("teamPicker").classList.toggle("hidden", !isTdm);
  $("skins").classList.toggle("hidden", isTdm);
  $("skinLbl").innerHTML = isTdm
    ? `SIDE GEAR: <b>${selTeam === "CT" ? "Counter-Terrorist" : "Terrorist"}</b>`
    : `OUTFIT: <b id="skinName">${SKINS[selSkin].name}</b>`;
  $("teamBtnCT").classList.toggle("sel", selTeam === "CT");
  $("teamBtnT").classList.toggle("sel", selTeam === "T");
  rebuildPreview();
}

document.querySelectorAll("#modePicker .mode-btn").forEach((b) => {
  b.addEventListener("click", () => {
    selMode = b.dataset.mode;
    settings.mode = selMode; saveSettings();
    audio.init(); audio.uiClick();
    updateModeUI();
  });
});
$("teamBtnCT").addEventListener("click", () => {
  selTeam = "CT"; settings.team = "CT"; saveSettings();
  audio.init(); audio.uiClick(); updateModeUI();
});
$("teamBtnT").addEventListener("click", () => {
  selTeam = "T"; settings.team = "T"; saveSettings();
  audio.init(); audio.uiClick(); updateModeUI();
});

function buildSkins() {
  const box = $("skins");
  box.innerHTML = "";
  SKINS.forEach((s, i) => {
    const b = document.createElement("button");
    b.className = "swatch" + (i === selSkin ? " sel" : "");
    b.style.background = hex(s.color); b.title = s.name;
    b.addEventListener("click", () => { selSkin = i; settings.skin = i; saveSettings(); audio.init(); audio.uiClick(); buildSkins(); updateModeUI(); });
    box.appendChild(b);
  });
  const sn = $("skinName");
  if (sn) sn.textContent = SKINS[selSkin].name;
}

// live skin preview (own tiny renderer)
const prevCanvas = $("skinPreview");
const prevRenderer = new THREE.WebGLRenderer({ canvas: prevCanvas, antialias: true, alpha: true });
prevRenderer.setSize(220, 280, false);
const prevScene = new THREE.Scene();
prevScene.add(new THREE.HemisphereLight(0xffffff, 0xcaa070, 2.6));
const pdl = new THREE.DirectionalLight(0xfff0d0, 2.2); pdl.position.set(2, 3, 3); prevScene.add(pdl);
const prevCam = new THREE.PerspectiveCamera(32, 220 / 280, 0.1, 50);
prevCam.position.set(0, 1.25, 5.2); prevCam.lookAt(0, 0.95, 0);
let prevModel = null;
function rebuildPreview() {
  if (prevModel) { prevScene.remove(prevModel.root); prevModel.dispose(); }
  prevModel = createPlayerModel(THREE, selSkin, "", false, selMode === "tdm" ? selTeam : "");
  prevModel.tag.visible = false;
  prevModel.setWeapon(selMode === "tdm" && selTeam === "CT" ? "m4a1" : "ak47");
  prevScene.add(prevModel.root);
}
buildSkins();
updateModeUI();

function renderTeamRows(el, list) {
  if (!list || !list.length) { el.innerHTML = '<div class="tp-empty">No players yet</div>'; return; }
  el.innerHTML = list.map((p) => `<div class="tp-row"><span>${esc(p.n)}</span><span class="tp-kd">${p.k}/${p.d}</span></div>`).join("");
}

function renderLeaderboard(top) {
  const body = $("lbBody");
  if (!top.length) { body.innerHTML = '<tr><td colspan="7" class="empty">No ranked players yet - be the first!</td></tr>'; return; }
  body.innerHTML = top.map((r, i) =>
    `<tr><td>${i + 1}</td><td>${rankBadge(r.rank, 22)}</td><td class="nm">${esc(r.name)}</td><td>${r.kills}</td><td>${r.kd}</td><td>${r.hs} <small>(${r.hsPct}%)</small></td><td class="elo">${r.elo}</td></tr>`
  ).join("");
}
async function pollLobby() {
  try {
    const r = await fetch("/api/lobby", { cache: "no-store" });
    const d = await r.json();
    S.lobbyInfo = d;
    $("online").innerHTML = `<span class="dot"></span> Total Online: <b>${d.humans}</b> Player${d.humans === 1 ? "" : "s"}`;
    if (d.modes) {
      $("modeBotsCnt").textContent = `${d.modes.bots.humans}P + ${d.modes.bots.bots} Easy Bots`;
      $("modeTdmCnt").textContent = `${d.modes.tdm.humans} online • CT vs T`;
      $("modeFfaCnt").textContent = `${d.modes.ffa.humans} online • PvP only`;
      const td = d.modes.tdm;
      $("lobbyCTCount").textContent = String((td.CT || []).length);
      $("lobbyTCount").textContent = String((td.T || []).length);
      renderTeamRows($("lobbyCTList"), td.CT || []);
      renderTeamRows($("lobbyTList"), td.T || []);
      const sc = td.score || { CT: 0, T: 0 };
      $("lobbyTdmScore").textContent = `CT ${sc.CT} - ${sc.T} T • ${fmtTime(td.remMs ?? 600000)}`;
    }
    renderLeaderboard(d.top || []);
  } catch (e) {
    $("online").textContent = "Server unreachable - retrying...";
  }
}
pollLobby();
setInterval(() => { if (!S.playing) pollLobby(); }, 4000);

// ----------------------------------------------------------------------------
//  settings UI
// ----------------------------------------------------------------------------
function applyCrosshairStyle() {
  const r = document.documentElement.style;
  r.setProperty("--ch-color", settings.chColor);
  r.setProperty("--ch-len", settings.chSize + "px");
  r.setProperty("--ch-th", settings.chThick + "px");
}
function bindSetting(id, key, fmt, apply) {
  const el = $(id), out = $(id + "Val");
  el.value = settings[key];
  const upd = () => {
    settings[key] = el.type === "color" ? el.value : parseFloat(el.value);
    if (out) out.textContent = fmt ? fmt(settings[key]) : settings[key];
    if (apply) apply();
    saveSettings();
  };
  el.addEventListener("input", upd);
  if (out) out.textContent = fmt ? fmt(settings[key]) : settings[key];
}
bindSetting("setSens", "sens", (v) => v.toFixed(2));
bindSetting("setFov", "fov", (v) => v + "°", () => { camera.fov = settings.fov; camera.updateProjectionMatrix(); });
bindSetting("setVol", "volume", (v) => v + "%", () => audio.setVolume(settings.volume / 100));
bindSetting("setChColor", "chColor", null, applyCrosshairStyle);
bindSetting("setChSize", "chSize", (v) => v + "px", applyCrosshairStyle);
bindSetting("setChGap", "chGap", (v) => v + "px");
bindSetting("setChThick", "chThick", (v) => v + "px", applyCrosshairStyle);
applyCrosshairStyle();

function openSettings(from) {
  S.settingsFrom = from;
  $("settings").classList.remove("hidden");
}
function closeSettings() { $("settings").classList.add("hidden"); }
$("btnSettingsLobby").addEventListener("click", () => { audio.init(); audio.uiClick(); openSettings("lobby"); });
$("btnPauseSettings").addEventListener("click", () => { audio.uiClick(); openSettings("pause"); });
$("btnSettingsClose").addEventListener("click", () => { audio.uiClick(); closeSettings(); });
document.querySelectorAll("button").forEach((b) => b.addEventListener("mouseenter", () => audio.uiHover()));

// ----------------------------------------------------------------------------
//  networking
// ----------------------------------------------------------------------------
async function startGame() {
  const name = (nickInput.value || "").trim() || "Player" + Math.floor(Math.random() * 900 + 100);
  settings.name = name; saveSettings();
  try { localStorage.setItem("dust16.nick", name); } catch (e) { /* ignore */ }
  audio.init(); audio.uiClick();
  $("btnPlay").disabled = true; $("btnPlay").textContent = "CONNECTING...";
  try { await fetch("/api/lobby", { cache: "no-store" }); } catch (e) { /* ignore */ }
  connect(name);
}
$("btnPlay").addEventListener("click", startGame);
nickInput.addEventListener("keydown", (e) => { if (e.key === "Enter") startGame(); });

function connect(name) {
  if (socket) { socket.connect(); return; }
  socket = io({ transports: ["websocket", "polling"], reconnectionDelay: 500 });
  socket.on("connect", () => {
    socket.emit("join", { name, skin: selSkin, mode: selMode, team: selTeam }, (r) => {
      S.myId = r.id; S.joined = true;
      S.mode = r.mode || selMode; S.team = r.team || "";
      S.clockOff = Date.now() - r.t; S.clockInit = false;
      if (r.tdm) onTdm(r.tdm);
      setRoster(r.roster);
      applySpawn(r.you);
      enterGame();
    });
  });
  socket.on("disconnect", () => { $("netmsg").classList.remove("hidden"); $("netmsg").textContent = "Connection lost - reconnecting..."; });
  socket.on("connect_error", () => { $("btnPlay").disabled = false; $("btnPlay").textContent = "ENTER MATCH"; });
  socket.on("connect", () => $("netmsg").classList.add("hidden"));
  socket.on("snap", onSnap);
  socket.on("ros", setRoster);
  socket.on("spawn", onSpawnEvt);
  socket.on("you", (d) => { applySpawn(d); audio.chime("spawn"); });
  socket.on("leave", (d) => removeRemote(d.id));
  socket.on("shot", onShot);
  socket.on("melee", onMelee);
  socket.on("kill", onKill);
  socket.on("dead", onDead);
  socket.on("hurt", onHurt);
  socket.on("elo", onElo);
  socket.on("ammo", (d) => { if (P.ammo[d.w]) { P.ammo[d.w].mag = d.mag; P.ammo[d.w].res = d.res; if (d.w === P.wep && P.reloading && d.mag > 0) { /* server finished */ } } });
  socket.on("corr", (d) => { P.x = d.x; P.y = d.y; P.z = d.z; P.vx = P.vz = 0; });
  socket.on("chat", onChat);
  socket.on("tdm", onTdm);
  socket.on("reloading", (d) => { const r = remotes.get(d.id); if (r) { const sp = spatialFor(r.pos.x, r.pos.y, r.pos.z); if (sp.vol > 0.05) audio.click(0.35 * sp.vol, 0, 1000); } });
  setInterval(() => {
    if (!socket || !socket.connected) return;
    const t0 = performance.now();
    socket.emit("pingc", () => { S.ping = Math.round(performance.now() - t0); socket.emit("rtt", S.ping); $("pingVal").textContent = S.ping + " ms"; });
  }, 2000);
}

function setRoster(list) {
  S.roster = new Map(list.map((r) => [r.id, r]));
  for (const [id, r] of remotes) {
    const info = S.roster.get(id);
    if (!info || info.s !== r.skin || (info.t || "") !== (r.team || "")) removeRemote(id);
  }
  if (S.sbShown) renderScoreboard();
  if (S.teamModalOpen) renderTeamModal();
  const me = S.roster.get(S.myId);
  if (me) { S.kills = me.k; S.deaths = me.d; if (me.t) S.team = me.t; }
}

function onTdm(d) {
  S.tdm = d;
  S.tdmRecvAt = performance.now();
  updateTdmHud();
}

function updateTdmHud() {
  if (S.mode !== "tdm" || !S.tdm) return;
  const elapsed = performance.now() - S.tdmRecvAt;
  const rem = Math.max(0, (S.tdm.remMs || 0) - elapsed);
  const sc = S.tdm.score || { CT: 0, T: 0 };
  setText("tdmCTScore", String(sc.CT));
  setText("tdmTScore", String(sc.T));
  const tStr = fmtTime(rem);
  setText("tdmTimer", tStr);
  $("tdmTimer").classList.toggle("low", S.tdm.phase === "live" && rem < 30000);
  setText("tdmMeta", S.tdm.phase === "ended" ? "MATCH OVER" : `FIRST TO ${S.tdm.limit || 50}`);

  const endEl = $("tdmEnd");
  if (S.tdm.phase === "ended") {
    endEl.classList.remove("hidden", "ct", "t");
    if (S.tdm.winner === "CT") endEl.classList.add("ct");
    else if (S.tdm.winner === "T") endEl.classList.add("t");
    $("tdmEndTitle").textContent = S.tdm.winner === "CT" ? "COUNTER-TERRORISTS WIN!"
      : S.tdm.winner === "T" ? "TERRORISTS WIN!" : "MATCH DRAW!";
    $("tdmEndScore").textContent = `CT ${sc.CT}  -  ${sc.T} T`;
    $("tdmEndMvp").textContent = S.tdm.mvp ? `MVP: ${S.tdm.mvp}` : "";
    $("tdmEndNext").textContent = `Next match starting in ${Math.max(1, Math.ceil(rem / 1000))}s...`;
  } else {
    endEl.classList.add("hidden");
  }
}

function renderTeamModal() {
  const ct = [], tt = [];
  for (const r of S.roster.values()) {
    if (r.t === "CT") ct.push(r);
    else tt.push(r);
  }
  $("tmCTCount").textContent = String(ct.length);
  $("tmTCount").textContent = String(tt.length);
  renderTeamRows($("tmCTList"), ct);
  renderTeamRows($("tmTList"), tt);
  $("tmPickCT").classList.toggle("sel", S.team === "CT");
  $("tmPickT").classList.toggle("sel", S.team === "T");
}
function openTeamModal() {
  if (S.mode !== "tdm") return;
  S.teamModalOpen = true;
  if (document.pointerLockElement === canvas && document.exitPointerLock) document.exitPointerLock();
  $("pause").classList.add("hidden");
  renderTeamModal();
  $("teamModal").classList.remove("hidden");
}
function closeTeamModal(resume) {
  S.teamModalOpen = false;
  $("teamModal").classList.add("hidden");
  if (resume) requestLock();
}
function switchTeamTo(team) {
  audio.uiClick();
  if (!socket || S.mode !== "tdm") { closeTeamModal(true); return; }
  socket.emit("switchTeam", { team }, (res) => {
    if (res && res.team) {
      S.team = res.team;
      const vmSkin = S.team === "CT" ? 1 : 0;
      if (viewSkin !== vmSkin) { makeViewModel(vmSkin); setWeapon(P.wep, true); viewModel.setVisible(true); }
    }
    closeTeamModal(true);
  });
}
$("btnSwitchTeam").addEventListener("click", () => { audio.uiClick(); openTeamModal(); });
$("tmPickCT").addEventListener("click", () => switchTeamTo("CT"));
$("tmPickT").addEventListener("click", () => switchTeamTo("T"));
$("btnTmClose").addEventListener("click", () => { audio.uiClick(); closeTeamModal(true); });

function applySpawn(d) {
  P.x = d.x; P.y = d.y; P.z = d.z; P.vx = P.vy = P.vz = 0; P.yaw = d.yaw; P.pitch = 0;
  P.onGround = true; P.alive = true; P.hp = d.hp ?? 100; P.armor = d.armor ?? 100; P.crouchT = 0; P.h = 1.8;
  if (d.ammo) for (const k of Object.keys(d.ammo)) P.ammo[k] = { ...d.ammo[k] };
  P.reloading = false; P.zoom = 0; P.shotIdx = 0; P.rec.p = P.rec.y = 0; P.deadT = 0; P.killer = null;
  P.prot = true; P.camY = 0;
  $("killcam").classList.add("hidden");
  setWeapon(d.wep || P.wep, true);
  viewModel.setVisible(true);
  lastStateSend = 0;
  updateHUD(true);
}

function onSpawnEvt(d) {
  const r = remotes.get(d.id);
  if (r) { r.buf.length = 0; r.alive = true; }
}

function enterGame() {
  const targetSkin = S.mode === "tdm" ? (S.team === "CT" ? 1 : 0) : selSkin;
  if (viewSkin !== targetSkin) { makeViewModel(targetSkin); setWeapon(P.wep, true); viewModel.setVisible(true); }
  S.playing = true;
  $("lobby").classList.add("hidden");
  $("hud").classList.remove("hidden");
  $("tdmHud").classList.toggle("hidden", S.mode !== "tdm");
  $("btnSwitchTeam").classList.toggle("hidden", S.mode !== "tdm");
  $("pauseDesc").textContent = S.mode === "bots"
    ? "The match keeps running - bots are still roaming the map!"
    : S.mode === "tdm"
      ? "Terror vs Counter-Terror keeps running! Press M to switch teams."
      : "The PvP match keeps running while paused.";
  $("btnPlay").disabled = false; $("btnPlay").textContent = "ENTER MATCH";
  if (S.mode === "tdm") updateTdmHud();
  requestLock();
}

function requestLock() {
  const p = canvas.requestPointerLock && canvas.requestPointerLock();
  if (p && p.catch) p.catch(() => {});
}

document.addEventListener("pointerlockchange", () => {
  const locked = document.pointerLockElement === canvas;
  if (!S.playing) return;
  if (locked) { S.paused = false; $("pause").classList.add("hidden"); closeSettings(); closeTeamModal(false); }
  else {
    S.paused = true; keys.clear(); mouseDown = false; latch = false;
    if (S.chatOpen) closeChat(false);
    if (!S.teamModalOpen) $("pause").classList.remove("hidden");
  }
});
$("btnResume").addEventListener("click", () => { audio.init(); audio.uiClick(); requestLock(); });
$("btnLeave").addEventListener("click", () => location.reload());

// ----------------------------------------------------------------------------
//  snapshots + remote players
// ----------------------------------------------------------------------------
function onSnap(m) {
  const sample = Date.now() - m.t;
  if (!S.clockInit) { S.clockOff = sample; S.clockInit = true; } else S.clockOff = S.clockOff * 0.95 + sample * 0.05;
  for (const e of m.p) {
    const [id, x, y, z, yaw, pitch, flags, w, hp] = e;
    if (id === S.myId) {
      S.lastSnapFlags = flags;
      P.prot = !!(flags & 4) && P.alive;
      continue;
    }
    let r = remotes.get(id);
    if (!r) {
      const info = S.roster.get(id);
      if (!info) continue;
      r = createRemote(id, info);
    }
    r.buf.push({ t: m.t, x, y, z, yaw, pitch, flags, w, hp });
    if (r.buf.length > 24) r.buf.shift();
  }
}

function createRemote(id, info) {
  const team = info.t || "";
  const model = createPlayerModel(THREE, info.s, info.n, !!info.b, team);
  scene.add(model.root);
  const r = { id, model, skin: info.s, team, buf: [], pos: new THREE.Vector3(), yaw: 0, pitch: 0, alive: true, crouch: false, prot: false, speed: 0, hp: 100, wep: "ak47", stepDist: 0, lastShotAt: 0, init: false };
  remotes.set(id, r);
  return r;
}
function removeRemote(id) {
  const r = remotes.get(id);
  if (!r) return;
  scene.remove(r.model.root); r.model.dispose();
  remotes.delete(id);
}

const tmpV = new THREE.Vector3(), tmpV2 = new THREE.Vector3(), tmpV3 = new THREE.Vector3();
function updateRemotes(dt) {
  const rt = Date.now() - S.clockOff - 100; // 100ms interpolation buffer
  for (const r of remotes.values()) {
    const b = r.buf;
    if (!b.length) continue;
    let a = null, c = null;
    for (let i = b.length - 1; i >= 0; i--) { if (b[i].t <= rt) { a = b[i]; c = b[i + 1] || null; break; } }
    let x, y, z, yaw, pitch, src;
    if (!a) { src = b[0]; x = src.x; y = src.y; z = src.z; yaw = src.yaw; pitch = src.pitch; }
    else if (!c) { src = a; x = a.x; y = a.y; z = a.z; yaw = a.yaw; pitch = a.pitch; }
    else {
      const k = clamp((rt - a.t) / Math.max(1, c.t - a.t), 0, 1);
      x = lerp(a.x, c.x, k); y = lerp(a.y, c.y, k); z = lerp(a.z, c.z, k);
      yaw = lerpAngle(a.yaw, c.yaw, k); pitch = lerp(a.pitch, c.pitch, k); src = k > 0.5 ? c : a;
    }
    const dx = x - r.pos.x, dz = z - r.pos.z;
    const sp = r.init ? Math.hypot(dx, dz) / Math.max(dt, 0.001) : 0;
    r.speed = lerp(r.speed, Math.min(sp, 12), Math.min(1, dt * 10));
    if (!r.init) { r.init = true; }
    r.pos.set(x, y, z); r.yaw = yaw; r.pitch = pitch;
    const flags = src.flags;
    r.alive = !!(flags & 1); r.crouch = !!(flags & 2); r.prot = !!(flags & 4);
    r.hp = src.hp; r.wep = WEAPON_ORDER[src.w] || "ak47";
    const m = r.model;
    m.root.position.set(x, y, z); m.root.rotation.y = yaw;
    m.setWeapon(r.wep); m.setHp(r.hp);
    m.update(dt, { speed: r.alive ? r.speed : 0, crouch: r.crouch, alive: r.alive, pitch, prot: r.prot });
    // positional footsteps
    if (r.alive && r.speed > 3.2 && !r.crouch) {
      r.stepDist += r.speed * dt;
      if (r.stepDist > 2.5) {
        r.stepDist = 0;
        const sp2 = spatialFor(x, y, z, 9);
        if (sp2.vol > 0.03) audio.footstep(0.25 * sp2.vol, sp2.pan);
      }
    }
  }
}

function spatialFor(x, y, z, ref) {
  return audio.spatial({ x: P.x, y: P.y + 1.6, z: P.z }, P.yaw, x, y, z, ref);
}

// ----------------------------------------------------------------------------
//  combat events
// ----------------------------------------------------------------------------
function onShot(m) {
  const mine = m.a === S.myId;
  const r = remotes.get(m.a);
  const e = m.e;
  if (!mine) {
    const from = tmpV.set(m.o[0], m.o[1], m.o[2]);
    if (r) { r.model.root.updateMatrixWorld(true); r.model.muzzleWorld(from); r.lastShotAt = performance.now(); }
    fx.tracer(from, tmpV2.set(e[0], e[1], e[2]));
    fx.muzzle(from);
    const sp = spatialFor(m.o[0], m.o[1], m.o[2], 16);
    audio.gun(m.w, sp.vol, sp.pan);
  }
  if (m.k === "player") fx.hitBurst(e, m.h && m.h.hs);
  else if (m.k !== "none") fx.impact(m.k === "wood" ? "wood" : m.k === "sand" ? "sand" : "stone", e, m.n);
  if (m.h) {
    const killed = m.h.hp <= 0;
    if (mine) { showHitmarker(killed ? "kill" : m.h.hs ? "head" : "body"); audio.hit(m.h.hs); }
    else if (m.h.v !== S.myId) {
      const sp = spatialFor(e[0], e[1], e[2], 14);
      if (sp.vol > 0.05) { audio.hit(m.h.hs); }
    }
  }
}

function onMelee(m) {
  const r = remotes.get(m.a);
  if (m.a !== S.myId && r) {
    const sp = spatialFor(r.pos.x, r.pos.y, r.pos.z, 8);
    audio.gun("knife", sp.vol, sp.pan);
    r.lastShotAt = performance.now();
  }
  if (m.h) {
    fx.hitBurst([m.h.x, m.h.y, m.h.z], m.h.back);
    if (m.a === S.myId) { showHitmarker(m.h.hp <= 0 || m.h.back ? "kill" : "body"); audio.knifeHit(); }
    else { const sp = spatialFor(m.h.x, m.h.y, m.h.z, 8); audio.knifeHit(sp.vol, sp.pan); }
  }
}

function onKill(m) {
  addKillfeed(m);
  if (m.k === S.myId && m.v !== S.myId) {
    const t = performance.now();
    S.multi = t - S.lastKillT < 4000 ? S.multi + 1 : 1; S.lastKillT = t;
    S.hsStreak = m.hs ? S.hsStreak + 1 : 0;
    let text = null, chime = "kill", cls = "";
    if (m.ks >= 8) { text = "UNSTOPPABLE!"; chime = "unstoppable"; cls = "gold"; }
    else if (m.ks === 5) { text = "RAMPAGE!"; chime = "rampage"; cls = "red"; }
    else if (S.multi === 2) { text = "DOUBLE KILL!"; chime = "double"; }
    else if (S.multi === 3) { text = "TRIPLE KILL!"; chime = "triple"; cls = "red"; }
    else if (S.multi >= 4) { text = "MULTI KILL!"; chime = "rampage"; cls = "red"; }
    else if (S.hsStreak >= 3) { text = "HEADSHOT STREAK!"; chime = "headshot"; cls = "gold"; }
    else if (m.hs) { text = "HEADSHOT!"; chime = "headshot"; cls = "gold"; }
    else { text = "You killed " + m.vn; }
    showPopup(text, cls);
    audio.chime(chime);
  }
  if (m.v === S.myId) { S.multi = 0; S.hsStreak = 0; }
}

function onDead(m) {
  P.alive = false; P.deadT = 0; P.killer = { x: m.kx, z: m.kz };
  P.zoom = 0; P.reloading = false; keys.clear(); mouseDown = false;
  viewModel.setVisible(false);
  audio.death();
  const kc = $("killcam");
  const wn = m.w === "fall" ? "Fall damage" : (WEAPONS[m.w] ? WEAPONS[m.w].name : m.w);
  $("kcWho").innerHTML = m.k ? `Eliminated by <b>${esc(m.kn)}</b>` : "You <b>fell to your death</b>";
  $("kcWith").innerHTML = (WEAPON_ICONS[m.w] || "") + " " + esc(wn) + (m.hs && m.k ? " " + HEADSHOT_ICON : "") + (m.k ? ` &nbsp;•&nbsp; ${m.d} m` : "");
  $("kcDelta").textContent = m.delta ? `${m.delta} ELO` : "";
  const bar = $("kcBar"); bar.style.transition = "none"; bar.style.width = "100%";
  void bar.offsetWidth;
  bar.style.transition = `width ${m.ms}ms linear`; bar.style.width = "0%";
  kc.classList.remove("hidden");
}

function onHurt(m) {
  P.hp = m.hp; P.armor = m.armor;
  const h = $("hurt"); h.style.transition = "none"; h.style.opacity = String(clamp(0.25 + m.dmg / 80, 0.3, 0.9));
  void h.offsetWidth; h.style.transition = "opacity .7s ease-out"; h.style.opacity = "0";
  // direction arrow
  const dx = m.fx - P.x, dz = m.fz - P.z;
  const ang = Math.atan2(dx, -dz) + P.yaw; // angle of attacker relative to view
  const ar = $("hurtDir");
  ar.style.transform = `rotate(${ang}rad)`; ar.style.transition = "none"; ar.style.opacity = "1";
  void ar.offsetWidth; ar.style.transition = "opacity 1.2s ease-out"; ar.style.opacity = "0";
  audio.hurt();
  P.rec.p += 0.02; P.rec.y += (Math.random() - 0.5) * 0.03;
  updateHUD();
}
function onElo(m) {
  const el = $("eloPop");
  el.textContent = (m.delta >= 0 ? "+" : "") + m.delta + " ELO";
  el.classList.remove("show"); void el.offsetWidth; el.classList.add("show");
}

// ----------------------------------------------------------------------------
//  chat / killfeed / popups / hitmarker
// ----------------------------------------------------------------------------
function onChat(m) {
  const log = $("chatLog");
  const d = document.createElement("div");
  d.className = "msg" + (m.sys ? " sys" : "");
  const col = m.sys ? "#9be1ff" : m.t === "CT" ? "#6fc0ff" : m.t === "T" ? "#ffc14d" : hex(SKINS[(m.s | 0) % 6].color);
  const tTag = m.t ? `[${m.t}] ` : "";
  d.innerHTML = m.sys ? `<i>${esc(m.m)}</i>` : `<b style="color:${col}">${tTag}${esc(m.n)}</b>: ${esc(m.m)}`;
  log.appendChild(d);
  while (log.children.length > 40) log.removeChild(log.firstChild);
  log.scrollTop = log.scrollHeight;
  d.dataset.t = String(Date.now());
  if (!m.sys) audio.chat();
  $("chatBox").classList.add("active");
  clearTimeout(S.chatFade);
  S.chatFade = setTimeout(() => { if (!S.chatOpen) $("chatBox").classList.remove("active"); }, 7000);
}
function openChat() {
  if (S.chatOpen || !S.playing) return;
  S.chatOpen = true; keys.clear(); mouseDown = false;
  $("chatBox").classList.add("active", "typing");
  const inp = $("chatInput"); inp.classList.remove("hidden"); inp.value = ""; inp.focus();
}
function closeChat(send) {
  const inp = $("chatInput");
  if (send && inp.value.trim() && socket) socket.emit("chat", { m: inp.value.trim() });
  S.chatOpen = false; inp.value = ""; inp.blur(); inp.classList.add("hidden");
  $("chatBox").classList.remove("typing");
  setTimeout(() => { if (!S.chatOpen) $("chatBox").classList.remove("active"); }, 4000);
  canvas.focus();
}
$("chatInput").addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Enter") { closeChat(true); }
  else if (e.key === "Escape") { closeChat(false); }
});
$("chatToggle").addEventListener("click", () => $("chatBox").classList.toggle("collapsed"));

function addKillfeed(m) {
  const kf = $("killfeed");
  const mineK = m.k === S.myId, mineV = m.v === S.myId;
  const d = document.createElement("div");
  d.className = "kf" + (mineK || mineV ? " me" : "");
  const kCls = (mineK ? "self " : "") + (m.kt ? m.kt.toLowerCase() : "");
  const vCls = (mineV ? "self " : "") + (m.vt ? m.vt.toLowerCase() : "");
  const kn = m.k ? `<span class="kn ${kCls}">${esc(m.kn)}</span>` : "";
  d.innerHTML = `${kn}${WEAPON_ICONS[m.w] || ""}${m.hs && m.k ? HEADSHOT_ICON : ""}<span class="vn ${vCls}">${esc(m.vn)}</span>`;
  kf.appendChild(d);
  while (kf.children.length > 5) kf.removeChild(kf.firstChild);
  setTimeout(() => d.classList.add("fade"), 5200);
  setTimeout(() => d.remove(), 6200);
}
function showPopup(text, cls) {
  const p = $("popup");
  p.textContent = text; p.className = "popup " + (cls || "");
  void p.offsetWidth; p.classList.add("show");
}
function showHitmarker(kind) {
  const h = $("hitmarker");
  h.className = "hitmarker";
  void h.offsetWidth;
  h.classList.add("show", kind === "body" ? "body" : "big");
}

// ----------------------------------------------------------------------------
//  scoreboard
// ----------------------------------------------------------------------------
function sbRowHtml(r) {
  const kd = r.d ? (r.k / r.d).toFixed(2) : r.k.toFixed(2);
  const me = r.id === S.myId;
  const ping = r.b ? "BOT" : (me ? S.ping : r.ping) + " ms";
  const dot = r.t === "CT" ? "#5bb2ff" : r.t === "T" ? "#ffb833" : hex(SKINS[r.s % 6].color);
  return `<tr class="${me ? "me" : ""}"><td>${rankBadge(rankIndex(r.elo), 20)}</td><td class="nm"><i style="background:${dot}"></i>${r.b ? '<span class="bot">[BOT]</span> ' : ""}${esc(r.n)}</td><td>${r.k}</td><td>${r.d}</td><td>${kd}</td><td>${r.elo}</td><td>${ping}</td></tr>`;
}
function renderScoreboard() {
  const list = [...S.roster.values()].sort((a, b) => b.k - a.k || a.d - b.d || b.elo - a.elo);
  const wrap = $("sbWrap");
  if (S.mode === "tdm") {
    const ct = list.filter((r) => r.t === "CT");
    const tt = list.filter((r) => r.t === "T");
    const sc = (S.tdm && S.tdm.score) || { CT: 0, T: 0 };
    const hdr = `<thead><tr><th>Rank</th><th>Player</th><th>K</th><th>D</th><th>K/D</th><th>ELO</th><th>Ping</th></tr></thead>`;
    wrap.innerHTML = `<div class="sb-split">
      <div class="sb-team ct"><h4><span>COUNTER-TERRORISTS (${ct.length})</span><span>${sc.CT}</span></h4><table>${hdr}<tbody>${ct.map(sbRowHtml).join("") || '<tr><td colspan="7" class="empty">Empty</td></tr>'}</tbody></table></div>
      <div class="sb-team t"><h4><span>TERRORISTS (${tt.length})</span><span>${sc.T}</span></h4><table>${hdr}<tbody>${tt.map(sbRowHtml).join("") || '<tr><td colspan="7" class="empty">Empty</td></tr>'}</tbody></table></div>
    </div>`;
    $("sbInfo").textContent = `${list.length} player${list.length === 1 ? "" : "s"}  •  Terror vs Counter-Terror  •  First to ${(S.tdm && S.tdm.limit) || 50}`;
  } else {
    wrap.innerHTML = `<table><thead><tr><th>Rank</th><th>Player</th><th>Kills</th><th>Deaths</th><th>K/D</th><th>ELO</th><th>Ping</th></tr></thead><tbody id="sbBody">${list.map(sbRowHtml).join("")}</tbody></table>`;
    const humans = list.filter((r) => !r.b).length;
    const bots = list.length - humans;
    $("sbInfo").textContent = S.mode === "bots"
      ? `${humans} player${humans === 1 ? "" : "s"} + ${bots} easy bot${bots === 1 ? "" : "s"}  •  With Bots`
      : `${humans} player${humans === 1 ? "" : "s"}  •  All For Themselves (PvP)`;
  }
}

// ----------------------------------------------------------------------------
//  weapons (local)
// ----------------------------------------------------------------------------
function setWeapon(id, silent) {
  if (!silent && P.wep === id) return;
  if (!silent) { P.prevWep = P.wep; if (socket) socket.emit("switch", { w: id }); audio.draw(); P.nextFire = performance.now() / 1000 + 0.3; }
  P.wep = id; P.zoom = 0; P.reloading = false; P.shotIdx = 0;
  viewModel.setWeapon(id);
  viewModel.drawT = silent ? 1 : 0;
  buildSlots(); updateHUD(true);
}
function cycleWeapon(dir) {
  const i = WEAPON_ORDER.indexOf(P.wep);
  setWeapon(WEAPON_ORDER[(i + dir + WEAPON_ORDER.length) % WEAPON_ORDER.length]);
}
function startReload() {
  const w = WEAPONS[P.wep], am = P.ammo[P.wep];
  if (w.melee || P.reloading || am.mag >= w.mag || am.res <= 0 || !P.alive) return;
  P.reloading = true; P.reloadEnd = performance.now() / 1000 + w.reload; P.zoom = 0;
  viewModel.startReload(w.reload); audio.reload(w.reload);
  if (socket) socket.emit("reload");
  updateHUD();
}
function curSpread() {
  const w = WEAPONS[P.wep];
  let s = w.spreadStand;
  const spd = P.speedH;
  const scoped = P.wep === "awp" && P.zoom > 0;
  if (!P.onGround) s = w.spreadAir;
  else if (spd > 1.2) s = Math.max(s, w.spreadMove * Math.min(1, spd / 7));
  if (scoped) s = P.onGround && spd < 1.5 ? w.scopedSpread : P.onGround ? w.scopedMove * Math.min(1, spd / 7) + w.scopedSpread : w.spreadAir * 0.6;
  if (keys.has("ShiftLeft") || keys.has("ShiftRight")) s *= 0.55;
  if (P.crouchT > 0.5) s *= w.crouchMul;
  s += clamp(P.shotIdx - w.freeShots, 0, 99) * w.spreadPerShot;
  return Math.min(s, w.spreadMax || s + 0.05);
}

const camRight = new THREE.Vector3(), camUp = new THREE.Vector3(), camFwd = new THREE.Vector3();
function tryFire(now) {
  if (!P.alive || S.paused || P.reloading) return false;
  if (S.mode === "tdm" && S.tdm && S.tdm.phase === "ended") return false;
  const w = WEAPONS[P.wep];
  if (now < P.nextFire) return false;
  if (w.melee) { doMelee("slash", now); return true; }
  const am = P.ammo[P.wep];
  if (am.mag <= 0) {
    P.nextFire = now + 0.3; audio.dryFire();
    if (am.res > 0) startReload();
    return true;
  }
  // make sure the camera matches the very latest aim before building the bullet direction
  camera.position.set(P.x, P.y + lerp(MAP.EYE_STAND, MAP.EYE_CROUCH, P.crouchT), P.z);
  camera.rotation.set(clamp(P.pitch + P.rec.p, -1.55, 1.55), P.yaw + P.rec.y, 0);
  // idle -> reset spray
  if (now - P.lastShot > w.interval * 1.6 + 0.12) P.shotIdx = 0;
  const spread = curSpread();
  camera.updateMatrixWorld();
  camera.getWorldDirection(camFwd);
  camRight.setFromMatrixColumn(camera.matrixWorld, 0);
  camUp.setFromMatrixColumn(camera.matrixWorld, 1);
  const a = Math.random() * 6.2832, rr = Math.sqrt(Math.random()) * spread;
  const dir = tmpV.copy(camFwd).addScaledVector(camRight, Math.cos(a) * rr).addScaledVector(camUp, Math.sin(a) * rr).normalize();
  socket.emit("shoot", { dx: dir.x, dy: dir.y, dz: dir.z });
  am.mag--; P.nextFire = now + w.interval; P.lastShot = now;
  P.prot = false;
  // recoil
  const pat = w.recoil[Math.min(P.shotIdx, w.recoil.length - 1)];
  P.rec.p += pat.p * (P.crouchT > 0.5 ? 0.8 : 1);
  P.rec.y += pat.y;
  P.shotIdx++;
  P.spreadViz = Math.min(P.spreadViz + 0.02, 0.06);
  // local feedback: flash, tracer, sound
  viewModel.fire(P.wep);
  audio.gun(P.wep, 1, 0);
  const org = tmpV2.copy(camera.position).addScaledVector(camFwd, 0.9).addScaledVector(camRight, 0.2).addScaledVector(camUp, -0.14);
  const hit = MAP.rayWorld(camera.position.x, camera.position.y, camera.position.z, dir.x, dir.y, dir.z, w.range);
  const end = tmpV3.copy(camera.position).addScaledVector(dir, hit ? hit.t : Math.min(w.range, 200));
  fx.tracer(org, end, 320, 3.5);
  if (P.wep === "awp") { P.zoom = 0; P.nextFire = now + w.interval; }
  if (am.mag <= 0 && am.res > 0) setTimeout(() => { if (P.alive && P.ammo[P.wep].mag <= 0) startReload(); }, 250);
  updateHUD();
  return true;
}
function doMelee(kind, now) {
  const w = WEAPONS.knife;
  P.nextFire = now + (kind === "stab" ? w.stabInterval : w.interval);
  P.prot = false;
  viewModel.slash(kind);
  audio.gun("knife", 0.8, 0);
  socket.emit("melee", { kind });
}

function cycleZoom() {
  if (P.wep !== "awp" || !P.alive || P.reloading) return;
  P.zoom = (P.zoom + 1) % 3; audio.zoom();
}

// ----------------------------------------------------------------------------
//  input
// ----------------------------------------------------------------------------
window.addEventListener("keydown", (e) => {
  if (!S.playing) return;
  if (S.chatOpen) return;
  if (e.code === "Tab") { e.preventDefault(); if (!S.sbShown) { S.sbShown = true; renderScoreboard(); $("scoreboard").classList.remove("hidden"); } return; }
  if (e.repeat) { if (e.code.startsWith("Key") || e.code === "Space" || e.code === "Tab") e.preventDefault(); return; }
  if (S.paused) return;
  if (e.code === "KeyY" || e.code === "Enter") { e.preventDefault(); openChat(); return; }
  keys.add(e.code);
  if (e.code === "Space") e.preventDefault();
  if (e.code.startsWith("Digit")) { const n = parseInt(e.code.slice(5), 10); if (n >= 1 && n <= 5 && P.alive) setWeapon(WEAPON_ORDER[n - 1]); }
  if (e.code === "KeyR" && P.alive) startReload();
  if (e.code === "KeyQ" && P.alive) setWeapon(P.prevWep);
  if (e.code === "KeyM" && S.mode === "tdm") { e.preventDefault(); openTeamModal(); }
  if (e.code === "ControlLeft" || e.code === "ControlRight") e.preventDefault();
});
window.addEventListener("keyup", (e) => {
  keys.delete(e.code);
  if (e.code === "Tab") { S.sbShown = false; $("scoreboard").classList.add("hidden"); }
});
window.addEventListener("blur", () => { keys.clear(); mouseDown = false; S.sbShown = false; $("scoreboard").classList.add("hidden"); });
document.addEventListener("mousemove", (e) => {
  if (document.pointerLockElement !== canvas || !P.alive || S.paused) return;
  const zoomF = P.zoom > 0 ? 1 / WEAPONS.awp.zoom[P.zoom] : 1;
  const k = 0.0022 * settings.sens * zoomF;
  P.yaw -= e.movementX * k;
  P.pitch = clamp(P.pitch - e.movementY * k, -1.52, 1.52);
  mdx += e.movementX; mdy += e.movementY;
});
canvas.addEventListener("mousedown", (e) => {
  if (!S.playing || S.paused) return;
  if (e.button === 0) { mouseDown = true; }
  else if (e.button === 2) {
    if (P.wep === "knife" && P.alive) { const now = performance.now() / 1000; if (now >= P.nextFire && !S.paused) doMelee("stab", now); }
    else cycleZoom();
  }
});
window.addEventListener("mouseup", (e) => { if (e.button === 0) { mouseDown = false; latch = false; } });
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
canvas.addEventListener("click", () => { if (S.playing && !S.paused && document.pointerLockElement !== canvas) requestLock(); });
document.addEventListener("contextmenu", (e) => { if (S.playing) e.preventDefault(); });
window.addEventListener("wheel", (e) => {
  if (!S.playing || S.paused || !P.alive) return;
  cycleWeapon(e.deltaY > 0 ? 1 : -1);
}, { passive: true });
window.addEventListener("keydown", (e) => { if (S.playing && !S.paused && (e.code === "Space" || e.code === "Tab")) e.preventDefault(); });

// ----------------------------------------------------------------------------
//  local player simulation
// ----------------------------------------------------------------------------
const phys = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, h: 1.8, onGround: true, landSpeed: 0 };

function updateLocal(dt) {
  if (!P.alive) {
    P.deadT += dt;
    // killcam: sink to ground, look toward the killer
    P.camY = Math.min(1.25, P.camY + dt * 3);
    if (P.killer) {
      const want = Math.atan2(-(P.killer.x - P.x), -(P.killer.z - P.z));
      P.yaw = lerpAngle(P.yaw, want, Math.min(1, dt * 3));
      P.pitch = lerp(P.pitch, 0.1, Math.min(1, dt * 3));
    }
    P.rec.p *= 0.9; P.rec.y *= 0.9;
    return;
  }
  const w = WEAPONS[P.wep];
  const fw = (keys.has("KeyW") ? 1 : 0) - (keys.has("KeyS") ? 1 : 0);
  const sd = (keys.has("KeyD") ? 1 : 0) - (keys.has("KeyA") ? 1 : 0);
  const walk = keys.has("ShiftLeft") || keys.has("ShiftRight");
  const wantCrouch = keys.has("KeyC") || keys.has("ControlLeft") || keys.has("ControlRight");

  // crouch (cannot stand up under low ceilings)
  let target = wantCrouch ? 1 : 0;
  if (!wantCrouch && P.crouchT > 0 && MAP.blockedAt(P.x, P.y, P.z, MAP.STAND_H)) target = 1;
  P.crouchT = lerp(P.crouchT, target, Math.min(1, dt * 12));
  if (Math.abs(P.crouchT - target) < 0.02) P.crouchT = target;
  P.h = P.crouchT > 0.5 ? MAP.CROUCH_H : MAP.STAND_H;

  const sy = Math.sin(P.yaw), cy = Math.cos(P.yaw);
  let wx = -sy * fw + cy * sd, wz = -cy * fw - sy * sd;
  const wl = Math.hypot(wx, wz);
  if (wl > 0) { wx /= wl; wz /= wl; }
  let maxSpeed = 7.2 * w.speed * (walk ? 0.55 : 1) * (1 - 0.45 * P.crouchT) * (P.zoom > 0 ? 0.75 : 1);

  if (P.onGround) {
    const tvx = wx * maxSpeed, tvz = wz * maxSpeed;
    const rate = wl > 0 ? 13 : 16;
    P.vx += (tvx - P.vx) * Math.min(1, rate * dt);
    P.vz += (tvz - P.vz) * Math.min(1, rate * dt);
    if (keys.has("Space") && P.crouchT < 0.5) { P.vy = MAP.JUMP_V; P.onGround = false; audio.jump(); }
  } else if (wl > 0) {
    // CS-style air strafing: accelerate only along the wish direction, capped
    const cap = 1.6;
    const cur = P.vx * wx + P.vz * wz;
    let add = Math.min(cap, maxSpeed) - cur;
    if (add > 0) {
      const acc = Math.min(add, 38 * dt);
      P.vx += wx * acc; P.vz += wz * acc;
    }
  }
  const hs = Math.hypot(P.vx, P.vz);
  if (hs > 11) { P.vx *= 11 / hs; P.vz *= 11 / hs; }

  phys.x = P.x; phys.y = P.y; phys.z = P.z; phys.vx = P.vx; phys.vy = P.vy; phys.vz = P.vz; phys.h = P.h; phys.onGround = P.onGround;
  const steps = Math.max(1, Math.ceil(dt / 0.0167));
  let landed = 0;
  for (let i = 0; i < steps; i++) { MAP.moveEntity(phys, dt / steps); if (phys.landSpeed > landed) landed = phys.landSpeed; }
  P.x = phys.x; P.y = phys.y; P.z = phys.z; P.vx = phys.vx; P.vy = phys.vy; P.vz = phys.vz; P.onGround = phys.onGround;
  P.x = clamp(P.x, -69, 69); P.z = clamp(P.z, -69, 69);
  if (P.y < -20) { P.y = 0; }
  P.speedH = Math.hypot(P.vx, P.vz);

  if (landed > 5) { audio.land(landed / 6); if (landed > 13.5 && socket) socket.emit("fall", { speed: landed }); }

  // footsteps
  if (P.onGround && P.speedH > 2.2 && !walk && P.crouchT < 0.5) {
    P.stepDist += P.speedH * dt;
    if (P.stepDist > 2.6) { P.stepDist = 0; audio.footstep(0.3, 0); }
  }

  // recoil recovery
  const recent = performance.now() / 1000 - P.lastShot < w.interval * 1.5;
  const rate = recent ? 0.9 : w.recoilRecover;
  P.rec.p -= P.rec.p * Math.min(1, rate * dt);
  P.rec.y -= P.rec.y * Math.min(1, rate * dt);
  P.spreadViz = Math.max(0, P.spreadViz - dt * 0.12);

  // reload completion
  const now = performance.now() / 1000;
  if (P.reloading && now >= P.reloadEnd) {
    const am = P.ammo[P.wep];
    const take = Math.min(w.mag - am.mag, am.res);
    am.mag += take; am.res -= take; P.reloading = false;
    updateHUD();
  }

  // trigger
  if (mouseDown) {
    if (w.auto || !latch) { if (tryFire(now)) latch = true; }
  }
}

function updateCamera(dt) {
  const eye = P.alive ? lerp(MAP.EYE_STAND, MAP.EYE_CROUCH, P.crouchT) : 0.45 + (1 - P.camY / 1.25) * 1.2;
  // slight view bob while running
  let bob = 0;
  if (P.alive && P.onGround && P.speedH > 1.5) { P.bobT += dt * P.speedH * 1.35; bob = Math.sin(P.bobT) * 0.018 * Math.min(1, P.speedH / 7); }
  camera.position.set(P.x, P.y + eye + bob, P.z);
  camera.rotation.set(clamp(P.pitch + P.rec.p, -1.55, 1.55), P.yaw + P.rec.y, P.alive ? 0 : -P.camY * 0.25);
  // zoom / fov
  let fov = settings.fov;
  if (P.alive && P.wep === "awp" && P.zoom > 0) {
    const z = WEAPONS.awp.zoom[P.zoom];
    fov = (2 * Math.atan(Math.tan((settings.fov * Math.PI) / 360) / z) * 180) / Math.PI;
  }
  if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = lerp(camera.fov, fov, Math.min(1, dt * 25)); camera.updateProjectionMatrix(); }
  $("scope").classList.toggle("hidden", !(P.alive && P.wep === "awp" && P.zoom > 0));
}

function sendState(now) {
  if (!socket || !socket.connected || !P.alive || !S.joined) return;
  if (now - lastStateSend < 33) return;
  lastStateSend = now;
  socket.volatile.emit("state", { x: P.x, y: P.y, z: P.z, yaw: P.yaw, pitch: P.pitch, c: P.crouchT > 0.5 });
}

// ----------------------------------------------------------------------------
//  HUD
// ----------------------------------------------------------------------------
const hudCache = {};
function setText(id, v) { if (hudCache[id] !== v) { hudCache[id] = v; $(id).textContent = v; } }
function buildSlots() {
  const box = $("slots");
  box.innerHTML = WEAPON_ORDER.map((id, i) => `<div class="slot ${id === P.wep ? "act" : ""}"><span>${i + 1}</span>${WEAPON_ICONS[id]}</div>`).join("");
}
function updateHUD(force) {
  setText("hpVal", String(Math.max(0, Math.ceil(P.hp))));
  setText("armVal", String(Math.ceil(P.armor)));
  $("hpBox").classList.toggle("low", P.hp < 25);
  const w = WEAPONS[P.wep], am = P.ammo[P.wep];
  setText("ammoMag", w.melee ? "∞" : String(am.mag));
  setText("ammoRes", w.melee ? "" : String(am.res));
  setText("wepName", w.name + (P.reloading ? " - RELOADING" : ""));
  $("ammoBox").classList.toggle("low", !w.melee && am.mag <= Math.ceil(w.mag * 0.25));
  if (force) buildSlots();
}

const radarCv = $("radar"), rctx = radarCv.getContext("2d");
const RPPU = 3;
const radarBase = document.createElement("canvas");
radarBase.width = radarBase.height = MAP.HALF * 2 * RPPU;
MAP.drawRadarBase(radarBase.getContext("2d"), RPPU);
function drawRadar() {
  const W = radarCv.width, H = radarCv.height, cx0 = W / 2, cy0 = H / 2;
  const scale = 1.75; // pixels per world unit
  rctx.clearRect(0, 0, W, H);
  rctx.save();
  rctx.beginPath(); rctx.arc(cx0, cy0, W / 2 - 2, 0, 6.2832); rctx.clip();
  rctx.fillStyle = "#14100a"; rctx.fillRect(0, 0, W, H);
  rctx.translate(cx0, cy0);
  rctx.rotate(P.yaw);
  rctx.scale(scale / RPPU, scale / RPPU);
  rctx.translate(-(P.x + MAP.HALF) * RPPU, -(P.z + MAP.HALF) * RPPU);
  rctx.globalAlpha = 0.85;
  rctx.drawImage(radarBase, 0, 0);
  rctx.globalAlpha = 1;
  rctx.restore();
  // blips (enemies that recently fired)
  const now = performance.now();
  const cs = Math.cos(P.yaw), sn = Math.sin(P.yaw);
  for (const r of remotes.values()) {
    if (!r.alive) continue;
    const dx = r.pos.x - P.x, dz = r.pos.z - P.z;
    const rx = dx * cs - dz * sn, rz = dx * sn + dz * cs;
    const sx = cx0 + rx * scale, sy = cy0 + rz * scale;
    if (Math.hypot(rx, rz) * scale > W / 2 - 6) continue;
    const isMate = S.mode === "tdm" && S.team && r.team === S.team;
    const fired = now - r.lastShotAt < 1400;
    if (!isMate && !fired) continue;
    rctx.fillStyle = isMate ? (S.team === "CT" ? "#4da6ff" : "#ffb833") : "#ff3b30";
    rctx.strokeStyle = "#000"; rctx.lineWidth = 1.5;
    rctx.beginPath(); rctx.arc(sx, sy, isMate ? 4.4 : 4.2, 0, 6.2832); rctx.fill(); rctx.stroke();
  }
  // facing cone + me
  const g = rctx.createRadialGradient(cx0, cy0, 0, cx0, cy0, 46);
  g.addColorStop(0, "rgba(255,230,120,0.55)"); g.addColorStop(1, "rgba(255,230,120,0)");
  rctx.fillStyle = g;
  rctx.beginPath(); rctx.moveTo(cx0, cy0); rctx.arc(cx0, cy0, 46, -Math.PI / 2 - 0.62, -Math.PI / 2 + 0.62); rctx.closePath(); rctx.fill();
  rctx.fillStyle = "#fff"; rctx.strokeStyle = "#000"; rctx.lineWidth = 1.5;
  rctx.beginPath(); rctx.moveTo(cx0, cy0 - 6); rctx.lineTo(cx0 + 4.5, cy0 + 5); rctx.lineTo(cx0 - 4.5, cy0 + 5); rctx.closePath(); rctx.fill(); rctx.stroke();
}

const chEl = { t: $("chT"), b: $("chB"), l: $("chL"), r: $("chR") };
function updateCrosshair() {
  const scoped = P.wep === "awp" && P.zoom > 0;
  $("crosshair").style.display = scoped || !P.alive ? "none" : "block";
  const target = P.alive ? curSpread() + P.spreadViz * 0.5 : 0;
  P.csp = lerp(P.csp || 0, target, 0.3);
  const pxPerRad = (window.innerHeight / 2) / Math.tan((camera.fov * Math.PI) / 360);
  const gap = settings.chGap + Math.min(P.csp * pxPerRad, 90);
  const g = gap + "px";
  chEl.t.style.transform = `translate(-50%, calc(-100% - ${g}))`;
  chEl.b.style.transform = `translate(-50%, ${g})`;
  chEl.l.style.transform = `translate(calc(-100% - ${g}), -50%)`;
  chEl.r.style.transform = `translate(${g}, -50%)`;
}

const _fwd = new THREE.Vector3();
function updateNameTags() {
  camera.getWorldDirection(_fwd);
  const scoped = P.wep === "awp" && P.zoom > 0;
  for (const r of remotes.values()) {
    let show = false;
    if (r.alive && P.alive) {
      const dx = r.pos.x - camera.position.x, dy = r.pos.y + 1.6 - camera.position.y, dz = r.pos.z - camera.position.z;
      const d = Math.hypot(dx, dy, dz);
      const isMate = S.mode === "tdm" && S.team && r.team === S.team;
      const cone = isMate ? 0.88 : (scoped ? 0.9995 : 0.975);
      if (d < 90 && (dx * _fwd.x + dy * _fwd.y + dz * _fwd.z) / d > cone) {
        show = MAP.lineOfSight(camera.position.x, camera.position.y, camera.position.z, r.pos.x, r.pos.y + 1.5, r.pos.z);
      }
    }
    r.model.tag.visible = show;
  }
}

// ----------------------------------------------------------------------------
//  main loop
// ----------------------------------------------------------------------------
let lastT = performance.now();
let orbit = 0;
function frame(nowMs) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (nowMs - lastT) / 1000);
  lastT = nowMs;

  if (S.playing && S.joined) {
    updateLocal(dt);
    updateCamera(dt);
    sendState(nowMs);
    updateRemotes(dt);
    updateNameTags();
    viewModel.update(dt, {
      speed: P.alive ? P.speedH : 0, onGround: P.onGround, airborne: !P.onGround, crouch: P.crouchT > 0.5,
      lookDX: mdx, lookDY: mdy, hidden: !P.alive || (P.wep === "awp" && P.zoom > 0),
    });
    mdx = mdy = 0;
    updateCrosshair();
    drawRadar();
    $("prot").classList.toggle("hidden", !(P.prot && P.alive));
    frameCount++;
    if (S.mode === "tdm" && (frameCount % 12 === 0)) updateTdmHud();
    if (S.sbShown && (frameCount % 30 === 0)) renderScoreboard();
    // shadow light follows the player
    sun.position.set(P.x + sunDirV.x * 120, sunDirV.y * 120, P.z + sunDirV.z * 120);
    sun.target.position.set(P.x, 0, P.z);
  } else {
    // lobby: slowly orbiting camera over the map
    orbit += dt * 0.12;
    const R = 96, Hh = 44;
    camera.position.set(Math.cos(orbit) * R, Hh, Math.sin(orbit) * R);
    camera.lookAt(0, 2, 0);
    if (camera.fov !== 58) { camera.fov = 58; camera.updateProjectionMatrix(); }
    sun.position.set(sunDirV.x * 120, sunDirV.y * 120, sunDirV.z * 120);
    sun.target.position.set(0, 0, 0);
    if (prevModel) {
      prevModel.root.rotation.y += dt * 0.9;
      prevModel.update(dt, { speed: 0, crouch: false, alive: true, pitch: 0, prot: false });
      prevRenderer.render(prevScene, prevCam);
    }
  }
  fx.update(dt);
  for (const c of clouds) { c.position.x += c.userData.v * dt; if (c.position.x > 520) c.position.x = -520; }
  sky.position.copy(camera.position);
  sunSprite.position.copy(camera.position).addScaledVector(sunDirV, 560);

  renderer.clear();
  renderer.render(scene, camera);
  if (S.playing && S.joined && P.alive) {
    renderer.clearDepth();
    renderer.render(viewScene, viewCam);
  }
}
let frameCount = 0;
requestAnimationFrame(frame);

// expose a tiny debug hook
window.__dust = { P, S, remotes };
