// Button & Broom — an original top-down curling duel.
// You (crimson) play four ends against the Frost AI (amber), four stones each
// per end. Aim, set power and curl, release, then sweep to bend fate.
// Plain canvas, WebAudio bleeps, no libraries, no network.
'use strict';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');

const W = 1280, H = 800;
// The sheet, seen from above. Stones travel from the hack (bottom) to the house (top).
const SHEET = { x: 64, y: 22, w: 568, h: 756 };
const CX = SHEET.x + SHEET.w / 2;          // centre line x = 348
const HOUSE = { x: CX, y: 170, r: 112 };  // the button is HOUSE.x, HOUSE.y
const HOG_FAR = 296;                      // far hog line y
const HOG_NEAR = 596;                     // near hog line y
const BACK_LINE = 46;
const HACK = { x: CX, y: 708 };
const STONE_R = 17;
const FRICTION = 120;                     // px per second squared
const ENDS = 4, STONES_PER_END = 4;

const TEAMS = {
  you: { name: 'YOU', long: 'You', handle: '#d92638', dark: '#8f1220', light: '#ff7a86' },
  ai:  { name: 'FROST AI', long: 'Frost AI', handle: '#f2a007', dark: '#9a6400', light: '#ffd166' },
};
const other = (t) => (t === 'you' ? 'ai' : 'you');
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

const G = {
  state: 'title',        // title | aim | aiWait | sliding | endSummary | matchEnd
  end: 1,
  scores: { you: 0, ai: 0 },
  endScores: [],         // [{you, ai}] per finished end
  hammer: 'you',         // who throws last this end
  order: [],             // team per throw this end
  turn: 0,
  stones: [],
  trail: [],             // brush / sweep particles
  aim: { angle: -Math.PI / 2, power: 52, spin: 1 },
  active: null,          // stone currently sliding
  sweeping: false,
  sweepArmed: false,     // becomes true once the release input is let go
  aiTimer: 0,
  message: 'Welcome to the sheet.',
  lastEndText: '',
  time: 0,
  shot: null,            // deterministic screenshot scene name, if any
  shake: 0,
};

function say(text) {
  G.message = text;
  if (statusEl) statusEl.textContent = text;
}

