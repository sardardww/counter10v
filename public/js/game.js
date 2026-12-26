// ============================================================================
//  game.js - COUNTER 10V / CS2 PANORAMA TACTICAL ARENA
//  * Three.js Dust II FPS engine, CS2 Bomb Defusal (MR12), Spectator Cam
//  * CS2 Panorama UI: Alive Pips, Bottom-Center Kill Cards, Quick Loadout [B],
//    Invite Link Deep-Linking, Interactive 3D Operator Showcase with Inertia
//  * WebRTC Voice Chat (Hold V = All/Enemies, Hold T = Team) + Live Mic Meter
// ============================================================================
import * as THREE from "three";
import { io } from "/vendor/socket.io.esm.min.js";
import { createTextures } from "./textures.js";
import { AudioEngine } from "./audio.js";
import * as DUST_MAP from "./map.js";
import * as AIM_MAP from "./map1v1.js";
import { WEAPONS, WEAPON_ORDER, PROJ, calcProjLaunch, stepProjectile, SKINS, RANKS, rankIndex, WEAPON_ICONS, HEADSHOT_ICON, buildGunModel, ViewModel } from "./weapons.js";
import { Effects } from "./effects.js";
import { createPlayerModel } from "./models.js";
import { VoiceChat } from "./voice.js";

let MAP = DUST_MAP;

// ----------------------------------------------------------------------------
//  helpers
// ----------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const lerpAngle = (a, b, t) => { let d = ((b - a + Math.PI * 3) % (Math.PI * 2)) - Math.PI; return a + d * t; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const hex = (n) => "#" + n.toString(16).padStart(6, "0");
const isTeamMode = (m) => m === "bomb" || m === "tdm" || m === "1v1";
const DEFAULT_MAX_BOTS = { bomb: 20, tdm: 20, ffa: 30, bots: 30, "1v1": 6 };
const MODE_LABELS = {
  bomb: "CS2 Bomb Defusal • MR12",
  "1v1": "1v1 Aim Arena • First to 9",
  tdm: "Team Deathmatch • CT vs T",
  ffa: "Free-For-All • Solo PvP",
  bots: "Bot Practice • AI Warmup",
};

// ----------------------------------------------------------------------------
//  settings (persisted) + URL mode deep-link (?mode=bomb)
// ----------------------------------------------------------------------------
const DEFAULTS = {
  sens: 1, fov: 85, volume: 70, voiceVol: 90,
  chColor: "#33ff66", chSize: 9, chGap: 4, chThick: 2,
  name: "", skin: 0, cs2Mode: "bomb", team: "CT", quality: "balanced",
};
let settings = { ...DEFAULTS };
try { settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem("dust16.settings") || "{}") }; } catch (e) { /* ignore */ }
const saveSettings = () => { try { localStorage.setItem("dust16.settings", JSON.stringify(settings)); } catch (e) { /* ignore */ } };
try { const old = localStorage.getItem("dust16.nick"); if (old && !settings.name) settings.name = old; } catch (e) { /* ignore */ }

try {
  const urlMode = new URLSearchParams(location.search).get("mode") || location.hash.replace("#", "");
  if (["bomb", "1v1", "tdm", "ffa", "bots"].includes(urlMode)) settings.cs2Mode = urlMode;
} catch (e) { /* ignore */ }

// ----------------------------------------------------------------------------
//  renderer / scene
// ----------------------------------------------------------------------------
const Q_PRESETS = {
  high:     { pr: 2,    aa: true,  shadows: true,  map: 2048, soft: true },
  balanced: { pr: 1.25, aa: true,  shadows: true,  map: 1024, soft: false },
  low:      { pr: 1,    aa: false, shadows: false, map: 512,  soft: false },
};
const Q = Q_PRESETS[settings.quality] || Q_PRESETS.balanced;
const prCap = Math.min(window.devicePixelRatio || 1, Q.pr);
let curPR = prCap;

const canvas = $("game");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: Q.aa, powerPreference: "high-performance" });
renderer.setPixelRatio(curPR);
renderer.shadowMap.enabled = Q.shadows;
renderer.shadowMap.type = Q.soft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true;
renderer.autoClear = false;

const scene = new THREE.Scene();
const FOG_COLOR = 0xeed3a2;
scene.fog = new THREE.Fog(FOG_COLOR, 110, settings.quality === "low" ? 260 : 420);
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
sun.castShadow = Q.shadows;
sun.shadow.mapSize.set(Q.map, Q.map);
Object.assign(sun.shadow.camera, { left: -52, right: 52, top: 52, bottom: -52, near: 1, far: 320 });
sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.04;
scene.add(sun, sun.target);
let lastSunKey = "";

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

const dustMapBuilt = DUST_MAP.buildMapScene(THREE, tex, scene);
const aimMapBuilt = AIM_MAP.buildMapScene(THREE, tex, scene);
aimMapBuilt.group.visible = false;

const projs = new Map();
const projAssets = {
  rocketBodyGeo: new THREE.CylinderGeometry(0.055, 0.055, 0.62, 8),
  rocketTipGeo: new THREE.ConeGeometry(0.075, 0.22, 8),
  rocketFinGeo: new THREE.BoxGeometry(0.24, 0.015, 0.14),
  rocketJetGeo: new THREE.ConeGeometry(0.05, 0.26, 6),
  rocketBodyMat: new THREE.MeshLambertMaterial({ color: 0x556b2f }),
  rocketTipMat: new THREE.MeshLambertMaterial({ color: 0x6b4a2a }),
  rocketFinMat: new THREE.MeshLambertMaterial({ color: 0x2b2f26 }),
  rocketJetMat: new THREE.MeshBasicMaterial({ color: 0xffaa33, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }),
  grenGeo: new THREE.SphereGeometry(0.11, 10, 8),
  grenCapGeo: new THREE.CylinderGeometry(0.04, 0.045, 0.06, 8),
  grenMat: new THREE.MeshLambertMaterial({ color: 0x3d4a2a }),
  grenCapMat: new THREE.MeshLambertMaterial({ color: 0x26292e }),
  grenLedMat: new THREE.SpriteMaterial({ map: tex.sun, color: 0xff2a1f, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending }),
  droneBodyGeo: new THREE.BoxGeometry(0.26, 0.12, 0.44),
  droneArmGeo: new THREE.BoxGeometry(0.72, 0.025, 0.06),
  droneRotorGeo: new THREE.CylinderGeometry(0.13, 0.13, 0.012, 8),
  droneSeekerGeo: new THREE.SphereGeometry(0.07, 8, 6),
  droneBodyMat: new THREE.MeshLambertMaterial({ color: 0x334155 }),
  droneArmMat: new THREE.MeshLambertMaterial({ color: 0x0f172a }),
  droneRotorMat: new THREE.MeshBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.55 }),
  droneSeekerMat: new THREE.MeshBasicMaterial({ color: 0x38bdf8 }),
  droneBeaconMat: new THREE.SpriteMaterial({ map: tex.sun, color: 0xff3b30, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending }),
};
projAssets.rocketBodyGeo.rotateX(Math.PI / 2);
projAssets.rocketTipGeo.rotateX(-Math.PI / 2);
projAssets.rocketJetGeo.rotateX(Math.PI / 2);
const _rollAxis = new THREE.Vector3();
function makeProjMesh(k) {
  if (k === "rpg") {
    const g = new THREE.Group();
    const spin = new THREE.Group();
    const b = new THREE.Mesh(projAssets.rocketBodyGeo, projAssets.rocketBodyMat);
    const t = new THREE.Mesh(projAssets.rocketTipGeo, projAssets.rocketTipMat);
    t.position.z = -0.4;
    const f1 = new THREE.Mesh(projAssets.rocketFinGeo, projAssets.rocketFinMat);
    f1.position.z = 0.24;
    const f2 = new THREE.Mesh(projAssets.rocketFinGeo, projAssets.rocketFinMat);
    f2.position.z = 0.24;
    f2.rotation.z = Math.PI / 2;
    const jet = new THREE.Mesh(projAssets.rocketJetGeo, projAssets.rocketJetMat);
    jet.position.z = 0.44;
    spin.add(b, t, f1, f2, jet);
    g.add(spin);
    g.userData.spin = spin;
    g.userData.jet = jet;
    return g;
  }
  if (k === "drone") {
    const g = new THREE.Group();
    const body = new THREE.Mesh(projAssets.droneBodyGeo, projAssets.droneBodyMat);
    const seeker = new THREE.Mesh(projAssets.droneSeekerGeo, projAssets.droneSeekerMat);
    seeker.position.set(0, 0, -0.23);
    const arm1 = new THREE.Mesh(projAssets.droneArmGeo, projAssets.droneArmMat);
    arm1.rotation.y = Math.PI / 4;
    const arm2 = new THREE.Mesh(projAssets.droneArmGeo, projAssets.droneArmMat);
    arm2.rotation.y = -Math.PI / 4;
    const rotors = [];
    for (const [rx, rz] of [[-0.26, -0.26], [0.26, -0.26], [-0.26, 0.26], [0.26, 0.26]]) {
      const r = new THREE.Mesh(projAssets.droneRotorGeo, projAssets.droneRotorMat);
      r.position.set(rx, 0.055, rz);
      g.add(r);
      rotors.push(r);
    }
    const beacon = new THREE.Sprite(projAssets.droneBeaconMat.clone());
    beacon.scale.setScalar(0.6);
    beacon.position.set(0, 0.16, 0);
    const jet = new THREE.Mesh(projAssets.rocketJetGeo, projAssets.rocketJetMat);
    jet.position.set(0, 0, 0.34);
    g.add(body, seeker, arm1, arm2, beacon, jet);
    g.userData.rotors = rotors;
    g.userData.beacon = beacon;
    g.userData.jet = jet;
    return g;
  }
  const g = new THREE.Group();
  const body = new THREE.Mesh(projAssets.grenGeo, projAssets.grenMat);
  const cap = new THREE.Mesh(projAssets.grenCapGeo, projAssets.grenCapMat);
  cap.position.y = 0.11;
  const led = new THREE.Sprite(projAssets.grenLedMat.clone());
  led.scale.setScalar(0.28);
  led.position.y = 0.16;
  g.add(body, cap, led);
  g.userData.led = led;
  return g;
}

// Zero-allocation 3D Frag Grenade Trajectory Preview (shown when scoped with Frag)
const ARC_STEPS = 30;
const grenArcPos = new Float32Array((ARC_STEPS + 1) * 3);
const grenArcGeo = new THREE.BufferGeometry();
grenArcGeo.setAttribute("position", new THREE.BufferAttribute(grenArcPos, 3));
const grenArcLine = new THREE.Line(
  grenArcGeo,
  new THREE.LineBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.72, depthWrite: false })
);
grenArcLine.frustumCulled = false;
grenArcLine.visible = false;
scene.add(grenArcLine);

const grenLandRing = new THREE.Mesh(
  new THREE.RingGeometry(0.18, 0.34, 24),
  new THREE.MeshBasicMaterial({ color: 0x4ade80, side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthWrite: false })
);
grenLandRing.rotation.x = -Math.PI / 2;
grenLandRing.visible = false;
scene.add(grenLandRing);

const _arcDir = new THREE.Vector3();
function updateGrenadeArc() {
  const show = S.playing && S.joined && P.alive && P.wep === "frag" && isScoped() && !P.reloading && P.ammo.frag && P.ammo.frag.mag > 0;
  if (!show) {
    grenArcLine.visible = false;
    grenLandRing.visible = false;
    return;
  }
  const eyeY = P.y + lerp(MAP.EYE_STAND, MAP.EYE_CROUCH, P.crouchT);
  camera.getWorldDirection(_arcDir);
  const sim = calcProjLaunch("frag", P.x, eyeY, P.z, [_arcDir.x, _arcDir.y, _arcDir.z], P.vx, P.vz);
  const attr = grenArcGeo.attributes.position;
  attr.setXYZ(0, sim.x, sim.y, sim.z);
  const simDt = PROJ.frag.fuse / ARC_STEPS;
  for (let i = 1; i <= ARC_STEPS; i++) {
    stepProjectile(sim, simDt, MAP.rayWorld);
    attr.setXYZ(i, sim.x, sim.y, sim.z);
  }
  attr.needsUpdate = true;
  grenArcLine.visible = true;
  grenLandRing.position.set(sim.x, Math.max(0.05, sim.y) + 0.04, sim.z);
  grenLandRing.visible = true;
}

let selfModel = null;
let droneLatch = false;
let rightMouseDown = false;
let staticTimer = 0;

function ensureSelfModel() {
  const skinIdx = isTeamMode(S.mode) ? (S.team === "CT" ? 1 : 0) : selSkin;
  const team = isTeamMode(S.mode) ? S.team : "";
  if (selfModel && selfModel.team === team && selfModel.skinIdx === skinIdx) return selfModel;
  if (selfModel) { scene.remove(selfModel.root); selfModel.dispose(); }
  selfModel = createPlayerModel(THREE, skinIdx, S.myName || "YOU", false, team);
  selfModel.skinIdx = skinIdx;
  selfModel.tag.visible = false;
  selfModel.setWeapon("drone");
  selfModel.root.visible = false;
  scene.add(selfModel.root);
  return selfModel;
}

function endDroneControl(showStatic) {
  if (S.drone) {
    const e = projs.get(S.drone.id);
    if (e) e.mesh.visible = !e.dead;
    S.drone = null;
  }
  droneLatch = false;
  if (selfModel) selfModel.root.visible = false;
  $("droneHud").classList.add("hidden");
  if (showStatic) {
    audio.droneStatic();
    $("droneStatic").classList.remove("hidden");
    clearTimeout(staticTimer);
    staticTimer = setTimeout(() => $("droneStatic").classList.add("hidden"), 180);
  }
  if (P.alive) {
    viewModel.setVisible(true);
    camera.fov = settings.fov;
    camera.updateProjectionMatrix();
  }
}

function clearProjectiles() {
  endDroneControl(false);
  for (const e of projs.values()) scene.remove(e.mesh);
  projs.clear();
  grenArcLine.visible = false;
  grenLandRing.visible = false;
  audio.updateDroneHum(false);
}
function updateProjectiles(dt) {
  const bounds = S.mode === "1v1" ? { x: 17.4, z: 11.4 } : { x: 68.4, z: 68.4 };
  let humActive = false, humVol = 0, humPan = 0, humPitch = 1;
  const nowMs = performance.now();

  if (S.drone) {
    const wBoost = keys.has("KeyW") || keys.has("ShiftLeft") || keys.has("ShiftRight") || rightMouseDown;
    const sBrake = keys.has("KeyS");
    S.drone.thr = wBoost ? 1 : sBrake ? -1 : 0;
    const de = projs.get(S.drone.id);
    if (!de || de.dead) {
      endDroneControl(false);
    } else {
      de.tYaw = S.drone.yaw;
      de.tPitch = S.drone.pitch;
      de.thr = S.drone.thr;
      de.steered = true;
      S.drone.turnVel *= Math.max(0, 1 - dt * 10);
      const wantRoll = clamp(-S.drone.turnVel * 0.14, -0.32, 0.32);
      S.drone.roll = lerp(S.drone.roll, wantRoll, Math.min(1, dt * 12));
      if (nowMs - S.drone.lastSteerAt >= 40 && socket && socket.connected) {
        S.drone.lastSteerAt = nowMs;
        socket.volatile.emit("drone:steer", {
          id: S.drone.id,
          yaw: Math.round(S.drone.yaw * 100) / 100,
          pitch: Math.round(S.drone.pitch * 100) / 100,
          thr: S.drone.thr,
        });
      }
      if (selfModel) {
        selfModel.root.visible = true;
        selfModel.root.position.set(P.x, P.y, P.z);
        selfModel.root.rotation.y = P.yaw;
        selfModel.update(dt, { speed: 0, crouch: P.crouchT > 0.5, alive: P.alive, pitch: P.pitch, prot: P.prot, hasBomb: S.hasBomb });
      }
      humActive = true; humVol = 0.62; humPan = 0;
      humPitch = S.drone.thr > 0 ? 1.38 : S.drone.thr < 0 ? 0.8 : 1.05;
    }
  }

  for (const [id, e] of projs) {
    e.t += dt;
    const maxLife = e.k === "drone" ? 12 : 6;
    if (e.t > maxLife) {
      if (S.drone && S.drone.id === id) endDroneControl(false);
      scene.remove(e.mesh);
      projs.delete(id);
      continue;
    }
    if (e.dead) { e.mesh.visible = false; continue; }
    const hit = stepProjectile(e, dt, MAP.rayWorld, (imp, kind, bx, by, bz) => {
      const sp = spatialFor(bx, by, bz, 14);
      const vol = clamp((imp / 14) * sp.vol, 0, 0.85);
      if (vol > 0.03) audio.grenadeBounce(vol, sp.pan, kind);
      fx.spawn(tex.puff, bx, by, bz, (Math.random() - 0.5) * 1.2, 0.7, (Math.random() - 0.5) * 1.2, 0.14, 0.42, 0.3, kind === "sand" ? 0xe0c088 : 0xc8bca8, -0.3, 0.45);
    }, bounds);
    if (hit) {
      e.dead = true;
      e.mesh.visible = false;
      continue;
    }
    e.mesh.position.set(e.x, e.y, e.z);
    if (e.k === "rpg") {
      e.mesh.lookAt(e.x + e.vx, e.y + e.vy, e.z + e.vz);
      if (e.mesh.userData.spin) e.mesh.userData.spin.rotation.z += dt * 18;
      if (e.mesh.userData.jet) e.mesh.userData.jet.scale.set(1, 1, 0.75 + Math.random() * 0.65);
      e.smokeT -= dt;
      if (e.smokeT <= 0) {
        e.smokeT = 0.02;
        const spd = Math.hypot(e.vx, e.vy, e.vz) || 1;
        const bx = e.x - (e.vx / spd) * 0.45, by = e.y - (e.vy / spd) * 0.45, bz = e.z - (e.vz / spd) * 0.45;
        fx.spawn(tex.puff, bx, by, bz, (Math.random() - 0.5) * 0.9, 0.4, (Math.random() - 0.5) * 0.9, 0.32, 1.35, 0.85, 0xc8c4bc, -0.4, 0.78);
        fx.spawn(tex.flash, bx, by, bz, 0, 0, 0, 0.5, 0.12, 0.07, 0xffaa33, 0, 1);
      }
    } else if (e.k === "drone") {
      const isMine = S.drone && S.drone.id === id;
      e.mesh.visible = !isMine;
      e.mesh.rotation.order = "YXZ";
      e.mesh.rotation.set(e.pitch || 0, e.yaw || 0, 0);
      if (e.mesh.userData.rotors) {
        const rs = (e.thr > 0 ? 45 : 28) * dt;
        for (const r of e.mesh.userData.rotors) r.rotation.y += rs;
      }
      if (e.mesh.userData.beacon) {
        e.mesh.userData.beacon.visible = Math.sin(e.t * 16) > 0;
      }
      if (e.mesh.userData.jet) {
        const js = e.thr > 0 ? 1.55 : e.thr < 0 ? 0.5 : 0.9;
        e.mesh.userData.jet.scale.set(1, 1, js + Math.random() * 0.4);
      }
      e.smokeT -= dt;
      if (!isMine && e.smokeT <= 0) {
        e.smokeT = 0.04;
        fx.spawn(tex.puff, e.x, e.y, e.z, (Math.random() - 0.5) * 0.5, 0.25, (Math.random() - 0.5) * 0.5, 0.16, 0.58, 0.45, 0xd8dee9, -0.2, 0.42);
      }
      if (!S.drone) {
        const dist = Math.hypot(e.x - camera.position.x, e.y - camera.position.y, e.z - camera.position.z);
        if (dist < 48) {
          const sp = spatialFor(e.x, e.y, e.z, 18);
          if (sp.vol > humVol) {
            humActive = true; humVol = sp.vol; humPan = sp.pan;
            humPitch = e.thr > 0 ? 1.32 : e.thr < 0 ? 0.85 : 1.0;
          }
        }
      }
    } else {
      const hsp = Math.hypot(e.vx, e.vz);
      if (hsp > 0.15) {
        _rollAxis.set(e.vz / hsp, 0, -e.vx / hsp);
        e.mesh.rotateOnWorldAxis(_rollAxis, hsp * dt * 2.4);
      }
      const led = e.mesh.userData.led;
      if (led) {
        const fuseLeft = Math.max(0.05, PROJ.frag.fuse - e.t);
        const blinkHz = fuseLeft < 0.7 ? 26 : fuseLeft < 1.3 ? 13 : 6;
        led.visible = Math.sin(e.t * blinkHz) > 0;
        led.scale.setScalar(fuseLeft < 0.7 ? 0.42 : 0.28);
      }
    }
  }
  audio.updateDroneHum(humActive && S.playing, humVol, humPan, humPitch);
}

