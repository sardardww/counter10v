// ============================================================================
//  effects.js - pooled particles, tracers, muzzle flashes and bullet decals
// ============================================================================

export class Effects {
  constructor(THREE, scene, tex) {
    this.THREE = THREE;
    this.scene = scene;
    this.tex = tex;
    this.parts = [];
    this.tracers = [];
    this.flashes = [];
    this.decals = [];
    this.decalIdx = 0;
    const T = THREE;

    // particle pool (sprites)
    for (let i = 0; i < 220; i++) {
      const m = new T.SpriteMaterial({ map: tex.puff, transparent: true, depthWrite: false });
      const s = new T.Sprite(m);
      s.visible = false; scene.add(s);
      this.parts.push({ s, m, vx: 0, vy: 0, vz: 0, life: 0, max: 1, g: 0, s0: 1, s1: 1, o0: 1, active: false, spin: 0 });
    }
    this.partIdx = 0;

    // tracer pool
    const tg = new T.BoxGeometry(1, 1, 1);
    for (let i = 0; i < 28; i++) {
      const m = new T.Mesh(tg, new T.MeshBasicMaterial({ color: 0xffe27a, transparent: true, opacity: 0.95, blending: T.AdditiveBlending, depthWrite: false, fog: false }));
      m.visible = false; scene.add(m);
      this.tracers.push({ m, active: false, from: new T.Vector3(), dir: new T.Vector3(), total: 0, head: 0, seg: 4, speed: 300 });
    }
    // remote muzzle flashes
    for (let i = 0; i < 10; i++) {
      const m = new T.Sprite(new T.SpriteMaterial({ map: tex.flash, transparent: true, depthWrite: false, blending: T.AdditiveBlending }));
      m.visible = false; scene.add(m);
      this.flashes.push({ m, t: 0 });
    }
    // bullet-hole decals (max 60 active)
    const dg = new T.PlaneGeometry(0.3, 0.3);
    for (let i = 0; i < 60; i++) {
      const m = new T.Mesh(dg, new T.MeshBasicMaterial({ map: tex.hole, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
      m.visible = false; scene.add(m);
      this.decals.push(m);
    }
    this.tmp = new T.Vector3();
  }

  spawn(map, x, y, z, vx, vy, vz, size0, size1, life, color, grav = 0, opacity = 1) {
    const p = this.parts[this.partIdx++ % this.parts.length];
    if (p.m.map !== map) { p.m.map = map; p.m.needsUpdate = true; }
    p.m.color.setHex(color); p.m.opacity = opacity;
    p.s.position.set(x, y, z); p.s.scale.setScalar(size0);
    p.vx = vx; p.vy = vy; p.vz = vz; p.life = life; p.max = life; p.g = grav; p.s0 = size0; p.s1 = size1; p.o0 = opacity;
    p.active = true; p.s.visible = true;
  }

  // surface impact: sand/stone -> dust puffs; wood -> splinters
  impact(kind, p, n, withDecal = true) {
    const T = this.tex, r = Math.random;
    const nx = n[0], ny = n[1], nz = n[2];
    if (kind === "wood") {
      for (let i = 0; i < 9; i++) this.spawn(T.chip, p[0], p[1], p[2], nx * 2 + (r() - 0.5) * 4, ny * 2 + r() * 3, nz * 2 + (r() - 0.5) * 4, 0.09, 0.07, 0.5 + r() * 0.3, 0xb5763a, 14);
      for (let i = 0; i < 3; i++) this.spawn(T.puff, p[0], p[1], p[2], nx + (r() - 0.5), ny + r(), nz + (r() - 0.5), 0.25, 0.7, 0.45, 0xc9a070, -1, 0.6);
    } else {
      const col = kind === "sand" ? 0xe0c088 : 0xd8c4a0;
      for (let i = 0; i < 6; i++) this.spawn(T.puff, p[0], p[1], p[2], nx * 1.5 + (r() - 0.5) * 1.6, ny * 1.5 + r() * 1.3, nz * 1.5 + (r() - 0.5) * 1.6, 0.3, 1.1, 0.55 + r() * 0.35, col, -0.5, 0.75);
      for (let i = 0; i < 4; i++) this.spawn(T.chip, p[0], p[1], p[2], nx * 3 + (r() - 0.5) * 3, ny * 3 + r() * 2, nz * 3 + (r() - 0.5) * 3, 0.06, 0.05, 0.4, 0x9c8460, 14);
    }
    if (withDecal && kind !== "sand") this.decal(p, n);
  }
  decal(p, n) {
    const d = this.decals[this.decalIdx++ % this.decals.length];
    d.material.color.setHex(0xffffff);
    d.material.opacity = 1;
    d.position.set(p[0] + n[0] * 0.02, p[1] + n[1] * 0.02, p[2] + n[2] * 0.02);
    this.tmp.set(p[0] + n[0], p[1] + n[1], p[2] + n[2]);
    d.lookAt(this.tmp);
    d.rotateZ(Math.random() * 6.28);
    d.scale.setScalar(0.8 + Math.random() * 0.5);
    d.visible = true;
  }

  blastMark(p, n, scale = 2.2) {
    const d = this.decals[this.decalIdx++ % this.decals.length];
    const nx = n[0] || 0, ny = n[1] ?? 1, nz = n[2] || 0;
    d.material.color.setHex(0x181410);
    d.material.opacity = 0.85;
    d.position.set(p[0] + nx * 0.03, p[1] + ny * 0.03, p[2] + nz * 0.03);
    this.tmp.set(p[0] + nx, p[1] + ny, p[2] + nz);
    d.lookAt(this.tmp);
    d.rotateZ(Math.random() * 6.28);
    d.scale.setScalar(scale * (0.9 + Math.random() * 0.25));
    d.visible = true;
    const T = this.tex, r = Math.random;
    for (let i = 0; i < 8; i++) {
      const sp = 3 + r() * 8;
      this.spawn(
        T.spark, p[0], p[1], p[2],
        nx * sp + (r() - 0.5) * 6, ny * sp + (r() - 0.2) * 5, nz * sp + (r() - 0.5) * 6,
        0.28, 0.05, 0.35 + r() * 0.25, 0xffaa33, 14, 1
      );
    }
  }

  // comic-style hit burst on a player: red for body, gold for headshot
  hitBurst(p, headshot) {
    const r = Math.random, T = this.tex;
    const n = headshot ? 18 : 10;
    const col = headshot ? 0xffd23a : 0xff3b30;
    for (let i = 0; i < n; i++) {
      const a = r() * 6.28, e = (r() - 0.2) * 2.4, sp = 2 + r() * (headshot ? 6 : 4);
      this.spawn(T.spark, p[0], p[1], p[2], Math.cos(a) * sp, e * sp * 0.6 + 1, Math.sin(a) * sp, headshot ? 0.32 : 0.24, 0.04, 0.35 + r() * 0.25, col, 9);
    }
    this.spawn(T.flash, p[0], p[1], p[2], 0, 0, 0, headshot ? 0.5 : 0.3, headshot ? 1.6 : 1.0, 0.16, headshot ? 0xffe46a : 0xff4a3a, 0, 1);
  }

  muzzle(pos) {
    const f = this.flashes.find((x) => x.t <= 0) || this.flashes[0];
    f.m.position.copy(pos); f.m.scale.setScalar(0.55 + Math.random() * 0.35); f.m.material.rotation = Math.random() * 6.28;
    f.m.visible = true; f.t = 0.06;
  }

  // Massive CS2 C4 bomb detonation (scaled for RPG / frag explosions)
  explosion(x, y, z, scale = 1) {
    const T = this.tex, r = Math.random;
    const cm = Math.max(0.4, scale);
    const n1 = Math.round(28 * cm), n2 = Math.round(36 * cm), n3 = Math.round(34 * cm);
    this.spawn(T.flash, x, y + 0.6 * scale, z, 0, 0, 0, 2.5 * scale, 16.0 * scale, 0.38, 0xfff0a0, 0, 1);
    for (let i = 0; i < n1; i++) {
      const a = r() * 6.28, sp = (4 + r() * 14) * scale, up = (2 + r() * 10) * scale;
      this.spawn(T.puff, x, y + 0.4 * scale, z, Math.cos(a) * sp, up, Math.sin(a) * sp, 1.4 * scale, 5.5 * scale, 1.1 + r() * 0.9, i % 2 ? 0xff7a1f : 0xffc83a, 3, 0.95);
    }
    for (let i = 0; i < n2; i++) {
      const a = r() * 6.28, sp = (2 + r() * 10) * scale, up = (3 + r() * 9) * scale;
      this.spawn(T.puff, x, y + 0.8 * scale, z, Math.cos(a) * sp, up, Math.sin(a) * sp, 1.8 * scale, 7.2 * scale, 2.0 + r() * 1.4, 0x2c2620, -0.4, 0.82);
    }
    for (let i = 0; i < n3; i++) {
      const a = r() * 6.28, sp = (8 + r() * 20) * scale, up = (5 + r() * 16) * scale;
      this.spawn(T.spark, x, y + 0.5 * scale, z, Math.cos(a) * sp, up, Math.sin(a) * sp, 0.55 * scale, 0.08 * scale, 0.8 + r() * 0.7, 0xffd23a, 18, 1);
    }
  }

  tracer(from, to, speed = 300, seg = 4) {
    const tr = this.tracers.find((t) => !t.active);
    if (!tr) return;
    tr.from.copy(from);
    tr.dir.copy(to).sub(from);
    tr.total = tr.dir.length();
    if (tr.total < 0.5) return;
    tr.dir.multiplyScalar(1 / tr.total);
    tr.head = 0; tr.speed = speed; tr.seg = seg; tr.active = true; tr.m.visible = true;
    tr.m.lookAt(this.tmp.copy(from).add(tr.dir));
  }

  update(dt) {
    for (const p of this.parts) {
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) { p.active = false; p.s.visible = false; continue; }
      const k = 1 - p.life / p.max;
      p.vy -= p.g * dt;
      p.s.position.x += p.vx * dt; p.s.position.y += p.vy * dt; p.s.position.z += p.vz * dt;
      if (p.g < 0) p.vy = Math.abs(p.vy) * 0.2 + 0.2; // floaty dust
      if (p.s.position.y < 0.03 && p.g > 0) { p.s.position.y = 0.03; p.vy = 0; p.vx *= 0.5; p.vz *= 0.5; }
      p.s.scale.setScalar(p.s0 + (p.s1 - p.s0) * k);
      p.m.opacity = p.o0 * (1 - k * k);
    }
    for (const t of this.tracers) {
      if (!t.active) continue;
      t.head += t.speed * dt;
      const tail = t.head - t.seg;
      if (tail >= t.total) { t.active = false; t.m.visible = false; continue; }
      const a = Math.max(0, tail), b = Math.min(t.total, t.head);
      const len = Math.max(0.05, b - a);
      t.m.position.copy(t.from).addScaledVector(t.dir, a + len / 2);
      t.m.scale.set(0.035, 0.035, len);
    }
    for (const f of this.flashes) {
      if (f.t > 0) { f.t -= dt; if (f.t <= 0) f.m.visible = false; }
    }
  }
}