// ---------- tiny WebAudio bleeps ----------
let audio = null;
function ensureAudio() {
  if (audio) { if (audio.state === 'suspended') audio.resume(); return; }
  try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { audio = null; }
}
function bleep(freq, dur, type, gain) {
  if (!audio) return;
  const t = audio.currentTime;
  const osc = audio.createOscillator(), g = audio.createGain();
  osc.type = type || 'sine'; osc.frequency.setValueAtTime(freq, t);
  g.gain.setValueAtTime(gain || 0.08, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(g).connect(audio.destination);
  osc.start(t); osc.stop(t + dur + 0.02);
}
function noiseBurst(dur, gain, freq) {
  if (!audio) return;
  const t = audio.currentTime;
  const len = Math.max(1, Math.floor(audio.sampleRate * dur));
  const buf = audio.createBuffer(1, len, audio.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = audio.createBufferSource(); src.buffer = buf;
  const filter = audio.createBiquadFilter(); filter.type = 'bandpass'; filter.frequency.value = freq || 900;
  const g = audio.createGain(); g.gain.value = gain || 0.12;
  src.connect(filter).connect(g).connect(audio.destination);
  src.start(t);
}
const sfx = {
  release() { noiseBurst(0.35, 0.10, 600); },
  click(strength) { noiseBurst(0.07, clamp(strength, 0.03, 0.22), 2400); bleep(180, 0.06, 'triangle', 0.05); },
  sweep() { noiseBurst(0.12, 0.035, 1600); },
  score() { bleep(660, 0.16, 'sine', 0.09); setTimeout(() => bleep(880, 0.22, 'sine', 0.09), 130); },
  bad() { bleep(220, 0.25, 'sawtooth', 0.04); },
};

// ---------- match flow ----------
function newMatch() {
  G.end = 1;
  G.scores = { you: 0, ai: 0 };
  G.endScores = [];
  G.hammer = 'you';
  startEnd();
}
function startEnd() {
  G.stones = [];
  G.trail = [];
  G.active = null;
  G.sweeping = false;
  const first = other(G.hammer);
  G.order = [];
  for (let i = 0; i < STONES_PER_END * 2; i++) G.order.push(i % 2 === 0 ? first : G.hammer);
  G.turn = 0;
  beginTurn();
}
function currentTeam() { return G.order[G.turn]; }
function stonesLeft(team) {
  let left = 0;
  for (let i = G.turn; i < G.order.length; i++) if (G.order[i] === team) left++;
  return left;
}
function beginTurn() {
  const team = currentTeam();
  G.aim = { angle: -Math.PI / 2, power: 52, spin: 1 };
  if (team === 'you') {
    G.state = 'aim';
    say('Your stone. Aim, set power and curl, then release.');
  } else {
    G.state = 'aiWait';
    G.aiTimer = 1.1;
    say('Frost AI is reading the ice…');
  }
}
function launch(team, angle, power, spin) {
  const speed = 140 + power * 4.2;
  const stone = {
    x: HACK.x, y: HACK.y,
    vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
    spin, team, moving: true, dead: false, touched: false,
    handleAngle: Math.random() * Math.PI * 2,
  };
  G.stones.push(stone);
  G.active = stone;
  G.state = 'sliding';
  G.sweeping = false;
  G.sweepArmed = false;
  sfx.release();
  say(team === 'you' ? 'Away it goes. Hold mouse or SPACE to sweep!' : 'Frost AI delivers…');
}
function finishThrow() {
  // Remove stones that left play, and the thrown stone if it never crossed the far hog line.
  const thrown = G.active;
  for (const s of G.stones) {
    if (s.x < SHEET.x - 4 || s.x > SHEET.x + SHEET.w + 4 || s.y < BACK_LINE - STONE_R) s.dead = true;
  }
  if (thrown && !thrown.dead && !thrown.touched && thrown.y - STONE_R > HOG_FAR) {
    thrown.dead = true;
    say('Hogged! The stone never crossed the far hog line and is removed.');
    sfx.bad();
  }
  G.stones = G.stones.filter((s) => !s.dead);
  G.active = null;
  G.sweeping = false;
  G.turn++;
  if (G.turn >= G.order.length) endOfEnd();
  else beginTurn();
}
function scoreEnd() {
  const inHouse = G.stones
    .map((s) => ({ s, d: dist(s, HOUSE) }))
    .filter((o) => o.d <= HOUSE.r + STONE_R)
    .sort((a, b) => a.d - b.d);
  if (!inHouse.length) return { team: null, points: 0 };
  const winner = inHouse[0].s.team;
  const oppBest = inHouse.find((o) => o.s.team !== winner);
  const limit = oppBest ? oppBest.d : Infinity;
  const points = inHouse.filter((o) => o.s.team === winner && o.d < limit).length;
  return { team: winner, points };
}
function endOfEnd() {
  const result = scoreEnd();
  const row = { you: 0, ai: 0 };
  if (result.team) {
    row[result.team] = result.points;
    G.scores[result.team] += result.points;
    G.hammer = other(result.team); // hammer passes to the team that did not score
    G.lastEndText = TEAMS[result.team].long + ' score' + (result.team === 'you' ? '' : 's') +
      ' ' + result.points + ' in end ' + G.end + '.';
    sfx.score();
  } else {
    G.lastEndText = 'Blank end ' + G.end + '. Nobody scores, hammer stays with ' + TEAMS[G.hammer].long + '.';
  }
  G.endScores.push(row);
  if (G.end >= ENDS) {
    G.state = 'matchEnd';
    say(matchResultText());
  } else {
    G.state = 'endSummary';
    say(G.lastEndText + ' Press SPACE or click for end ' + (G.end + 1) + '.');
  }
}
function matchResultText() {
  if (G.scores.you > G.scores.ai) return 'You win the match ' + G.scores.you + '–' + G.scores.ai + '. The button is yours.';
  if (G.scores.ai > G.scores.you) return 'Frost AI wins ' + G.scores.ai + '–' + G.scores.you + '. The ice remembers.';
  return 'A dead heat, ' + G.scores.you + '–' + G.scores.ai + '. Honours shared on the sheet.';
}
function nextEnd() {
  G.end++;
  startEnd();
}

// ---------- physics ----------
function stepPhysics(dt) {
  const sub = 4, h = dt / sub;
  for (let k = 0; k < sub; k++) {
    for (const s of G.stones) {
      if (!s.moving) continue;
      const speed = Math.hypot(s.vx, s.vy);
      if (speed <= 0) { s.moving = false; continue; }
      const isActive = s === G.active;
      const sweeping = isActive && G.sweeping && s.team === 'you';
      const aiSweeping = isActive && s.team === 'ai' && G.aiSweeps;
      const friction = FRICTION * ((sweeping || aiSweeping) ? 0.52 : 1);
      // Curl: lateral acceleration, stronger as the stone slows, tamed by sweeping.
      const curlAccel = s.spin * 7.5 * (1.25 - clamp(speed / 460, 0, 1)) * (sweeping || aiSweeps(s) ? 0.35 : 1);
      const px = -s.vy / speed, py = s.vx / speed; // perpendicular, right of travel
      s.vx += px * curlAccel * h;
      s.vy += py * curlAccel * h;
      const newSpeed = Math.max(0, Math.hypot(s.vx, s.vy) - friction * h);
      if (newSpeed === 0) { s.vx = 0; s.vy = 0; s.moving = false; }
      else {
        const scale = newSpeed / Math.hypot(s.vx, s.vy);
        s.vx *= scale; s.vy *= scale;
      }
      s.x += s.vx * h;
      s.y += s.vy * h;
      if (isActive && (sweeping || aiSweeping)) addBrushTrail(s);
    }
    collide();
  }
  if (G.state === 'sliding' && G.active && !G.stones.some((s) => s.moving)) finishThrow();
}
function aiSweeps(s) { return s.team === 'ai' && G.aiSweeps; }

function collide() {
  for (let i = 0; i < G.stones.length; i++) {
    for (let j = i + 1; j < G.stones.length; j++) {
      const a = G.stones[i], b = G.stones[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy), min = STONE_R * 2;
      if (d === 0 || d >= min) continue;
      const nx = dx / d, ny = dy / d;
      const overlap = (min - d) / 2;
      a.x -= nx * overlap; a.y -= ny * overlap;
      b.x += nx * overlap; b.y += ny * overlap;
      const rvx = b.vx - a.vx, rvy = b.vy - a.vy;
      const along = rvx * nx + rvy * ny;
      if (along >= 0) continue; // already separating
      const restitution = 0.92;
      const impulse = -(1 + restitution) * along / 2;
      a.vx -= impulse * nx; a.vy -= impulse * ny;
      b.vx += impulse * nx; b.vy += impulse * ny;
      // A little spin transfers through the contact.
      const spinKick = (a.spin - b.spin) * 0.18;
      b.spin = clamp(b.spin + spinKick, -2.4, 2.4);
      a.spin = clamp(a.spin - spinKick, -2.4, 2.4);
      a.moving = Math.hypot(a.vx, a.vy) > 1;
      b.moving = Math.hypot(b.vx, b.vy) > 1;
      if (a === G.active || b === G.active) { a.touched = true; b.touched = true; }
      sfx.click(Math.abs(along) / 900);
      G.shake = Math.min(4, Math.abs(along) / 70);
    }
  }
}

let brushSide = 1, sweepSoundTimer = 0;
function addBrushTrail(s) {
  const speed = Math.hypot(s.vx, s.vy) || 1;
  const fx = s.vx / speed, fy = s.vy / speed;
  brushSide = -brushSide;
  const bx = s.x + fx * (STONE_R + 16) + (-fy) * brushSide * 15;
  const by = s.y + fy * (STONE_R + 16) + fx * brushSide * 15;
  G.trail.push({ x: bx, y: by, life: 1, max: 1, angle: Math.atan2(fy, fx) });
  if (G.trail.length > 220) G.trail.splice(0, G.trail.length - 220);
  sweepSoundTimer -= 1;
  if (sweepSoundTimer <= 0) { sfx.sweep(); sweepSoundTimer = 14; }
}
function brushPos(s) {
  const speed = Math.hypot(s.vx, s.vy) || 1;
  const fx = s.vx / speed, fy = s.vy / speed;
  const wiggle = Math.sin(G.time * 26) * 15;
  return {
    x: s.x + fx * (STONE_R + 16) + (-fy) * wiggle,
    y: s.y + fy * (STONE_R + 16) + fx * wiggle,
    angle: Math.atan2(fy, fx),
  };
}

// ---------- Frost AI ----------
function aiChooseShot() {
  const mine = G.stones.filter((s) => s.team === 'ai');
  const theirs = G.stones.filter((s) => s.team === 'you')
    .map((s) => ({ s, d: dist(s, HOUSE) })).sort((a, b) => a.d - b.d);
  const myBest = mine.length ? Math.min(...mine.map((s) => dist(s, HOUSE))) : Infinity;
  let target, arrival, label;
  if (theirs.length && theirs[0].d < HOUSE.r + STONE_R && theirs[0].d < myBest && G.turn >= 2) {
    target = { x: theirs[0].s.x, y: theirs[0].s.y };   // takeout on your shot stone
    arrival = 185; label = 'takeout';
  } else if (theirs.length && theirs[0].d < 60 && myBest > theirs[0].d) {
    target = { x: theirs[0].s.x, y: theirs[0].s.y + 6 }; // gentle tap / freeze
    arrival = 70; label = 'tap';
  } else {
    const guard = mine.some((s) => s.y > HOUSE.y + 70 && s.y < HOG_FAR);
    if (!guard && G.turn < 3 && Math.random() < 0.45) {
      target = { x: CX + (Math.random() * 70 - 35), y: HOUSE.y + 128 }; // centre guard
      arrival = 0; label = 'guard';
    } else {
      target = { x: HOUSE.x + (Math.random() * 44 - 22), y: HOUSE.y + (Math.random() * 36 - 10) };
      arrival = 0; label = 'draw';
    }
  }
  const spin = Math.random() < 0.5 ? -1 : 1;
  const d = Math.hypot(target.x - HACK.x, target.y - HACK.y);
  const speed = Math.sqrt(arrival * arrival + 2 * FRICTION * d);
  const power = clamp((speed - 140) / 4.2, 18, 96);
  // Compensate for the curl the spin will add on the way.
  const travelTime = speed / FRICTION;
  const drift = 0.5 * spin * 7.5 * travelTime * travelTime * 0.8;
  let angle = Math.atan2(target.y - HACK.y, target.x - HACK.x) - Math.atan2(drift, d);
  angle += (Math.random() + Math.random() - 1) * 0.011;      // human-ish error
  const finalPower = clamp(power + (Math.random() + Math.random() - 1) * 2.6, 15, 97);
  G.aiSweeps = label === 'draw' && Math.random() < 0.7;
  return { angle, power: finalPower, spin };
}

// ---------- predicted line for the player ----------
function predictPath() {
  const speed = 140 + G.aim.power * 4.2;
  let x = HACK.x, y = HACK.y;
  let vx = Math.cos(G.aim.angle) * speed, vy = Math.sin(G.aim.angle) * speed;
  const pts = [];
  const h = 0.07;
  for (let t = 0; t < 4.2; t += h) {
    const sp = Math.hypot(vx, vy);
    if (sp < 4) break;
    const curl = G.aim.spin * 7.5 * (1.25 - clamp(sp / 460, 0, 1));
    vx += (-vy / sp) * curl * h;
    vy += (vx / sp) * curl * h;
    const ns = Math.max(0, Math.hypot(vx, vy) - FRICTION * h);
    const scale = ns / (Math.hypot(vx, vy) || 1);
    vx *= scale; vy *= scale;
    x += vx * h; y += vy * h;
    if (G.stones.some((s) => Math.hypot(s.x - x, s.y - y) < STONE_R * 2)) { pts.push({ x, y, hit: true }); break; }
    if (pts.length === 0 || Math.hypot(x - pts[pts.length - 1].x, y - pts[pts.length - 1].y) > 26) pts.push({ x, y });
  }
  return pts;
}

// ---------- input ----------
const keys = new Set();
let mouse = { x: CX, y: 300, down: false };
function toGame(ev) {
  const rect = canvas.getBoundingClientRect();
  const scale = Math.min(rect.width / W, rect.height / H);
  const ox = (rect.width - W * scale) / 2, oy = (rect.height - H * scale) / 2;
  return { x: (ev.clientX - rect.left - ox) / scale, y: (ev.clientY - rect.top - oy) / scale };
}
canvas.addEventListener('pointermove', (ev) => {
  mouse = { ...mouse, ...toGame(ev) };
  if (G.state === 'aim' && mouse.y < HACK.y - 30) {
    const a = Math.atan2(mouse.y - HACK.y, mouse.x - HACK.x);
    G.aim.angle = clamp(a, -Math.PI / 2 - 0.26, -Math.PI / 2 + 0.26);
  }
});
canvas.addEventListener('pointerdown', (ev) => {
  ensureAudio();
  mouse = { ...mouse, ...toGame(ev), down: true };
  pressAction();
});
window.addEventListener('pointerup', () => { mouse.down = false; if (G.state === 'sliding') G.sweepArmed = true; });
canvas.addEventListener('wheel', (ev) => {
  ev.preventDefault();
  if (G.state === 'aim') G.aim.power = clamp(G.aim.power - Math.sign(ev.deltaY) * 2, 15, 97);
}, { passive: false });
window.addEventListener('keydown', (ev) => {
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(ev.code)) ev.preventDefault();
  ensureAudio();
  if (ev.repeat) return;
  keys.add(ev.code);
  if (ev.code === 'Space' || ev.code === 'Enter') pressAction();
  if (G.state === 'aim') {
    if (ev.code === 'KeyA' || ev.code === 'KeyQ') G.aim.spin = clamp(G.aim.spin - 1, -2, 2);
    if (ev.code === 'KeyD' || ev.code === 'KeyE') G.aim.spin = clamp(G.aim.spin + 1, -2, 2);
  }
  if (ev.code === 'KeyR' && (G.state === 'matchEnd' || G.state === 'title')) startFromTitle();
});
window.addEventListener('keyup', (ev) => {
  keys.delete(ev.code);
  if (ev.code === 'Space' && G.state === 'sliding') G.sweepArmed = true;
});
function pressAction() {
  if (G.shot) return;
  if (G.state === 'title' || G.state === 'matchEnd') { startFromTitle(); return; }
  if (G.state === 'endSummary') { nextEnd(); return; }
  if (G.state === 'aim') launch('you', G.aim.angle, G.aim.power, G.aim.spin);
}
function startFromTitle() {
  newMatch();
}
function updateAimKeys(dt) {
  if (G.state !== 'aim') return;
  if (keys.has('ArrowLeft')) G.aim.angle = clamp(G.aim.angle - 0.35 * dt, -Math.PI / 2 - 0.26, -Math.PI / 2 + 0.26);
  if (keys.has('ArrowRight')) G.aim.angle = clamp(G.aim.angle + 0.35 * dt, -Math.PI / 2 - 0.26, -Math.PI / 2 + 0.26);
  if (keys.has('ArrowUp') || keys.has('KeyW')) G.aim.power = clamp(G.aim.power + 34 * dt, 15, 97);
  if (keys.has('ArrowDown') || keys.has('KeyS')) G.aim.power = clamp(G.aim.power - 34 * dt, 15, 97);
}

// ---------- drawing ----------
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function text(str, x, y, size, colour, align, weight) {
  ctx.font = (weight || 600) + ' ' + size + 'px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = colour;
  ctx.textAlign = align || 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
}
// Deterministic ice pebble so the sheet looks the same every load.
const pebbles = [];
{
  let seed = 1234567;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < 900; i++) {
    pebbles.push({ x: SHEET.x + rand() * SHEET.w, y: SHEET.y + rand() * SHEET.h, r: 0.8 + rand() * 1.8, a: 0.05 + rand() * 0.13 });
  }
}
function drawSheet() {
  // Surround
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0d1d33'); bg.addColorStop(1, '#081222');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  // Ice
  ctx.save();
  roundRect(SHEET.x - 10, SHEET.y - 10, SHEET.w + 20, SHEET.h + 20, 18);
  ctx.fillStyle = '#274b6e'; ctx.fill();
  roundRect(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 12);
  const ice = ctx.createLinearGradient(0, SHEET.y, 0, SHEET.y + SHEET.h);
  ice.addColorStop(0, '#eaf4fb'); ice.addColorStop(0.5, '#d7e9f5'); ice.addColorStop(1, '#c3dcee');
  ctx.fillStyle = ice; ctx.fill();
  ctx.clip();
  for (const p of pebbles) {
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,' + p.a + ')'; ctx.fill();
  }
  // Skate-polished centre sheen
  const sheen = ctx.createLinearGradient(SHEET.x, 0, SHEET.x + SHEET.w, 0);
  sheen.addColorStop(0, 'rgba(120,170,215,0.20)');
  sheen.addColorStop(0.5, 'rgba(255,255,255,0.16)');
  sheen.addColorStop(1, 'rgba(120,170,215,0.20)');
  ctx.fillStyle = sheen; ctx.fillRect(SHEET.x, SHEET.y, SHEET.w, SHEET.h);
  // House rings: navy, white, red, white button
  const rings = [
    [HOUSE.r, '#1d4e89'], [76, '#f4f9fd'], [40, '#c8102e'], [13, '#f4f9fd'],
  ];
  for (const [r, colour] of rings) {
    ctx.beginPath(); ctx.arc(HOUSE.x, HOUSE.y, r, 0, Math.PI * 2);
    ctx.fillStyle = colour; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(20,50,85,0.35)'; ctx.stroke();
  }
  ctx.beginPath(); ctx.arc(HOUSE.x, HOUSE.y, 4, 0, Math.PI * 2);
  ctx.fillStyle = '#123a63'; ctx.fill();
  // Lines
  ctx.lineWidth = 3;
  const line = (x1, y1, x2, y2, colour, width) => {
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
    ctx.strokeStyle = colour; ctx.lineWidth = width || 3; ctx.stroke();
  };
  line(CX, SHEET.y, CX, SHEET.y + SHEET.h, 'rgba(29,78,137,0.55)', 3);            // centre line
  line(SHEET.x, HOUSE.y, SHEET.x + SHEET.w, HOUSE.y, 'rgba(29,78,137,0.55)', 3);  // tee line
  line(SHEET.x, HOG_FAR, SHEET.x + SHEET.w, HOG_FAR, '#c8102e', 7);               // far hog line
  line(SHEET.x, HOG_NEAR, SHEET.x + SHEET.w, HOG_NEAR, '#c8102e', 7);             // near hog line
  line(SHEET.x, BACK_LINE, SHEET.x + SHEET.w, BACK_LINE, 'rgba(29,78,137,0.7)', 4);
  text('HOG LINE', SHEET.x + 12, HOG_FAR - 16, 15, 'rgba(160,20,40,0.85)', 'left', 800);
  text('BACK LINE', SHEET.x + 12, BACK_LINE + 16, 13, 'rgba(29,78,137,0.8)', 'left', 800);
  // Hack
  ctx.fillStyle = '#33475e';
  roundRect(HACK.x - 34, HACK.y + 14, 68, 12, 5); ctx.fill();
  ctx.fillStyle = '#5b7a99';
  roundRect(HACK.x - 34, HACK.y + 14, 68, 4, 2); ctx.fill();
  text('HACK', HACK.x, HACK.y + 42, 13, 'rgba(29,78,137,0.75)', 'center', 800);
  ctx.restore();
}
function drawStone(s) {
  // Shadow
  ctx.beginPath();
  ctx.ellipse(s.x + 4, s.y + 6, STONE_R, STONE_R * 0.92, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15,40,70,0.30)'; ctx.fill();
  // Granite body
  const body = ctx.createRadialGradient(s.x - 6, s.y - 7, 3, s.x, s.y, STONE_R + 2);
  body.addColorStop(0, '#f2f5f7'); body.addColorStop(0.55, '#b9c4cc'); body.addColorStop(1, '#6e7d88');
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R, 0, Math.PI * 2);
  ctx.fillStyle = body; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(40,55,68,0.65)'; ctx.stroke();
  // Running band
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R - 4.5, 0, Math.PI * 2);
  ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgba(90,108,122,0.8)'; ctx.stroke();
  // Handle in team colour
  const team = TEAMS[s.team];
  ctx.save();
  ctx.translate(s.x, s.y);
  ctx.rotate(s.handleAngle);
  ctx.fillStyle = team.dark;
  roundRect(-11, -4.5, 22, 9, 4.5); ctx.fill();
  const hg = ctx.createLinearGradient(0, -5, 0, 5);
  hg.addColorStop(0, team.light); hg.addColorStop(0.5, team.handle); hg.addColorStop(1, team.dark);
  ctx.fillStyle = hg;
  roundRect(-11, -5.5, 22, 8, 4); ctx.fill();
  ctx.beginPath(); ctx.arc(0, 0, 3.4, 0, Math.PI * 2);
  ctx.fillStyle = '#e8eef2'; ctx.fill();
  ctx.restore();
}
function drawBrush(x, y, angle) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle + Math.PI / 2);
  // Shaft trailing back toward the thrower, past the stone
  ctx.strokeStyle = '#7a4a21'; ctx.lineWidth = 5; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(16, 0); ctx.lineTo(36, 68); ctx.stroke();
  ctx.strokeStyle = '#a06835'; ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.moveTo(14, 4); ctx.lineTo(33, 64); ctx.stroke();
  // Brush head
  ctx.fillStyle = '#173a5e';
  roundRect(-24, -7, 48, 13, 5); ctx.fill();
  ctx.fillStyle = '#f2c14e';
  for (let i = -20; i <= 20; i += 5) ctx.fillRect(i, 5, 3, 7);
  ctx.restore();
}
function drawTrail() {
  for (const p of G.trail) {
    const a = clamp(p.life, 0, 1);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle + Math.PI / 2);
    ctx.fillStyle = 'rgba(255,255,255,' + (0.55 * a) + ')';
    roundRect(-23, -6, 46, 12, 6); ctx.fill();
    ctx.fillStyle = 'rgba(140,190,230,' + (0.35 * a) + ')';
    roundRect(-23, 2, 46, 5, 3); ctx.fill();
    ctx.restore();
  }
}
function drawAim() {
  if (G.state !== 'aim') return;
  // Ghost stone in the hack
  drawStone({ x: HACK.x, y: HACK.y, team: 'you', handleAngle: -0.5 });
  const pts = predictPath();
  pts.forEach((p, i) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.hit ? 9 : 4.5, 0, Math.PI * 2);
    ctx.fillStyle = p.hit ? 'rgba(217,38,56,0.85)' : 'rgba(20,70,120,' + (0.75 - i * 0.03) + ')';
    ctx.fill();
    if (p.hit) {
      ctx.lineWidth = 3; ctx.strokeStyle = '#ffffff'; ctx.stroke();
    }
  });
  // Direction arrow
  const ax = HACK.x + Math.cos(G.aim.angle) * 52, ay = HACK.y + Math.sin(G.aim.angle) * 52;
  ctx.strokeStyle = '#d92638'; ctx.lineWidth = 5; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(HACK.x, HACK.y - 20); ctx.lineTo(ax, ay); ctx.stroke();
}