function setActiveMap(mode) {
  const is1v1 = mode === "1v1";
  MAP = is1v1 ? AIM_MAP : DUST_MAP;
  dustMapBuilt.group.visible = !is1v1;
  aimMapBuilt.group.visible = is1v1;
  clearProjectiles();
  lastSunKey = "";
  rebuildRadarBase();
}

// 3D World C4 Bomb prop (for planted or dropped C4 on the ground)
const worldBomb = (() => {
  const wrap = new THREE.Group();
  const c4 = buildGunModel(THREE, "c4");
  c4.group.scale.setScalar(1.75);
  c4.group.position.set(0, 0.08, 0.25);
  wrap.add(c4.group);

  const glowMat = new THREE.SpriteMaterial({
    map: tex.sun, color: 0xff2a1f, transparent: true, opacity: 0.9,
    depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const glow = new THREE.Sprite(glowMat);
  glow.scale.setScalar(0.85);
  glow.position.set(0.08, 0.24, -0.1);
  wrap.add(glow);

  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xff3b2f, side: THREE.DoubleSide, transparent: true, opacity: 0.45, depthWrite: false,
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.62, 24), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.03;
  wrap.add(ring);

  wrap.visible = false;
  scene.add(wrap);
  return { wrap, glow, glowMat, ring, ringMat };
})();

const fx = new Effects(THREE, scene, tex);
let viewModel = null;
let viewSkin = -1;
function makeViewModel(skin) {
  if (viewModel) viewScene.remove(viewModel.root);
  viewModel = new ViewModel(THREE, viewScene, SKINS[skin % SKINS.length].color, tex.flash);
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
  playing: false, joined: false, paused: false, myId: 0, myName: "",
  mode: "bomb", team: "", tdm: null, tdmRecvAt: 0, duel: null, duelRecvAt: 0,
  bomb: null, bombRecvAt: 0, hasBomb: false,
  isPlanting: false, isDefusing: false, plantKeyStep: 0, nextPlantBeepAt: 0, nextC4BeepAt: 0, nextDefuseSfxAt: 0,
  specIdx: 0, specTargetId: 0, shake: 0,
  teamModalOpen: false, buyModalOpen: false, lastFocusEl: null,
  roster: new Map(), clockOff: 0, clockInit: false,
  kills: 0, deaths: 0, multi: 0, lastKillT: 0, hsStreak: 0, roundKills: [],
  chatOpen: false, chatTeamOnly: false, ping: 0, lastSnapFlags: 0,
  sbShown: false, lastPopT: 0, lobbyInfo: { humans: 0, bots: 0, top: [], modes: null },
  bots: { count: 0, max: 20 },
  weapons: { allowed: null, infAmmo: false },
  drone: null,
};
const P = {
  x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, onGround: true, h: 1.8, crouchT: 0, alive: false, hp: 100, armor: 100,
  wep: "ak47", prevWep: "deagle", ammo: {}, reloading: false, reloadEnd: 0, nextFire: 0, lastShot: 0, shotIdx: 0, zoom: 0,
  speedH: 0, stepDist: 0, prot: false, deadT: 0, killer: null, camY: 0, bobT: 0, spreadViz: 0, rec: { p: 0, y: 0 },
};
for (const id of WEAPON_ORDER) P.ammo[id] = { mag: WEAPONS[id].mag, res: WEAPONS[id].reserve };

const remotes = new Map();
const keys = new Set();
let mouseDown = false, latch = false, mdx = 0, mdy = 0;
let socket = null;
let lastStateSend = 0;

// ----------------------------------------------------------------------------
//  Voice Chat Manager (Discord-style Overlay + Live Mic Meter)
// ----------------------------------------------------------------------------
const voice = new VoiceChat({
  getSocket: () => socket,
  getMyId: () => S.myId,
  getMode: () => S.mode,
  getMyTeam: () => S.team,
  getPeerInfo: (id) => S.roster.get(id),
  onUIUpdate: updateVoiceUI,
  audioSfx: audio,
});
voice.setVolume((settings.voiceVol ?? 90) / 100);

function updateVoiceUI() {
  const modeBtn = $("btnVoiceMode");
  const modeTxt = $("voiceModeText");
  const muteBtn = $("btnVoiceMute");
  const pauseMicBtn = $("btnPauseMic");
  const hintEl = $("voiceHint");
  const spkBox = $("voiceSpeakers");
  const enableMicBtn = $("btnEnableMic");
  const lobbyMicBtn = $("btnLobbyMic");
  const lobbyMicLbl = $("lobbyMicLabel");

  if (enableMicBtn) {
    enableMicBtn.textContent = voice.micBaseTrack
      ? "✓ MICROPHONE READY"
      : voice.micPrompting
        ? "ALLOW IN BROWSER..."
        : "ALLOW MICROPHONE";
  }

  if (lobbyMicBtn && lobbyMicLbl) {
    lobbyMicBtn.classList.toggle("live", voice.testingMic);
    lobbyMicLbl.textContent = voice.testingMic
      ? "SPEAK NOW..."
      : voice.micBaseTrack
        ? "MIC READY"
        : "MIC TEST";
  }

  if (!modeBtn || !modeTxt) return;
  modeBtn.classList.remove("talk-all", "talk-team", "muted");
  muteBtn.classList.toggle("muted", voice.deafened);
  muteBtn.innerHTML = voice.deafened ? "&#128263;" : "&#128266;";

  const teamCapable = isTeamMode(S.mode);
  if (voice.deafened) {
    modeTxt.textContent = "VOICE MUTED [N]";
    modeBtn.classList.add("muted");
    hintEl.textContent = "Press [N] or click speaker to unmute";
  } else if (voice.activeChannel === "all") {
    modeTxt.textContent = "LIVE: ALL + ENEMIES";
    modeBtn.classList.add("talk-all");
    hintEl.textContent = voice.openMicMode === "all" ? "Open Mic ALL active ([K] to cycle)" : "Friends & Enemies hear you";
  } else if (voice.activeChannel === "team") {
    modeTxt.textContent = "LIVE: TEAM RADIO";
    modeBtn.classList.add("talk-team");
    hintEl.textContent = voice.openMicMode === "team" ? "Open Mic TEAM active ([K] to cycle)" : "Only teammates hear you";
  } else if (voice.openMicMode) {
    modeTxt.textContent = `OPEN MIC: ${voice.openMicMode.toUpperCase()}`;
    hintEl.textContent = "Press [K] to return to Push-To-Talk";
  } else {
    modeTxt.textContent = teamCapable ? "PTT: [V] ALL • [T] TEAM" : "PTT: HOLD [V] TO TALK";
    hintEl.textContent = voice.micError
      ? voice.micError
      : teamCapable
        ? "Hold [V] All/Enemies • Hold [T] Team • [K] Open"
        : "Hold [V] Talk to Everyone • [K] Open Mic";
  }

  if (pauseMicBtn) {
    const modeName = voice.deafened
      ? "VOICE MUTED"
      : voice.openMicMode === "all"
        ? "OPEN MIC (ALL + ENEMIES)"
        : voice.openMicMode === "team"
          ? "OPEN MIC (TEAM ONLY)"
          : "PUSH-TO-TALK (Hold V=All / T=Team)";
    pauseMicBtn.textContent = "MIC MODE: " + modeName;
  }

  // Discord-style live speaker pills
  const pills = [];
  for (const [id, ch] of voice.speakers.entries()) {
    if (!ch || voice.mutedPeers.has(id)) continue;
    const isMe = id === S.myId;
    const info = S.roster.get(id);
    const name = isMe ? (S.myName || settings.name || "You") : (info ? info.n : "Player");
    const spkTeam = isMe ? S.team : (info ? info.t : "");
    const sameTeam = !teamCapable || (S.team && spkTeam === S.team);
    if (ch === "team" && !isMe && !sameTeam) continue;
    const isEnemyAll = teamCapable && !isMe && !sameTeam && ch === "all";
    const tag = isEnemyAll ? "ENEMY" : ch === "all" ? "ALL" : "TEAM";
    pills.push(`<div class="vh-pill ${ch}"><span class="vp-dot"></span><span class="vp-tag">${tag}</span><span>${esc(name)}${isMe ? " (You)" : ""}</span></div>`);
  }
  spkBox.innerHTML = pills.join("");

  for (const [id, r] of remotes.entries()) {
    const ch = voice.speakers.get(id) || "";
    const sameTeam = !teamCapable || (S.team && r.team === S.team);
    const visibleCh = (ch === "team" && !sameTeam) ? "" : ch;
    r.model.setVoice(visibleCh);
  }
}

$("btnVoiceMode").addEventListener("click", (e) => { e.stopPropagation(); audio.init(); audio.uiClick(); voice.cycleOpenMic(); });
$("btnVoiceMute").addEventListener("click", (e) => { e.stopPropagation(); audio.init(); audio.uiClick(); voice.toggleDeafen(); });
$("btnPauseMic").addEventListener("click", () => { audio.init(); audio.uiClick(); voice.cycleOpenMic(); });
$("btnEnableMic").addEventListener("click", async () => { audio.init(); audio.uiClick(); await voice.ensureMic(); });
$("btnLobbyMic").addEventListener("click", async () => { audio.init(); audio.uiClick(); await voice.toggleMicTest(); });

// ----------------------------------------------------------------------------
//  Invite Link Copy Helper
// ----------------------------------------------------------------------------
async function copyInviteLink(btnEl, labelEl, resetLabel) {
  audio.init();
  audio.uiClick();
  const m = S.playing ? S.mode : selMode;
  const url = `${location.origin}/?mode=${encodeURIComponent(m)}`;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
    } else {
      const ta = document.createElement("textarea");
      ta.value = url; document.body.appendChild(ta); ta.select();
      document.execCommand("copy"); ta.remove();
    }
    if (btnEl) btnEl.classList.add("copied");
    if (labelEl) labelEl.textContent = "✓ LINK COPIED — SEND TO FRIENDS";
    setTimeout(() => {
      if (btnEl) btnEl.classList.remove("copied");
      if (labelEl) labelEl.textContent = resetLabel;
    }, 2200);
  } catch (e) {
    if (labelEl) labelEl.textContent = url;
  }
}
$("btnCopyLink").addEventListener("click", () => copyInviteLink($("btnCopyLink"), $("copyLinkText"), "COPY INVITE LINK"));
$("btnPauseInvite").addEventListener("click", () => copyInviteLink($("btnPauseInvite"), $("btnPauseInvite"), "COPY INVITE LINK FOR FRIENDS"));

// ----------------------------------------------------------------------------
//  rank badge SVG
// ----------------------------------------------------------------------------
function rankBadge(i, size = 24) {
  const c = RANKS[i].color;
  const chev = [1, 2, 1, 2, 3, 3, 2, 3][i];
  let inner = "";
  for (let k = 0; k < chev; k++) inner += `<path d="M10 ${22 + k * 5} L20 ${27 + k * 5} L30 ${22 + k * 5}" fill="none" stroke="${c}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>`;
  if (i >= 2) inner += `<path d="M20 6 l2.2 4.5 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5-3.6-3.5 5-.7z" fill="${c}"/>`;
  if (i >= 4) inner += `<path d="M6 16 Q2 20 4 27 Q7 22 9 21z M34 16 Q38 20 36 27 Q33 22 31 21z" fill="${c}" opacity=".85"/>`;
  if (i >= 6) inner += `<circle cx="20" cy="17" r="3.2" fill="none" stroke="${c}" stroke-width="1.6"/>`;
  if (i === 7) inner += `<path d="M11 8 l3 4 3-6 3 6 3-6 3 6 3-4 -1 8 h-16z" fill="${c}" stroke="#7a4a00" stroke-width=".8"/>`;
  return `<svg class="rbadge" width="${size}" height="${size * 1.1}" viewBox="0 0 40 44" title="${RANKS[i].name}"><title>${RANKS[i].name}</title><path d="M20 2 L37 8 V24 Q37 36 20 42 Q3 36 3 24 V8z" fill="#0d131f" stroke="${c}" stroke-width="2.4"/>${inner}</svg>`;
}

// ----------------------------------------------------------------------------
//  lobby + WAI-ARIA RadioGroup keyboard navigation + Interactive 3D Showcase
// ----------------------------------------------------------------------------
const nickInput = $("nick");
nickInput.value = settings.name || "";
let selSkin = settings.skin | 0;
let selMode = ["bomb", "1v1", "tdm", "ffa", "bots"].includes(settings.cs2Mode) ? settings.cs2Mode : "bomb";
let selTeam = settings.team === "T" ? "T" : "CT";

function sanitizeNickClient(v) {
  return String(v || "").replace(/[^\p{L}\p{N} _\-.]/gu, "").replace(/\s+/g, " ").trim().slice(0, 16);
}

function updateNickStatus() {
  const clean = sanitizeNickClient(nickInput.value);
  const el = $("nickCount");
  if (!el) return;
  if (clean.length >= 2) {
    el.textContent = `✓ READY (${clean.length}/16)`;
    el.classList.add("ok");
    nickInput.removeAttribute("aria-invalid");
  } else {
    el.textContent = clean.length === 0 ? "MANDATORY" : "MIN 2 CHARS";
    el.classList.remove("ok");
  }
}

nickInput.addEventListener("input", () => {
  nickInput.classList.remove("invalid");
  $("nickErr").classList.add("hidden");
  updateNickStatus();
});
updateNickStatus();

function fmtTime(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(sec / 60), s = sec % 60;
  return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
}

function updateLobbyTeamPreview() {
  const modes = S.lobbyInfo && S.lobbyInfo.modes;
  if (!modes || !isTeamMode(selMode)) return;
  const md = modes[selMode];
  if (!md) return;
  $("lobbyCTCount").textContent = String((md.CT || []).length);
  $("lobbyTCount").textContent = String((md.T || []).length);
  renderTeamRows($("lobbyCTList"), md.CT || []);
  renderTeamRows($("lobbyTList"), md.T || []);
  const sc = md.score || { CT: 0, T: 0 };
  if (selMode === "bomb") {
    $("lobbyTdmScore").textContent = `CT ${sc.CT} : ${sc.T} T • R${md.round || 1}`;
  } else if (selMode === "1v1") {
    $("lobbyTdmScore").textContent = `CT ${sc.CT} : ${sc.T} T • DUEL R${md.round || 1}`;
  } else {
    $("lobbyTdmScore").textContent = `CT ${sc.CT} : ${sc.T} T • ${fmtTime(md.remMs ?? 600000)}`;
  }
}

function renderLobbyBotsUI() {
  const md = S.lobbyInfo && S.lobbyInfo.modes && S.lobbyInfo.modes[selMode];
  const count = md ? (md.targetBots ?? md.bots ?? 0) : (selMode === "bots" ? 5 : 0);
  const max = (md && md.maxBots) || DEFAULT_MAX_BOTS[selMode] || 20;
  const ctrl = $("lobbyBotsCtrl");
  const val = $("lobbyBotVal");
  const sub = $("lobbyBotsSub");
  const minus = $("btnLobbyBotMinus");
  const plus = $("btnLobbyBotPlus");
  if (val) val.textContent = `${count} / ${max}`;
  if (sub) sub.textContent = `Shared room counter • Max ${max}`;
  if (ctrl) ctrl.classList.toggle("has-bots", count > 0);
  if (minus) minus.disabled = count <= 0;
  if (plus) plus.disabled = count >= max;
}

function renderPauseBotsUI() {
  const count = S.bots.count | 0;
  const max = S.bots.max || DEFAULT_MAX_BOTS[S.mode] || 20;
  const ctrl = $("pauseBotsCtrl");
  const val = $("pauseBotVal");
  const sub = $("pauseBotsSub");
  const minus = $("btnPauseBotMinus");
  const plus = $("btnPauseBotPlus");
  if (val) val.textContent = `${count} / ${max}`;
  if (sub) sub.textContent = `Shared room counter • Max ${max}`;
  if (ctrl) ctrl.classList.toggle("has-bots", count > 0);
  if (minus) minus.disabled = count <= 0;
  if (plus) plus.disabled = count >= max;
}

async function adjustLobbyBots(delta) {
  audio.init();
  audio.uiClick();
  try {
    const r = await fetch("/api/bots", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: selMode, delta }),
    });
    const d = await r.json();
    if (d && d.ok) {
      if (!S.lobbyInfo.modes) S.lobbyInfo.modes = {};
      S.lobbyInfo.modes[selMode] = { ...(S.lobbyInfo.modes[selMode] || {}), bots: d.count, targetBots: d.count, maxBots: d.max };
      renderLobbyBotsUI();
      pollLobby();
    }
  } catch (e) { /* ignore */ }
}

function adjustMatchBots(delta) {
  audio.init();
  audio.uiClick();
  if (!socket || !socket.connected) return;
  socket.emit("bots:set", { delta }, (res) => {
    if (res && res.ok) {
      S.bots = { count: res.count, max: res.max };
      renderPauseBotsUI();
    }
  });
}

