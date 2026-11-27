'use strict';
// Local duel arena. Usage:
//   node sim/arena.js [games=40] [A=search] [B=greedy] [budgetMs=150]
// Policies: search, search:<depth>, greedy, random, server:<url> (any running Battlesnake, e.g. http://localhost:8000)
// Runs games in parallel worker threads (one game per thread, each single-threaded).
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const os = require('os');
const { step } = require('../src/engine');
const baselines = require('./baselines');

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Standard 11x11 setup: snakes on fixed start points of equal parity, food next to each snake + center.
function initialState(n, rng, W = 11, H = 11) {
  const corners = [[1, 1], [1, H - 2], [W - 2, 1], [W - 2, H - 2]];
  const cards = [[1, (H - 1) / 2], [(W - 1) / 2, 1], [W - 2, (H - 1) / 2], [(W - 1) / 2, H - 2]];
  const pool = (rng() < 0.5 ? corners : cards).slice();
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const snakes = [];
  const food = [];
  const cx = (W - 1) / 2, cy = (H - 1) / 2;
  for (let i = 0; i < n; i++) {
    const [x, y] = pool[i];
    const c = y * W + x;
    snakes.push({ id: 's' + i, body: [c, c, c], health: 100, alive: true });
    const opts = [[x - 1, y - 1], [x - 1, y + 1], [x + 1, y - 1], [x + 1, y + 1]].filter(([fx, fy]) =>
      fx >= 0 && fy >= 0 && fx < W && fy < H && Math.abs(fx - cx) + Math.abs(fy - cy) < Math.abs(x - cx) + Math.abs(y - cy) && !(fx === cx && fy === cy));
    if (opts.length) { const [fx, fy] = opts[Math.floor(rng() * opts.length)]; food.push(fy * W + fx); }
  }
  food.push(cy * W + cx);
  return { w: W, h: H, snakes, food, hazards: null, hazardDamage: 14 };
}

function spawnFood(s, rng) {
  const MIN_FOOD = 1, CHANCE = 0.15;
  let want = 0;
  if (s.food.length < MIN_FOOD) want = MIN_FOOD - s.food.length;
  else if (rng() < CHANCE) want = 1;
  if (!want) return;
  const used = new Uint8Array(s.w * s.h);
  for (const sn of s.snakes) if (sn.alive) for (const c of sn.body) used[c] = 1;
  for (const f of s.food) used[f] = 1;
  const free = [];
  for (let c = 0; c < used.length; c++) if (!used[c]) free.push(c);
  s.food = s.food.slice();
  for (let k = 0; k < want && free.length; k++) {
    const idx = Math.floor(rng() * free.length);
    s.food.push(free[idx]);
    free.splice(idx, 1);
  }
}

function toRequest(s, i, turn) {
  const W = s.w;
  const pt = (c) => ({ x: c % W, y: (c / W) | 0 });
  const snake = (sn) => ({
    id: sn.id, name: sn.id, health: sn.health, body: sn.body.map(pt), head: pt(sn.body[0]), length: sn.body.length, latency: '0', shout: '',
  });
  const alive = s.snakes.filter((sn) => sn.alive);
  return {
    game: { id: 'local', ruleset: { name: 'standard', version: 'v1', settings: {} }, map: 'standard', timeout: 500, source: 'custom' },
    turn,
    board: { width: W, height: s.h, food: s.food.map(pt), hazards: [], snakes: alive.map(snake) },
    you: snake(s.snakes[i]),
  };
}

function makePolicy(spec, budget) {
  if (spec === 'greedy') return { fn: baselines.greedy };
  if (spec === 'random') return { fn: baselines.randomSafe };
  if (spec.startsWith('search')) {
    const parts = spec.split(':');
    const depth = parts[1] ? Number(parts[1]) : undefined;
    let weights;
    if (parts[2]) weights = { ...require('../src/logic').DEFAULT_WEIGHTS, ...JSON.parse(parts.slice(2).join(':')) };
    return { fn: baselines.searchPolicy(budget, weights, depth) };
  }
  if (spec.startsWith('server:')) {
    const url = spec.slice(7).replace(/\/$/, '');
    return {
      remote: true,
      fn: async (s, i, rng, turn) => {
        const t0 = Date.now();
        const r = await fetch(url + '/move', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(toRequest(s, i, turn)) });
        const j = await r.json();
        const ms = Date.now() - t0;
        return { d: ['up', 'down', 'left', 'right'].indexOf(j.move), ms };
      },
    };
  }
  throw new Error('unknown policy ' + spec);
}

async function playGame(specs, seed, budget) {
  const rng = mulberry32(seed);
  const pols = specs.map((sp) => makePolicy(sp, budget));
  let s = initialState(specs.length, rng);
  let turn = 0;
  let maxMs = 0;
  while (true) {
    const alive = s.snakes.filter((sn) => sn.alive).length;
    if (alive <= 1 || turn > 1000) break;
    const moves = [];
    for (let i = 0; i < s.snakes.length; i++) {
      if (!s.snakes[i].alive) { moves.push(0); continue; }
      const t0 = performance.now();
      let d = await pols[i].fn(s, i, rng, turn);
      let ms = performance.now() - t0;
      if (d && typeof d === 'object') { ms = d.ms; d = d.d; }
      if (ms > maxMs) maxMs = ms;
      moves.push(d < 0 ? 0 : d);
    }
    s = step(s, moves);
    spawnFood(s, rng);
    turn++;
  }
  const winner = s.snakes.findIndex((sn) => sn.alive);
  return { winner, turns: turn, maxMs };
}

if (!isMainThread) {
  (async () => {
    for (const job of workerData.jobs) {
      const r = await playGame(job.specs, job.seed, workerData.budget);
      // map back to A/B when sides were swapped
      const winner = r.winner < 0 ? -1 : job.swap ? 1 - r.winner : r.winner;
      parentPort.postMessage({ ...r, winner });
    }
  })();
} else {
  const games = Number(process.argv[2] || 40);
  const A = process.argv[3] || 'search';
  const B = process.argv[4] || 'greedy';
  const budget = Number(process.argv[5] || 150);
  const remote = A.startsWith('server:') || B.startsWith('server:');
  const threads = remote ? 1 : Math.max(1, Math.min(os.cpus().length - 2, games));
  const jobs = [];
  const seed0 = Number(process.env.SEED || 1000);
  for (let g = 0; g < games; g++) {
    const swap = g % 2 === 1;
    jobs.push({ seed: seed0 + g, swap, specs: swap ? [B, A] : [A, B] });
  }
  const per = Array.from({ length: threads }, () => []);
  jobs.forEach((j, k) => per[k % threads].push(j));
  let done = 0, winA = 0, winB = 0, draw = 0, turns = 0, maxMs = 0;
  const t0 = Date.now();
  for (const list of per) {
    const w = new Worker(__filename, { workerData: { jobs: list, budget } });
    w.on('message', (r) => {
      done++;
      if (r.winner === 0) winA++; else if (r.winner === 1) winB++; else draw++;
      turns += r.turns;
      maxMs = Math.max(maxMs, r.maxMs);
      if (done === games) {
        console.log(`${A} vs ${B}: A wins ${winA}, B wins ${winB}, draws ${draw} | avg turns ${(turns / games).toFixed(0)} | max move ${maxMs.toFixed(0)}ms | ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      }
    });
    w.on('error', (e) => { console.error(e); process.exit(1); });
  }
}
