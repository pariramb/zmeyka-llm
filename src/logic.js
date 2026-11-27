'use strict';
// Move selection: iterative-deepening paranoid alpha-beta over simultaneous moves.
// We pick our move, then the (closest) opponents pick the joint reply that is worst for us,
// and the turn is resolved with the real rules (so head-to-heads are handled exactly).
// Leaves are scored with a Voronoi territory evaluation that knows when body segments vacate.

const { DIR_NAMES, fromRequest, neighbor, step } = require('./engine');

const WIN = 1e6;
const LOSS = -1e6;
const DRAW = -5e5;
const DECIDED = 9e5;
const MAX_DEPTH = 40;
const MAX_SEARCHED_OPPONENTS = 2;

class Timeout extends Error {}

const now = () => performance.now();

// ---------- scratch buffers (sized lazily for the board) ----------
let bufN = 0;
let freeAt, dist, owner, queue, occ;
let occStamp = 1;
function ensureBuffers(N) {
  if (N === bufN) return;
  bufN = N;
  freeAt = new Int16Array(N);
  dist = new Int16Array(N);
  owner = new Int8Array(N);
  queue = new Int32Array(N);
  occ = new Int32Array(N);
  occStamp = 1;
}

// Default evaluation weights; the arena can override them to A/B test.
const DEFAULT_WEIGHTS = {
  territory: 2.0,
  lenAhead: 30,
  lenBehind: 40,
  lenCap: 5,
  foodNear: 1.5,
  foodHungry: 5,
  foodFar: 0.3,
  hungryHealth: 35,
  trapped: 1200,
  oppTrapped: 800,
};

// ---------- move generation ----------
// Moves for snake i that do not hit a wall or a body segment that will still be there next turn.
function safeMoves(s, i) {
  const W = s.w, H = s.h;
  ensureBuffers(W * H);
  const stamp = ++occStamp;
  for (let j = 0; j < s.snakes.length; j++) {
    const sn = s.snakes[j];
    if (!sn.alive) continue;
    const b = sn.body;
    // the tail vacates unless it is stacked (snake ate last turn) - body[len-2]==body[len-1] covers it
    for (let k = 0; k < b.length - 1; k++) occ[b[k]] = stamp;
  }
  const head = s.snakes[i].body[0];
  const res = [];
  for (let d = 0; d < 4; d++) {
    const c = neighbor(head, d, W, H);
    if (c >= 0 && occ[c] !== stamp) res.push(d);
  }
  return res;
}

// Greedy policy for opponents we do not search (only used with 4+ snakes).
function greedyMove(s, i) {
  const m = safeMoves(s, i);
  if (!m.length) return 0;
  const head = s.snakes[i].body[0];
  let best = m[0], bestD = 1e9;
  for (const d of m) {
    const c = neighbor(head, d, s.w, s.h);
    for (const f of s.food) {
      const dd = Math.abs((c % s.w) - (f % s.w)) + Math.abs(((c / s.w) | 0) - ((f / s.w) | 0));
      if (dd < bestD) { bestD = dd; best = d; }
    }
  }
  return best;
}