$("btnLobbyBotMinus").addEventListener("click", () => adjustLobbyBots(-1));
$("btnLobbyBotPlus").addEventListener("click", () => adjustLobbyBots(1));
$("btnPauseBotMinus").addEventListener("click", () => adjustMatchBots(-1));
$("btnPauseBotPlus").addEventListener("click", () => adjustMatchBots(1));

function updateModeUI() {
  document.querySelectorAll("#modePicker .mode-btn").forEach((b) => {
    const active = b.dataset.mode === selMode;
    b.classList.toggle("sel", active);
    b.setAttribute("aria-checked", String(active));
    b.tabIndex = active ? 0 : -1;
  });
  const tm = isTeamMode(selMode);
  $("teamPicker").classList.toggle("hidden", !tm);
  $("skins").classList.toggle("hidden", tm);
  $("skinLbl").innerHTML = tm
    ? `FACTION AGENT: <b>${selTeam === "CT" ? "Counter-Terrorist" : "Terrorist"}</b>`
    : `OPERATOR SKIN: <b id="skinName">${SKINS[selSkin].name}</b>`;
  const ctSel = selTeam === "CT";
  $("teamBtnCT").classList.toggle("sel", ctSel);
  $("teamBtnCT").setAttribute("aria-checked", String(ctSel));
  $("teamBtnCT").tabIndex = ctSel ? 0 : -1;
  $("teamBtnT").classList.toggle("sel", !ctSel);
  $("teamBtnT").setAttribute("aria-checked", String(!ctSel));
  $("teamBtnT").tabIndex = !ctSel ? 0 : -1;
  const sub = $("playSubHint");
  if (sub) sub.textContent = `${MODE_LABELS[selMode] || "CS2 Match"} • Instant Join`;
  updateLobbyTeamPreview();
  renderLobbyBotsUI();
  rebuildPreview();
}

const modeBtns = [...document.querySelectorAll("#modePicker .mode-btn")];
modeBtns.forEach((b, idx) => {
  b.addEventListener("click", () => {
    selMode = b.dataset.mode;
    settings.cs2Mode = selMode; saveSettings();
    audio.init(); audio.uiClick();
    updateModeUI();
  });
  b.addEventListener("keydown", (e) => {
    if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key)) return;
    e.preventDefault();
    const dir = (e.key === "ArrowRight" || e.key === "ArrowDown") ? 1 : -1;
    const next = modeBtns[(idx + dir + modeBtns.length) % modeBtns.length];
    next.click();
    next.focus();
  });
});

[$("teamBtnCT"), $("teamBtnT")].forEach((btn) => {
  btn.addEventListener("click", () => {
    selTeam = btn.id === "teamBtnCT" ? "CT" : "T";
    settings.team = selTeam; saveSettings();
    audio.init(); audio.uiClick();
    updateModeUI();
  });
  btn.addEventListener("keydown", (e) => {
    if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key)) return;
    e.preventDefault();
    const other = btn.id === "teamBtnCT" ? $("teamBtnT") : $("teamBtnCT");
    other.click();
    other.focus();
  });
});

function buildSkins() {
  const box = $("skins");
  box.innerHTML = "";
  SKINS.forEach((s, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "swatch" + (i === selSkin ? " sel" : "");
    b.style.background = hex(s.color);
    b.title = s.name;
    b.setAttribute("aria-label", s.name);
    b.addEventListener("click", () => {
      selSkin = i; settings.skin = i; saveSettings();
      audio.init(); audio.uiClick();
      buildSkins(); updateModeUI();
    });
    box.appendChild(b);
  });
  const sn = $("skinName");
  if (sn) sn.textContent = SKINS[selSkin].name;
}

// Center 3D Operator Showcase with 1:1 Pointer Drag + Momentum Handoff
const prevCanvas = $("skinPreview");
const prevRenderer = new THREE.WebGLRenderer({ canvas: prevCanvas, antialias: true, alpha: true });
prevRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, Q.pr));
prevRenderer.setSize(310, 390, false);
const prevScene = new THREE.Scene();
prevScene.add(new THREE.HemisphereLight(0xdbeafe, 0x927248, 2.5));
const pdl = new THREE.DirectionalLight(0xfff4dc, 2.4); pdl.position.set(2.5, 3.5, 3.5); prevScene.add(pdl);
const rimL = new THREE.DirectionalLight(0x28abff, 1.1); rimL.position.set(-3, 2, -2.5); prevScene.add(rimL);
const prevCam = new THREE.PerspectiveCamera(31, 310 / 390, 0.1, 50);
prevCam.position.set(0, 1.2, 5.1); prevCam.lookAt(0, 1.0, 0);
let prevModel = null;
let prevDrag = false, prevLastX = 0, prevYaw = 0.45, prevVel = 0;

prevCanvas.addEventListener("pointerdown", (e) => {
  prevDrag = true;
  prevLastX = e.clientX;
  prevVel = 0;
  prevCanvas.setPointerCapture(e.pointerId);
});
prevCanvas.addEventListener("pointermove", (e) => {
  if (!prevDrag) return;
  const dx = e.clientX - prevLastX;
  prevLastX = e.clientX;
  prevYaw += dx * 0.014;
  prevVel = dx * 0.014;
});
prevCanvas.addEventListener("pointerup", () => { prevDrag = false; });
prevCanvas.addEventListener("pointercancel", () => { prevDrag = false; });

function rebuildPreview() {
  if (prevModel) { prevScene.remove(prevModel.root); prevModel.dispose(); }
  const tm = isTeamMode(selMode);
  prevModel = createPlayerModel(THREE, selSkin, "", false, tm ? selTeam : "");
  prevModel.tag.visible = false;
  prevModel.setWeapon(tm && selTeam === "CT" ? "m4a1" : "ak47");
  prevModel.root.rotation.y = prevYaw;
  prevScene.add(prevModel.root);
}
buildSkins();
updateModeUI();

function renderTeamRows(el, list) {
  if (!list || !list.length) { el.innerHTML = '<div class="tp-empty">Open slot</div>'; return; }
  el.innerHTML = list.map((p) => `<div class="tp-row"><span>${esc(p.n)}</span><span class="tp-kd">${p.k}/${p.d}</span></div>`).join("");
}

function renderLeaderboard(top) {
  const body = $("lbBody");
  if (!top.length) { body.innerHTML = '<tr><td colspan="7" class="empty">No ranked matches yet — deploy first!</td></tr>'; return; }
  body.innerHTML = top.map((r, i) =>
    `<tr><td>${i + 1}</td><td>${rankBadge(r.rank, 20)}</td><td class="nm">${esc(r.name)}</td><td>${r.kills}</td><td>${r.kd}</td><td>${r.hs} <small>(${r.hsPct}%)</small></td><td class="elo">${r.elo}</td></tr>`
  ).join("");
}

async function pollLobby() {
  try {
    const r = await fetch("/api/lobby", { cache: "no-store" });
    const d = await r.json();
    S.lobbyInfo = d;
    $("online").innerHTML = `<span class="dot"></span> <b>${d.humans}</b> Online`;
    if (d.modes) {
      const bTxt = (m) => {
        const c = (m && (m.targetBots ?? m.bots)) || 0;
        return c > 0 ? ` • ${c} bot${c === 1 ? "" : "s"}` : "";
      };
      if (d.modes.bomb) $("modeBombCnt").textContent = `${d.modes.bomb.humans} online${bTxt(d.modes.bomb)} • Site A & B`;
      if (d.modes["1v1"]) $("modeDuelCnt").textContent = `${d.modes["1v1"].humans} online${bTxt(d.modes["1v1"])} • First to 9`;
      if (d.modes.tdm) $("modeTdmCnt").textContent = `${d.modes.tdm.humans} online${bTxt(d.modes.tdm)} • CT vs T`;
      if (d.modes.ffa) $("modeFfaCnt").textContent = `${d.modes.ffa.humans} online${bTxt(d.modes.ffa)} • Solo PvP`;
      if (d.modes.bots) $("modeBotsCnt").textContent = `${d.modes.bots.humans}P + ${d.modes.bots.targetBots ?? d.modes.bots.bots} AI Bots`;
      updateLobbyTeamPreview();
      renderLobbyBotsUI();
    }
    renderLeaderboard(d.top || []);
  } catch (e) {
    $("online").textContent = "Reconnecting...";
  }
}
pollLobby();
setInterval(() => { if (!S.playing) pollLobby(); }, 4000);

// ----------------------------------------------------------------------------
//  settings & CS2 Quick Loadout [B] UI
// ----------------------------------------------------------------------------
function applyCrosshairStyle() {
  const r = document.documentElement.style;
  r.setProperty("--ch-color", settings.chColor);
  r.setProperty("--ch-len", settings.chSize + "px");
  r.setProperty("--ch-th", settings.chThick + "px");
}
function bindSetting(id, key, fmt, apply) {
  const el = $(id), out = $(id + "Val");
  if (!el) return;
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
bindSetting("setVoiceVol", "voiceVol", (v) => v + "%", () => voice.setVolume(settings.voiceVol / 100));
bindSetting("setChColor", "chColor", null, applyCrosshairStyle);
bindSetting("setChSize", "chSize", (v) => v + "px", applyCrosshairStyle);
bindSetting("setChGap", "chGap", (v) => v + "px");
bindSetting("setChThick", "chThick", (v) => v + "px", applyCrosshairStyle);
applyCrosshairStyle();
const qSel = $("setQuality");
if (qSel) {
  qSel.value = settings.quality || "balanced";
  qSel.addEventListener("change", (e) => {
    settings.quality = e.target.value;
    saveSettings();
    if (!S.playing) location.reload();
    else setText("setQualityNote", "• applies after reload");
  });
}

function openSettings(from, triggerEl) {
  S.settingsFrom = from;
  S.lastFocusEl = triggerEl || document.activeElement;
  $("settings").classList.remove("hidden");
  $("btnSettingsClose").focus();
}
function closeSettings() {
  $("settings").classList.add("hidden");
  if (S.lastFocusEl && typeof S.lastFocusEl.focus === "function" && !S.playing) {
    S.lastFocusEl.focus();
  }
}
$("btnSettingsLobby").addEventListener("click", (e) => { audio.init(); audio.uiClick(); openSettings("lobby", e.currentTarget); });
$("btnPauseSettings").addEventListener("click", (e) => { audio.uiClick(); openSettings("pause", e.currentTarget); });
$("btnSettingsClose").addEventListener("click", () => { audio.uiClick(); closeSettings(); });

// CS2 Quick Weapon Loadout [B]
function renderBuyModal() {
  const grid = $("buyGrid");
  if (!grid) return;
  const list = availWeapons().filter((id) => id !== "c4");
  grid.innerHTML = list.map((id) => {
    const w = WEAPONS[id];
    const dmgPct = Math.min(100, Math.round((w.dmg / 115) * 100));
    const rpmPct = Math.min(100, Math.round((w.rpm / 670) * 100));
    const penPct = Math.round((w.armorPen || 0.7) * 100);
    const eq = P.wep === id;
    return `<button type="button" class="buy-item ${eq ? "equipped" : ""}" data-wep="${id}">
      <div class="bi-top"><span class="bi-name">${esc(w.name)}</span><kbd>${w.slot}</kbd></div>
      <div class="bi-icon">${WEAPON_ICONS[id]}</div>
      <div class="bi-stats">
        <div class="bi-bar-row"><span>DMG</span><div class="bi-bar"><i style="width:${dmgPct}%"></i></div></div>
        <div class="bi-bar-row"><span>ARMOR</span><div class="bi-bar"><i style="width:${penPct}%"></i></div></div>
        <div class="bi-bar-row"><span>RATE</span><div class="bi-bar"><i style="width:${rpmPct}%"></i></div></div>
      </div>
    </button>`;
  }).join("");
  grid.querySelectorAll(".buy-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      audio.uiClick();
      if (P.alive) setWeapon(btn.dataset.wep);
      closeBuyModal(true);
    });
  });
}

function openBuyModal() {
  if (!S.playing) return;
  S.buyModalOpen = true;
  if (document.pointerLockElement === canvas && document.exitPointerLock) document.exitPointerLock();
  $("pause").classList.add("hidden");
  renderBuyModal();
  $("buyModal").classList.remove("hidden");
}
function closeBuyModal(resume) {
  S.buyModalOpen = false;
  $("buyModal").classList.add("hidden");
  if (resume && S.playing) requestLock();
}
$("btnBuyClose").addEventListener("click", () => { audio.uiClick(); closeBuyModal(true); });
$("btnPauseLoadout").addEventListener("click", () => { audio.uiClick(); openBuyModal(); });

// Shared Room Weapon Selector (ESC Tactical Menu)
const SHORT_WEP_NAMES = {
  ak47: "AK-47", m4a1: "M4A1", awp: "AWP", deagle: "Deagle",
  knife: "Knife", xm1014: "XM1014", rpg: "RPG-7", frag: "Frag", drone: "Drone",
};
function emitRoomWeapons(allowed, infAmmo) {
  audio.init();
  audio.uiClick();
  if (!socket || !socket.connected) return;
  const payload = { allowed };
  if (typeof infAmmo === "boolean") payload.infAmmo = infAmmo;
  socket.emit("weapons:set", payload, (res) => {
    if (res && res.ok) {
      S.weapons = { allowed: res.allowed, infAmmo: !!res.infAmmo };
      renderPauseWeaponsUI();
      buildSlots();
      updateHUD();
    }
  });
}
function renderPauseWeaponsUI() {
  const grid = $("pauseWepGrid");
  const sub = $("pauseWepsSub");
  const btnAll = $("btnWepAll");
  const btnInf = $("btnInfAmmo");
  if (!grid) return;
  const allowed = S.weapons && S.weapons.allowed;
  const inf = !!(S.weapons && S.weapons.infAmmo);
  const selectable = WEAPON_ORDER.filter((id) => id !== "c4");
  if (btnAll) btnAll.classList.toggle("act", !allowed);
  if (btnInf) {
    btnInf.classList.toggle("act", inf);
    btnInf.textContent = inf ? "∞ AMMO: ON" : "∞ AMMO: OFF";
  }
  if (sub) {
    sub.textContent = allowed
      ? `${allowed.length} active${inf ? " • ∞ Unlimited bullets" : ""}`
      : `All weapons${inf ? " • ∞ Unlimited bullets" : " • Click any to solo-lock"}`;
  }
  grid.innerHTML = selectable.map((id) => {
    const on = !allowed || allowed.includes(id);
    return `<button type="button" class="wc-chip ${on ? "on" : ""}" data-rwep="${id}" title="Toggle ${esc(WEAPONS[id].name)}">${WEAPON_ICONS[id]}<span>${SHORT_WEP_NAMES[id] || id}</span></button>`;
  }).join("");
  grid.querySelectorAll(".wc-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.rwep;
      const cur = S.weapons && S.weapons.allowed;
      if (!cur) {
        emitRoomWeapons([id], true);
      } else if (cur.includes(id)) {
        if (cur.length > 1) emitRoomWeapons(cur.filter((w) => w !== id));
      } else {
        const next = [...cur, id];
        emitRoomWeapons(next.length >= selectable.length ? null : next);
      }
    });
  });
}
$("btnWepAll").addEventListener("click", () => emitRoomWeapons(null, false));
$("btnInfAmmo").addEventListener("click", () => emitRoomWeapons(S.weapons.allowed, !S.weapons.infAmmo));

document.querySelectorAll("button").forEach((b) => b.addEventListener("mouseenter", () => audio.uiHover()));

// ----------------------------------------------------------------------------
//  Mandatory Nickname Validation & Networking
// ----------------------------------------------------------------------------
function showNickError(msg) {
  audio.init();
  audio.dryFire();
  const errEl = $("nickErr");
  errEl.textContent = msg;
  errEl.classList.remove("hidden");
  nickInput.setAttribute("aria-invalid", "true");
  nickInput.classList.remove("invalid");
  void nickInput.offsetWidth;
  nickInput.classList.add("invalid");
  nickInput.focus();
}

async function startGame() {
  const name = sanitizeNickClient(nickInput.value);
  if (name.length < 2) {
    showNickError("Callsign is mandatory — enter 2 to 16 characters to deploy.");
    return;
  }
  if (voice.testingMic) voice.testingMic = false;
  nickInput.value = name;
  settings.name = name; saveSettings();
  try { localStorage.setItem("dust16.nick", name); } catch (e) { /* ignore */ }
  audio.init(); audio.uiClick();
  $("btnPlay").disabled = true;
  $("btnPlay").querySelector(".play-main").textContent = "CONNECTING...";
  try { await fetch("/api/lobby", { cache: "no-store" }); } catch (e) { /* ignore */ }
  connect(name);
}
$("btnPlay").addEventListener("click", startGame);
nickInput.addEventListener("keydown", (e) => { if (e.key === "Enter") startGame(); });

function resetPlayBtn() {
  $("btnPlay").disabled = false;
  const pm = $("btnPlay").querySelector(".play-main");
  if (pm) pm.textContent = "DEPLOY TO MATCH";
}

function sendJoinRequest(name) {
  socket.emit("join", { name, skin: selSkin, mode: selMode, team: selTeam }, (r) => {
    if (!r || r.err) {
      resetPlayBtn();
      showNickError((r && r.err) || "Could not join match.");
      return;
    }
    S.myId = r.id;
    S.myName = r.name || name;
    S.joined = true;
    S.mode = r.mode || selMode;
    setActiveMap(S.mode);
    S.team = r.team || "";
    S.clockOff = Date.now() - r.t;
    S.clockInit = false;
    S.roundKills = [];
    renderKillCards();
    if (r.bots) S.bots = { count: r.bots.count, max: r.bots.max };
    if (r.weapons) S.weapons = { allowed: r.weapons.allowed, infAmmo: !!r.weapons.infAmmo };
    if (r.tdm) onTdm(r.tdm);
    if (r.duel) onDuel(r.duel);
    if (r.bomb) onBomb(r.bomb);
    setRoster(r.roster);
    if (r.you && r.you.alive === false) {
      P.alive = false; P.hp = 0; P.deadT = 3;
      viewModel.setVisible(false);
    } else {
      applySpawn(r.you);
    }
    enterGame();
    voice.joinRoom();
  });
}

