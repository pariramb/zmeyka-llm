'use strict';
// Compact Battlesnake "standard" rules engine used both by the search and by the local arena.
// Cells are indices y*W + x, y grows "up" like the official API.

const DX = [0, 0, -1, 1];
const DY = [1, -1, 0, 0];
const DIR_NAMES = ['up', 'down', 'left', 'right'];

// state = { w, h, snakes:[{id, body:int[], health, alive}], food:int[], hazards:Set|null, hazardDamage }
function fromRequest(req) {
  const b = req.board;
  const W = b.width;
  const youId = req.you.id;
  const ordered = [req.you].concat(b.snakes.filter((s) => s.id !== youId));
  const snakes = ordered.map((s) => ({
    id: s.id,
    body: s.body.map((p) => p.y * W + p.x),
    health: s.health,
    alive: true,
  }));
  const hz = b.hazards && b.hazards.length ? new Set(b.hazards.map((p) => p.y * W + p.x)) : null;
  const settings = (req.game && req.game.ruleset && req.game.ruleset.settings) || {};
  return {
    w: W,
    h: b.height,
    snakes,
    food: b.food.map((p) => p.y * W + p.x),
    hazards: hz,
    hazardDamage: settings.hazardDamagePerTurn != null ? settings.hazardDamagePerTurn : 14,
  };
}

function neighbor(c, d, W, H) {
  const x = (c % W) + DX[d];
  const y = ((c / W) | 0) + DY[d];
  if (x < 0 || x >= W || y < 0 || y >= H) return -1;
  return y * W + x;
}

// Apply one turn. moves[i] is a direction index for snake i (ignored for dead snakes).
// Returns a new state (input is not mutated). Food spawning is left to the caller.
function step(s, moves) {
  const W = s.w, H = s.h;
  const n = s.snakes.length;
  const ns = new Array(n);
  for (let i = 0; i < n; i++) {
    const sn = s.snakes[i];
    if (!sn.alive) { ns[i] = sn; continue; }
    const b = sn.body, len = b.length;
    const nb = new Array(len);
    nb[0] = neighbor(b[0], moves[i], W, H);
    for (let k = 1; k < len; k++) nb[k] = b[k - 1];
    let health = sn.health - 1;
    if (s.hazards && nb[0] >= 0 && s.hazards.has(nb[0])) health -= s.hazardDamage;
    ns[i] = { id: sn.id, body: nb, health, alive: true };
  }
  // feed
  let food = s.food;
  if (food.length) {
    let newFood = null;
    for (let f = 0; f < food.length; f++) {
      const fc = food[f];
      let eaten = false;
      for (let i = 0; i < n; i++) {
        const sn = ns[i];
        if (sn.alive && sn !== s.snakes[i] && sn.body[0] === fc) {
          sn.health = 100;
          sn.body.push(sn.body[sn.body.length - 1]);
          eaten = true;
        }
      }
      if (eaten) {
        if (!newFood) newFood = food.slice(0, f);
      } else if (newFood) newFood.push(fc);
    }
    if (newFood) food = newFood;
  }
  // eliminate
  const dead = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const sn = ns[i];
    if (sn === s.snakes[i]) { dead[i] = true; continue; } // already dead before
    if (sn.health <= 0 || sn.body[0] < 0) dead[i] = true;
  }
  const kill = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    if (dead[i]) continue;
    const a = ns[i].body, head = a[0], la = a.length;
    for (let k = 1; k < la; k++) if (a[k] === head) { kill[i] = true; break; }
    if (kill[i]) continue;
    for (let j = 0; j < n && !kill[i]; j++) {
      if (j === i || dead[j]) continue;
      const b = ns[j].body, lb = b.length;
      if (b[0] === head && la <= lb) { kill[i] = true; break; }
      for (let k = 1; k < lb; k++) if (b[k] === head) { kill[i] = true; break; }
    }
  }
  for (let i = 0; i < n; i++) {
    if (ns[i] === s.snakes[i]) continue;
    if (dead[i] || kill[i]) ns[i] = { id: ns[i].id, body: ns[i].body, health: ns[i].health, alive: false };
  }
  return { w: W, h: H, snakes: ns, food, hazards: s.hazards, hazardDamage: s.hazardDamage };
}

module.exports = { DX, DY, DIR_NAMES, fromRequest, neighbor, step };