// ---------- evaluation ----------
function evaluate(s, W8) {
  const W = s.w, H = s.h, N = W * H;
  const snakes = s.snakes;
  const n = snakes.length;
  freeAt.fill(0);
  dist.fill(-1);
  owner.fill(-1);
  let qe = 0;
  const lens = [];
  for (let j = 0; j < n; j++) {
    const sn = snakes[j];
    lens.push(sn.body.length);
    if (!sn.alive) continue;
    const b = sn.body, len = b.length;
    for (let k = 0; k < len; k++) {
      const t = len - k;
      if (t > freeAt[b[k]]) freeAt[b[k]] = t;
    }
  }
  for (let j = 0; j < n; j++) {
    const sn = snakes[j];
    if (!sn.alive) continue;
    const h = sn.body[0];
    dist[h] = 0;
    owner[h] = j;
    queue[qe++] = h;
  }
  let qs = 0;
  while (qs < qe) {
    const c = queue[qs++];
    const o = owner[c];
    if (o < 0) continue; // contested cell, nobody expands from it
    const d = dist[c] + 1;
    const x = c % W, y = (c / W) | 0;
    for (let k = 0; k < 4; k++) {
      let nc;
      if (k === 0) { if (y + 1 >= H) continue; nc = c + W; }
      else if (k === 1) { if (y === 0) continue; nc = c - W; }
      else if (k === 2) { if (x === 0) continue; nc = c - 1; }
      else { if (x + 1 >= W) continue; nc = c + 1; }
      if (freeAt[nc] > d) continue;
      const dn = dist[nc];
      if (dn === -1) {
        dist[nc] = d;
        owner[nc] = o;
        queue[qe++] = nc;
      } else if (dn === d) {
        const po = owner[nc];
        if (po >= 0 && po !== o) {
          if (lens[o] > lens[po]) owner[nc] = o;
          else if (lens[o] === lens[po]) owner[nc] = -2;
        }
      }
    }
  }
  const terr = new Array(n).fill(0);
  for (let q = 0; q < qe; q++) {
    const o = owner[queue[q]];
    if (o >= 0) terr[o]++;
  }
  let myFood = 1e9;
  for (const f of s.food) {
    if (dist[f] >= 0 && (owner[f] === 0 || owner[f] === -2) && dist[f] < myFood) myFood = dist[f];
  }

  const me = snakes[0];
  const myLen = me.body.length;
  let oppTerr = 0, oppLen = 0, oppTrappedCount = 0, oppAlive = 0;
  for (let j = 1; j < n; j++) {
    if (!snakes[j].alive) continue;
    oppAlive++;
    if (terr[j] > oppTerr) oppTerr = terr[j];
    if (lens[j] > oppLen) oppLen = lens[j];
    if (terr[j] < lens[j]) oppTrappedCount++;
  }

  let score = W8.territory * (terr[0] - oppTerr);
  if (terr[0] < myLen) score -= W8.trapped * (1 - terr[0] / myLen);
  score += W8.oppTrapped * oppTrappedCount;

  const diff = myLen - oppLen;
  if (diff > 0) score += W8.lenAhead * Math.min(diff, W8.lenCap);
  else score += W8.lenBehind * Math.max(diff, -W8.lenCap);

  const health = me.health;
  if (myFood < 1e9) {
    let w;
    if (health < W8.hungryHealth) w = W8.foodHungry;
    else if (diff <= 1 || oppAlive > 1) w = W8.foodNear;
    else w = W8.foodFar;
    score -= w * myFood;
    if (myFood > health) score -= 400;
  } else if (health < 25) {
    score -= (25 - health) * 30;
  }
  score += health * 0.05;
  return score;
}

// ---------- search ----------
class Searcher {
  constructor(state, deadline, weights) {
    this.deadline = deadline;
    this.W8 = weights || DEFAULT_WEIGHTS;
    this.nodes = 0;
    this.killerMe = new Int8Array(MAX_DEPTH + 2).fill(-1);
    this.killerOpp = new Array(MAX_DEPTH + 2).fill(null);
    // choose which opponents are searched (closest to our head)
    const W = state.w;
    const myHead = state.snakes[0].body[0];
    const others = [];
    for (let j = 1; j < state.snakes.length; j++) {
      if (!state.snakes[j].alive) continue;
      const h = state.snakes[j].body[0];
      const dd = Math.abs((h % W) - (myHead % W)) + Math.abs(((h / W) | 0) - ((myHead / W) | 0));
      others.push([dd, j]);
    }
    others.sort((a, b) => a[0] - b[0]);
    this.searched = others.slice(0, MAX_SEARCHED_OPPONENTS).map((o) => o[1]);
    this.greedy = others.slice(MAX_SEARCHED_OPPONENTS).map((o) => o[1]);
  }

  tick() {
    if ((++this.nodes & 255) === 0 && now() > this.deadline) throw new Timeout();
  }

  // value of a position reached after a step
  child(s, depth, alpha, beta, ply) {
    const snakes = s.snakes;
    let oppAlive = 0;
    for (let j = 1; j < snakes.length; j++) if (snakes[j].alive) oppAlive++;
    if (!snakes[0].alive) return (oppAlive === 0 ? DRAW : LOSS) + ply;
    if (oppAlive === 0) return WIN - ply;
    if (depth === 0) { this.tick(); return evaluate(s, this.W8); }
    return this.maxNode(s, depth, alpha, beta, ply);
  }

  maxNode(s, depth, alpha, beta, ply) {
    let moves = safeMoves(s, 0);
    if (!moves.length) return LOSS + ply + 1;
    const k = this.killerMe[ply];
    if (k >= 0) {
      const idx = moves.indexOf(k);
      if (idx > 0) { moves = moves.slice(); moves.splice(idx, 1); moves.unshift(k); }
    }
    let best = -Infinity;
    for (const m of moves) {
      const v = this.minNode(s, m, depth, alpha, beta, ply);
      if (v > best) {
        best = v;
        if (v > alpha) {
          alpha = v;
          if (alpha >= beta) { this.killerMe[ply] = m; break; }
        }
      }
    }
    return best;
  }