function panel(x, y, w, h, fill) {
  roundRect(x, y, w, h, 16);
  ctx.fillStyle = fill || 'rgba(13,32,54,0.92)'; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(140,190,235,0.35)'; ctx.stroke();
}
function drawHammerBadge(x, y) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.6);
  ctx.fillStyle = '#8a5a2b'; ctx.fillRect(-2.5, -2, 5, 20);      // handle
  ctx.fillStyle = '#cfd8e0'; roundRect(-11, -11, 22, 10, 3); ctx.fill(); // head
  ctx.restore();
}
function drawHUD() {
  const x = 676, w = 572;
  panel(x, 22, w, 756);
  text('BUTTON & BROOM', x + 28, 58, 34, '#ffffff', 'left', 900);
  text('a curling duel against the Frost AI', x + 28, 88, 17, '#9fc6e8', 'left', 500);
  // End + hammer strip
  panel(x + 24, 108, w - 48, 58, 'rgba(255,255,255,0.07)');
  text('END ' + G.end + ' OF ' + ENDS, x + 44, 137, 25, '#ffffff', 'left', 900);
  const hammerTeam = TEAMS[G.hammer];
  text('HAMMER', x + w - 196, 126, 14, '#9fc6e8', 'left', 800);
  drawHammerBadge(x + w - 176, 148);
  text(hammerTeam.name, x + w - 156, 150, 21, hammerTeam.light, 'left', 900);
  // Big score
  const scoreY = 226;
  for (const [team, sx] of [['you', x + 40], ['ai', x + 300]]) {
    const t = TEAMS[team];
    ctx.beginPath(); ctx.arc(sx + 16, scoreY - 34, 13, 0, Math.PI * 2);
    ctx.fillStyle = t.handle; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = '#e8eef2'; ctx.stroke();
    text(t.name, sx + 40, scoreY - 34, 22, '#ffffff', 'left', 900);
    text(String(G.scores[team]), sx + 16, scoreY + 30, 72, '#ffffff', 'left', 900);
    // Stones still to throw this end, as pips
    const left = G.state === 'matchEnd' || G.state === 'endSummary'
      ? 0 : stonesLeft(team);
    for (let i = 0; i < STONES_PER_END; i++) {
      ctx.beginPath(); ctx.arc(sx + 110 + i * 30, scoreY + 30, 10, 0, Math.PI * 2);
      ctx.fillStyle = i < left ? t.handle : 'rgba(255,255,255,0.14)';
      ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.stroke();
    }
    text('stones left', sx + 110, scoreY + 56, 13, '#9fc6e8', 'left', 600);
  }
  // End-by-end scoreboard
  const tableY = 330;
  text('SCOREBOARD', x + 28, tableY, 16, '#9fc6e8', 'left', 800);
  const colW = 86, tableX = x + 150;
  for (let e = 0; e < ENDS; e++) {
    text('E' + (e + 1), tableX + e * colW + colW / 2, tableY, 16, e + 1 === G.end ? '#ffd166' : '#9fc6e8', 'center', 800);
  }
  text('TOTAL', tableX + ENDS * colW + 34, tableY, 16, '#9fc6e8', 'center', 800);
  ['you', 'ai'].forEach((team, row) => {
    const ry = tableY + 34 + row * 38;
    text(TEAMS[team].name, x + 28, ry, 18, TEAMS[team].light, 'left', 900);
    for (let e = 0; e < ENDS; e++) {
      const cell = G.endScores[e];
      const val = cell ? String(cell[team]) : (e + 1 === G.end && G.state !== 'title' ? '·' : '–');
      roundRect(tableX + e * colW + 6, ry - 16, colW - 12, 32, 8);
      ctx.fillStyle = e + 1 === G.end ? 'rgba(255,209,102,0.16)' : 'rgba(255,255,255,0.06)';
      ctx.fill();
      text(val, tableX + e * colW + colW / 2, ry, 20, '#ffffff', 'center', 800);
    }
    text(String(G.scores[team]), tableX + ENDS * colW + 34, ry, 22, '#ffffff', 'center', 900);
  });
  // Turn banner + message
  const bannerY = 478;
  let banner = '', bannerColour = '#ffffff';
  if (G.state === 'aim') { banner = 'YOUR THROW'; bannerColour = TEAMS.you.light; }
  else if (G.state === 'aiWait') { banner = 'FROST AI THROWS'; bannerColour = TEAMS.ai.light; }
  else if (G.state === 'sliding') {
    banner = G.sweeping ? 'SWEEP! SWEEP!' : (G.active && G.active.team === 'you' ? 'STONE AWAY — HOLD TO SWEEP' : 'FROST AI STONE AWAY');
    bannerColour = G.sweeping ? '#7df0c8' : '#ffffff';
  }
  else if (G.state === 'endSummary') banner = 'END ' + G.end + ' COMPLETE';
  else if (G.state === 'matchEnd') banner = 'MATCH RESULT';
  else if (G.state === 'title') banner = 'READY WHEN YOU ARE';
  panel(x + 24, bannerY, w - 48, 84, 'rgba(255,255,255,0.07)');
  text(banner, x + w / 2, bannerY + 26, 24, bannerColour, 'center', 900);
  wrapText(G.message, x + w / 2, bannerY + 58, w - 90, 17, '#d7e9f5');
  // Power and curl meters
  const meterY = 596;
  text('POWER', x + 28, meterY, 15, '#9fc6e8', 'left', 800);
  roundRect(x + 110, meterY - 11, 300, 22, 11);
  ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fill();
  const powerFrac = clamp((G.aim.power - 15) / (97 - 15), 0, 1);
  roundRect(x + 110, meterY - 11, Math.max(22, 300 * powerFrac), 22, 11);
  const pg = ctx.createLinearGradient(x + 110, 0, x + 410, 0);
  pg.addColorStop(0, '#3fa7d6'); pg.addColorStop(0.65, '#ffd166'); pg.addColorStop(1, '#d92638');
  ctx.fillStyle = pg; ctx.fill();
  text(Math.round(G.aim.power) + '', x + 428, meterY, 20, '#ffffff', 'left', 900);
  text(G.aim.power < 42 ? 'guard weight' : G.aim.power < 60 ? 'draw weight' : G.aim.power < 76 ? 'hit weight' : 'takeout!', x + 472, meterY, 15, '#9fc6e8', 'left', 600);
  text('CURL', x + 28, meterY + 42, 15, '#9fc6e8', 'left', 800);
  for (let i = -2; i <= 2; i++) {
    const cxp = x + 260 + i * 44;
    ctx.beginPath(); ctx.arc(cxp, meterY + 42, 15, 0, Math.PI * 2);
    ctx.fillStyle = i === G.aim.spin ? '#ffd166' : 'rgba(255,255,255,0.12)';
    ctx.fill();
    text(i === 0 ? '0' : (i > 0 ? 'R' : 'L'), cxp, meterY + 42, 14, i === G.aim.spin ? '#173a5e' : '#9fc6e8', 'center', 900);
  }
  text(G.aim.spin === 0 ? 'straight' : (G.aim.spin > 0 ? 'curls right' : 'curls left'), x + 472, meterY + 42, 15, '#9fc6e8', 'left', 600);
  // Controls
  const helpY = 688;
  text('Mouse / ← → aim · ↑ ↓ or wheel power · A / D curl', x + w / 2, helpY, 16, '#d7e9f5', 'center', 600);
  text('Click or SPACE release · hold mouse / SPACE to sweep', x + w / 2, helpY + 26, 16, '#d7e9f5', 'center', 600);
  text('Closest stone scores. Only that team counts, one per stone beating the best rival.', x + w / 2, helpY + 52, 14, '#7fa8c9', 'center', 500);
}
function wrapText(str, cx, y, maxWidth, size, colour) {
  ctx.font = '600 ' + size + 'px "Segoe UI", system-ui, sans-serif';
  const words = str.split(' ');
  const lines = [];
  let line = '';
  for (const word of words) {
    const test = line ? line + ' ' + word : word;
    if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = word; }
    else line = test;
  }
  if (line) lines.push(line);
  lines.slice(0, 2).forEach((l, i) => text(l, cx, y + i * (size + 4) - (lines.length > 1 ? 9 : 0), size, colour, 'center', 600));
}
function drawOverlay() {
  if (G.state === 'title') {
    panel(96, 524, 504, 218, 'rgba(10,28,48,0.94)');
    text('BUTTON & BROOM', 348, 566, 40, '#ffffff', 'center', 900);
    text('Four ends. Four stones each. One button.', 348, 602, 19, '#ffd166', 'center', 700);
    wrapText('Out-draw, out-hit and out-sweep the Frost AI. Hammer throws last.', 348, 636, 440, 17, '#d7e9f5');
    const pulse = 0.75 + Math.sin(G.time * 4) * 0.25;
    ctx.globalAlpha = pulse;
    text('CLICK OR PRESS SPACE TO PLAY', 348, 700, 21, '#7df0c8', 'center', 900);
    ctx.globalAlpha = 1;
  } else if (G.state === 'endSummary' || G.state === 'matchEnd') {
    panel(96, 452, 504, 290, 'rgba(10,28,48,0.94)');
    const title = G.state === 'matchEnd' ? 'MATCH RESULT' : 'END ' + G.end + ' COMPLETE';
    text(title, 348, 502, 36, '#ffffff', 'center', 900);
    text(G.scores.you + '  —  ' + G.scores.ai, 348, 566, 64, '#ffd166', 'center', 900);
    text('YOU', 240, 612, 17, TEAMS.you.light, 'center', 900);
    text('FROST AI', 456, 612, 17, TEAMS.ai.light, 'center', 900);
    wrapText(G.state === 'matchEnd' ? matchResultText() : G.lastEndText, 348, 648, 440, 17, '#d7e9f5');
    const pulse = 0.75 + Math.sin(G.time * 4) * 0.25;
    ctx.globalAlpha = pulse;
    text(G.state === 'matchEnd' ? 'CLICK OR PRESS R FOR A REMATCH' : 'CLICK OR PRESS SPACE FOR END ' + (G.end + 1), 348, 706, 19, '#7df0c8', 'center', 900);
    ctx.globalAlpha = 1;
  }
}
function render() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const scale = Math.min(canvas.width / W, canvas.height / H);
  const ox = (canvas.width - W * scale) / 2, oy = (canvas.height - H * scale) / 2;
  ctx.fillStyle = '#081222';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, ox + (Math.random() - 0.5) * G.shake, oy + (Math.random() - 0.5) * G.shake);
  drawSheet();
  drawTrail();
  drawAim();
  const sorted = [...G.stones].sort((a, b) => a.y - b.y);
  for (const s of sorted) drawStone(s);
  // Mark the shot stone: the one currently counting, closest to the button.
  const counting = G.stones
    .map((s) => ({ s, d: dist(s, HOUSE) }))
    .filter((o) => o.d <= HOUSE.r + STONE_R)
    .sort((a, b) => a.d - b.d)[0];
  if (counting) {
    const pulse = 3 + Math.sin(G.time * 5) * 1.6;
    ctx.beginPath();
    ctx.arc(counting.s.x, counting.s.y, STONE_R + 6 + pulse, 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = TEAMS[counting.s.team].handle;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(counting.s.x, counting.s.y, STONE_R + 6 + pulse, 0, Math.PI * 2);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.stroke();
    roundRect(counting.s.x - 26, counting.s.y - STONE_R - 30, 52, 20, 9);
    ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fill();
    text('SHOT', counting.s.x, counting.s.y - STONE_R - 19, 13, TEAMS[counting.s.team].dark, 'center', 900);
  }
  if (G.state === 'sliding' && G.active && (G.sweeping || (G.active.team === 'ai' && G.aiSweeps))) {
    const b = brushPos(G.active);
    drawBrush(b.x, b.y, b.angle);
  }
  drawHUD();
  drawOverlay();
}