function connect(name) {
  if (socket) {
    if (socket.connected) sendJoinRequest(name);
    else socket.connect();
    return;
  }
  socket = io({ transports: ["websocket", "polling"], reconnectionDelay: 500 });
  voice.bindSocket(socket);

  socket.on("connect", () => {
    $("netmsg").classList.add("hidden");
    if (!S.joined) sendJoinRequest(settings.name || name);
  });
  socket.on("disconnect", () => { $("netmsg").classList.remove("hidden"); $("netmsg").textContent = "Connection lost — reconnecting..."; });
  socket.on("connect_error", () => resetPlayBtn());
  socket.on("snap", onSnap);
  socket.on("ros", setRoster);
  socket.on("spawn", onSpawnEvt);
  socket.on("you", (d) => { applySpawn(d); audio.chime("spawn"); });
  socket.on("forceWep", (d) => { if (d && d.w && WEAPONS[d.w]) setWeapon(d.w, true); });
  socket.on("weapons:sync", (d) => {
    if (!d || d.mode !== S.mode) return;
    S.weapons = { allowed: d.allowed, infAmmo: !!d.infAmmo };
    renderPauseWeaponsUI();
    buildSlots();
    updateHUD();
    if (S.buyModalOpen) renderBuyModal();
  });
  socket.on("leave", (d) => { removeRemote(d.id); voice.removePeer(d.id); });
  socket.on("shot", onShot);
  socket.on("melee", onMelee);
  socket.on("proj", (d) => {
    if (!d || !PROJ[d.k]) return;
    const mesh = makeProjMesh(d.k);
    mesh.position.set(d.x, d.y, d.z);
    if (d.k === "rpg") mesh.lookAt(d.x + d.vx, d.y + d.vy, d.z + d.vz);
    if (d.k === "drone") {
      mesh.rotation.order = "YXZ";
      mesh.rotation.set(d.pitch || 0, d.yaw || 0, 0);
    }
    scene.add(mesh);
    const entry = {
      k: d.k, a: d.a, x: d.x, y: d.y, z: d.z, vx: d.vx, vy: d.vy, vz: d.vz,
      yaw: d.yaw || 0, pitch: d.pitch || 0, tYaw: d.yaw || 0, tPitch: d.pitch || 0,
      thr: 0, spd: PROJ[d.k].speed, steered: true, hp: d.hp || PROJ[d.k].hp || 0,
      mesh, dead: false, t: 0, smokeT: 0,
    };
    projs.set(d.id, entry);
    if (d.k === "drone" && d.a === S.myId && P.alive) {
      P.vx = P.vz = 0;
      P.zoom = 0;
      droneLatch = mouseDown;
      S.drone = {
        id: d.id, yaw: entry.yaw, pitch: entry.pitch, thr: 0,
        roll: 0, turnVel: 0, bornAt: performance.now(),
        hp: entry.hp, maxHp: PROJ.drone.hp, lastSteerAt: 0, warnUntil: 0,
      };
      ensureSelfModel();
      viewModel.setVisible(false);
      entry.mesh.visible = false;
      $("scope").classList.add("hidden");
      $("droneHud").classList.remove("hidden");
    }
    if (d.a !== S.myId) {
      const sp = spatialFor(d.x, d.y, d.z, 18);
      audio.gun(d.k, sp.vol, sp.pan);
      const r = remotes.get(d.a);
      if (r) r.lastShotAt = performance.now();
    }
  });
  socket.on("drone:sync", (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const [id, x, y, z, yaw, pitch, thr, hp, steered] = item;
      const e = projs.get(id);
      if (!e || e.dead) continue;
      e.hp = hp;
      e.steered = !!steered;
      if (S.drone && S.drone.id === id) {
        S.drone.hp = hp;
        const drift = Math.hypot(x - e.x, y - e.y, z - e.z);
        if (drift > 1.8) {
          e.x = lerp(e.x, x, 0.25);
          e.y = lerp(e.y, y, 0.25);
          e.z = lerp(e.z, z, 0.25);
        }
      } else {
        e.x = lerp(e.x, x, 0.55);
        e.y = lerp(e.y, y, 0.55);
        e.z = lerp(e.z, z, 0.55);
        e.tYaw = yaw; e.tPitch = pitch; e.thr = thr;
      }
    }
  });
  socket.on("drone:link", (d) => {
    if (!d) return;
    const e = projs.get(d.id);
    if (e) e.steered = !!d.steered;
    if (S.drone && S.drone.id === d.id && !d.steered) endDroneControl(false);
  });
  socket.on("proj:clear", clearProjectiles);
  socket.on("proj:sync", (d) => {
    if (!d) return;
    const e = projs.get(d.id);
    if (!e || e.dead) return;
    e.x = d.x; e.y = d.y; e.z = d.z;
    e.vx = d.vx; e.vy = d.vy; e.vz = d.vz;
  });
  socket.on("boom", (d) => {
    if (!d) return;
    const wasMyDrone = !!(S.drone && S.drone.id === d.id);
    if (wasMyDrone) endDroneControl(true);
    else if (d.shotDown && d.a === S.myId) showPopup("DRONE SHOT DOWN", "red");
    const e = projs.get(d.id);
    if (e) { scene.remove(e.mesh); projs.delete(d.id); }
    const nx = d.nx || 0, ny = d.ny ?? 1, nz = d.nz || 0;
    const blastScale = d.shotDown ? 0.34 : d.k === "rpg" ? 0.56 : d.k === "drone" ? 0.58 : 0.48;
    fx.explosion(d.x, d.y, d.z, blastScale);
    if (!d.shotDown) fx.blastMark([d.x, d.y, d.z], [nx, ny, nz], d.k === "rpg" || d.k === "drone" ? 2.4 : 1.9);
    const sp = spatialFor(d.x, d.y, d.z, 40);
    audio.bombExplode(Math.max(0.25, sp.vol * 0.8), sp.pan);
    const dd = Math.hypot(d.x - camera.position.x, d.z - camera.position.z);
    if (dd < 26) S.shake = Math.max(S.shake, 0.55 * (1 - dd / 26));
    // Physical blast wave knockback / rocket-jump impulse
    const def = PROJ[d.k];
    const allowPush = d.a === S.myId || !isTeamMode(S.mode) || !d.t || d.t !== S.team;
    if (def && P.alive && !P.prot && allowPush) {
      const dx = P.x - d.x, dy = P.y + 0.9 - d.y, dz = P.z - d.z;
      const dist = Math.hypot(dx, dy, dz);
      const knockR = def.radius * 1.15;
      if (dist <= knockR) {
        const k = 1 - dist / knockR;
        const dl = dist || 1;
        const force = (def.knock || 10) * k;
        P.vx += (dx / dl) * force;
        P.vz += (dz / dl) * force;
        const lift = d.k === "rpg" ? Math.max(2.6, (dy / dl) * force + 5.8 * k) : 4.2 * k;
        if (k > 0.25) {
          P.vy = Math.max(P.vy, lift);
          P.onGround = false;
        }
      }
    }
  });
  socket.on("kill", onKill);
  socket.on("dead", onDead);
  socket.on("hurt", onHurt);
  socket.on("elo", onElo);
  socket.on("ammo", (d) => { if (P.ammo[d.w]) { P.ammo[d.w].mag = d.mag; P.ammo[d.w].res = d.res; } });
  socket.on("corr", (d) => { P.x = d.x; P.y = d.y; P.z = d.z; P.vx = P.vz = 0; });
  socket.on("chat", onChat);
  socket.on("tdm", onTdm);
  socket.on("duel", onDuel);
  socket.on("bomb", onBomb);
  socket.on("bomb:event", onBombEvent);
  socket.on("bots:sync", (d) => {
    if (d && d.mode === S.mode) {
      S.bots = { count: d.count, max: d.max };
      renderPauseBotsUI();
    }
  });
  socket.on("reloading", (d) => { const r = remotes.get(d.id); if (r) { const sp = spatialFor(r.pos.x, r.pos.y, r.pos.z); if (sp.vol > 0.05) audio.click(0.35 * sp.vol, 0, 1000); } });

  setInterval(() => {
    if (!socket || !socket.connected) return;
    const t0 = performance.now();
    socket.emit("pingc", () => { S.ping = Math.round(performance.now() - t0); socket.emit("rtt", S.ping); $("pingVal").textContent = S.ping + " ms"; });
  }, 2000);
}

function setRoster(list) {
  const oldTeam = S.team;
  S.roster = new Map(list.map((r) => [r.id, r]));
  for (const [id, r] of remotes) {
    const info = S.roster.get(id);
    if (!info || info.s !== r.skin || (info.t || "") !== (r.team || "")) removeRemote(id);
  }
  const me = S.roster.get(S.myId);
  if (me) {
    S.kills = me.k; S.deaths = me.d;
    if (me.t) S.team = me.t;
    const hadBomb = S.hasBomb;
    S.hasBomb = !!me.c4;
    if (hadBomb !== S.hasBomb) buildSlots();
    if (oldTeam !== S.team) {
      const vmSkin = isTeamMode(S.mode) ? (S.team === "CT" ? 1 : 0) : selSkin;
      if (viewSkin !== vmSkin) { makeViewModel(vmSkin); setWeapon(P.wep, true); viewModel.setVisible(P.alive); }
      voice.refreshTeams();
      syncFactionCrest();
      renderKillCards();
    }
  }
  if (S.sbShown) renderScoreboard();
  if (S.teamModalOpen) renderTeamModal();
  updateVoiceUI();
}

function syncFactionCrest() {
  const crest = $("cs2Crest");
  const tag = $("cs2CrestTag");
  const vitals = $("hpBox");
  if (!crest || !tag) return;
  crest.classList.remove("ct", "t");
  vitals.classList.remove("ct", "t");
  if (isTeamMode(S.mode) && S.team === "CT") {
    crest.classList.add("ct"); vitals.classList.add("ct");
    tag.textContent = "CT • DEF";
  } else if (isTeamMode(S.mode) && S.team === "T") {
    crest.classList.add("t"); vitals.classList.add("t");
    tag.textContent = "T • ATK";
  } else {
    tag.textContent = S.mode === "bots" ? "PRACTICE" : "FFA";
  }
}

function renderKillCards() {
  const tray = $("killCards");
  if (!tray) return;
  const cls = isTeamMode(S.mode) && S.team === "CT" ? "ct" : "";
  tray.innerHTML = S.roundKills.slice(-6).map((k) =>
    `<div class="kcard ${cls} ${k.hs ? "hs" : ""}" title="${k.hs ? "Headshot Kill" : "Elimination"}">${k.hs ? "★" : "✦"}</div>`
  ).join("");
}

function renderAlivePips(containerId, teamClass, alive, total) {
  const el = $(containerId);
  if (!el) return;
  const count = clamp(total || 0, 0, 10);
  const key = `${teamClass}:${alive}/${count}`;
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  let html = "";
  for (let i = 0; i < count; i++) {
    const isAlive = teamClass === "ct" ? (i >= count - alive) : (i < alive);
    html += `<i class="apip ${teamClass} ${isAlive ? "" : "dead"}"></i>`;
  }
  el.innerHTML = html;
}

// ----------------------------------------------------------------------------
//  TDM & CS2 Bomb Defusal MatchBar + Events
// ----------------------------------------------------------------------------
function onTdm(d) {
  S.tdm = d;
  S.tdmRecvAt = performance.now();
  updateMatchHud();
}

function onDuel(d) {
  S.duel = d;
  S.duelRecvAt = performance.now();
  updateMatchHud();
}

function onBomb(d) {
  S.bomb = d;
  S.bombRecvAt = performance.now();
  const hadBomb = S.hasBomb;
  S.hasBomb = !!(d && d.carrierId === S.myId);
  if (hadBomb && !S.hasBomb && P.wep === "c4") setWeapon("ak47", true);
  if (hadBomb !== S.hasBomb) buildSlots();
  updateMatchHud();
}

function onBombEvent(ev) {
  if (!ev) return;
  if (ev.type === "round_freeze") {
    S.isPlanting = false; S.isDefusing = false;
    S.roundKills = [];
    renderKillCards();
    $("tdmEnd").classList.add("hidden");
    if (ev.carrierId === S.myId) showPopup("YOU CARRY THE C4", "gold");
    else showPopup(`ROUND ${ev.round}`, "");
  } else if (ev.type === "round_live") {
    showPopup("WEAPONS FREE", "gold");
    audio.chime("spawn");
  } else if (ev.type === "plant_start") {
    if (ev.id !== S.myId) {
      const sp = spatialFor(ev.x, ev.y, ev.z, 18);
      if (sp.vol > 0.04) audio.bombKeypad(0, sp.vol, sp.pan);
    }
  } else if (ev.type === "planted") {
    S.isPlanting = false;
    S.nextC4BeepAt = performance.now() + 350;
    showPopup(`BOMB PLANTED — SITE ${ev.site}`, "red");
    audio.bombPlanted();
  } else if (ev.type === "defuse_start") {
    const sp = spatialFor(ev.x, ev.y, ev.z, 22);
    audio.defuseSound(ev.id === S.myId ? 0.65 : 0.7 * sp.vol, ev.id === S.myId ? 0 : sp.pan);
  } else if (ev.type === "defused") {
    S.isDefusing = false;
    showPopup("BOMB DEFUSED", "");
    audio.bombDefused();
  } else if (ev.type === "exploded") {
    S.isDefusing = false;
    fx.explosion(ev.x, ev.y, ev.z);
    const sp = spatialFor(ev.x, ev.y, ev.z, 55);
    audio.bombExplode(Math.max(0.45, sp.vol), sp.pan);
    S.shake = 0.85;
    showPopup("TARGET DESTROYED", "red");
  } else if (ev.type === "pickup") {
    if (ev.id === S.myId) {
      showPopup("C4 RECOVERED", "gold");
      audio.click(0.6, 0, 1400);
    }
  } else if (ev.type === "dropped") {
    if (S.team === "T") audio.click(0.4, 0, 800);
  }
}

function updateMatchHud() {
  const fuseBar = $("c4FuseBar");

  if (S.mode === "1v1" && S.duel) {
    const d = S.duel;
    const elapsed = performance.now() - S.duelRecvAt;
    const rem = Math.max(0, (d.remMs || 0) - elapsed);
    const sc = d.score || { CT: 0, T: 0 };
    setText("tdmCTScore", String(sc.CT));
    setText("tdmTScore", String(sc.T));
    renderAlivePips("ctPips", "ct", d.ctAlive ?? 0, Math.max(1, d.ctTotal ?? 1));
    renderAlivePips("tPips", "t", d.tAlive ?? 0, Math.max(1, d.tTotal ?? 1));
    $("tdmMidBox").classList.remove("planted");
    setText("tdmTimer", d.phase === "freeze" ? `00:0${Math.max(1, Math.ceil(rem / 1000))}` : fmtTime(rem));
    $("tdmTimer").classList.toggle("low", d.phase === "live" && rem < 10000);
    setText("tdmMeta", d.phase === "freeze" ? `DUEL R${d.round} • READY` : `1v1 R${d.round} • TO ${d.limit || 9}`);
    if (fuseBar) fuseBar.style.transform = `scaleX(${clamp(rem / (d.phase === "freeze" ? 2000 : 60000), 0, 1).toFixed(3)})`;

    const endEl = $("tdmEnd");
    if (d.phase === "round_end" || d.phase === "match_end") {
      endEl.classList.remove("hidden", "ct", "t");
      if (d.winner === "CT") endEl.classList.add("ct");
      else if (d.winner === "T") endEl.classList.add("t");
      $("tdmEndTitle").textContent = d.phase === "match_end"
        ? (d.winner === "CT" ? "CT WINS THE 1v1 MATCH" : "T WINS THE 1v1 MATCH")
        : (d.winner === "CT" ? "CT WINS ROUND" : "T WINS ROUND");
      $("tdmEndScore").textContent = `CT ${sc.CT}  :  ${sc.T} T`;
      $("tdmEndMvp").textContent = d.mvp || "";
      $("tdmEndNext").textContent = d.phase === "match_end"
        ? `New duel in ${Math.max(1, Math.ceil(rem / 1000))}s`
        : `Round ${d.round + 1} in ${Math.max(1, Math.ceil(rem / 1000))}s`;
    } else {
      endEl.classList.add("hidden");
    }
    return;
  }

  if (S.mode === "tdm" && S.tdm) {
    const elapsed = performance.now() - S.tdmRecvAt;
    const rem = Math.max(0, (S.tdm.remMs || 0) - elapsed);
    const sc = S.tdm.score || { CT: 0, T: 0 };
    setText("tdmCTScore", String(sc.CT));
    setText("tdmTScore", String(sc.T));
    $("tdmCTAlive").classList.add("hidden");
    $("tdmTAlive").classList.add("hidden");
    renderAlivePips("ctPips", "ct", 0, 0);
    renderAlivePips("tPips", "t", 0, 0);
    $("tdmMidBox").classList.remove("planted");
    setText("tdmTimer", fmtTime(rem));
    $("tdmTimer").classList.toggle("low", S.tdm.phase === "live" && rem < 30000);
    setText("tdmMeta", S.tdm.phase === "ended" ? "MATCH COMPLETE" : `FIRST TO ${S.tdm.limit || 50}`);
    if (fuseBar) fuseBar.style.transform = `scaleX(${clamp(rem / 600000, 0, 1).toFixed(3)})`;

    const endEl = $("tdmEnd");
    if (S.tdm.phase === "ended") {
      endEl.classList.remove("hidden", "ct", "t");
      if (S.tdm.winner === "CT") endEl.classList.add("ct");
      else if (S.tdm.winner === "T") endEl.classList.add("t");
      $("tdmEndTitle").textContent = S.tdm.winner === "CT" ? "COUNTER-TERRORISTS WIN"
        : S.tdm.winner === "T" ? "TERRORISTS WIN" : "MATCH DRAW";
      $("tdmEndScore").textContent = `CT ${sc.CT}  :  ${sc.T} T`;
      $("tdmEndMvp").textContent = S.tdm.mvp ? `MVP: ${S.tdm.mvp}` : "";
      $("tdmEndNext").textContent = `Next match in ${Math.max(1, Math.ceil(rem / 1000))}s`;
    } else {
      endEl.classList.add("hidden");
    }
    return;
  }

  if (S.mode === "bomb" && S.bomb) {
    const b = S.bomb;
    const elapsed = performance.now() - S.bombRecvAt;
    const rem = Math.max(0, (b.remMs || 0) - elapsed);
    const sc = b.score || { CT: 0, T: 0 };
    setText("tdmCTScore", String(sc.CT));
    setText("tdmTScore", String(sc.T));

    renderAlivePips("ctPips", "ct", b.ctAlive ?? 0, b.ctTotal ?? 0);
    renderAlivePips("tPips", "t", b.tAlive ?? 0, b.tTotal ?? 0);

    const isPlanted = b.phase === "planted";
    $("tdmMidBox").classList.toggle("planted", isPlanted);
    if (isPlanted) {
      const sVal = (rem / 1000).toFixed(rem < 10000 ? 1 : 0);
      setText("tdmTimer", `C4 ${sVal}s`);
      $("tdmTimer").classList.remove("low");
      setText("tdmMeta", `SITE ${b.planted ? b.planted.site : "A"} ARMED`);
      if (fuseBar) fuseBar.style.transform = `scaleX(${clamp(rem / 40000, 0, 1).toFixed(3)})`;
    } else if (b.phase === "freeze") {
      setText("tdmTimer", `00:0${Math.max(1, Math.ceil(rem / 1000))}`);
      $("tdmTimer").classList.remove("low");
      setText("tdmMeta", `R${b.round} • FREEZE`);
      if (fuseBar) fuseBar.style.transform = `scaleX(${clamp(rem / 4500, 0, 1).toFixed(3)})`;
    } else {
      setText("tdmTimer", fmtTime(rem));
      $("tdmTimer").classList.toggle("low", b.phase === "live" && rem < 20000);
      setText("tdmMeta", !b.bothTeamsActive
        ? `WARMUP • R${b.round}`
        : `ROUND ${b.round} • TO ${b.limit || 13}`);
      if (fuseBar) fuseBar.style.transform = `scaleX(${clamp(rem / 115000, 0, 1).toFixed(3)})`;
    }

    const endEl = $("tdmEnd");
    if (b.phase === "round_end" || b.phase === "match_end") {
      const w = b.phase === "match_end" ? b.matchWinner : b.roundWinner;
      endEl.classList.remove("hidden", "ct", "t");
      if (w === "CT") endEl.classList.add("ct");
      else if (w === "T") endEl.classList.add("t");
      $("tdmEndTitle").textContent = b.phase === "match_end"
        ? (w === "CT" ? "COUNTER-TERRORISTS WIN MATCH" : "TERRORISTS WIN MATCH")
        : (w === "CT" ? "COUNTER-TERRORISTS WIN ROUND" : "TERRORISTS WIN ROUND");
      $("tdmEndScore").textContent = `CT ${sc.CT}  :  ${sc.T} T`;
      $("tdmEndMvp").textContent = b.phase === "match_end" && b.mvp
        ? `${b.roundReason || ""} • MVP: ${b.mvp}`
        : (b.roundReason || "");
      $("tdmEndNext").textContent = b.phase === "match_end"
        ? `New match in ${Math.max(1, Math.ceil(rem / 1000))}s`
        : `Round ${b.round + 1} in ${Math.max(1, Math.ceil(rem / 1000))}s`;
    } else {
      endEl.classList.add("hidden");
    }
  }
}