  oppCombos(s) {
    const lists = [];
    for (const j of this.searched) {
      if (!s.snakes[j].alive) continue;
      const m = safeMoves(s, j);
      lists.push([j, m.length ? m : [0]]);
    }
    const combos = [];
    const base = new Array(s.snakes.length).fill(0);
    for (const j of this.greedy) if (s.snakes[j].alive) base[j] = greedyMove(s, j);
    const rec = (idx) => {
      if (idx === lists.length) { combos.push(base.slice()); return; }
      const [j, ms] = lists[idx];
      for (const m of ms) { base[j] = m; rec(idx + 1); }
    };
    rec(0);
    return combos;
  }

  minNode(s, myMove, depth, alpha, beta, ply) {
    const combos = this.oppCombos(s);
    const killer = this.killerOpp[ply];
    if (killer) {
      for (let c = 1; c < combos.length; c++) {
        if (sameMoves(combos[c], killer)) { const t = combos[c]; combos[c] = combos[0]; combos[0] = t; break; }
      }
    }
    let best = Infinity;
    for (const moves of combos) {
      moves[0] = myMove;
      const v = this.child(step(s, moves), depth - 1, alpha, beta, ply + 1);
      if (v < best) {
        best = v;
        if (v < beta) {
          beta = v;
          if (beta <= alpha) { this.killerOpp[ply] = moves; break; }
        }
      }
    }
    return best;
  }

  // returns [{move, score}] sorted best-first; scores of non-best moves are upper bounds
  root(s, moves, depth) {
    let alpha = -Infinity;
    const out = [];
    for (const m of moves) {
      const v = this.minNode(s, m, depth, alpha, Infinity, 0);
      out.push({ move: m, score: v });
      if (v > alpha) alpha = v;
    }
    out.sort((a, b) => b.score - a.score);
    return out;
  }
}

function sameMoves(a, b) {
  for (let i = 1; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Main entry: state -> {move (index), depth, score, nodes}
function chooseMove(state, budgetMs, weights, maxDepth) {
  const t0 = now();
  ensureBuffers(state.w * state.h);
  let moves = safeMoves(state, 0);
  if (moves.length === 0) {
    // everything kills us: prefer staying on the board
    const head = state.snakes[0].body[0];
    for (let d = 0; d < 4; d++) if (neighbor(head, d, state.w, state.h) >= 0) return { move: d, depth: 0, score: LOSS, nodes: 0 };
    return { move: 0, depth: 0, score: LOSS, nodes: 0 };
  }
  if (moves.length === 1) return { move: moves[0], depth: 0, score: 0, nodes: 0 };

  const searcher = new Searcher(state, t0 + budgetMs, weights);
  let best = moves[0], bestScore = -Infinity, depthDone = 0;
  let lastNonLosing = null;
  const limit = Math.min(maxDepth || MAX_DEPTH, MAX_DEPTH);
  for (let depth = 1; depth <= limit; depth++) {
    let res;
    try {
      res = searcher.root(state, moves, depth);
    } catch (e) {
      if (e instanceof Timeout) break;
      throw e;
    }
    depthDone = depth;
    best = res[0].move;
    bestScore = res[0].score;
    moves = res.map((r) => r.move);
    if (bestScore > LOSS + DECIDED / 10 && bestScore > DRAW + 1000) lastNonLosing = best;
    else if (bestScore < -DECIDED / 2) break; // forced loss vs perfect play found
    if (bestScore > DECIDED) break; // forced win
  }
  // If a perfect opponent can always kill us, keep the move that survived the deepest search.
  if (bestScore < -DECIDED / 2 && lastNonLosing !== null) best = lastNonLosing;
  return { move: best, depth: depthDone, score: bestScore, nodes: searcher.nodes, ms: now() - t0 };
}

function moveFromRequest(req, opts = {}) {
  const state = fromRequest(req);
  const timeout = (req.game && req.game.timeout) || 500;
  const budget = opts.budgetMs != null ? opts.budgetMs : Math.max(30, Math.min(timeout * 0.6, timeout - 180));
  const r = chooseMove(state, budget, opts.weights, opts.maxDepth);
  return { move: DIR_NAMES[r.move], info: r };
}

module.exports = { chooseMove, moveFromRequest, evaluate, safeMoves, DEFAULT_WEIGHTS };
