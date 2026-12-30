'use strict';

// ---------- constants ----------
const COLS = 160, ROWS = 100;
const DX = [0, 1, 0, -1], DY = [-1, 0, 1, 0]; // up, right, down, left
const BASE_SPEED = 28;          // cells per second
const TICK = 1 / 120;           // fixed simulation step (s)
const MAX_MULT = 1.75;          // top speed from riding trails
const BOOST_MULT = 1.6;
const BOOST_TIME = 1.1;
const COLORS = ['#26e8ff', '#ff8a1f', '#ff3fd2', '#9dff3a', '#ffe23f', '#9b6bff', '#ff4b4b', '#3fffb2'];
const BOT_NAMES = ['Ember', 'Rose', 'Volt', 'Sol', 'Iris', 'Rook', 'Mint'];
const DIFF = {
  easy:   { depth: 40,  look: 8,  noise: 0.3,  err: 0.004, grind: 0, boost: false },
  medium: { depth: 160, look: 18, noise: 0.12, err: 0.001, grind: 1, boost: true },
  hard:   { depth: 450, look: 36, noise: 0.02, err: 0,     grind: 3, boost: true },
};

// ---------- canvas ----------
const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const trail = document.createElement('canvas');
const tctx = trail.getContext('2d');
const glow = document.createElement('canvas');
glow.width = COLS * 2; glow.height = ROWS * 2;
const gctx = glow.getContext('2d');

// ---------- state ----------
const grid = new Uint8Array(COLS * ROWS);   // 0 = empty, else owner id + 1
const stamp = new Int32Array(COLS * ROWS);  // owner's step count when the cell was laid
let players = [];
let particles = [];
let state = 'menu';   // menu | countdown | play | roundover | matchover | paused
let pausedFrom = null;
let mode = null;
let timer = 0;
let banner = '', bannerColor = '#fff';
let cs = 6, ox = 0, oy = 0, dpr = 1;
let simAcc = 0, lastT = 0, shake = 0;

const idx = (x, y) => y * COLS + x;
const inBounds = (x, y) => x >= 0 && y >= 0 && x < COLS && y < ROWS;
const free = (x, y) => inBounds(x, y) && grid[idx(x, y)] === 0;

// ---------- audio (tiny synth, no assets) ----------
let actx = null;
function audio() {
  if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { actx = null; } }
  if (actx && actx.state === 'suspended') actx.resume();
  return actx;
}
function beep(freq, dur, type = 'square', vol = 0.06, slide = 0) {
  const a = audio(); if (!a) return;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, a.currentTime);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), a.currentTime + dur);
  g.gain.setValueAtTime(vol, a.currentTime);
  g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + dur);
  o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime + dur);
}
function crashSound() {
  const a = audio(); if (!a) return;
  const len = a.sampleRate * 0.4, buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2);
  const s = a.createBufferSource(), g = a.createGain(), f = a.createBiquadFilter();
  f.type = 'lowpass'; f.frequency.value = 1400; g.gain.value = 0.18;
  s.buffer = buf; s.connect(f).connect(g).connect(a.destination); s.start();
}

// ---------- layout ----------
function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth, h = window.innerHeight;
  canvas.width = Math.floor(w * dpr); canvas.height = Math.floor(h * dpr);
  canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
  const top = 44 * dpr, pad = 14 * dpr;
  cs = Math.max(2, Math.floor(Math.min((canvas.width - pad * 2) / COLS, (canvas.height - top - pad * 2) / ROWS)));
  ox = Math.floor((canvas.width - COLS * cs) / 2);
  oy = Math.floor(top + (canvas.height - top - ROWS * cs) / 2);
  trail.width = COLS * cs; trail.height = ROWS * cs;
  redrawTrails();
}
window.addEventListener('resize', resize);

function paintCell(x, y, color) {
  tctx.fillStyle = color;
  tctx.fillRect(x * cs, y * cs, cs, cs);
}
function redrawTrails() {
  tctx.clearRect(0, 0, trail.width, trail.height);
  for (let i = 0; i < grid.length; i++) {
    const o = grid[i];
    if (o && players[o - 1]) paintCell(i % COLS, (i / COLS) | 0, players[o - 1].color);
  }
}

