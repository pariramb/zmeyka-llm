'use strict';
// Simple reference opponents for local testing. Each policy: (state, i, rng) -> direction index.
const { neighbor } = require('../src/engine');
const { safeMoves, chooseMove } = require('../src/logic');

function flood(s, start, limit) {
  const W = s.w, H = s.h;
  const blocked = new Uint8Array(W * H);
  for (const sn of s.snakes) if (sn.alive) for (let k = 0; k < sn.body.length - 1; k++) blocked[sn.body[k]] = 1;
  if (blocked[start]) return 0;
  const seen = new Uint8Array(W * H);
  const q = [start];
  seen[start] = 1;
  let n = 0;
  while (q.length && n < limit) {
    const c = q.pop();
    n++;
    for (let d = 0; d < 4; d++) {
      const nc = neighbor(c, d, W, H);
      if (nc >= 0 && !seen[nc] && !blocked[nc]) { seen[nc] = 1; q.push(nc); }
    }
  }
  return n;
}

function manhattan(a, b, W) {
  return Math.abs((a % W) - (b % W)) + Math.abs(((a / W) | 0) - ((b / W) | 0));
}

// random move that does not immediately hit a wall/body
function randomSafe(s, i, rng) {
  const m = safeMoves(s, i);
  if (!m.length) return 0;
  return m[Math.floor(rng() * m.length)];
}

// "novice-like": safe moves, avoid risky head-to-heads, prefer space, then nearest food
function greedy(s, i, rng) {
  const me = s.snakes[i];
  const m = safeMoves(s, i);
  if (!m.length) return 0;
  const len = me.body.length;
  let best = m[0], bestScore = -Infinity;
  for (const d of m) {
    const c = neighbor(me.body[0], d, s.w, s.h);
    let score = 0;
    const space = flood(s, c, len * 2);
    if (space < len) score -= 1000 - space;
    for (let j = 0; j < s.snakes.length; j++) {
      if (j === i || !s.snakes[j].alive) continue;
      const o = s.snakes[j];
      if (manhattan(o.body[0], c, s.w) === 1) score += o.body.length >= len ? -500 : 50;
    }
    let fd = 99;
    for (const f of s.food) fd = Math.min(fd, manhattan(c, f, s.w));
    score -= fd * (me.health < 50 ? 3 : 1);
    score += rng() * 0.1;
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

// our searcher, but with a perspective swap (search code assumes "me" is snake 0)
function searchPolicy(budgetMs, weights, maxDepth) {
  return (s, i) => {
    const order = [i];
    for (let j = 0; j < s.snakes.length; j++) if (j !== i) order.push(j);
    const view = { ...s, snakes: order.map((j) => s.snakes[j]) };
    return chooseMove(view, budgetMs, weights, maxDepth).move;
  };
}

module.exports = { randomSafe, greedy, searchPolicy };
