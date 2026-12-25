// ============================================================================
//  models.js - blocky cartoon fighters built from Three.js primitives
//  Supports custom FFA skins AND distinct Counter-Terrorist (CT) / Terrorist (T) gear
// ============================================================================
import { mkBox, buildGunModel, WEAPON_ORDER, SKINS } from "./weapons.js";

const TEAM_PALETTE = {
  CT: { color: 0x2d7ef7, dark: 0x183c78, tag: "#62b0ff", helmet: true },
  T:  { color: 0xe69524, dark: 0x7c4510, tag: "#ffb84d", helmet: false },
};

export function createPlayerModel(THREE, skinIdx, name, isBot, team = "") {
  const baseSkin = SKINS[skinIdx % SKINS.length];
  const tp = team && TEAM_PALETTE[team] ? TEAM_PALETTE[team] : null;
  const skin = tp ? { color: tp.color, dark: tp.dark } : baseSkin;

  const root = new THREE.Group();
  const rig = new THREE.Group();   // rotated when dying
  root.add(rig);
  const body = new THREE.Group();  // lowered when crouching
  rig.add(body);

  const pants = team === "CT" ? 0x233048 : team === "T" ? 0x4b4032 : 0x3b3f48;
  const boots = 0x22201c, face = 0xf0c090;

  // legs (pivot at hip)
  const mkLeg = (x) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.8, 0);
    pivot.add(mkBox(THREE, 0.23, 0.66, 0.25, pants, 0, -0.33, 0));
    pivot.add(mkBox(THREE, 0.25, 0.15, 0.36, boots, 0, -0.74, -0.04));
    body.add(pivot);
    return pivot;
  };
  const legL = mkLeg(-0.15), legR = mkLeg(0.15);

  // torso + tactical vest
  body.add(mkBox(THREE, 0.6, 0.62, 0.34, skin.color, 0, 1.12, 0));
  body.add(mkBox(THREE, 0.64, 0.4, 0.38, skin.dark, 0, 1.2, 0));
  body.add(mkBox(THREE, 0.14, 0.14, 0.06, 0x2a2a2a, -0.14, 1.12, -0.2));
  body.add(mkBox(THREE, 0.14, 0.14, 0.06, 0x2a2a2a, 0.14, 1.12, -0.2));
  body.add(mkBox(THREE, 0.62, 0.08, 0.36, 0x1e1e22, 0, 0.84, 0));
  body.add(mkBox(THREE, 0.34, 0.4, 0.14, skin.dark, 0, 1.2, 0.26)); // backpack
  // C4 pack strapped to back when player is bomb carrier
  const c4Back = new THREE.Group();
  c4Back.position.set(0, 1.22, 0.36);
  c4Back.add(mkBox(THREE, 0.22, 0.28, 0.09, 0xb79f6c, 0, 0, 0));
  c4Back.add(mkBox(THREE, 0.23, 0.04, 0.1, 0x1b1d22, 0, 0.07, 0));
  c4Back.add(mkBox(THREE, 0.23, 0.04, 0.1, 0x1b1d22, 0, -0.07, 0));
  c4Back.add(mkBox(THREE, 0.12, 0.14, 0.03, 0x204d2c, 0, 0.02, 0.05));
  const c4BackLed = mkBox(THREE, 0.035, 0.035, 0.035, 0xff2a1f, 0.04, 0.06, 0.06, { noOutline: true });
  c4Back.add(c4BackLed);
  c4Back.visible = false;
  body.add(c4Back);

  // head + gear
  const head = new THREE.Group();
  head.position.set(0, 1.6, 0);
  head.add(mkBox(THREE, 0.36, 0.36, 0.36, face, 0, 0, 0));
  const useHelmet = tp ? tp.helmet : (skinIdx % 2 === 0);
  if (useHelmet) {
    head.add(mkBox(THREE, 0.42, 0.18, 0.42, skin.color, 0, 0.15, 0));          // CT helmet
    head.add(mkBox(THREE, 0.42, 0.06, 0.42, skin.dark, 0, 0.06, 0));
    head.add(mkBox(THREE, 0.38, 0.1, 0.05, 0x15181d, 0, 0.0, -0.19));          // goggles
    head.add(mkBox(THREE, 0.32, 0.06, 0.02, 0x6fd3ff, 0, 0.0, -0.225, { noOutline: true }));
  } else {
    head.add(mkBox(THREE, 0.42, 0.26, 0.42, skin.dark, 0, 0.1, 0));            // T beanie + balaclava
    head.add(mkBox(THREE, 0.39, 0.16, 0.39, 0x17171a, 0, -0.1, 0));
    head.add(mkBox(THREE, 0.3, 0.07, 0.03, face, 0, 0.0, -0.2, { noOutline: true })); // eye slit
    head.add(mkBox(THREE, 0.34, 0.05, 0.04, 0x111111, 0, 0.1, -0.2));
  }
  body.add(head);

  // arms + weapon hold (pitch pivot at shoulders)
  const upper = new THREE.Group();
  upper.position.set(0, 1.38, 0);
  body.add(upper);
  const mkArm = (x, ry) => {
    const a = new THREE.Group();
    a.position.set(x, 0, 0); a.rotation.set(1.35, ry, 0);
    a.add(mkBox(THREE, 0.16, 0.5, 0.16, skin.color, 0, -0.25, 0));
    a.add(mkBox(THREE, 0.13, 0.12, 0.13, face, 0, -0.56, 0));
    upper.add(a);
    return a;
  };
  mkArm(0.38, -0.05); mkArm(-0.38, 0.45);
  const guns = {};
  const holder = new THREE.Group();
  holder.position.set(0.12, -0.28, -0.42);
  upper.add(holder);
  const outlines = [];
  let detailHigh = true;
  root.traverse((c) => { if (c.userData.outline) outlines.push(c); });
  function ensureGun(id) {
    if (!guns[id]) {
      const g = buildGunModel(THREE, id);
      g.group.visible = false;
      holder.add(g.group);
      guns[id] = g;
      g.group.traverse((c) => { if (c.userData.outline) { outlines.push(c); c.visible = detailHigh; } });
    }
    return guns[id];
  }

  // spawn-protection shield bubble
  const shield = new THREE.Mesh(
    new THREE.SphereGeometry(1.15, 14, 10),
    new THREE.MeshBasicMaterial({ color: team === "T" ? 0xffaa33 : 0x55d8ff, transparent: true, opacity: 0.28, depthWrite: false, blending: THREE.AdditiveBlending })
  );
  shield.position.y = 0.9; shield.visible = false;
  root.add(shield);

  // nametag sprite (name + hp bar)
  const cv = document.createElement("canvas"); cv.width = 256; cv.height = 72;
  const ctx = cv.getContext("2d");
  const tagTex = new THREE.CanvasTexture(cv); tagTex.colorSpace = THREE.SRGBColorSpace;
  const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: tagTex, transparent: true, depthTest: false, depthWrite: false }));
  tag.scale.set(1.75, 0.49, 1); tag.position.y = 2.38; tag.renderOrder = 20; tag.visible = false;
  root.add(tag);
  let lastHp = -1;
  const prefix = team ? `[${team}] ` : (isBot ? "[BOT] " : "");
  const label = prefix + name;
  const nameColor = tp ? tp.tag : "#" + skin.color.toString(16).padStart(6, "0");

  function drawTag(hp) {
    lastHp = hp;
    ctx.clearRect(0, 0, 256, 72);
    ctx.font = "bold 26px 'Courier New', monospace"; ctx.textAlign = "center";
    ctx.lineWidth = 6; ctx.strokeStyle = "#000"; ctx.strokeText(label, 128, 30);
    ctx.fillStyle = nameColor; ctx.fillText(label, 128, 30);
    ctx.fillStyle = "#000"; ctx.fillRect(28, 44, 200, 18);
    ctx.fillStyle = hp > 50 ? "#4be04b" : hp > 25 ? "#ffd23a" : "#ff3b30";
    ctx.fillRect(31, 47, Math.max(0, 194 * hp / 100), 12);
    tagTex.needsUpdate = true;
  }
  drawTag(100);

  // floating voice speaker sprite (visible when talking in voice chat)
  const vcv = document.createElement("canvas"); vcv.width = 128; vcv.height = 48;
  const vctx = vcv.getContext("2d");
  const voiceTex = new THREE.CanvasTexture(vcv); voiceTex.colorSpace = THREE.SRGBColorSpace;
  const voiceSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: voiceTex, transparent: true, depthTest: false, depthWrite: false }));
  voiceSprite.scale.set(0.95, 0.36, 1); voiceSprite.position.y = 2.74; voiceSprite.renderOrder = 22; voiceSprite.visible = false;
  root.add(voiceSprite);
  let curVoice = "";
  function drawVoice(ch) {
    curVoice = ch;
    if (!ch) { voiceSprite.visible = false; return; }
    vctx.clearRect(0, 0, 128, 48);
    const bg = ch === "all" ? "rgba(210, 48, 36, 0.9)" : "rgba(38, 138, 255, 0.9)";
    vctx.fillStyle = bg;
    vctx.strokeStyle = "#000"; vctx.lineWidth = 4;
    vctx.beginPath(); vctx.roundRect(6, 6, 116, 36, 10); vctx.fill(); vctx.stroke();
    vctx.font = "bold 20px 'Courier New', monospace"; vctx.textAlign = "center"; vctx.fillStyle = "#fff";
    vctx.fillText(ch === "all" ? "ALL MIC" : "TEAM MIC", 64, 31);
    voiceTex.needsUpdate = true;
    voiceSprite.visible = true;
  }

  const st = { phase: 0, crouch: 0, fall: 0, curGun: null, pulse: 0 };
  const tmpV = new THREE.Vector3();

  const api = {
    root, tag, voiceSprite, name, team,
    setWeapon(id) {
      if (!WEAPON_ORDER.includes(id)) id = "ak47";
      if (st.curGun === id) return;
      ensureGun(id);
      if (st.curGun && guns[st.curGun]) guns[st.curGun].group.visible = false;
      guns[id].group.visible = true; st.curGun = id;
    },
    setDetail(high) {
      if (high === detailHigh) return;
      detailHigh = high;
      for (const o of outlines) o.visible = high;
    },
    setHp(hp) { if (hp !== lastHp) drawTag(hp); },
    setVoice(ch) { if (ch !== curVoice) drawVoice(ch || ""); },
    update(dt, o) {
      st.phase += dt * Math.min(o.speed, 9) * 1.5;
      const k = Math.min(1, o.speed / 5);
      const sw = Math.sin(st.phase) * 0.85 * k;
      legL.rotation.x = sw; legR.rotation.x = -sw;
      st.crouch += ((o.crouch ? 1 : 0) - st.crouch) * Math.min(1, dt * 14);
      body.position.y = -0.6 * st.crouch;
      legL.scale.y = legR.scale.y = 1 - 0.75 * st.crouch;
      legL.rotation.x *= 1 - 0.5 * st.crouch; legR.rotation.x *= 1 - 0.5 * st.crouch;
      head.rotation.x = o.pitch * 0.7;
      upper.rotation.x = o.pitch * 0.9;
      body.position.z = 0;
      upper.position.y = 1.38;
      if (!o.alive) st.fall = Math.min(1, st.fall + dt / 0.55);
      else st.fall = Math.max(0, st.fall - dt / 0.15);
      const e = st.fall < 1 ? 1 - Math.pow(1 - st.fall, 3) : 1;
      rig.rotation.x = e * (Math.PI / 2);
      rig.position.y = e * 0.22;
      rig.position.z = e * 0.3;
      st.pulse += dt * 6;
      c4Back.visible = !!o.hasBomb && o.alive && st.curGun !== "c4";
      if (c4Back.visible) c4BackLed.visible = Math.sin(st.pulse * 1.5) > 0;
      if (!o.alive && curVoice) drawVoice("");
      shield.visible = !!o.prot && o.alive;
      if (shield.visible) { shield.material.opacity = 0.22 + Math.sin(st.pulse) * 0.08; shield.rotation.y += dt; }
    },
    muzzleWorld(out) {
      const g = ensureGun(st.curGun || "ak47");
      out.copy(g.muzzle);
      g.group.localToWorld(out);
      return out;
    },
    dispose() {
      shield.geometry.dispose();
      shield.material.dispose();
      tagTex.dispose();
      tag.material.dispose();
      voiceTex.dispose();
      voiceSprite.material.dispose();
    },
  };
  api.setWeapon("ak47");
  void tmpV;
  return api;
}