// ---------- players ----------
function makePlayer(id, kind, ctrl, name) {
  return { id, kind, ctrl, name, color: COLORS[id], score: 0 };
}

function resetPlayer(p, n, i, rot) {
  const a = rot + (i / n) * Math.PI * 2;
  p.x = Math.round(COLS / 2 + Math.cos(a) * COLS * 0.36);
  p.y = Math.round(ROWS / 2 + Math.sin(a) * ROWS * 0.36);
  const tx = -Math.sin(a), ty = Math.cos(a); // ride the tangent so nobody starts head-on
  p.dir = Math.abs(tx) > Math.abs(ty) ? (tx > 0 ? 1 : 3) : (ty > 0 ? 2 : 0);
  p.queue = []; p.alive = true; p.acc = 0; p.mult = 1; p.charge = 0;
  p.boost = 0; p.steps = 0; p.grind = 0;
  occupy(p, p.x, p.y);
}

function occupy(p, x, y) {
  const k = idx(x, y);
  grid[k] = p.id + 1; stamp[k] = p.steps;
  paintCell(x, y, p.color);
}

function turn(p, d) {
  if (!p.alive) return;
  const last = p.queue.length ? p.queue[p.queue.length - 1] : p.dir;
  if (d === last || d === (last + 2) % 4) return;
  if (p.queue.length < 3) p.queue.push(d);
}

function tryBoost(p) {
  if (!p.alive || state !== 'play' || p.charge < 1) return;
  p.charge = 0; p.boost = BOOST_TIME;
  beep(220, 0.35, 'sawtooth', 0.05, 500);
}

// how much trail is around a cell (excluding your own freshly laid trail)
function grindAt(p, cx, cy, othersOnly = false) {
  let g = 0;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    if (!dx && !dy) continue;
    const x = cx + dx, y = cy + dy;
    if (!inBounds(x, y)) continue;
    const k = idx(x, y), o = grid[k];
    if (!o) continue;
    if (o === p.id + 1 && (othersOnly || p.steps - stamp[k] < 12)) continue;
    g += Math.max(Math.abs(dx), Math.abs(dy)) === 1 ? 1 : 0.45;
  }
  return g;
}

function kill(p) {
  p.alive = false;
  const px = (p.x + 0.5) * cs, py = (p.y + 0.5) * cs;
  for (let i = 0; i < 46; i++) {
    const a = Math.random() * Math.PI * 2, s = (40 + Math.random() * 220) * dpr;
    particles.push({ x: px, y: py, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.5 + Math.random() * 0.6, max: 1.1, color: p.color });
  }
  shake = 10;
}

// ---------- bots ----------
const seen = new Int32Array(COLS * ROWS);
const bfsQ = new Int32Array(COLS * ROWS);
let seenGen = 0;
function reach(sx, sy, limit) {
  seenGen++;
  let h = 0, t = 0;
  const s = idx(sx, sy);
  bfsQ[t++] = s; seen[s] = seenGen;
  while (h < t && t < limit) {
    const k = bfsQ[h++], x = k % COLS, y = (k / COLS) | 0;
    for (let d = 0; d < 4; d++) {
      const nx = x + DX[d], ny = y + DY[d];
      if (!inBounds(nx, ny)) continue;
      const nk = idx(nx, ny);
      if (grid[nk] || seen[nk] === seenGen) continue;
      seen[nk] = seenGen; bfsQ[t++] = nk;
    }
  }
  return t;
}