// ---------- deterministic screenshot scenes (?shot=title|sweep|house|result) ----------
function presetStone(team, x, y, handleAngle) {
  return { x, y, vx: 0, vy: 0, spin: 1, team, moving: false, dead: false, touched: true, handleAngle };
}
function presetTrail(fromX, fromY, toX, toY, count) {
  G.trail = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const side = i % 2 === 0 ? 15 : -15;
    G.trail.push({
      x: fromX + (toX - fromX) * t + side,
      y: fromY + (toY - fromY) * t,
      life: 0.25 + t * 0.75, max: 1, angle: -Math.PI / 2,
    });
  }
}
function setupShot(name) {
  G.shot = name;
  G.time = 2.2;
  if (name === 'title') {
    G.state = 'title'; G.end = 2; G.hammer = 'you';
    G.scores = { you: 3, ai: 2 }; G.endScores = [{ you: 3, ai: 0 }];
    G.order = ['ai', 'you', 'ai', 'you', 'ai', 'you', 'ai', 'you']; G.turn = 5;
    G.stones = [
      presetStone('you', HOUSE.x - 14, HOUSE.y - 10, 0.4),
      presetStone('ai', HOUSE.x + 46, HOUSE.y + 26, 2.1),
      presetStone('you', HOUSE.x - 62, HOUSE.y + 52, 1.2),
      presetStone('ai', HOUSE.x + 8, HOUSE.y - 78, 2.8),
      presetStone('ai', CX - 30, 330, 0.9),
      presetStone('you', CX + 18, 452, -0.5),
    ];
    G.active = G.stones[5];
    G.sweeping = true;
    presetTrail(CX + 18, 640, CX + 18, 478, 22);
    say('End 2: you hold the hammer and shot stone. Sweep it home!');
  } else if (name === 'sweep') {
    G.state = 'sliding'; G.end = 3; G.hammer = 'ai';
    G.scores = { you: 4, ai: 4 }; G.endScores = [{ you: 3, ai: 0 }, { you: 1, ai: 4 }];
    G.order = ['you', 'ai', 'you', 'ai', 'you', 'ai', 'you', 'ai']; G.turn = 4;
    G.stones = [
      presetStone('ai', HOUSE.x + 20, HOUSE.y - 18, 2.4),
      presetStone('you', HOUSE.x - 52, HOUSE.y + 34, 0.7),
      presetStone('ai', HOUSE.x - 88, HOUSE.y - 44, 1.6),
      presetStone('you', CX + 44, 318, 2.9),
      presetStone('you', CX - 22, 468, -0.4),
    ];
    const active = G.stones[4];
    active.vx = 6; active.vy = -210; active.moving = true;
    G.active = active;
    G.sweeping = true;
    presetTrail(CX - 22, 688, CX - 22, 500, 26);
    say('Sweeping hard: less friction, straighter line, stone carries to the house.');
  } else if (name === 'house') {
    G.state = 'aim'; G.end = 4; G.hammer = 'you';
    G.scores = { you: 5, ai: 4 }; G.endScores = [{ you: 3, ai: 0 }, { you: 1, ai: 4 }, { you: 1, ai: 0 }];
    G.order = ['ai', 'you', 'ai', 'you', 'ai', 'you', 'ai', 'you']; G.turn = 7;
    G.aim = { angle: -Math.PI / 2 + 0.075, power: 50, spin: -1 };
    G.stones = [
      presetStone('ai', HOUSE.x + 12, HOUSE.y - 6, 2.2),
      presetStone('you', HOUSE.x - 38, HOUSE.y + 22, 0.3),
      presetStone('you', HOUSE.x + 58, HOUSE.y + 48, 1.4),
      presetStone('ai', HOUSE.x - 76, HOUSE.y - 38, 2.7),
      presetStone('ai', HOUSE.x + 30, HOUSE.y - 84, 1.0),
      presetStone('you', CX - 16, 322, 0.8),
      presetStone('ai', CX + 58, 392, 2.0),
    ];
    presetTrail(CX - 60, 560, CX - 30, 430, 12);
    say('Last stone of the match, hammer in hand. Draw to the button to win.');
  } else if (name === 'result') {
    G.state = 'matchEnd'; G.end = 4; G.hammer = 'ai';
    G.scores = { you: 6, ai: 4 };
    G.endScores = [{ you: 3, ai: 0 }, { you: 1, ai: 4 }, { you: 1, ai: 0 }, { you: 1, ai: 0 }];
    G.order = ['ai', 'you', 'ai', 'you', 'ai', 'you', 'ai', 'you']; G.turn = 8;
    G.lastEndText = 'You score 1 in end 4.';
    G.stones = [
      presetStone('you', HOUSE.x - 8, HOUSE.y + 4, 0.5),
      presetStone('ai', HOUSE.x + 52, HOUSE.y - 30, 2.3),
      presetStone('you', HOUSE.x - 58, HOUSE.y - 48, 1.1),
      presetStone('ai', HOUSE.x + 84, HOUSE.y + 58, 2.9),
      presetStone('you', CX + 26, 340, 0.2),
      presetStone('ai', CX - 48, 410, 1.8),
    ];
    presetTrail(CX + 10, 600, CX + 24, 470, 14);
    say(matchResultText());
  }
}