function updateBombWorldAndPrompts(dt, nowMs) {
  const badge = $("c4CarrierBadge");
  const prompt = $("bombPrompt");
  const progWrap = $("bombProgWrap");

  if (S.mode !== "bomb" || !S.bomb) {
    worldBomb.wrap.visible = false;
    badge.classList.add("hidden");
    prompt.classList.add("hidden");
    progWrap.classList.add("hidden");
    return;
  }

  const b = S.bomb;
  const elapsed = nowMs - S.bombRecvAt;
  const remMs = Math.max(0, (b.remMs || 0) - elapsed);

  badge.classList.toggle("hidden", !(P.alive && S.hasBomb && (b.phase === "freeze" || b.phase === "live")));

  // 3D world C4 (planted or dropped)
  if (b.planted && (b.phase === "planted" || b.phase === "round_end")) {
    worldBomb.wrap.visible = true;
    worldBomb.wrap.position.set(b.planted.x, b.planted.y, b.planted.z);
    worldBomb.wrap.rotation.set(0, 0.4, 0);

    if (b.phase === "planted") {
      const remSec = remMs / 1000;
      const intervalMs = clamp(110 + (remSec / 40) * 900, 110, 1000);
      if (nowMs >= S.nextC4BeepAt) {
        S.nextC4BeepAt = nowMs + intervalMs;
        const sp = spatialFor(b.planted.x, b.planted.y, b.planted.z, 34);
        const urgency = clamp(1 - remSec / 40, 0, 1);
        audio.bombBeep(Math.max(0.18, sp.vol * 0.9), sp.pan, urgency);
        worldBomb.glow.scale.setScalar(1.45);
      }
      worldBomb.glow.scale.setScalar(lerp(worldBomb.glow.scale.x, 0.45, Math.min(1, dt * 12)));
      worldBomb.ringMat.opacity = 0.25 + 0.3 * Math.abs(Math.sin(nowMs * 0.008));
    } else {
      worldBomb.glow.scale.setScalar(0.2);
    }
  } else if (b.dropped && (b.phase === "freeze" || b.phase === "live")) {
    worldBomb.wrap.visible = true;
    worldBomb.wrap.position.set(b.dropped.x, b.dropped.y, b.dropped.z);
    worldBomb.wrap.rotation.set(0, nowMs * 0.0012, 0.12);
    worldBomb.glow.scale.setScalar(0.55 + 0.25 * Math.sin(nowMs * 0.006));
    worldBomb.ringMat.opacity = 0.35;
  } else {
    worldBomb.wrap.visible = false;
  }

  let promptTxt = "", promptCt = false;
  const holdE = keys.has("KeyE") && !S.paused && !S.chatOpen && !S.buyModalOpen;
  const holdC4Trigger = P.wep === "c4" && mouseDown && !S.paused && !S.chatOpen && !S.buyModalOpen;

  if (P.alive && b.phase === "freeze") {
    promptTxt = `FREEZE TIME — ROUND ${b.round} IN ${Math.max(1, Math.ceil(remMs / 1000))}s • PRESS [B] FOR LOADOUT`;
  } else if (P.alive && b.phase === "live" && S.hasBomb && S.team === "T") {
    const site = MAP.bombsiteAt(P.x, P.z);
    if (site) {
      const wantPlant = holdE || holdC4Trigger;
      if (wantPlant) {
        if (!S.isPlanting) {
          S.isPlanting = true;
          S.plantKeyStep = 0;
          S.nextPlantBeepAt = nowMs;
          if (P.wep !== "c4") setWeapon("c4");
          if (socket) socket.emit("bomb:plant", { act: "start" });
        }
        if (nowMs >= S.nextPlantBeepAt) {
          S.nextPlantBeepAt = nowMs + 410;
          audio.bombKeypad(S.plantKeyStep++, 0.5, 0);
        }
      } else if (S.isPlanting) {
        S.isPlanting = false;
        if (socket) socket.emit("bomb:plant", { act: "stop" });
      }
      if (!S.isPlanting) promptTxt = `BOMBSITE ${site} — HOLD [E] TO PLANT C4`;
    } else if (S.isPlanting) {
      S.isPlanting = false;
      if (socket) socket.emit("bomb:plant", { act: "stop" });
    }
  } else if (S.isPlanting) {
    S.isPlanting = false;
    if (socket) socket.emit("bomb:plant", { act: "stop" });
  }

  // CT Defusing
  if (P.alive && b.phase === "planted" && b.planted && S.team === "CT") {
    const dist = Math.hypot(P.x - b.planted.x, P.z - b.planted.z);
    const dy = Math.abs(P.y - b.planted.y);
    if (dist <= 2.95 && dy <= 2.0) {
      if (holdE) {
        if (!S.isDefusing) {
          S.isDefusing = true;
          S.nextDefuseSfxAt = nowMs + 950;
          if (socket) socket.emit("bomb:defuse", { act: "start" });
        }
        if (nowMs >= S.nextDefuseSfxAt) {
          S.nextDefuseSfxAt = nowMs + 1050;
          audio.click(0.4, 0, 2100);
        }
      } else if (S.isDefusing) {
        S.isDefusing = false;
        if (socket) socket.emit("bomb:defuse", { act: "stop" });
      }
      if (!S.isDefusing && (!b.defusing || b.defusing.id === S.myId)) {
        promptTxt = "HOLD [E] TO DEFUSE C4 (5.0s)";
        promptCt = true;
      }
    } else if (S.isDefusing) {
      S.isDefusing = false;
      if (socket) socket.emit("bomb:defuse", { act: "stop" });
    }
  } else if (S.isDefusing) {
    S.isDefusing = false;
    if (socket) socket.emit("bomb:defuse", { act: "stop" });
  }

  if (promptTxt) {
    prompt.textContent = promptTxt;
    prompt.classList.toggle("ct", promptCt);
    prompt.classList.remove("hidden");
  } else {
    prompt.classList.add("hidden");
  }

  // GPU scaleX Progress Bar for planting or defusing
  if (b.planting && b.phase === "live") {
    const pct = clamp(b.planting.p + elapsed / 3200, 0, 1);
    progWrap.classList.remove("hidden", "defuse");
    $("bombProgLabel").textContent = b.planting.id === S.myId
      ? `PLANTING C4 • SITE ${b.planting.site}`
      : `${b.planting.n} PLANTING (${b.planting.site})`;
    $("bombProgPct").textContent = Math.round(pct * 100) + "%";
    $("bombProgFill").style.transform = `scaleX(${pct.toFixed(3)})`;
  } else if (b.defusing && b.phase === "planted") {
    const pct = clamp(b.defusing.p + elapsed / 5000, 0, 1);
    progWrap.classList.remove("hidden");
    progWrap.classList.add("defuse");
    $("bombProgLabel").textContent = b.defusing.id === S.myId
      ? "DEFUSING C4..."
      : `${b.defusing.n} DEFUSING...`;
    $("bombProgPct").textContent = Math.round(pct * 100) + "%";
    $("bombProgFill").style.transform = `scaleX(${pct.toFixed(3)})`;
  } else {
    progWrap.classList.add("hidden");
  }
}

// ----------------------------------------------------------------------------
//  Team Switch Modal
// ----------------------------------------------------------------------------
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
  if (!isTeamMode(S.mode)) return;
  S.teamModalOpen = true;
  if (document.pointerLockElement === canvas && document.exitPointerLock) document.exitPointerLock();
  $("pause").classList.add("hidden");
  renderTeamModal();
  $("teamModal").classList.remove("hidden");
}
function closeTeamModal(resume) {
  S.teamModalOpen = false;
  $("teamModal").classList.add("hidden");
  if (resume && S.playing) requestLock();
}
function switchTeamTo(team) {
  audio.uiClick();
  if (!socket || !isTeamMode(S.mode)) { closeTeamModal(true); return; }
  socket.emit("switchTeam", { team }, (res) => {
    if (res && res.team) {
      S.team = res.team;
      const vmSkin = S.team === "CT" ? 1 : 0;
      if (viewSkin !== vmSkin) { makeViewModel(vmSkin); setWeapon(P.wep, true); viewModel.setVisible(P.alive); }
      voice.refreshTeams();
      syncFactionCrest();
      renderKillCards();
    }
    closeTeamModal(true);
  });
}
$("btnSwitchTeam").addEventListener("click", () => { audio.uiClick(); openTeamModal(); });
$("tmPickCT").addEventListener("click", () => switchTeamTo("CT"));
$("tmPickT").addEventListener("click", () => switchTeamTo("T"));
$("btnTmClose").addEventListener("click", () => { audio.uiClick(); closeTeamModal(true); });

function applySpawn(d) {
  endDroneControl(false);
  P.x = d.x; P.y = d.y; P.z = d.z; P.vx = P.vy = P.vz = 0; P.yaw = d.yaw; P.pitch = 0;
  P.onGround = true; P.alive = true; P.hp = d.hp ?? 100; P.armor = d.armor ?? 100; P.crouchT = 0; P.h = 1.8;
  if (d.ammo) for (const k of Object.keys(d.ammo)) P.ammo[k] = { ...d.ammo[k] };
  if (d.team) S.team = d.team;
  P.reloading = false; P.zoom = 0; P.shotIdx = 0; P.rec.p = P.rec.y = 0; P.deadT = 0; P.killer = null;
  P.prot = S.mode !== "bomb"; P.camY = 0;
  S.isPlanting = false; S.isDefusing = false;
  if (S.mode !== "bomb") { S.roundKills = []; renderKillCards(); }
  $("killcam").classList.add("hidden");
  $("specHud").classList.add("hidden");
  syncFactionCrest();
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
  const targetSkin = isTeamMode(S.mode) ? (S.team === "CT" ? 1 : 0) : selSkin;
  if (viewSkin !== targetSkin) { makeViewModel(targetSkin); setWeapon(P.wep, true); viewModel.setVisible(P.alive); }
  S.playing = true;
  $("lobby").classList.add("hidden");
  $("hud").classList.remove("hidden");
  $("tdmHud").classList.toggle("hidden", !isTeamMode(S.mode));
  $("btnSwitchTeam").classList.toggle("hidden", !isTeamMode(S.mode));
  $("pauseDesc").textContent = S.mode === "bomb"
    ? "CS2 Bomb Defusal is live. Hold [V] for All/Enemy Voice, Hold [T] for Team Voice."
    : S.mode === "tdm"
      ? "Team Deathmatch is live. Hold [V] for All/Enemy Voice, [M] to switch faction."
      : S.mode === "bots"
        ? "Bot Practice — AI bots keep roaming while paused."
        : "Free-For-All PvP — Hold [V] to talk on voice chat.";
  resetPlayBtn();
  syncFactionCrest();
  renderPauseBotsUI();
  renderPauseWeaponsUI();
  if (isTeamMode(S.mode)) updateMatchHud();
  updateVoiceUI();
  requestLock();
}

function requestLock() {
  const p = canvas.requestPointerLock && canvas.requestPointerLock();
  if (p && p.catch) p.catch(() => {});
}