function botThink(p) {
  const D = DIFF[mode.difficulty];
  const options = [p.dir, (p.dir + 1) % 4, (p.dir + 3) % 4];
  let best = -1, bestScore = -Infinity, bestRun = 0;
  for (const d of options) {
    const nx = p.x + DX[d], ny = p.y + DY[d];
    if (!free(nx, ny)) continue;
    let run = 0, x = nx, y = ny;
    while (run < D.look && free(x + DX[d], y + DY[d])) { x += DX[d]; y += DY[d]; run++; }
    let s = run * 2 + reach(nx, ny, D.depth);
    for (const q of players) {
      if (q === p || !q.alive) continue;
      const md = Math.abs(q.x + DX[q.dir] - nx) + Math.abs(q.y + DY[q.dir] - ny);
      if (md === 0) s -= 400; else if (md === 1) s -= 30;
    }
    if (D.grind) s += Math.min(grindAt(p, nx, ny, true), 6) * D.grind;
    if (d === p.dir) s += 14; // keep going straight unless a turn is clearly better
    s += (Math.random() - 0.5) * 2 * D.noise * 40;
    if (s > bestScore) { bestScore = s; best = d; bestRun = run; }
  }
  if (best < 0) return; // boxed in
  if (D.err && Math.random() < D.err) best = options[(Math.random() * 3) | 0];
  p.dir = best;
  if (D.boost && p.charge >= 1 && bestRun > 22) tryBoost(p);
}

// ---------- simulation ----------
function simTick() {
  const movers = [];
  for (const p of players) {
    if (!p.alive) continue;
    if (p.grind > 0) {
      p.mult = Math.min(MAX_MULT, p.mult + TICK * (0.15 + 0.06 * p.grind));
      p.charge = Math.min(1, p.charge + TICK * (0.1 + 0.045 * p.grind));
    } else {
      p.mult = Math.max(1, p.mult - TICK * 0.45);
    }
    if (p.boost > 0) p.boost -= TICK;
    p.acc += BASE_SPEED * p.mult * (p.boost > 0 ? BOOST_MULT : 1) * TICK;
    if (p.acc >= 1) {
      p.acc -= 1;
      if (p.kind === 'bot') botThink(p);
      else if (p.queue.length) p.dir = p.queue.shift();
      p.nx = p.x + DX[p.dir]; p.ny = p.y + DY[p.dir];
      movers.push(p);
    }
  }
  const dead = new Set();
  for (const p of movers) if (!free(p.nx, p.ny)) dead.add(p);
  for (let i = 0; i < movers.length; i++)
    for (let j = i + 1; j < movers.length; j++) {
      const a = movers[i], b = movers[j];
      if (a.nx === b.nx && a.ny === b.ny) { dead.add(a); dead.add(b); }
    }
  for (const p of movers) {
    if (dead.has(p)) continue;
    p.x = p.nx; p.y = p.ny; p.steps++;
    occupy(p, p.x, p.y);
    p.grind = grindAt(p, p.x, p.y);
  }
  if (dead.size) {
    for (const p of dead) kill(p);
    // derezzed trails vanish, opening space back up
    for (let i = 0; i < grid.length; i++) if (grid[i] && !players[grid[i] - 1].alive) grid[i] = 0;
    redrawTrails();
    crashSound();
  }
}

function checkRound() {
  const alive = players.filter(p => p.alive);
  if (alive.length > 1) return;
  if (alive.length === 1) {
    const w = alive[0];
    w.score++;
    banner = `${w.name} ${w.name === 'You' ? 'take' : 'takes'} the round`;
    bannerColor = w.color;
  } else {
    banner = 'Draw'; bannerColor = '#e9fdff';
  }
  const champ = players.find(p => p.score >= mode.target);
  state = 'roundover';
  timer = champ ? 1.6 : 2.4;
  mode.champ = champ || null;
  beep(alive.length ? 660 : 200, 0.3, 'triangle', 0.08);
}

// ---------- flow ----------
function startMatch(type) {
  audio();
  const difficulty = document.getElementById('difficulty').value;
  const nb = +document.getElementById('botcount').value;
  mode = { type, difficulty, target: type === 'ffa' ? 5 : 3 };
  players = [];
  if (type === 'local') {
    players.push(makePlayer(0, 'human', 'p1', 'P1'));
    players.push(makePlayer(1, 'human', 'p2', 'P2'));
  } else {
    players.push(makePlayer(0, 'human', 'solo', 'You'));
    const n = type === 'duel' ? 1 : nb;
    for (let i = 1; i <= n; i++) players.push(makePlayer(i, 'bot', null, BOT_NAMES[i - 1]));
  }
  show('menu', false); show('over', false);
  startRound();
}