// ---------- main loop ----------
function resize() {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
}
window.addEventListener('resize', resize);
resize();

const shotParam = new URLSearchParams(window.location.search).get('shot');
if (shotParam && ['title', 'sweep', 'house', 'result'].includes(shotParam)) setupShot(shotParam);
else {
  // A lively sheet behind the title, so the first thing seen is real curling.
  setupShot('title');
  G.shot = null;
  G.state = 'title';
  G.sweeping = false;
  G.active = null;
  G.end = 1; G.scores = { you: 0, ai: 0 }; G.endScores = []; G.hammer = 'you'; G.turn = 0;
  G.order = ['ai', 'you', 'ai', 'you', 'ai', 'you', 'ai', 'you'];
  say('Four ends against the Frost AI. You hold the hammer first.');
}

let last = performance.now();
function frame(now) {
  const dt = clamp((now - last) / 1000, 0, 0.05);
  last = now;
  G.time += dt;
  G.shake = Math.max(0, G.shake - dt * 14);
  if (!G.shot) {
    updateAimKeys(dt);
    if (G.state === 'aiWait') {
      G.aiTimer -= dt;
      if (G.aiTimer <= 0) {
        const shot = aiChooseShot();
        launch('ai', shot.angle, shot.power, shot.spin);
      }
    }
    if (G.state === 'sliding') {
      const wantSweep = (mouse.down || keys.has('Space')) && G.sweepArmed;
      G.sweeping = wantSweep && G.active && G.active.team === 'you';
      stepPhysics(dt);
    }
    for (const p of G.trail) p.life -= dt * 0.45;
    G.trail = G.trail.filter((p) => p.life > 0);
  }
  render();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