document.addEventListener("pointerlockchange", () => {
  const locked = document.pointerLockElement === canvas;
  if (!S.playing) return;
  if (locked) {
    S.paused = false;
    $("pause").classList.add("hidden");
    closeSettings();
    closeTeamModal(false);
    closeBuyModal(false);
  } else {
    S.paused = true; keys.clear(); mouseDown = false; latch = false;
    voice.stopPTT();
    if (S.chatOpen) closeChat(false);
    if (!S.teamModalOpen && !S.buyModalOpen) $("pause").classList.remove("hidden");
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
      const had = S.hasBomb;
      S.hasBomb = !!(flags & 16);
      if (had !== S.hasBomb) buildSlots();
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
  const r = {
    id, model, skin: info.s, team, buf: [], pos: new THREE.Vector3(),
    yaw: 0, pitch: 0, alive: true, crouch: false, prot: false, hasBomb: false,
    speed: 0, hp: 100, wep: "ak47", stepDist: 0, lastShotAt: 0, init: false,
  };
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
  const rt = Date.now() - S.clockOff - 100;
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
    r.alive = !!(flags & 1); r.crouch = !!(flags & 2); r.prot = !!(flags & 4); r.hasBomb = !!(flags & 16);
    r.hp = src.hp; r.wep = WEAPON_ORDER[src.w] || "ak47";
    const m = r.model;
    m.root.position.set(x, y, z); m.root.rotation.y = yaw;
    m.setWeapon(r.wep); m.setHp(r.hp);
    const dc = Math.hypot(x - camera.position.x, z - camera.position.z);
    m.setDetail(dc < 28);
    m.update(dt, { speed: r.alive ? r.speed : 0, crouch: r.crouch, alive: r.alive, pitch, prot: r.prot, hasBomb: r.hasBomb });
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
  return audio.spatial({ x: camera.position.x, y: camera.position.y, z: camera.position.z }, camera.rotation.y, x, y, z, ref);
}

// ----------------------------------------------------------------------------
//  combat events + CS2 Round Kill Cards
// ----------------------------------------------------------------------------
function onShot(m) {
  const mine = m.a === S.myId;
  const r = remotes.get(m.a);
  const e = m.e;
  if (!mine) {
    const from = tmpV.set(m.o[0], m.o[1], m.o[2]);
    if (r) { r.model.root.updateMatrixWorld(true); r.model.muzzleWorld(from); r.lastShotAt = performance.now(); }
    fx.tracer(from, tmpV2.set(e[0], e[1], e[2]));
    if (!m.pi) {
      fx.muzzle(from);
      const sp = spatialFor(m.o[0], m.o[1], m.o[2], 16);
      audio.gun(m.w, sp.vol, sp.pan);
    }
  }
  if (m.k === "player") fx.hitBurst(e, m.h && m.h.hs);
  else if (m.k !== "none") fx.impact(m.k === "wood" ? "wood" : m.k === "sand" ? "sand" : "stone", e, m.n);
  if (m.dh) {
    if (mine) {
      showHitmarker(m.dh.hp <= 0 ? "kill" : "body");
      audio.hit(m.dh.hp <= 0);
      if (m.dh.hp <= 0) showPopup("DRONE INTERCEPTED +10", "gold");
    }
  }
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
    S.roundKills.push({ hs: !!m.hs });
    renderKillCards();
    const t = performance.now();
    S.multi = t - S.lastKillT < 4000 ? S.multi + 1 : 1; S.lastKillT = t;
    S.hsStreak = m.hs ? S.hsStreak + 1 : 0;
    let text = null, chime = "kill", cls = "";
    if (m.ks >= 8) { text = "UNSTOPPABLE"; chime = "unstoppable"; cls = "gold"; }
    else if (m.ks === 5) { text = "ACE / RAMPAGE"; chime = "rampage"; cls = "red"; }
    else if (S.multi === 2) { text = "DOUBLE KILL"; chime = "double"; }
    else if (S.multi === 3) { text = "TRIPLE KILL"; chime = "triple"; cls = "red"; }
    else if (S.multi >= 4) { text = "MULTI KILL"; chime = "rampage"; cls = "red"; }
    else if (S.hsStreak >= 3) { text = "HEADSHOT STREAK"; chime = "headshot"; cls = "gold"; }
    else if (m.hs) { text = "HEADSHOT"; chime = "headshot"; cls = "gold"; }
    else { text = "ELIMINATED " + m.vn.toUpperCase(); }
    showPopup(text, cls);
    audio.chime(chime);
  }
  if (m.v === S.myId) { S.multi = 0; S.hsStreak = 0; }
}

function onDead(m) {
  endDroneControl(false);
  P.alive = false; P.deadT = 0; P.killer = { x: m.kx, z: m.kz };
  P.zoom = 0; P.reloading = false; keys.clear(); mouseDown = false;
  S.isPlanting = false; S.isDefusing = false;
  viewModel.setVisible(false);
  audio.death();
  updateHUD();
  const kc = $("killcam");
  const wn = m.w === "fall" ? "Fall damage" : m.w === "c4" ? "C4 Explosion" : m.w === "rpg" ? "RPG-7" : m.w === "frag" ? "Frag Grenade" : m.w === "drone" ? "FPV Strike Drone" : (WEAPONS[m.w] ? WEAPONS[m.w].name : m.w);
  $("kcWho").innerHTML = m.k ? `Eliminated by <b>${esc(m.kn)}</b>` : m.w === "c4" ? "Killed by <b>C4 Blast</b>" : "You <b>were eliminated</b>";
  $("kcWith").innerHTML = (WEAPON_ICONS[m.w] || "") + " " + esc(wn) + (m.hs && m.k ? " " + HEADSHOT_ICON : "") + (m.k ? ` &nbsp;•&nbsp; ${m.d} m` : "");
  $("kcDelta").textContent = m.delta ? `${m.delta} ELO` : "";
  const barWrap = $("kcBarWrap");
  if (m.spectate || S.mode === "bomb") {
    barWrap.classList.add("hidden");
    $("kcSub").textContent = "Switching to Observer Camera...";
  } else {
    barWrap.classList.remove("hidden");
    $("kcSub").textContent = "Respawning...";
    const bar = $("kcBar"); bar.style.transition = "none"; bar.style.width = "100%";
    void bar.offsetWidth;
    bar.style.transition = `width ${m.ms}ms linear`; bar.style.width = "0%";
  }
  kc.classList.remove("hidden");
}

function onHurt(m) {
  P.hp = m.hp; P.armor = m.armor;
  if (S.drone) S.drone.warnUntil = performance.now() + 2200;
  const h = $("hurt"); h.style.transition = "none"; h.style.opacity = String(clamp(0.25 + m.dmg / 80, 0.3, 0.85));
  void h.offsetWidth; h.style.transition = "opacity .6s ease-out"; h.style.opacity = "0";
  const dx = m.fx - P.x, dz = m.fz - P.z;
  const ang = Math.atan2(dx, -dz) + P.yaw;
  const ar = $("hurtDir");
  ar.style.transform = `rotate(${ang}rad)`; ar.style.transition = "none"; ar.style.opacity = "1";
  void ar.offsetWidth; ar.style.transition = "opacity 1.1s ease-out"; ar.style.opacity = "0";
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
  const col = m.sys ? "#7dd3fc" : m.t === "CT" ? "#28abff" : m.t === "T" ? "#ffc600" : hex(SKINS[(m.s | 0) % 6].color);
  const tTag = m.tc ? `[TEAM ${m.t}] ` : m.t ? `[${m.t}] ` : "";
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
function openChat(teamOnly = false) {
  if (S.chatOpen || !S.playing) return;
  S.chatOpen = true;
  S.chatTeamOnly = !!(teamOnly && isTeamMode(S.mode));
  keys.clear(); mouseDown = false;
  voice.stopPTT();
  $("chatBox").classList.add("active", "typing");
  const inp = $("chatInput");
  inp.placeholder = S.chatTeamOnly ? "[TEAM] Message teammates... (Enter)" : "[ALL] Message everyone... (Enter)";
  inp.classList.remove("hidden"); inp.value = ""; inp.focus();
}
function closeChat(send) {
  const inp = $("chatInput");
  if (send && inp.value.trim() && socket) socket.emit("chat", { m: inp.value.trim(), team: S.chatTeamOnly });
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
  setTimeout(() => d.remove(), 6000);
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
  const dot = r.t === "CT" ? "#28abff" : r.t === "T" ? "#ffc600" : hex(SKINS[r.s % 6].color);
  const isDead = S.mode === "bomb" && r.a === 0;
  const c4Tag = r.c4 ? '<span class="sb-tag c4">C4</span>' : "";
  const vcCh = voice.speakers.get(r.id) || "";
  const canSeeVc = vcCh === "all" || (vcCh === "team" && (!isTeamMode(S.mode) || r.t === S.team));
  const vcTag = canSeeVc ? `<span class="sb-tag vc">${vcCh.toUpperCase()} MIC</span>` : "";
  const deadTag = isDead ? '<span class="sb-tag">DEAD</span>' : "";
  return `<tr class="${me ? "me " : ""}${isDead ? "dead" : ""}"><td>${rankBadge(rankIndex(r.elo), 19)}</td><td class="nm"><i style="background:${dot}"></i>${r.b ? '<span class="bot">[BOT]</span> ' : ""}${esc(r.n)}${c4Tag}${vcTag}${deadTag}</td><td>${r.k}</td><td>${r.d}</td><td>${kd}</td><td>${r.elo}</td><td>${ping}</td></tr>`;
}
function renderScoreboard() {
  const list = [...S.roster.values()].sort((a, b) => b.k - a.k || a.d - b.d || b.elo - a.elo);
  const wrap = $("sbWrap");
  if (isTeamMode(S.mode)) {
    const ct = list.filter((r) => r.t === "CT");
    const tt = list.filter((r) => r.t === "T");
    const sc = S.mode === "bomb"
      ? ((S.bomb && S.bomb.score) || { CT: 0, T: 0 })
      : ((S.tdm && S.tdm.score) || { CT: 0, T: 0 });
    const hdr = `<thead><tr><th>Tier</th><th>Callsign</th><th>K</th><th>D</th><th>K/D</th><th>ELO</th><th>Ping</th></tr></thead>`;
    wrap.innerHTML = `<div class="sb-split">
      <div class="sb-team ct"><h4><span>COUNTER-TERRORISTS (${ct.length})</span><span>${sc.CT}</span></h4><table>${hdr}<tbody>${ct.map(sbRowHtml).join("") || '<tr><td colspan="7" class="empty">Empty</td></tr>'}</tbody></table></div>
      <div class="sb-team t"><h4><span>TERRORISTS (${tt.length})</span><span>${sc.T}</span></h4><table>${hdr}<tbody>${tt.map(sbRowHtml).join("") || '<tr><td colspan="7" class="empty">Empty</td></tr>'}</tbody></table></div>
    </div>`;
    const humans = list.filter((r) => !r.b).length;
    const bots = list.length - humans;
    const botSuffix = bots > 0 ? ` + ${bots} AI Bot${bots === 1 ? "" : "s"}` : "";
    $("sbInfo").textContent = S.mode === "bomb"
      ? `${humans} Operator${humans === 1 ? "" : "s"}${botSuffix} • CS2 Bomb Defusal (Round ${(S.bomb && S.bomb.round) || 1}, First to 13)`
      : S.mode === "1v1"
        ? `${humans} Operator${humans === 1 ? "" : "s"}${botSuffix} • 1v1 Aim Arena (Round ${(S.duel && S.duel.round) || 1}, First to 9)`
        : `${humans} Operator${humans === 1 ? "" : "s"}${botSuffix} • Team Deathmatch (First to ${(S.tdm && S.tdm.limit) || 50})`;
  } else {
    wrap.innerHTML = `<table><thead><tr><th>Tier</th><th>Callsign</th><th>Kills</th><th>Deaths</th><th>K/D</th><th>ELO</th><th>Ping</th></tr></thead><tbody id="sbBody">${list.map(sbRowHtml).join("")}</tbody></table>`;
    const humans = list.filter((r) => !r.b).length;
    const bots = list.length - humans;
    const botSuffix = bots > 0 ? ` + ${bots} AI Bot${bots === 1 ? "" : "s"}` : "";
    $("sbInfo").textContent = S.mode === "bots"
      ? `${humans} Operator${humans === 1 ? "" : "s"}${botSuffix} • Bot Practice`
      : `${humans} Operator${humans === 1 ? "" : "s"}${botSuffix} • Free-For-All PvP`;
  }
}

// ----------------------------------------------------------------------------
//  weapons (local)
// ----------------------------------------------------------------------------
function availWeapons() {
  const allowed = S.weapons && S.weapons.allowed;
  return WEAPON_ORDER.filter((id) => {
    if (id === "c4") return S.hasBomb;
    return !allowed || allowed.includes(id);
  });
}
function weaponForSlot(n) {
  return availWeapons().find((id) => WEAPONS[id].slot === n);
}
function setWeapon(id, silent) {
  const avail = availWeapons();
  if (id === "c4" && !S.hasBomb) return;
  if (!WEAPONS[id]) id = avail[0] || "ak47";
  if (!avail.includes(id)) {
    if (!silent) return;
    id = avail[0] || "ak47";
  }
  if (!silent && P.wep === id) return;
  if (!silent) {
    if (P.wep !== "c4") P.prevWep = P.wep;
    if (socket) socket.emit("switch", { w: id });
    audio.draw();
    P.nextFire = performance.now() / 1000 + 0.25;
  }
  P.wep = id; P.zoom = 0; P.reloading = false; P.shotIdx = 0;
  viewModel.setWeapon(id);
  viewModel.drawT = silent ? 1 : 0;
  buildSlots(); updateHUD(true);
}
function cycleWeapon(dir) {
  const order = availWeapons();
  const i = Math.max(0, order.indexOf(P.wep));
  setWeapon(order[(i + dir + order.length) % order.length]);
}
function startReload() {
  const w = WEAPONS[P.wep], am = P.ammo[P.wep];
  const hasRes = am.res > 0 || (S.weapons && S.weapons.infAmmo);
  if (w.melee || w.utility || P.reloading || am.mag >= w.mag || !hasRes || !P.alive) return;
  P.reloading = true; P.reloadEnd = performance.now() / 1000 + w.reload; P.zoom = 0;
  viewModel.startReload(w.reload); audio.reload(w.reload);
  if (socket) socket.emit("reload");
  updateHUD();
}
function isScoped() {
  const w = WEAPONS[P.wep];
  return !!(P.alive && w && w.zoom && P.zoom > 0 && P.zoom < w.zoom.length);
}
function curZoomFactor() {
  const w = WEAPONS[P.wep];
  if (!isScoped()) return 1;
  return w.zoom[P.zoom] || 1;
}

const SCOPE_SVGS = {
  sniper:
    '<line x1="-100" y1="0" x2="100" y2="0" stroke="#0b0f14" stroke-width="0.9"/>' +
    '<line x1="0" y1="-100" x2="0" y2="100" stroke="#0b0f14" stroke-width="0.9"/>' +
    '<line x1="-80" y1="0" x2="-16" y2="0" stroke="#000" stroke-width="2.6"/>' +
    '<line x1="16" y1="0" x2="80" y2="0" stroke="#000" stroke-width="2.6"/>' +
    '<line x1="0" y1="16" x2="0" y2="80" stroke="#000" stroke-width="2.6"/>' +
    '<circle cx="-12" cy="0" r="0.9" fill="#000"/><circle cx="-24" cy="0" r="0.9" fill="#000"/>' +
    '<circle cx="12" cy="0" r="0.9" fill="#000"/><circle cx="24" cy="0" r="0.9" fill="#000"/>' +
    '<circle cx="0" cy="12" r="0.9" fill="#000"/><circle cx="0" cy="24" r="0.9" fill="#000"/>' +
    '<circle cx="0" cy="36" r="0.9" fill="#000"/><circle cx="0" cy="0" r="1.4" fill="#ff3344"/>',
  rpg:
    '<line x1="-68" y1="0" x2="68" y2="0" stroke="rgba(251,191,36,0.68)" stroke-width="0.7"/>' +
    '<line x1="0" y1="-44" x2="0" y2="66" stroke="rgba(251,191,36,0.68)" stroke-width="0.7"/>' +
    '<path d="M-7 5 L0 -1 L7 5" fill="none" stroke="#fbbf24" stroke-width="1.3"/>' +
    '<path d="M-6 18 L0 12 L6 18" fill="none" stroke="#fbbf24" stroke-width="1.1"/>' +
    '<path d="M-5 31 L0 26 L5 31" fill="none" stroke="#fbbf24" stroke-width="1.0"/>' +
    '<path d="M-4 44 L0 39 L4 44" fill="none" stroke="#fbbf24" stroke-width="0.9"/>' +
    '<line x1="-22" y1="-4" x2="-22" y2="4" stroke="#fbbf24" stroke-width="0.9"/>' +
    '<line x1="22" y1="-4" x2="22" y2="4" stroke="#fbbf24" stroke-width="0.9"/>' +
    '<line x1="-44" y1="-3" x2="-44" y2="3" stroke="#fbbf24" stroke-width="0.8"/>' +
    '<line x1="44" y1="-3" x2="44" y2="3" stroke="#fbbf24" stroke-width="0.8"/>' +
    '<text x="-52" y="13" fill="#fbbf24" font-size="5" font-family="monospace">10</text>' +
    '<text x="42" y="13" fill="#fbbf24" font-size="5" font-family="monospace">10</text>' +
    '<text x="10" y="20" fill="#fbbf24" font-size="4.6" font-family="monospace">200m</text>' +
    '<text x="10" y="33" fill="#fbbf24" font-size="4.6" font-family="monospace">300m</text>' +
    '<text x="10" y="46" fill="#fbbf24" font-size="4.6" font-family="monospace">400m</text>' +
    '<circle cx="0" cy="0" r="1.1" fill="#fde047"/>',
  acog:
    '<circle cx="0" cy="0" r="46" fill="none" stroke="rgba(56,189,248,0.22)" stroke-width="1.0"/>' +
    '<path d="M-6 5 L0 -1 L6 5" fill="none" stroke="#38bdf8" stroke-width="1.6"/>' +
    '<line x1="0" y1="6" x2="0" y2="38" stroke="rgba(56,189,248,0.75)" stroke-width="1.0"/>' +
    '<line x1="-5" y1="14" x2="5" y2="14" stroke="#38bdf8" stroke-width="0.9"/>' +
    '<line x1="-4" y1="22" x2="4" y2="22" stroke="#38bdf8" stroke-width="0.9"/>' +
    '<line x1="-3" y1="30" x2="3" y2="30" stroke="#38bdf8" stroke-width="0.9"/>' +
    '<line x1="-34" y1="0" x2="-12" y2="0" stroke="rgba(56,189,248,0.6)" stroke-width="1.0"/>' +
    '<line x1="12" y1="0" x2="34" y2="0" stroke="rgba(56,189,248,0.6)" stroke-width="1.0"/>',
  kobra:
    '<path d="M-8 6 L0 -1 L8 6" fill="none" stroke="#ff4d5a" stroke-width="1.8"/>' +
    '<line x1="0" y1="8" x2="0" y2="19" stroke="#ff4d5a" stroke-width="1.5"/>' +
    '<line x1="-24" y1="0" x2="-11" y2="0" stroke="#ff4d5a" stroke-width="1.5"/>' +
    '<line x1="11" y1="0" x2="24" y2="0" stroke="#ff4d5a" stroke-width="1.5"/>' +
    '<circle cx="0" cy="0" r="1.1" fill="#ff7582"/>',
  pistol:
    '<circle cx="0" cy="0" r="1.7" fill="#ff3344"/>' +
    '<circle cx="0" cy="0" r="9" fill="none" stroke="rgba(255,80,96,0.32)" stroke-width="0.8"/>' +
    '<line x1="-14" y1="8" x2="-6" y2="8" stroke="rgba(255,255,255,0.45)" stroke-width="1.2"/>' +
    '<line x1="6" y1="8" x2="14" y2="8" stroke="rgba(255,255,255,0.45)" stroke-width="1.2"/>',
  shotgun:
    '<circle cx="0" cy="0" r="16" fill="none" stroke="#fb923c" stroke-width="1.3" stroke-dasharray="18 7"/>' +
    '<line x1="-24" y1="0" x2="-16" y2="0" stroke="#fb923c" stroke-width="1.5"/>' +
    '<line x1="16" y1="0" x2="24" y2="0" stroke="#fb923c" stroke-width="1.5"/>' +
    '<line x1="0" y1="-24" x2="0" y2="-16" stroke="#fb923c" stroke-width="1.5"/>' +
    '<line x1="0" y1="16" x2="0" y2="24" stroke="#fb923c" stroke-width="1.5"/>' +
    '<circle cx="0" cy="0" r="1.4" fill="#fdba74"/>',
  grenade:
    '<path d="M-16 -10 V-16 H-10 M10 -16 H16 V-10 M-16 10 V16 H-10 M10 16 H16 V10" fill="none" stroke="#4ade80" stroke-width="1.2"/>' +
    '<line x1="-6" y1="0" x2="6" y2="0" stroke="#4ade80" stroke-width="0.9"/>' +
    '<line x1="0" y1="-6" x2="0" y2="6" stroke="#4ade80" stroke-width="0.9"/>' +
    '<circle cx="0" cy="0" r="1.2" fill="#86efac"/>',
  drone:
    '<path d="M-38 -24 V-38 H-24 M24 -38 H38 V-24 M-38 24 V38 H-24 M24 38 H38 V24" fill="none" stroke="#38bdf8" stroke-width="1.6"/>' +
    '<line x1="-18" y1="0" x2="-6" y2="0" stroke="#38bdf8" stroke-width="1.2"/>' +
    '<line x1="6" y1="0" x2="18" y2="0" stroke="#38bdf8" stroke-width="1.2"/>' +
    '<circle cx="0" cy="0" r="2.2" fill="#38bdf8"/>',
};
let lastScopeKey = "";
function syncScopeOverlay() {
  const scopeEl = $("scope");
  if (!scopeEl) return;
  const w = WEAPONS[P.wep];
  const active = isScoped() && !S.isPlanting && !S.isDefusing;
  scopeEl.classList.toggle("hidden", !active);
  if (!active) return;
  const kind = w.scopeKind || "sniper";
  if (scopeEl.dataset.kind !== kind) scopeEl.dataset.kind = kind;
  const svgEl = $("scopeSvg");
  if (svgEl && lastScopeKey !== kind) {
    lastScopeKey = kind;
    svgEl.innerHTML = SCOPE_SVGS[kind] || SCOPE_SVGS.sniper;
  }
  const z = curZoomFactor();
  setText("scopeMeta", `${w.scopeLabel || "OPTIC"} • ${z.toFixed(z % 1 === 0 ? 0 : 2)}×`);
}

function curSpread() {
  const w = WEAPONS[P.wep];
  let s = w.spreadStand;
  const spd = P.speedH;
  const scoped = isScoped();
  if (!P.onGround) s = w.spreadAir;
  else if (spd > 1.2) s = Math.max(s, w.spreadMove * Math.min(1, spd / 7));
  if (scoped && w.scopedSpread !== undefined) {
    const sm = w.scopedMove !== undefined ? w.scopedMove : w.spreadMove * 0.6;
    s = P.onGround && spd < 1.5 ? w.scopedSpread : P.onGround ? sm * Math.min(1, spd / 7) + w.scopedSpread : w.spreadAir * 0.6;
  }
  if (keys.has("ShiftLeft") || keys.has("ShiftRight")) s *= 0.55;
  if (P.crouchT > 0.5) s *= w.crouchMul;
  s += clamp(P.shotIdx - w.freeShots, 0, 99) * w.spreadPerShot;
  return Math.min(s, w.spreadMax || s + 0.05);
}

function canCombatNow() {
  if (S.mode === "tdm" && S.tdm && S.tdm.phase === "ended") return false;
  if (S.mode === "1v1" && S.duel && (S.duel.phase === "freeze" || S.duel.phase === "match_end")) return false;
  if (S.mode === "bomb" && S.bomb) {
    const ph = S.bomb.phase;
    if (ph === "freeze" || ph === "waiting" || ph === "match_end") return false;
  }
  return true;
}

const camRight = new THREE.Vector3(), camUp = new THREE.Vector3(), camFwd = new THREE.Vector3();
function tryFire(now) {
  if (!P.alive || S.paused || P.reloading || !canCombatNow()) return false;
  if (S.isPlanting || S.isDefusing || S.buyModalOpen) return false;
  const w = WEAPONS[P.wep];
  if (!w || w.utility) return false;
  if (now < P.nextFire) return false;
  if (w.melee) { doMelee("slash", now); return true; }
  const am = P.ammo[P.wep];
  if (am.mag <= 0) {
    P.nextFire = now + 0.3; audio.dryFire();
    if (am.res > 0) startReload();
    return true;
  }
  camera.position.set(P.x, P.y + lerp(MAP.EYE_STAND, MAP.EYE_CROUCH, P.crouchT), P.z);
  camera.rotation.set(clamp(P.pitch + P.rec.p, -1.55, 1.55), P.yaw + P.rec.y, 0);
  if (now - P.lastShot > w.interval * 1.6 + 0.12) P.shotIdx = 0;
  const spread = curSpread();
  camera.updateMatrixWorld();
  camera.getWorldDirection(camFwd);
  camRight.setFromMatrixColumn(camera.matrixWorld, 0);
  camUp.setFromMatrixColumn(camera.matrixWorld, 1);
  const a = Math.random() * 6.2832, rr = Math.sqrt(Math.random()) * spread;
  const scoped = isScoped();
  const dir = tmpV.copy(camFwd).addScaledVector(camRight, Math.cos(a) * rr).addScaledVector(camUp, Math.sin(a) * rr).normalize();
  socket.emit("shoot", { dx: dir.x, dy: dir.y, dz: dir.z, z: scoped ? 1 : 0, vx: Math.round(P.vx * 100) / 100, vz: Math.round(P.vz * 100) / 100 });
  am.mag--; P.nextFire = now + w.interval; P.lastShot = now;
  P.prot = false;
  const pat = w.recoil[Math.min(P.shotIdx, w.recoil.length - 1)];
  const rMul = (scoped && w.scopedRecoilMul) ? w.scopedRecoilMul : 1;
  P.rec.p += pat.p * (P.crouchT > 0.5 ? 0.8 : 1) * rMul;
  P.rec.y += pat.y * rMul;
  P.shotIdx++;
  P.spreadViz = Math.min(P.spreadViz + 0.02 * rMul, 0.06);
  viewModel.fire(P.wep);
  audio.gun(P.wep, 1, 0);
  if (w.projectile && w.id === "rpg") {
    const bp = tmpV2.copy(camera.position).addScaledVector(camFwd, -0.3);
    for (let i = 0; i < 6; i++) {
      fx.spawn(tex.puff, bp.x, bp.y, bp.z, -camFwd.x * (3 + Math.random() * 4) + (Math.random() - 0.5) * 2.5, Math.random() * 1.6, -camFwd.z * (3 + Math.random() * 4) + (Math.random() - 0.5) * 2.5, 0.45, 1.8, 0.75, 0xbab4aa, -0.4, 0.7);
    }
  } else if (!w.projectile) {
    const org = tmpV2.copy(camera.position).addScaledVector(camFwd, 0.9).addScaledVector(camRight, 0.2).addScaledVector(camUp, -0.14);
    if (w.pellets) {
      const pSpread = (scoped && w.scopedPelletSpread) ? w.scopedPelletSpread : w.pelletSpread;
      for (let i = 0; i < w.pellets; i++) {
        const pd = tmpV3.copy(dir);
        pd.x += (Math.random() - 0.5) * 2 * pSpread;
        pd.y += (Math.random() - 0.5) * 2 * pSpread;
        pd.z += (Math.random() - 0.5) * 2 * pSpread;
        pd.normalize();
        const hit = MAP.rayWorld(camera.position.x, camera.position.y, camera.position.z, pd.x, pd.y, pd.z, w.range);
        const end = pd.multiplyScalar(hit ? hit.t : Math.min(w.range, 60)).add(camera.position);
        fx.tracer(org, end, 320, 2);
      }
    } else {
      const hit = MAP.rayWorld(camera.position.x, camera.position.y, camera.position.z, dir.x, dir.y, dir.z, w.range);
      const end = tmpV3.copy(camera.position).addScaledVector(dir, hit ? hit.t : Math.min(w.range, 200));
      fx.tracer(org, end, 320, 3.5);
    }
  }
  if (w.unscopeOnFire) { P.zoom = 0; P.nextFire = now + w.interval; }
  if (am.mag <= 0 && (am.res > 0 || (S.weapons && S.weapons.infAmmo))) setTimeout(() => { if (P.alive && P.ammo[P.wep].mag <= 0) startReload(); }, 250);
  updateHUD();
  return true;
}
function doMelee(kind, now) {
  if (!canCombatNow()) return;
  const w = WEAPONS.knife;
  P.nextFire = now + (kind === "stab" ? w.stabInterval : w.interval);
  P.prot = false;
  viewModel.slash(kind);
  audio.gun("knife", 0.8, 0);
  socket.emit("melee", { kind });
}

function cycleZoom() {
  const w = WEAPONS[P.wep];
  if (!w || !w.zoom || !P.alive || P.reloading || S.isPlanting || S.isDefusing) return;
  P.zoom = (P.zoom + 1) % w.zoom.length;
  audio.zoom();
}

function cycleSpectator(dir = 1) {
  S.specIdx = (S.specIdx + dir + 64) % 64;
}

// ----------------------------------------------------------------------------
//  input + WAI-ARIA Escape modal handling
// ----------------------------------------------------------------------------
window.addEventListener("keydown", (e) => {
  // Global Escape handler for open modals
  if (e.code === "Escape") {
    if (!$("settings").classList.contains("hidden")) {
      e.preventDefault(); audio.uiClick(); closeSettings(); return;
    }
    if (S.buyModalOpen) {
      e.preventDefault(); audio.uiClick(); closeBuyModal(true); return;
    }
    if (S.teamModalOpen) {
      e.preventDefault(); audio.uiClick(); closeTeamModal(true); return;
    }
  }

  if (!S.playing) return;
  if (S.chatOpen) return;

  // Quick number selection while Loadout Modal [B] is open
  if (S.buyModalOpen) {
    if (e.code === "KeyB") { e.preventDefault(); audio.uiClick(); closeBuyModal(true); return; }
    if (e.code.startsWith("Digit")) {
      const n = parseInt(e.code.slice(5), 10);
      if (n >= 0 && n <= 9) {
        const id = WEAPON_ORDER.find((wid) => wid !== "c4" && WEAPONS[wid].slot === n);
        if (id) {
          e.preventDefault();
          audio.uiClick();
          if (P.alive) setWeapon(id);
          closeBuyModal(true);
        }
      }
    }
    return;
  }

  if (e.code === "Tab") { e.preventDefault(); if (!S.sbShown) { S.sbShown = true; renderScoreboard(); $("scoreboard").classList.remove("hidden"); } return; }
  if (e.repeat) { if (e.code.startsWith("Key") || e.code === "Space" || e.code === "Tab") e.preventDefault(); return; }

  // Voice Chat shortcuts work anytime while in match (even while dead/spectating!)
  if (e.code === "KeyV") { e.preventDefault(); voice.startPTT("all"); return; }
  if (e.code === "KeyT") { e.preventDefault(); voice.startPTT("team"); return; }
  if (e.code === "KeyK") { e.preventDefault(); voice.cycleOpenMic(); return; }
  if (e.code === "KeyN") { e.preventDefault(); voice.toggleDeafen(); return; }

  // FPV Strike Drone pilot controls take priority over weapon/buy inputs
  if (S.drone) {
    keys.add(e.code);
    if (e.code === "Space") {
      e.preventDefault();
      if (performance.now() - S.drone.bornAt >= (PROJ.drone.armMs || 350) && socket) {
        socket.emit("drone:cmd", { id: S.drone.id, act: "detonate" });
      }
    } else if (e.code === "KeyE" || e.code === "KeyQ") {
      e.preventDefault();
      if (socket) socket.emit("drone:cmd", { id: S.drone.id, act: "exit" });
      endDroneControl(false);
    }
    return;
  }

  if (e.code === "KeyB") { e.preventDefault(); audio.uiClick(); openBuyModal(); return; }
  if (e.code === "KeyM" && isTeamMode(S.mode)) { e.preventDefault(); openTeamModal(); return; }

  if (S.paused) return;
  if (e.code === "KeyY" || e.code === "Enter") { e.preventDefault(); openChat(false); return; }
  if (e.code === "KeyU") { e.preventDefault(); openChat(true); return; }

  if (!P.alive && S.mode === "bomb" && e.code === "Space") {
    e.preventDefault();
    cycleSpectator(1);
    return;
  }

  keys.add(e.code);
  if (e.code === "Space") e.preventDefault();
  if (e.code.startsWith("Digit")) {
    const n = parseInt(e.code.slice(5), 10);
    const id = weaponForSlot(n);
    if (id && P.alive) setWeapon(id);
  }
  if (e.code === "KeyX" && P.alive && availWeapons().includes("drone")) setWeapon("drone");
  if (e.code === "KeyR" && P.alive) startReload();
  if (e.code === "KeyQ" && P.alive) setWeapon(P.prevWep);
  if (e.code === "KeyG" && P.alive && S.mode === "bomb" && S.hasBomb) {
    if (socket) socket.emit("bomb:drop");
  }
  if (e.code === "ControlLeft" || e.code === "ControlRight") e.preventDefault();
});
window.addEventListener("keyup", (e) => {
  keys.delete(e.code);
  if (e.code === "KeyV") voice.stopPTT("all");
  if (e.code === "KeyT") voice.stopPTT("team");
  if (e.code === "Tab") { S.sbShown = false; $("scoreboard").classList.add("hidden"); }
});
window.addEventListener("blur", () => {
  keys.clear(); mouseDown = false; rightMouseDown = false; droneLatch = false;
  voice.stopPTT();
  S.sbShown = false; $("scoreboard").classList.add("hidden");
});
document.addEventListener("mousemove", (e) => {
  if (document.pointerLockElement !== canvas || S.paused) return;
  if (S.drone) {
    const k = 0.0022 * settings.sens * 0.92;
    S.drone.yaw -= e.movementX * k;
    S.drone.pitch = clamp(S.drone.pitch - e.movementY * k, -1.42, 1.42);
    S.drone.turnVel = clamp(S.drone.turnVel + e.movementX * 0.04, -2.5, 2.5);
    return;
  }
  const zoomF = 1 / curZoomFactor();
  const k = 0.0022 * settings.sens * zoomF;
  P.yaw -= e.movementX * k;
  P.pitch = clamp(P.pitch - e.movementY * k, -1.52, 1.52);
  mdx += e.movementX; mdy += e.movementY;
});
canvas.addEventListener("mousedown", (e) => {
  if (!S.playing || S.paused) return;
  if (!P.alive && S.mode === "bomb") {
    cycleSpectator(e.button === 2 ? -1 : 1);
    return;
  }
  if (S.drone) {
    if (e.button === 2) { rightMouseDown = true; }
    else if (e.button === 0 && !droneLatch && performance.now() - S.drone.bornAt >= (PROJ.drone.armMs || 350) && socket) {
      socket.emit("drone:cmd", { id: S.drone.id, act: "detonate" });
      latch = true;
    }
    return;
  }
  if (e.button === 0) { mouseDown = true; }
  else if (e.button === 2) {
    rightMouseDown = true;
    if (P.wep === "knife" && P.alive) { const now = performance.now() / 1000; if (now >= P.nextFire && !S.paused) doMelee("stab", now); }
    else cycleZoom();
  }
});
window.addEventListener("mouseup", (e) => {
  if (e.button === 0) { mouseDown = false; latch = false; droneLatch = false; }
  if (e.button === 2) { rightMouseDown = false; }
});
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
    P.camY = Math.min(1.25, P.camY + dt * 3);
    if (P.killer && P.deadT < 2.2) {
      const want = Math.atan2(-(P.killer.x - P.x), -(P.killer.z - P.z));
      P.yaw = lerpAngle(P.yaw, want, Math.min(1, dt * 3));
      P.pitch = lerp(P.pitch, 0.1, Math.min(1, dt * 3));
    }
    P.rec.p *= 0.9; P.rec.y *= 0.9;
    return;
  }

  if (S.drone) {
    P.vx = 0; P.vz = 0; P.speedH = 0;
    return;
  }

  const inFreeze = (S.mode === "bomb" && S.bomb && S.bomb.phase === "freeze") || (S.mode === "1v1" && S.duel && S.duel.phase === "freeze");
  const busyBomb = S.isPlanting || S.isDefusing;
  if (busyBomb) P.zoom = 0;

  const w = WEAPONS[P.wep];
  const fw = (inFreeze || busyBomb) ? 0 : ((keys.has("KeyW") ? 1 : 0) - (keys.has("KeyS") ? 1 : 0));
  const sd = (inFreeze || busyBomb) ? 0 : ((keys.has("KeyD") ? 1 : 0) - (keys.has("KeyA") ? 1 : 0));
  const walk = keys.has("ShiftLeft") || keys.has("ShiftRight");
  const wantCrouch = busyBomb || keys.has("KeyC") || keys.has("ControlLeft") || keys.has("ControlRight");

  let target = wantCrouch ? 1 : 0;
  if (!wantCrouch && P.crouchT > 0 && MAP.blockedAt(P.x, P.y, P.z, MAP.STAND_H)) target = 1;
  P.crouchT = lerp(P.crouchT, target, Math.min(1, dt * 12));
  if (Math.abs(P.crouchT - target) < 0.02) P.crouchT = target;
  P.h = P.crouchT > 0.5 ? MAP.CROUCH_H : MAP.STAND_H;

  if (inFreeze) {
    P.vx = 0; P.vz = 0; P.speedH = 0;
  } else {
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
      if (!busyBomb && keys.has("Space") && P.crouchT < 0.5) { P.vy = MAP.JUMP_V; P.onGround = false; audio.jump(); }
    } else if (wl > 0) {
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
    const limX = S.mode === "1v1" ? 17.5 : 69;
    const limZ = S.mode === "1v1" ? 11.5 : 69;
    P.x = clamp(P.x, -limX, limX); P.z = clamp(P.z, -limZ, limZ);
    if (P.y < -20) { P.y = 0; }
    P.speedH = Math.hypot(P.vx, P.vz);

    if (landed > 5) { audio.land(landed / 6); if (landed > 13.5 && socket) socket.emit("fall", { speed: landed }); }

    if (P.onGround && P.speedH > 2.2 && !walk && P.crouchT < 0.5) {
      P.stepDist += P.speedH * dt;
      if (P.stepDist > 2.6) { P.stepDist = 0; audio.footstep(0.3, 0); }
    }
  }

  const recent = performance.now() / 1000 - P.lastShot < w.interval * 1.5;
  const rate = recent ? 0.9 : w.recoilRecover;
  P.rec.p -= P.rec.p * Math.min(1, rate * dt);
  P.rec.y -= P.rec.y * Math.min(1, rate * dt);
  P.spreadViz = Math.max(0, P.spreadViz - dt * 0.12);

  const now = performance.now() / 1000;
  if (P.reloading && now >= P.reloadEnd) {
    const am = P.ammo[P.wep];
    if (S.weapons && S.weapons.infAmmo) {
      am.mag = w.mag;
      am.res = Math.max(am.res, w.reserve);
    } else {
      const take = Math.min(w.mag - am.mag, am.res);
      am.mag += take; am.res -= take;
    }
    P.reloading = false;
    updateHUD();
  }

  if (mouseDown && P.wep !== "c4") {
    if (w.auto || !latch) { if (tryFire(now)) latch = true; }
  }
}