function startRound() {
  grid.fill(0);
  tctx.clearRect(0, 0, trail.width, trail.height);
  particles = [];
  const rot = Math.floor(Math.random() * 4) * Math.PI / 2;
  players.forEach((p, i) => resetPlayer(p, players.length, i, rot));
  state = 'countdown'; timer = 3; simAcc = 0; banner = '';
  beep(440, 0.12);
}

function endMatch() {
  state = 'matchover';
  const c = mode.champ;
  const title = document.getElementById('overTitle');
  title.textContent = c.name === 'You' ? 'You win' : `${c.name} wins`;
  title.style.color = c.color;
  document.getElementById('overBody').innerHTML = [...players]
    .sort((a, b) => b.score - a.score)
    .map(p => `<div><span style="color:${p.color}">■</span> ${p.name} — ${p.score}</div>`).join('');
  show('over', true);
}

function toMenu() {
  state = 'menu'; players = []; grid.fill(0); redrawTrails();
  show('over', false); show('pause', false); show('menu', true);
}

function togglePause() {
  if (state === 'paused') { state = pausedFrom; show('pause', false); lastT = performance.now(); }
  else if (state === 'play' || state === 'countdown' || state === 'roundover') {
    pausedFrom = state; state = 'paused'; show('pause', true);
  }
}

function show(id, on) { document.getElementById(id).classList.toggle('show', on); }

function update(dt) {
  for (const q of particles) { q.x += q.vx * dt; q.y += q.vy * dt; q.vx *= 0.94; q.vy *= 0.94; q.life -= dt; }
  particles = particles.filter(q => q.life > 0);
  shake = Math.max(0, shake - dt * 30);

  if (state === 'countdown') {
    const before = Math.ceil(timer);
    timer -= dt;
    if (Math.ceil(timer) !== before && timer > 0) beep(440, 0.12);
    if (timer <= 0) { state = 'play'; simAcc = 0; beep(880, 0.25); }
  } else if (state === 'play') {
    const human = players.find(p => p.kind === 'human');
    const speed = mode.type === 'ffa' && !human.alive ? 2.5 : 1; // fast-forward once you're out
    simAcc += dt * speed;
    while (simAcc >= TICK && state === 'play') { simAcc -= TICK; simTick(); checkRound(); }
  } else if (state === 'roundover') {
    timer -= dt;
    if (timer <= 0) { if (mode.champ) endMatch(); else startRound(); }
  }
}

