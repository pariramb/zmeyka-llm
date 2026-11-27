'use strict';
// Plays a few games of search-vs-search and reports depth / nodes / timing per move.
const { step } = require('../src/engine');
const { chooseMove } = require('../src/logic');
const budget = Number(process.argv[2] || 250);
let rngState = 7;
const rng = () => ((rngState = (rngState * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const W = 11;
let s = { w: 11, h: 11, snakes: [
  { id: 'a', body: [1 * W + 1, 1 * W + 1, 1 * W + 1], health: 100, alive: true },
  { id: 'b', body: [9 * W + 9, 9 * W + 9, 9 * W + 9], health: 100, alive: true }],
  food: [0 * W + 2, 10 * W + 8, 5 * W + 5], hazards: null, hazardDamage: 14 };
const depths = [], times = [], nps = [];
for (let turn = 0; turn < 300; turn++) {
  if (s.snakes.filter((x) => x.alive).length < 2) break;
  const moves = [];
  for (let i = 0; i < 2; i++) {
    const view = { ...s, snakes: i === 0 ? s.snakes : [s.snakes[1], s.snakes[0]] };
    const r = chooseMove(view, budget);
    moves.push(r.move);
    if (r.depth) { depths.push(r.depth); times.push(r.ms); nps.push(r.nodes / r.ms * 1000); }
  }
  s = step(s, moves);
  if (s.food.length === 0 || rng() < 0.15) { const c = Math.floor(rng() * 121); if (!s.snakes.some((x) => x.body.includes(c))) s.food = s.food.concat([c]); }
}
const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
console.log(`moves searched ${depths.length}, avg depth ${avg(depths).toFixed(1)}, min ${Math.min(...depths)}, max ${Math.max(...depths)}, avg ms ${avg(times).toFixed(0)}, max ms ${Math.max(...times).toFixed(0)}, avg evals/s ${(avg(nps) / 1000).toFixed(0)}k`);
