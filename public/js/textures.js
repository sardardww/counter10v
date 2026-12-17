// ============================================================================
//  textures.js - 100% procedural, hand-painted looking canvas textures.
//  Everything is drawn with the 2D canvas API: no external image files.
// ============================================================================

function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function canvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return [c, c.getContext("2d")];
}
function shade(hex, f) {
  const r = Math.max(0, Math.min(255, ((hex >> 16) & 255) * f)) | 0;
  const g = Math.max(0, Math.min(255, ((hex >> 8) & 255) * f)) | 0;
  const b = Math.max(0, Math.min(255, (hex & 255) * f)) | 0;
  return `rgb(${r},${g},${b})`;
}
// draw something at (x,y) and at wrapped copies so the texture tiles seamlessly
function wrapped(S, x, y, r, fn) {
  for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
    const px = x + ox * S, py = y + oy * S;
    if (px + r < 0 || px - r > S || py + r < 0 || py - r > S) continue;
    fn(px, py);
  }
}
function outlineRect(ctx, x, y, w, h, fill, line, lw) {
  ctx.fillStyle = fill; ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = line; ctx.lineWidth = lw; ctx.strokeRect(x + lw / 2, y + lw / 2, w - lw, h - lw);
}

export function createTextures(THREE) {
  const T = {};
  const make = (name, c, opts = {}) => {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    if (!opts.noRepeat) { t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping; }
    t.anisotropy = 4;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    T[name] = t;
    return t;
  };

  // ---- Sandstone brick wall ------------------------------------------------
  {
    const S = 256, [c, g] = canvas(S, S), R = rng(11);
    g.fillStyle = "#6b4a28"; g.fillRect(0, 0, S, S);
    const rows = 8, bh = S / rows, bw = 64;
    for (let r = 0; r < rows; r++) {
      const off = r % 2 ? bw / 2 : 0;
      for (let i = -1; i < S / bw + 1; i++) {
        const x = i * bw + off, y = r * bh;
        const base = 0xdcb67a, v = 0.86 + R() * 0.26;
        g.fillStyle = shade(base, v); g.fillRect(x + 2, y + 2, bw - 4, bh - 4);
        g.fillStyle = "rgba(255,240,200,0.45)"; g.fillRect(x + 2, y + 2, bw - 4, 4);        // painted highlight
        g.fillStyle = "rgba(90,50,10,0.28)"; g.fillRect(x + 2, y + bh - 7, bw - 4, 5);      // painted shadow
        for (let k = 0; k < 5; k++) { g.fillStyle = `rgba(110,70,30,${0.1 + R() * 0.12})`; g.fillRect(x + 4 + R() * (bw - 10), y + 6 + R() * (bh - 14), 2 + R() * 6, 2); }
      }
    }
    make("brick", c);
  }

  // ---- Cracked plaster -----------------------------------------------------
  {
    const S = 256, [c, g] = canvas(S, S), R = rng(23);
    g.fillStyle = "#ead1a0"; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 700; i++) { g.fillStyle = `rgba(${150 + R() * 60 | 0},${110 + R() * 50 | 0},60,${0.05 + R() * 0.1})`; g.fillRect(R() * S, R() * S, 2 + R() * 5, 2 + R() * 5); }
    for (let i = 0; i < 6; i++) {
      let x = 30 + R() * (S - 60), y = 30 + R() * (S - 60);
      g.strokeStyle = "#6b4a28"; g.lineWidth = 3; g.lineCap = "round"; g.beginPath(); g.moveTo(x, y);
      for (let k = 0; k < 6; k++) { x += (R() - 0.5) * 36; y += R() * 24; x = Math.max(8, Math.min(S - 8, x)); y = Math.min(S - 8, y); g.lineTo(x, y); }
      g.stroke();
    }
    g.strokeStyle = "#6b4a28"; g.lineWidth = 6; g.strokeRect(0, 0, S, S);
    make("plaster", c);
  }

  // ---- Sandy ground with pebbles & footprints --------------------------------
  {
    const S = 512, [c, g] = canvas(S, S), R = rng(5);
    g.fillStyle = "#e4c98e"; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 2600; i++) {
      const x = R() * S, y = R() * S, d = R() < 0.5;
      g.fillStyle = d ? `rgba(160,120,60,${0.08 + R() * 0.12})` : `rgba(255,245,210,${0.1 + R() * 0.15})`;
      wrapped(S, x, y, 4, (px, py) => g.fillRect(px, py, 2 + R() * 3, 2 + R() * 2));
    }
    for (let i = 0; i < 26; i++) { // wind ripples
      const x = R() * S, y = R() * S, w = 40 + R() * 70;
      g.strokeStyle = "rgba(170,125,60,0.28)"; g.lineWidth = 2;
      wrapped(S, x + w / 2, y, w, (px, py) => { g.beginPath(); g.arc(px, py + 30, w / 2, Math.PI * 1.15, Math.PI * 1.85); g.stroke(); });
    }
    for (let i = 0; i < 55; i++) { // pebbles
      const x = R() * S, y = R() * S, r = 2 + R() * 4;
      wrapped(S, x, y, r + 2, (px, py) => {
        g.fillStyle = "rgba(90,60,30,0.35)"; g.beginPath(); g.ellipse(px + 1, py + 2, r + 1, r * 0.7, 0, 0, 7); g.fill();
        g.fillStyle = shade(0xb09a78, 0.9 + R() * 0.3); g.strokeStyle = "#5a4020"; g.lineWidth = 1.5;
        g.beginPath(); g.ellipse(px, py, r, r * 0.75, 0, 0, 7); g.fill(); g.stroke();
      });
    }
    for (let i = 0; i < 5; i++) { // footprints (pairs of ovals)
      const x = R() * S, y = R() * S, a = R() * 6.28;
      for (let s = 0; s < 4; s++) {
        const fx = x + Math.cos(a) * s * 22 + Math.cos(a + 1.57) * (s % 2 ? 5 : -5);
        const fy = y + Math.sin(a) * s * 22 + Math.sin(a + 1.57) * (s % 2 ? 5 : -5);
        wrapped(S, fx, fy, 10, (px, py) => {
          g.fillStyle = "rgba(120,80,30,0.28)"; g.beginPath(); g.ellipse(px, py, 4, 7, a + 1.57, 0, 7); g.fill();
        });
      }
    }
    make("ground", c);
  }

  // ---- Wooden crate ------------------------------------------------------------
  {
    const S = 256, [c, g] = canvas(S, S), R = rng(7);
    const wood = "#bf8a4c", dark = "#4a2c12";
    g.fillStyle = dark; g.fillRect(0, 0, S, S);
    // inner planks
    for (let i = 0; i < 4; i++) {
      const y = 22 + i * 52;
      outlineRect(g, 22, y, S - 44, 48, shade(0xbf8a4c, 0.9 + R() * 0.2), dark, 3);
      g.strokeStyle = "rgba(90,50,15,0.35)"; g.lineWidth = 1.5;
      for (let k = 0; k < 4; k++) { g.beginPath(); g.moveTo(28, y + 8 + k * 10); g.lineTo(S - 28, y + 8 + k * 10 + (R() - 0.5) * 3); g.stroke(); }
    }
    // frame
    outlineRect(g, 0, 0, S, 22, wood, dark, 4); outlineRect(g, 0, S - 22, S, 22, wood, dark, 4);
    outlineRect(g, 0, 0, 22, S, wood, dark, 4); outlineRect(g, S - 22, 0, 22, S, wood, dark, 4);
    // diagonal brace
    g.save(); g.translate(S / 2, S / 2); g.rotate(Math.PI / 4);
    outlineRect(g, -S * 0.66, -14, S * 1.32, 28, "#d29a58", dark, 4);
    g.restore();
    // metal corners + rivets
    const mc = (x, y) => { outlineRect(g, x, y, 40, 40, "#8c9099", "#1c1d22", 4); g.fillStyle = "#d8dce2"; for (const [a, b] of [[8, 8], [28, 8], [8, 28], [28, 28]]) { g.beginPath(); g.arc(x + a, y + b, 3, 0, 7); g.fill(); } };
    mc(0, 0); mc(S - 40, 0); mc(0, S - 40); mc(S - 40, S - 40);
    g.strokeStyle = dark; g.lineWidth = 6; g.strokeRect(0, 0, S, S);
    make("crate", c);
  }

  // ---- Heavy wooden double doors with iron hinges ---------------------------------
  {
    const S = 256, [c, g] = canvas(S, S), R = rng(31);
    g.fillStyle = "#1e1008"; g.fillRect(0, 0, S, S);
    const pw = S / 6;
    for (let i = 0; i < 6; i++) {
      outlineRect(g, i * pw, 0, pw, S, shade(0x5a3418, 0.85 + R() * 0.3), "#1e1008", 4);
      g.strokeStyle = "rgba(20,8,0,0.35)"; g.lineWidth = 1.5;
      for (let k = 0; k < 5; k++) { g.beginPath(); g.moveTo(i * pw + 8 + k * 6, 6); g.lineTo(i * pw + 8 + k * 6 + (R() - 0.5) * 4, S - 6); g.stroke(); }
    }
    for (const y of [28, S - 52]) { // iron bands with hinge ends
      outlineRect(g, 0, y, S, 24, "#3b3d46", "#0a0a0d", 3);
      g.fillStyle = "#9aa0ac";
      for (let x = 14; x < S; x += 36) { g.beginPath(); g.arc(x, y + 12, 4, 0, 7); g.fill(); }
      g.fillStyle = "#0a0a0d"; g.beginPath(); g.moveTo(0, y + 12); g.lineTo(40, y + 4); g.lineTo(40, y + 20); g.fill();
    }
    outlineRect(g, S / 2 - 6, S / 2 - 8, 12, 40, "#3b3d46", "#0a0a0d", 3); // handle plate
    g.fillStyle = "#c9a14a"; g.beginPath(); g.arc(S / 2, S / 2 + 6, 5, 0, 7); g.fill();
    g.strokeStyle = "#1e1008"; g.lineWidth = 8; g.strokeRect(0, 0, S, S);
    make("door", c);
  }

  // ---- Stone blocks (ramps / platform sides) -----------------------------------------
  {
    const S = 256, [c, g] = canvas(S, S), R = rng(41);
    g.fillStyle = "#4b3d2e"; g.fillRect(0, 0, S, S);
    const rows = [[0, 80], [80, 96], [176, 80]];
    for (const [y, h] of rows) {
      let x = 0, k = 0;
      while (x < S) {
        const w = Math.min(S - x, 60 + R() * 60 | 0);
        g.fillStyle = shade(0xc2ad8a, 0.84 + R() * 0.3); g.fillRect(x + 3, y + 3, w - 6, h - 6);
        g.fillStyle = "rgba(255,245,220,0.4)"; g.fillRect(x + 3, y + 3, w - 6, 5);
        g.fillStyle = "rgba(60,40,20,0.22)"; g.fillRect(x + 3, y + h - 9, w - 6, 6);
        x += w; k++;
      }
    }
    make("stone", c);
  }

  // ---- Floor tiles (platform tops) --------------------------------------------------------
  {
    const S = 256, [c, g] = canvas(S, S), R = rng(53);
    g.fillStyle = "#6b5232"; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      g.fillStyle = shade(0xe2c993, 0.88 + R() * 0.24); g.fillRect(i * 64 + 3, j * 64 + 3, 58, 58);
      g.fillStyle = "rgba(255,248,225,0.35)"; g.fillRect(i * 64 + 3, j * 64 + 3, 58, 4);
      if (R() < 0.3) { g.strokeStyle = "rgba(90,60,20,0.5)"; g.lineWidth = 2; g.beginPath(); g.moveTo(i * 64 + 10, j * 64 + 12); g.lineTo(i * 64 + 30 + R() * 20, j * 64 + 30 + R() * 20); g.stroke(); }
    }
    make("tile", c);
  }

  // ---- Concrete tunnel walls ------------------------------------------------------------------
  {
    const S = 256, [c, g] = canvas(S, S), R = rng(67);
    g.fillStyle = "#3a3b42"; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
      g.fillStyle = shade(0xa3a39c, 0.9 + R() * 0.15); g.fillRect(i * 128 + 3, j * 128 + 3, 122, 122);
      g.fillStyle = "rgba(255,255,255,0.18)"; g.fillRect(i * 128 + 3, j * 128 + 3, 122, 5);
      for (let k = 0; k < 40; k++) { g.fillStyle = `rgba(60,60,55,${R() * 0.15})`; g.fillRect(i * 128 + 6 + R() * 110, j * 128 + 6 + R() * 110, 2 + R() * 8, 2 + R() * 8); }
      g.fillStyle = "#2b2c31"; for (const [a, b] of [[12, 12], [110, 12], [12, 110], [110, 110]]) { g.beginPath(); g.arc(i * 128 + a, j * 128 + b, 3.5, 0, 7); g.fill(); }
    }
    g.strokeStyle = "rgba(40,36,30,0.35)"; g.lineWidth = 8; // water stain
    g.beginPath(); g.moveTo(70, 3); g.lineTo(74, 80); g.stroke();
    make("concrete", c);
  }

  // ---- Bomb-site graffiti decals (transparent) ---------------------------------------------------
  const graffiti = (name, letter, arrow) => {
    const [c, g] = canvas(512, 256);
    g.clearRect(0, 0, 512, 256);
    g.lineJoin = "round"; g.lineCap = "round";
    // letter
    g.font = "900 230px 'Arial Black', Impact, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    const lx = arrow === "right" ? 170 : 170;
    g.lineWidth = 26; g.strokeStyle = "#111"; g.strokeText(letter, lx, 138);
    g.fillStyle = "#fff6d8"; g.fillText(letter, lx, 138);
    g.lineWidth = 6; g.strokeStyle = "#ff3b2f"; g.strokeText(letter, lx, 138);
    // arrow
    g.save(); g.translate(360, 128);
    if (arrow === "up") g.rotate(-Math.PI / 2);
    g.beginPath(); g.moveTo(-90, -22); g.lineTo(20, -22); g.lineTo(20, -62); g.lineTo(100, 0); g.lineTo(20, 62); g.lineTo(20, 22); g.lineTo(-90, 22); g.closePath();
    g.lineWidth = 16; g.strokeStyle = "#111"; g.stroke();
    g.fillStyle = "#ff3b2f"; g.fill();
    g.lineWidth = 4; g.strokeStyle = "#ffb09a"; g.stroke();
    g.restore();
    // paint drips
    g.fillStyle = "#ff3b2f";
    for (const x of [90, 150, 230, 330]) { g.fillRect(x, 232, 5, 14 + (x % 17)); g.beginPath(); g.arc(x + 2.5, 246 + (x % 17), 4, 0, 7); g.fill(); }
    make(name, c, { noRepeat: true });
  };
  graffiti("grafA", "A", "right");
  graffiti("grafB", "B", "up");

  // ---- Sky gradient ---------------------------------------------------------------------------------
  {
    const [c, g] = canvas(8, 512);
    const gr = g.createLinearGradient(0, 0, 0, 512);
    gr.addColorStop(0, "#2f7fe0"); gr.addColorStop(0.32, "#5aaef0"); gr.addColorStop(0.48, "#a9dcf7");
    gr.addColorStop(0.5, "#ffe9bd"); gr.addColorStop(0.58, "#ffd9a0"); gr.addColorStop(1, "#e8b878");
    g.fillStyle = gr; g.fillRect(0, 0, 8, 512);
    const t = make("sky", c, { noRepeat: true });
    t.generateMipmaps = false; t.minFilter = THREE.LinearFilter;
  }

  // ---- Sun disc glow ---------------------------------------------------------------------------------
  {
    const [c, g] = canvas(256, 256);
    const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    gr.addColorStop(0, "rgba(255,255,255,1)"); gr.addColorStop(0.28, "rgba(255,248,200,1)");
    gr.addColorStop(0.33, "rgba(255,220,110,0.7)"); gr.addColorStop(0.6, "rgba(255,200,90,0.25)"); gr.addColorStop(1, "rgba(255,200,90,0)");
    g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
    make("sun", c, { noRepeat: true });
  }

  // ---- VFX sprites -------------------------------------------------------------------------------------
  {
    const [c, g] = canvas(128, 128); // cartoon star-shaped muzzle flash
    g.translate(64, 64);
    const star = (r1, r2, n, fill, stroke, lw) => {
      g.beginPath();
      for (let i = 0; i < n * 2; i++) { const a = (i / (n * 2)) * Math.PI * 2, r = i % 2 ? r2 : r1; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
      g.closePath(); if (stroke) { g.lineWidth = lw; g.strokeStyle = stroke; g.stroke(); } g.fillStyle = fill; g.fill();
    };
    star(62, 24, 8, "#ff9a1f", "#c23b00", 4);
    star(44, 18, 8, "#ffd53a", null, 0);
    star(22, 12, 8, "#fff7c8", null, 0);
    make("flash", c, { noRepeat: true });
  }
  {
    const [c, g] = canvas(64, 64);
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, "rgba(255,255,255,0.95)"); gr.addColorStop(0.55, "rgba(255,255,255,0.55)"); gr.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    make("puff", c, { noRepeat: true });
  }
  {
    const [c, g] = canvas(64, 64);
    g.translate(32, 32); g.fillStyle = "#fff"; g.strokeStyle = "rgba(0,0,0,0.9)"; g.lineWidth = 3;
    g.beginPath();
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2, r = i % 2 ? 8 : 29; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
    g.closePath(); g.stroke(); g.fill();
    make("spark", c, { noRepeat: true });
  }
  {
    const [c, g] = canvas(32, 32);
    g.fillStyle = "#fff"; g.fillRect(2, 2, 28, 28); g.strokeStyle = "rgba(0,0,0,0.85)"; g.lineWidth = 4; g.strokeRect(2, 2, 28, 28);
    make("chip", c, { noRepeat: true });
  }
  {
    const [c, g] = canvas(64, 64);
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 30);
    gr.addColorStop(0, "rgba(10,6,2,0.95)"); gr.addColorStop(0.35, "rgba(25,15,5,0.85)"); gr.addColorStop(0.7, "rgba(60,40,20,0.35)"); gr.addColorStop(1, "rgba(60,40,20,0)");
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    g.strokeStyle = "rgba(20,10,0,0.5)"; g.lineWidth = 2;
    for (let i = 0; i < 7; i++) { const a = i * 0.9; g.beginPath(); g.moveTo(32 + Math.cos(a) * 7, 32 + Math.sin(a) * 7); g.lineTo(32 + Math.cos(a) * 22, 32 + Math.sin(a) * 22); g.stroke(); }
    make("hole", c, { noRepeat: true });
  }
  return T;
}