function updateCamera(dt) {
  let shX = 0, shY = 0;
  if (S.shake > 0.005) {
    shX = (Math.random() - 0.5) * S.shake * 0.55;
    shY = (Math.random() - 0.5) * S.shake * 0.55;
    S.shake = Math.max(0, S.shake - dt * 1.2);
  }

  if (!P.alive && S.mode === "bomb" && P.deadT >= 2.1) {
    $("killcam").classList.add("hidden");
    const aliveMates = [];
    const aliveOthers = [];
    for (const r of remotes.values()) {
      if (!r.alive) continue;
      if (S.team && r.team === S.team) aliveMates.push(r);
      else aliveOthers.push(r);
    }
    const pool = aliveMates.length ? aliveMates : aliveOthers;
    $("specHud").classList.remove("hidden");
    if (pool.length) {
      const target = pool[S.specIdx % pool.length];
      S.specTargetId = target.id;
      const info = S.roster.get(target.id);
      const tPrefix = target.team ? `[${target.team}] ` : "";
      const wName = WEAPONS[target.wep] ? WEAPONS[target.wep].name : target.wep;
      setText("specName", `${tPrefix}${info ? info.n : "Operator"} — ${target.hp} HP • ${wName}`);

      const tx = target.pos.x, ty = target.pos.y + 1.55, tz = target.pos.z;
      const orbitYaw = P.yaw;
      const orbitPitch = clamp(P.pitch, -0.7, 0.55);
      const dx = Math.sin(orbitYaw) * Math.cos(orbitPitch);
      const dy = -Math.sin(orbitPitch) + 0.22;
      const dz = Math.cos(orbitYaw) * Math.cos(orbitPitch);
      const dl = Math.hypot(dx, dy, dz) || 1;
      const ndx = dx / dl, ndy = dy / dl, ndz = dz / dl;
      const hit = MAP.rayWorld(tx, ty, tz, ndx, ndy, ndz, 3.8);
      const dist = hit ? Math.max(0.6, hit.t - 0.35) : 3.8;
      camera.position.set(tx + ndx * dist + shX, ty + ndy * dist + shY, tz + ndz * dist);
      camera.lookAt(tx, ty - 0.15, tz);
    } else if (S.bomb && S.bomb.planted) {
      setText("specName", `PLANTED C4 — SITE ${S.bomb.planted.site}`);
      const bx = S.bomb.planted.x, by = S.bomb.planted.y + 0.4, bz = S.bomb.planted.z;
      camera.position.set(bx + Math.sin(P.yaw) * 6 + shX, by + 3.2 + shY, bz + Math.cos(P.yaw) * 6);
      camera.lookAt(bx, by, bz);
    } else {
      setText("specName", "Waiting for next round...");
      camera.position.set(P.x + shX, P.y + 2.5 + shY, P.z);
      camera.rotation.set(clamp(P.pitch, -1.2, 1.2), P.yaw, 0);
    }
    $("scope").classList.add("hidden");
    if (Math.abs(camera.fov - settings.fov) > 0.1) { camera.fov = settings.fov; camera.updateProjectionMatrix(); }
    return;
  }

  $("specHud").classList.add("hidden");
  if (S.drone) {
    const de = projs.get(S.drone.id);
    if (de && !de.dead) {
      $("scope").classList.add("hidden");
      $("droneHud").classList.remove("hidden");
      camera.position.set(de.x + shX, de.y + shY, de.z);
      camera.rotation.set(S.drone.pitch, S.drone.yaw, S.drone.roll);
      const targetFov = S.drone.thr > 0 ? 103 : S.drone.thr < 0 ? 86 : 92;
      if (Math.abs(camera.fov - targetFov) > 0.1) {
        camera.fov = lerp(camera.fov, targetFov, Math.min(1, dt * 8));
        camera.updateProjectionMatrix();
      }
      const nowMs = performance.now();
      const elapsed = nowMs - S.drone.bornAt;
      const armed = elapsed >= (PROJ.drone.armMs || 350);
      const armEl = $("droneArmVal");
      if (armEl) {
        setText("droneArmVal", armed ? "ARMED" : "ARMING");
        armEl.classList.toggle("armed", armed);
      }
      const spd = Math.hypot(de.vx, de.vy, de.vz);
      setText("droneSpdVal", `${Math.round(spd)} m/s`);
      setText("droneHpVal", `HP ${Math.max(0, Math.round(S.drone.hp))}`);
      const fuel = clamp(1 - elapsed / (PROJ.drone.fuse * 1000), 0, 1);
      const fuelEl = $("droneFuelFill");
      if (fuelEl) fuelEl.style.transform = `scaleX(${fuel.toFixed(3)})`;
      $("droneWarn").classList.toggle("hidden", nowMs > S.drone.warnUntil);

      // Project up to 4 closest visible enemies into diamond lock brackets
      const lockEls = $("droneLocks").children;
      camera.updateMatrixWorld();
      const cands = [];
      for (const r of remotes.values()) {
        if (!r.alive || (isTeamMode(S.mode) && S.team && r.team === S.team)) continue;
        tmpV.set(r.pos.x, r.pos.y + 1.0, r.pos.z);
        const dist = tmpV.distanceTo(camera.position);
        if (dist > 75) continue;
        tmpV.project(camera);
        if (tmpV.z >= -1 && tmpV.z <= 1 && Math.abs(tmpV.x) <= 0.96 && Math.abs(tmpV.y) <= 0.96) {
          cands.push({ sx: (tmpV.x * 0.5 + 0.5) * window.innerWidth, sy: (-tmpV.y * 0.5 + 0.5) * window.innerHeight, dist });
        }
      }
      cands.sort((a, b) => a.dist - b.dist);
      for (let i = 0; i < lockEls.length; i++) {
        const el = lockEls[i];
        const c = cands[i];
        if (!c) { el.classList.add("hidden"); continue; }
        el.classList.remove("hidden");
        el.style.left = c.sx.toFixed(1) + "px";
        el.style.top = c.sy.toFixed(1) + "px";
      }
      return;
    }
  }
  $("droneHud").classList.add("hidden");
  const eye = P.alive ? lerp(MAP.EYE_STAND, MAP.EYE_CROUCH, P.crouchT) : 0.45 + (1 - P.camY / 1.25) * 1.2;
  let bob = 0;
  if (P.alive && P.onGround && P.speedH > 1.5) { P.bobT += dt * P.speedH * 1.35; bob = Math.sin(P.bobT) * 0.018 * Math.min(1, P.speedH / 7); }
  camera.position.set(P.x + shX, P.y + eye + bob + shY, P.z);
  camera.rotation.set(clamp(P.pitch + P.rec.p, -1.55, 1.55), P.yaw + P.rec.y, P.alive ? 0 : -P.camY * 0.25);

  let fov = settings.fov;
  if (isScoped()) {
    const z = curZoomFactor();
    fov = (2 * Math.atan(Math.tan((settings.fov * Math.PI) / 360) / z) * 180) / Math.PI;
  }
  if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = lerp(camera.fov, fov, Math.min(1, dt * 25)); camera.updateProjectionMatrix(); }
  syncScopeOverlay();
}