// ---------- rendering ----------
function draw() {
  const W = COLS * cs, H = ROWS * cs;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#04060c';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (state === 'menu') { drawAttract(); return; }

  const sx = shake ? (Math.random() - 0.5) * shake * dpr : 0;
  const sy = shake ? (Math.random() - 0.5) * shake * dpr : 0;
  ctx.translate(ox + sx, oy + sy);

  // floor + grid
  ctx.fillStyle = '#060b17';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(60, 140, 220, 0.10)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= COLS; x += 8) { ctx.moveTo(x * cs + 0.5, 0); ctx.lineTo(x * cs + 0.5, H); }
  for (let y = 0; y <= ROWS; y += 8) { ctx.moveTo(0, y * cs + 0.5); ctx.lineTo(W, y * cs + 0.5); }
  ctx.stroke();

  // glow: downscale + blur the trail layer, add it back
  gctx.clearRect(0, 0, glow.width, glow.height);
  gctx.filter = 'blur(2px)';
  gctx.drawImage(trail, 0, 0, glow.width, glow.height);
  gctx.filter = 'none';
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.imageSmoothingEnabled = true;
  ctx.globalAlpha = 0.9;
  ctx.drawImage(glow, -cs * 2, -cs * 2, W + cs * 4, H + cs * 4);
  ctx.restore();
  ctx.drawImage(trail, 0, 0);

  // arena wall
  ctx.save();
  ctx.strokeStyle = '#5fd0ff'; ctx.shadowColor = '#26e8ff'; ctx.shadowBlur = 14 * dpr;
  ctx.lineWidth = 2 * dpr;
  ctx.strokeRect(-dpr * 2, -dpr * 2, W + dpr * 4, H + dpr * 4);
  ctx.restore();

  // heads, with a lead segment interpolated toward the next cell
  for (const p of players) {
    if (!p.alive) continue;
    const f = state === 'play' ? Math.min(p.acc, 1) : 0;
    const hx = (p.x + DX[p.dir] * f) * cs, hy = (p.y + DY[p.dir] * f) * cs;
    ctx.fillStyle = p.color;
    ctx.fillRect(Math.min(p.x * cs, hx), Math.min(p.y * cs, hy), Math.abs(hx - p.x * cs) + cs, Math.abs(hy - p.y * cs) + cs);
    ctx.save();
    ctx.shadowColor = p.color; ctx.shadowBlur = (p.boost > 0 ? 30 : 16) * dpr;
    ctx.fillStyle = '#ffffff';
    const r = cs * (p.boost > 0 ? 1.1 : 0.8);
    ctx.fillRect(hx + cs / 2 - r, hy + cs / 2 - r, r * 2, r * 2);
    ctx.restore();
  }

  // particles
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const q of particles) {
    ctx.globalAlpha = Math.max(0, q.life / q.max);
    ctx.fillStyle = q.color;
    ctx.fillRect(q.x - cs * 0.4, q.y - cs * 0.4, cs * 0.8, cs * 0.8);
  }
  ctx.restore();

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  drawHud();

  // center text
  let big = '', color = '#e9fdff';
  if (state === 'countdown') big = String(Math.ceil(timer));
  else if (state === 'roundover') { big = banner; color = bannerColor; }
  if (big) {
    ctx.save();
    ctx.font = `800 ${Math.round((big.length > 3 ? 34 : 72) * dpr)}px "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = color; ctx.shadowColor = color; ctx.shadowBlur = 24 * dpr;
    ctx.fillText(big.toUpperCase(), canvas.width / 2, oy + H / 2);
    ctx.restore();
  }
}

function drawHud() {
  const y = oy - 22 * dpr;
  ctx.save();
  ctx.font = `600 ${Math.round(14 * dpr)}px "Segoe UI", system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  let x = ox;
  for (const p of players) {
    ctx.globalAlpha = p.alive ? 1 : 0.4;
    ctx.fillStyle = p.color;
    ctx.fillRect(x, y - 5 * dpr, 10 * dpr, 10 * dpr);
    ctx.fillStyle = '#d8f6ff';
    const label = `${p.name} ${p.score}`;
    ctx.fillText(label, x + 15 * dpr, y);
    x += ctx.measureText(label).width + 34 * dpr;
  }
  ctx.globalAlpha = 1;

  // boost meters for humans, right-aligned
  let rx = ox + COLS * cs;
  for (const p of players.filter(q => q.kind === 'human').reverse()) {
    const bw = 120 * dpr, bh = 8 * dpr;
    rx -= bw;
    ctx.strokeStyle = 'rgba(216, 246, 255, 0.4)';
    ctx.lineWidth = dpr;
    ctx.strokeRect(rx, y - bh / 2, bw, bh);
    const full = p.charge >= 1;
    ctx.fillStyle = full ? '#ffe23f' : p.color;
    if (full) { ctx.shadowColor = '#ffe23f'; ctx.shadowBlur = 12 * dpr; }
    ctx.fillRect(rx, y - bh / 2, bw * (p.boost > 0 ? p.boost / BOOST_TIME : p.charge), bh);
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#8cc6da';
    ctx.textAlign = 'right';
    const spd = `×${p.mult.toFixed(2)}`;
    ctx.fillText(spd, rx - 8 * dpr, y);
    rx -= ctx.measureText(spd).width + 30 * dpr;
    ctx.textAlign = 'left';
  }
  ctx.restore();
}

