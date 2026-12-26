// ============================================================================
//  audio.js - fully synthesized sound effects (Web Audio API), no audio files.
// ============================================================================

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.volume = 0.7;
    this.lastStep = 0;
  }

  init() {
    if (this.ctx) { if (this.ctx.state === "suspended") this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -12; this.comp.ratio.value = 6;
    this.master.connect(this.comp); this.comp.connect(ctx.destination);
    // noise buffer
    const len = ctx.sampleRate * 1.5;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    // echo bus (used by the AWP's booming report)
    this.echoIn = ctx.createGain();
    const delay = ctx.createDelay(1); delay.delayTime.value = 0.19;
    const fb = ctx.createGain(); fb.gain.value = 0.38;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 1400;
    this.echoIn.connect(delay); delay.connect(lp); lp.connect(fb); fb.connect(delay); lp.connect(this.master);
  }

  setVolume(v) {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  // ---- building blocks ---------------------------------------------------------
  _out(vol, pan, echo = 0) {
    const ctx = this.ctx;
    const g = ctx.createGain(); g.gain.value = vol;
    let node = g;
    if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan || 0)); g.connect(p); node = p; }
    node.connect(this.master);
    if (echo > 0) { const e = ctx.createGain(); e.gain.value = echo; node.connect(e); e.connect(this.echoIn); }
    return g;
  }
  _tone(dest, { type = "sine", f0, f1 = f0, dur = 0.1, vol = 1, delay = 0, attack = 0.002 }) {
    const ctx = this.ctx, t = ctx.currentTime + delay;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + 0.02);
  }
  _noise(dest, { dur = 0.1, vol = 1, ftype = "bandpass", f0 = 1000, f1 = f0, q = 1, delay = 0, attack = 0.002 }) {
    const ctx = this.ctx, t = ctx.currentTime + delay;
    const s = ctx.createBufferSource(); s.buffer = this.noiseBuf;
    s.loopStart = 0; s.loop = true;
    const f = ctx.createBiquadFilter(); f.type = ftype; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(dest);
    s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.02);
  }

  // ---- gunshots --------------------------------------------------------------------
  gun(weapon, vol = 1, pan = 0) {
    if (!this.ctx || vol < 0.01) return;
    const nowA = this.ctx.currentTime;
    this._g = (this._g || []).filter((x) => nowA - x < 0.1);
    if (this._g.length >= 10 && vol < 0.6) return;
    this._g.push(nowA);
    const echo = weapon === "awp" || weapon === "rpg" ? 0.55 : 0.12 * vol;
    const o = this._out(vol, pan, echo);
    switch (weapon) {
      case "ak47":
        this._tone(o, { type: "sine", f0: 170, f1: 48, dur: 0.14, vol: 1.0 });
        this._tone(o, { type: "square", f0: 420, f1: 110, dur: 0.05, vol: 0.28 });
        this._noise(o, { dur: 0.11, vol: 0.9, ftype: "bandpass", f0: 2200, f1: 900, q: 0.8 });
        this._noise(o, { dur: 0.03, vol: 0.7, ftype: "highpass", f0: 4000, q: 0.5 });
        break;
      case "m4a1":
        this._tone(o, { type: "triangle", f0: 230, f1: 70, dur: 0.1, vol: 0.9 });
        this._noise(o, { dur: 0.09, vol: 0.65, ftype: "lowpass", f0: 3000, f1: 700, q: 0.6 });
        this._noise(o, { dur: 0.025, vol: 0.4, ftype: "highpass", f0: 3500 });
        break;
      case "awp":
        this._tone(o, { type: "sine", f0: 95, f1: 26, dur: 0.6, vol: 1.3 });
        this._tone(o, { type: "sawtooth", f0: 260, f1: 50, dur: 0.18, vol: 0.4 });
        this._noise(o, { dur: 0.5, vol: 1.0, ftype: "lowpass", f0: 1600, f1: 200, q: 0.7 });
        this._noise(o, { dur: 0.06, vol: 1.0, ftype: "highpass", f0: 2800 });
        break;
      case "deagle":
        this._tone(o, { type: "sine", f0: 130, f1: 38, dur: 0.28, vol: 1.2 });
        this._tone(o, { type: "square", f0: 760, f1: 180, dur: 0.1, vol: 0.34 });
        this._tone(o, { type: "triangle", f0: 2100, f1: 900, dur: 0.14, vol: 0.14 });
        this._noise(o, { dur: 0.16, vol: 1.0, ftype: "bandpass", f0: 2600, f1: 700, q: 0.9 });
        break;
      case "xm1014":
        this._tone(o, { type: "sine", f0: 120, f1: 35, dur: 0.22, vol: 1.2 });
        this._noise(o, { dur: 0.2, vol: 1.0, ftype: "bandpass", f0: 1800, f1: 500, q: 0.7 });
        this._noise(o, { dur: 0.04, vol: 0.8, ftype: "highpass", f0: 3000 });
        break;
      case "rpg":
        this._tone(o, { type: "sawtooth", f0: 110, f1: 36, dur: 0.32, vol: 0.85 });
        this._noise(o, { dur: 0.14, vol: 1.0, ftype: "lowpass", f0: 1100, f1: 280, q: 0.7 });
        this._noise(o, { dur: 0.72, vol: 0.85, ftype: "bandpass", f0: 360, f1: 1600, q: 0.85, attack: 0.03, delay: 0.04 });
        break;
      case "frag":
        this._noise(o, { dur: 0.18, vol: 0.45, ftype: "bandpass", f0: 900, f1: 2400, q: 1.2, attack: 0.03 });
        this._tone(o, { type: "square", f0: 1400, f1: 700, dur: 0.03, vol: 0.3 });
        break;
      case "drone":
        this._tone(o, { type: "sine", f0: 150, f1: 58, dur: 0.16, vol: 0.7 });
        this._tone(o, { type: "triangle", f0: 920, f1: 1850, dur: 0.14, vol: 0.3, delay: 0.03 });
        this._noise(o, { dur: 0.28, vol: 0.55, ftype: "bandpass", f0: 600, f1: 2200, q: 1.4, attack: 0.04 });
        break;
      case "knife":
        this._noise(o, { dur: 0.2, vol: 0.55, ftype: "bandpass", f0: 500, f1: 2600, q: 1.6, attack: 0.07 });
        this._noise(o, { dur: 0.12, vol: 0.4, ftype: "bandpass", f0: 2600, f1: 600, q: 1.6, delay: 0.1 });
        break;
    }
  }
  grenadeBounce(vol = 0.4, pan = 0, kind = "stone") {
    if (!this.ctx || vol < 0.02) return;
    const t = this.ctx.currentTime;
    if (this._lastGB && t - this._lastGB < 0.07) return;
    this._lastGB = t;
    const o = this._out(Math.min(1, vol), pan);
    const pitch = kind === "sand" ? 0.72 : kind === "wood" ? 0.85 : 1.0;
    this._tone(o, { type: "triangle", f0: 2400 * pitch, f1: 1500 * pitch, dur: 0.055, vol: 0.45 });
    this._tone(o, { type: "square", f0: 3600 * pitch, f1: 2200 * pitch, dur: 0.028, vol: 0.18 });
    this._noise(o, { dur: 0.04, vol: 0.45, ftype: "bandpass", f0: 1200 * pitch, q: 1.1 });
  }
  knifeHit(vol = 1, pan = 0) {
    if (!this.ctx) return;
    const o = this._out(vol, pan);
    this._tone(o, { type: "triangle", f0: 220, f1: 80, dur: 0.1, vol: 0.9 });
    this._noise(o, { dur: 0.08, vol: 0.7, ftype: "highpass", f0: 1800 });
  }

  // ---- weapon handling ------------------------------------------------------------------
  click(vol = 0.5, delay = 0, f = 1700) {
    if (!this.ctx) return;
    const o = this._out(vol, 0);
    this._tone(o, { type: "square", f0: f, f1: f * 0.5, dur: 0.025, vol: 0.5, delay });
    this._noise(o, { dur: 0.03, vol: 0.5, ftype: "highpass", f0: 3500, delay });
  }
  dryFire() { this.click(0.55, 0, 1300); }
  reload(dur = 2) {
    this.click(0.5, dur * 0.12, 900);
    this.click(0.55, dur * 0.35, 1500);
    this.click(0.45, dur * 0.62, 1100);
    this.click(0.7, Math.max(0.1, dur - 0.1), 2000);
  }
  draw() { this.click(0.35, 0, 1000); this.click(0.3, 0.07, 1500); }

  // ---- hit feedback --------------------------------------------------------------------------
  hit(headshot) {
    if (!this.ctx) return;
    const o = this._out(headshot ? 1.0 : 0.7, 0);
    if (headshot) {
      this._tone(o, { type: "sine", f0: 2600, f1: 2500, dur: 0.22, vol: 0.7 });
      this._tone(o, { type: "sine", f0: 3900, f1: 3800, dur: 0.14, vol: 0.4 });
      this._tone(o, { type: "triangle", f0: 1300, f1: 1250, dur: 0.18, vol: 0.4 });
      this._noise(o, { dur: 0.03, vol: 0.5, ftype: "highpass", f0: 5000 });
    } else {
      this._tone(o, { type: "square", f0: 950, f1: 600, dur: 0.045, vol: 0.45 });
      this._noise(o, { dur: 0.04, vol: 0.3, ftype: "bandpass", f0: 1800, q: 1 });
    }
  }
  hurt() {
    if (!this.ctx) return;
    const o = this._out(0.9, 0);
    this._tone(o, { type: "sawtooth", f0: 190, f1: 70, dur: 0.22, vol: 0.5 });
    this._noise(o, { dur: 0.1, vol: 0.5, ftype: "lowpass", f0: 900 });
  }
  death() {
    if (!this.ctx) return;
    const o = this._out(0.9, 0);
    this._tone(o, { type: "sawtooth", f0: 260, f1: 40, dur: 0.7, vol: 0.5 });
    this._noise(o, { dur: 0.35, vol: 0.45, ftype: "lowpass", f0: 1200, f1: 150 });
  }

  // ---- movement ----------------------------------------------------------------------------------
  footstep(vol = 0.35, pan = 0) {
    if (!this.ctx) return;
    const o = this._out(vol, pan);
    this._noise(o, { dur: 0.1, vol: 0.9, ftype: "lowpass", f0: 900 + Math.random() * 300, f1: 260, q: 0.7 });
    this._noise(o, { dur: 0.05, vol: 0.5, ftype: "highpass", f0: 1800 + Math.random() * 800, delay: 0.015 });
  }
  jump() {
    if (!this.ctx) return;
    const o = this._out(0.3, 0);
    this._noise(o, { dur: 0.08, vol: 0.5, ftype: "lowpass", f0: 700, f1: 300 });
  }
  land(power = 1) {
    if (!this.ctx) return;
    const o = this._out(Math.min(1, 0.4 + power * 0.1), 0);
    this._tone(o, { type: "sine", f0: 110, f1: 40, dur: 0.16, vol: 0.9 });
    this._noise(o, { dur: 0.12, vol: 0.7, ftype: "lowpass", f0: 800, f1: 200 });
  }

  // ---- UI / streaks -----------------------------------------------------------------------------------
  uiClick() {
    if (!this.ctx) return;
    const o = this._out(0.35, 0);
    this._tone(o, { type: "square", f0: 900, f1: 1500, dur: 0.05, vol: 0.4 });
  }
  uiHover() {
    if (!this.ctx) return;
    const o = this._out(0.15, 0);
    this._tone(o, { type: "sine", f0: 1400, f1: 1500, dur: 0.04, vol: 0.4 });
  }
  chime(kind) {
    if (!this.ctx) return;
    const seqs = {
      kill: [880, 1175], double: [660, 880, 1100], triple: [660, 880, 1100, 1320],
      headshot: [1320, 1760], rampage: [523, 659, 784, 1047, 1319], unstoppable: [392, 523, 659, 784, 1047, 1568], spawn: [440, 660],
    };
    const seq = seqs[kind] || seqs.kill;
    const o = this._out(0.5, 0);
    seq.forEach((f, i) => {
      this._tone(o, { type: "triangle", f0: f, f1: f, dur: 0.28, vol: 0.55, delay: i * 0.085, attack: 0.01 });
      this._tone(o, { type: "sine", f0: f * 2, f1: f * 2, dur: 0.2, vol: 0.18, delay: i * 0.085, attack: 0.01 });
    });
  }
  chat() {
    if (!this.ctx) return;
    const o = this._out(0.25, 0);
    this._tone(o, { type: "sine", f0: 1100, f1: 1100, dur: 0.07, vol: 0.5 });
    this._tone(o, { type: "sine", f0: 1500, f1: 1500, dur: 0.09, vol: 0.5, delay: 0.07 });
  }
  zoom() {
    if (!this.ctx) return;
    const o = this._out(0.3, 0);
    this._noise(o, { dur: 0.1, vol: 0.5, ftype: "bandpass", f0: 1500, f1: 900, q: 2 });
    this._tone(o, { type: "square", f0: 600, f1: 300, dur: 0.03, vol: 0.3 });
  }

  // ---- CS2 Bomb & Voice Radio SFX ---------------------------------------------------
  bombBeep(vol = 0.6, pan = 0, urgent = 0) {
    if (!this.ctx || vol < 0.01) return;
    const o = this._out(vol, pan, 0.08);
    const f = 2780 + urgent * 420;
    this._tone(o, { type: "sine", f0: f, f1: f, dur: 0.075, vol: 0.85, attack: 0.003 });
    this._tone(o, { type: "square", f0: f * 0.5, f1: f * 0.5, dur: 0.05, vol: 0.18, attack: 0.003 });
  }
  bombKeypad(step = 0, vol = 0.45, pan = 0) {
    if (!this.ctx || vol < 0.01) return;
    const freqs = [1209, 1336, 1477, 1336, 1477, 1336, 1633];
    const f = freqs[step % freqs.length];
    const o = this._out(vol, pan);
    this._tone(o, { type: "sine", f0: f, f1: f, dur: 0.06, vol: 0.65 });
    this._tone(o, { type: "triangle", f0: 770, f1: 770, dur: 0.06, vol: 0.35 });
  }
  bombPlanted() {
    if (!this.ctx) return;
    const o = this._out(0.75, 0, 0.25);
    [440, 415, 392, 349].forEach((f, i) => {
      this._tone(o, { type: "sawtooth", f0: f, f1: f * 0.98, dur: 0.24, vol: 0.45, delay: i * 0.16, attack: 0.01 });
    });
    this._tone(o, { type: "sine", f0: 2780, f1: 2780, dur: 0.12, vol: 0.7, delay: 0.02 });
    this._tone(o, { type: "sine", f0: 2780, f1: 2780, dur: 0.12, vol: 0.7, delay: 0.22 });
  }
  defuseSound(vol = 0.55, pan = 0) {
    if (!this.ctx || vol < 0.01) return;
    const o = this._out(vol, pan);
    this._tone(o, { type: "square", f0: 1900, f1: 2400, dur: 0.06, vol: 0.5 });
    this._tone(o, { type: "sine", f0: 2400, f1: 1800, dur: 0.09, vol: 0.45, delay: 0.07 });
    this._noise(o, { dur: 0.05, vol: 0.5, ftype: "highpass", f0: 3200 });
  }
  bombDefused() {
    if (!this.ctx) return;
    const o = this._out(0.7, 0, 0.2);
    [523, 659, 784, 1047].forEach((f, i) => {
      this._tone(o, { type: "triangle", f0: f, f1: f, dur: 0.34, vol: 0.6, delay: i * 0.1, attack: 0.01 });
      this._tone(o, { type: "sine", f0: f * 1.5, f1: f * 1.5, dur: 0.24, vol: 0.22, delay: i * 0.1, attack: 0.01 });
    });
  }
  bombExplode(vol = 1.0, pan = 0) {
    if (!this.ctx) return;
    const o = this._out(Math.max(0.35, vol), pan, 0.65);
    this._tone(o, { type: "sine", f0: 95, f1: 18, dur: 1.4, vol: 1.4, attack: 0.004 });
    this._tone(o, { type: "sawtooth", f0: 180, f1: 28, dur: 0.75, vol: 0.7, attack: 0.004 });
    this._noise(o, { dur: 1.35, vol: 1.2, ftype: "lowpass", f0: 1400, f1: 120, q: 0.8 });
    this._noise(o, { dur: 0.45, vol: 0.9, ftype: "bandpass", f0: 2400, f1: 500, q: 0.7 });
  }
  ptt(on) {
    if (!this.ctx) return;
    const o = this._out(0.22, 0);
    this._tone(o, { type: "sine", f0: on ? 1250 : 950, f1: on ? 1650 : 720, dur: 0.045, vol: 0.5 });
  }
  updateDroneHum(active, vol = 0, pan = 0, pitchMul = 1) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (!this._droneNode) {
      if (!active || vol < 0.01) return;
      const o1 = this.ctx.createOscillator();
      const o2 = this.ctx.createOscillator();
      const bp = this.ctx.createBiquadFilter();
      const g = this.ctx.createGain();
      const p = this.ctx.createStereoPanner ? this.ctx.createStereoPanner() : null;
      o1.type = "sawtooth"; o1.frequency.value = 148;
      o2.type = "triangle"; o2.frequency.value = 296;
      bp.type = "bandpass"; bp.frequency.value = 620; bp.Q.value = 1.6;
      g.gain.value = 0.0001;
      o1.connect(bp); o2.connect(bp); bp.connect(g);
      if (p) { g.connect(p); p.connect(this.master); }
      else { g.connect(this.master); }
      o1.start(); o2.start();
      this._droneNode = { o1, o2, bp, g, p };
    }
    const d = this._droneNode;
    if (active && vol >= 0.01) {
      const pm = Math.max(0.65, Math.min(1.65, pitchMul));
      d.o1.frequency.setTargetAtTime(148 * pm, t, 0.06);
      d.o2.frequency.setTargetAtTime(296 * pm, t, 0.06);
      d.bp.frequency.setTargetAtTime(520 + 280 * pm, t, 0.06);
      if (d.p) d.p.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan || 0)), t, 0.05);
      d.g.gain.setTargetAtTime(Math.min(0.32, vol * 0.28), t, 0.06);
    } else {
      d.g.gain.setTargetAtTime(0.0001, t, 0.08);
    }
  }
  droneStatic() {
    if (!this.ctx) return;
    const o = this._out(0.55, 0);
    this._noise(o, { dur: 0.14, vol: 0.85, ftype: "bandpass", f0: 2100, f1: 750, q: 0.7 });
  }

  // distance based volume + stereo pan for a world sound
  spatial(listener, yaw, sx, sy, sz, ref = 14) {
    const dx = sx - listener.x, dy = sy - listener.y, dz = sz - listener.z;
    const d = Math.hypot(dx, dy, dz);
    const vol = Math.max(0, 1 / (1 + Math.pow(d / ref, 1.6))) * (d > 150 ? 0 : 1);
    // listener right vector for yaw (forward = (-sin, -cos))
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const pan = d > 0.01 ? (dx * rx + dz * rz) / d : 0;
    return { vol, pan };
  }
}