function sendState(now) {
  if (!socket || !socket.connected || !P.alive || !S.joined) return;
  const minGap = S.drone ? 250 : 33;
  if (now - lastStateSend < minGap) return;
  lastStateSend = now;
  socket.volatile.emit("state", { x: P.x, y: P.y, z: P.z, yaw: P.yaw, pitch: P.pitch, c: P.crouchT > 0.5 });
}

// ----------------------------------------------------------------------------
//  HUD & Radar
// ----------------------------------------------------------------------------
const hudCache = {};
function setText(id, v) { const el = $(id); if (el && hudCache[id] !== v) { hudCache[id] = v; el.textContent = v; } }
function buildSlots() {
  const box = $("slots");
  const order = availWeapons();
  box.innerHTML = order.map((id) => {
    const slotNum = WEAPONS[id].slot;
    const c4Cls = id === "c4" ? " c4-slot" : "";
    return `<div class="slot${c4Cls} ${id === P.wep ? "act" : ""}">${WEAPON_ICONS[id]}<span>${slotNum}</span></div>`;
  }).join("");
}
function updateHUD(force) {
  const hpClamped = Math.max(0, Math.ceil(P.hp));
  setText("hpVal", String(hpClamped));
  setText("armVal", String(Math.ceil(P.armor)));
  $("hpBox").classList.toggle("low", P.alive && P.hp < 26);
  const hpFill = $("hpBarFill");
  if (hpFill) hpFill.style.transform = `scaleX(${clamp(hpClamped / 100, 0, 1).toFixed(3)})`;

  const w = WEAPONS[P.wep], am = P.ammo[P.wep];
  setText("ammoMag", w.melee ? "∞" : w.utility ? "C4" : String(am.mag));
  setText("ammoRes", (w.melee || w.utility) ? "" : (S.weapons && S.weapons.infAmmo ? "∞" : String(am.res)));
  setText("wepName", w.name + (P.reloading ? " • RELOADING" : w.utility ? " • HOLD [E] ON SITE" : ""));
  $("ammoBox").classList.toggle("low", !w.melee && !w.utility && am.mag <= Math.ceil(w.mag * 0.25));
  if (force) buildSlots();
}

const radarCv = $("radar"), rctx = radarCv.getContext("2d");
const RPPU = 3;
const radarBase = document.createElement("canvas");
function rebuildRadarBase() {
  const sz = MAP.HALF * 2 * (MAP === AIM_MAP ? 5 : RPPU);
  radarBase.width = radarBase.height = sz;
  MAP.drawRadarBase(radarBase.getContext("2d"), MAP === AIM_MAP ? 5 : RPPU);
}
rebuildRadarBase();

function drawRadar() {
  const W = radarCv.width, H = radarCv.height, cx0 = W / 2, cy0 = H / 2;
  const is1v1 = MAP === AIM_MAP;
  const rppu = is1v1 ? 5 : RPPU;
  const scale = is1v1 ? 4.2 : 1.78;
  const deRef = S.drone ? projs.get(S.drone.id) : null;
  const refX = (deRef && !deRef.dead) ? deRef.x : (P.alive ? P.x : camera.position.x);
  const refZ = (deRef && !deRef.dead) ? deRef.z : (P.alive ? P.z : camera.position.z);
  const refYaw = (deRef && !deRef.dead) ? S.drone.yaw : P.yaw;

  rctx.clearRect(0, 0, W, H);
  rctx.save();
  rctx.beginPath(); rctx.arc(cx0, cy0, W / 2 - 2, 0, 6.2832); rctx.clip();
  rctx.fillStyle = "#0b101a"; rctx.fillRect(0, 0, W, H);
  rctx.translate(cx0, cy0);
  rctx.rotate(refYaw);
  rctx.scale(scale / rppu, scale / rppu);
  rctx.translate(-(refX + MAP.HALF) * rppu, -(refZ + MAP.HALF) * rppu);
  rctx.globalAlpha = 0.88;
  rctx.drawImage(radarBase, 0, 0);
  rctx.globalAlpha = 1;
  rctx.restore();

  const now = performance.now();
  const cs = Math.cos(refYaw), sn = Math.sin(refYaw);
  const toRadar = (wx, wz) => {
    const dx = wx - refX, dz = wz - refZ;
    const rx = dx * cs - dz * sn, rz = dx * sn + dz * cs;
    return { sx: cx0 + rx * scale, sy: cy0 + rz * scale, out: Math.hypot(rx, rz) * scale > W / 2 - 7 };
  };

  if (S.mode === "bomb" && S.bomb) {
    if (S.bomb.planted && S.bomb.phase === "planted") {
      const pt = toRadar(S.bomb.planted.x, S.bomb.planted.z);
      if (!pt.out) {
        const pr = 5 + 3.5 * Math.abs(Math.sin(now * 0.01));
        rctx.strokeStyle = "#f43f5e"; rctx.lineWidth = 2;
        rctx.beginPath(); rctx.arc(pt.sx, pt.sy, pr, 0, 6.2832); rctx.stroke();
        rctx.fillStyle = "#ffc600";
        rctx.beginPath(); rctx.arc(pt.sx, pt.sy, 3.8, 0, 6.2832); rctx.fill();
      }
    } else if (S.bomb.dropped && S.team === "T") {
      const pt = toRadar(S.bomb.dropped.x, S.bomb.dropped.z);
      if (!pt.out) {
        rctx.fillStyle = "#f59e0b"; rctx.strokeStyle = "#000"; rctx.lineWidth = 1.5;
        rctx.fillRect(pt.sx - 4, pt.sy - 4, 8, 8); rctx.strokeRect(pt.sx - 4, pt.sy - 4, 8, 8);
      }
    }
  }

  for (const r of remotes.values()) {
    if (!r.alive) continue;
    const pt = toRadar(r.pos.x, r.pos.z);
    if (pt.out) continue;
    const isMate = isTeamMode(S.mode) && S.team && r.team === S.team;
    const fired = now - r.lastShotAt < 1400;
    if (!isMate && !fired) continue;
    rctx.fillStyle = isMate ? (S.team === "CT" ? "#28abff" : "#ffc600") : "#f43f5e";
    rctx.strokeStyle = r.hasBomb && isMate ? "#fff" : "#000";
    rctx.lineWidth = r.hasBomb && isMate ? 2.2 : 1.5;
    rctx.beginPath(); rctx.arc(pt.sx, pt.sy, isMate ? 4.5 : 4.2, 0, 6.2832); rctx.fill(); rctx.stroke();
  }

  const g = rctx.createRadialGradient(cx0, cy0, 0, cx0, cy0, 46);
  g.addColorStop(0, "rgba(255,255,255,0.38)"); g.addColorStop(1, "rgba(255,255,255,0)");
  rctx.fillStyle = g;
  rctx.beginPath(); rctx.moveTo(cx0, cy0); rctx.arc(cx0, cy0, 46, -Math.PI / 2 - 0.62, -Math.PI / 2 + 0.62); rctx.closePath(); rctx.fill();
  if (S.drone && P.alive) {
    const op = toRadar(P.x, P.z);
    if (!op.out) {
      rctx.fillStyle = S.team === "CT" ? "#28abff" : "#38bdf8";
      rctx.strokeStyle = "#000"; rctx.lineWidth = 1.5;
      rctx.beginPath(); rctx.arc(op.sx, op.sy, 4.5, 0, 6.2832); rctx.fill(); rctx.stroke();
    }
  }
  for (const pr of projs.values()) {
    if (pr.k !== "drone" || pr.dead) continue;
    if (S.drone && pr.a === S.myId) continue;
    const pt = toRadar(pr.x, pr.z);
    if (pt.out) continue;
    const pulse = 5 + 2 * Math.abs(Math.sin(now * 0.012));
    rctx.fillStyle = "#fb923c"; rctx.strokeStyle = "#000"; rctx.lineWidth = 1.5;
    rctx.beginPath();
    rctx.moveTo(pt.sx, pt.sy - pulse);
    rctx.lineTo(pt.sx + pulse * 0.85, pt.sy + pulse * 0.7);
    rctx.lineTo(pt.sx - pulse * 0.85, pt.sy + pulse * 0.7);
    rctx.closePath();
    rctx.fill(); rctx.stroke();
  }
  if (P.alive) {
    rctx.fillStyle = S.hasBomb ? "#f43f5e" : "#fff"; rctx.strokeStyle = "#000"; rctx.lineWidth = 1.5;
    rctx.beginPath(); rctx.moveTo(cx0, cy0 - 6); rctx.lineTo(cx0 + 4.5, cy0 + 5); rctx.lineTo(cx0 - 4.5, cy0 + 5); rctx.closePath(); rctx.fill(); rctx.stroke();
  }
}

const chEl = { t: $("chT"), b: $("chB"), l: $("chL"), r: $("chR") };
let lastChGap = -1;
function updateCrosshair() {
  const scoped = isScoped() || !!S.drone;
  $("crosshair").style.display = scoped || !P.alive ? "none" : "block";
  const target = P.alive ? curSpread() + P.spreadViz * 0.5 : 0;
  P.csp = lerp(P.csp || 0, target, 0.3);
  const pxPerRad = (window.innerHeight / 2) / Math.tan((camera.fov * Math.PI) / 360);
  const gap = Math.round((settings.chGap + Math.min(P.csp * pxPerRad, 90)) * 2) / 2;
  if (gap === lastChGap) return;
  lastChGap = gap;
  const g = gap + "px";
  chEl.t.style.transform = `translate(-50%, calc(-100% - ${g}))`;
  chEl.b.style.transform = `translate(-50%, ${g})`;
  chEl.l.style.transform = `translate(calc(-100% - ${g}), -50%)`;
  chEl.r.style.transform = `translate(${g}, -50%)`;
}

const _fwd = new THREE.Vector3();
function updateNameTags() {
  camera.getWorldDirection(_fwd);
  const scoped = isScoped();
  for (const r of remotes.values()) {
    let show = false;
    if (r.alive && (P.alive || S.mode === "bomb")) {
      const dx = r.pos.x - camera.position.x, dy = r.pos.y + 1.6 - camera.position.y, dz = r.pos.z - camera.position.z;
      const d = Math.hypot(dx, dy, dz);
      const isMate = isTeamMode(S.mode) && S.team && r.team === S.team;
      const cone = (!P.alive && isMate) ? 0.65 : isMate ? 0.88 : (scoped ? 0.9995 : 0.975);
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
let frameCount = 0;
let fpsAcc = 0, fpsFrames = 0;
let dynAcc = 0, dynFrames = 0;

function frame(nowMs) {
  requestAnimationFrame(frame);
  const rawDt = (nowMs - lastT) / 1000;
  const dt = Math.min(0.05, rawDt);
  lastT = nowMs;

  // Rolling FPS counter + GPU scaleX mic level meters
  fpsAcc += rawDt; fpsFrames++;
  if (fpsAcc >= 0.5) {
    setText("fpsVal", String(Math.min(240, Math.round(fpsFrames / fpsAcc))));
    fpsAcc = 0; fpsFrames = 0;
  }
  if (S.playing && S.joined) {
    dynAcc += rawDt; dynFrames++;
    if (dynAcc >= 3.0) {
      const avg = dynFrames / dynAcc;
      dynAcc = 0; dynFrames = 0;
      let nextPR = curPR;
      if (avg < 40 && curPR > 0.75) nextPR = Math.max(0.75, +(curPR - 0.15).toFixed(2));
      else if (avg > 58 && curPR < prCap) nextPR = Math.min(prCap, +(curPR + 0.1).toFixed(2));
      if (nextPR !== curPR) { curPR = nextPR; renderer.setPixelRatio(curPR); resize(); }
    }
  }
  const lvl = voice.micLevel || 0;
  const hudFill = $("voiceMeterFill");
  if (hudFill) hudFill.style.transform = `scaleX(${lvl.toFixed(3)})`;
  const lobFill = $("lobbyMicFill");
  if (lobFill) lobFill.style.transform = `scaleX(${lvl.toFixed(3)})`;

  if (S.playing && S.joined) {
    updateBombWorldAndPrompts(dt, nowMs);
    updateLocal(dt);
    updateRemotes(dt);
    updateProjectiles(dt);
    updateCamera(dt);
    updateGrenadeArc();
    sendState(nowMs);
    frameCount++;
    if (frameCount % 3 === 0) updateNameTags();
    const curW = WEAPONS[P.wep];
    const scoped = isScoped();
    viewModel.update(dt, {
      speed: P.alive ? P.speedH : 0, onGround: P.onGround, airborne: !P.onGround, crouch: P.crouchT > 0.5,
      lookDX: mdx, lookDY: mdy, hidden: !P.alive || !!S.drone,
      ads: scoped, adsPos: curW ? curW.adsPos : null, hideScoped: !!(curW && curW.hideVM),
      mag: P.ammo[P.wep] ? P.ammo[P.wep].mag : 1,
    });
    mdx = mdy = 0;
    updateCrosshair();
    if (frameCount % 2 === 0) drawRadar();
    $("prot").classList.toggle("hidden", !(P.prot && P.alive));
    if (isTeamMode(S.mode) && (frameCount % 4 === 0)) updateMatchHud();
    if (S.sbShown && (frameCount % 30 === 0)) renderScoreboard();
    const sx = Math.round(camera.position.x / 16) * 16;
    const sz = Math.round(camera.position.z / 16) * 16;
    const sunKey = sx + "," + sz;
    if (sunKey !== lastSunKey) {
      lastSunKey = sunKey;
      sun.position.set(sx + sunDirV.x * 120, sunDirV.y * 120, sz + sunDirV.z * 120);
      sun.target.position.set(sx, 0, sz);
      sun.target.updateMatrixWorld();
      renderer.shadowMap.needsUpdate = true;
    }
  } else {
    orbit += dt * 0.1;
    const R = 94, Hh = 42;
    camera.position.set(Math.cos(orbit) * R, Hh, Math.sin(orbit) * R);
    camera.lookAt(0, 2, 0);
    if (camera.fov !== 58) { camera.fov = 58; camera.updateProjectionMatrix(); }
    if (lastSunKey !== "0,0") {
      lastSunKey = "0,0";
      sun.position.set(sunDirV.x * 120, sunDirV.y * 120, sunDirV.z * 120);
      sun.target.position.set(0, 0, 0);
      sun.target.updateMatrixWorld();
      renderer.shadowMap.needsUpdate = true;
    }
    if (prevModel) {
      if (!prevDrag) {
        if (Math.abs(prevVel) > 0.0005) {
          prevYaw += prevVel;
          prevVel *= 0.92;
        } else {
          prevYaw += dt * 0.55;
        }
      }
      prevModel.root.rotation.y = prevYaw;
      prevModel.update(dt, { speed: 0, crouch: false, alive: true, pitch: 0, prot: false, hasBomb: selMode === "bomb" && selTeam === "T" });
      prevRenderer.render(prevScene, prevCam);
    }
  }
  fx.update(dt);
  for (const c of clouds) { c.position.x += c.userData.v * dt; if (c.position.x > 520) c.position.x = -520; }
  sky.position.copy(camera.position);
  sunSprite.position.copy(camera.position).addScaledVector(sunDirV, 560);

  renderer.clear();
  renderer.render(scene, camera);
  if (S.playing && S.joined && P.alive && !S.drone) {
    renderer.clearDepth();
    renderer.render(viewScene, viewCam);
  }
}
requestAnimationFrame(frame);

window.__dust = { P, S, remotes, voice };