// drifting light trails behind the menu
const attract = Array.from({ length: 6 }, (_, i) => ({ c: COLORS[i], pts: [], x: Math.random(), y: Math.random(), d: (Math.random() * 4) | 0, t: 0 }));
function drawAttract() {
  const w = canvas.width, h = canvas.height, step = 6 * dpr;
  for (const a of attract) {
    a.t -= 1;
    if (a.t <= 0) { a.d = (a.d + (Math.random() < 0.5 ? 1 : 3)) % 4; a.t = 20 + Math.random() * 80; }
    a.x += DX[a.d] * step / w; a.y += DY[a.d] * step / h;
    if (a.x < 0 || a.x > 1 || a.y < 0 || a.y > 1) { a.x = Math.random(); a.y = Math.random(); a.pts = []; }
    a.pts.push([a.x * w, a.y * h]);
    if (a.pts.length > 140) a.pts.shift();
    ctx.save();
    ctx.strokeStyle = a.c; ctx.shadowColor = a.c; ctx.shadowBlur = 12 * dpr;
    ctx.lineWidth = 3 * dpr; ctx.globalAlpha = 0.55;
    ctx.beginPath();
    a.pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    ctx.stroke();
    ctx.restore();
  }
}

function frame(t) {
  const dt = Math.min(0.05, (t - lastT) / 1000 || 0);
  lastT = t;
  if (state !== 'paused') update(dt);
  draw();
  requestAnimationFrame(frame);
}

// ---------- input ----------
const KEYDIR = { KeyW: 0, KeyD: 1, KeyS: 2, KeyA: 3, ArrowUp: 0, ArrowRight: 1, ArrowDown: 2, ArrowLeft: 3 };
window.addEventListener('keydown', e => {
  if (e.code === 'Escape') { togglePause(); return; }
  if (state === 'menu' || state === 'matchover' || state === 'paused') return;
  if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
  for (const p of players) {
    if (p.kind !== 'human') continue;
    const wasd = e.code === 'KeyW' || e.code === 'KeyA' || e.code === 'KeyS' || e.code === 'KeyD';
    const arrow = e.code.startsWith('Arrow');
    if (p.ctrl === 'solo') {
      if (wasd || arrow) turn(p, KEYDIR[e.code]);
      if (e.code === 'Space') tryBoost(p);
    } else if (p.ctrl === 'p1') {
      if (wasd) turn(p, KEYDIR[e.code]);
      if (e.code === 'ShiftLeft' || e.code === 'KeyQ') tryBoost(p);
    } else if (p.ctrl === 'p2') {
      if (arrow) turn(p, KEYDIR[e.code]);
      if (e.code === 'Enter' || e.code === 'ShiftRight' || e.code === 'NumpadEnter') tryBoost(p);
    }
  }
});

let touch = null;
canvas.addEventListener('touchstart', e => {
  const t = e.changedTouches[0];
  touch = { x: t.clientX, y: t.clientY, t: performance.now(), moved: false };
}, { passive: true });
canvas.addEventListener('touchmove', e => {
  if (!touch) return;
  const t = e.changedTouches[0], dx = t.clientX - touch.x, dy = t.clientY - touch.y;
  if (Math.hypot(dx, dy) < 24) return;
  const p = players[0];
  if (p && p.kind === 'human') turn(p, Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : (dy > 0 ? 2 : 0));
  touch.x = t.clientX; touch.y = t.clientY; touch.moved = true;
}, { passive: true });
canvas.addEventListener('touchend', () => {
  if (touch && !touch.moved && performance.now() - touch.t < 250 && players[0]) tryBoost(players[0]);
  touch = null;
});

// ---------- menu wiring ----------
document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => startMatch(b.dataset.mode)));
const botcount = document.getElementById('botcount');
botcount.addEventListener('input', () => { document.getElementById('botval').textContent = botcount.value; });
document.getElementById('again').addEventListener('click', () => startMatch(mode.type));
document.getElementById('toMenu').addEventListener('click', toMenu);
document.getElementById('resume').addEventListener('click', togglePause);
document.getElementById('quit').addEventListener('click', toMenu);

resize();
requestAnimationFrame(frame);
