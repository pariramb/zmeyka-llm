'use strict';
const http = require('http');
const { moveFromRequest } = require('./logic');

const PORT = Number(process.env.PORT) || 8000;
const BUDGET = process.env.MOVE_BUDGET_MS ? Number(process.env.MOVE_BUDGET_MS) : undefined;
const VERBOSE = process.env.VERBOSE === '1';

const INFO = {
  apiversion: '1',
  author: process.env.BS_AUTHOR || 'zmeyka',
  color: process.env.BS_COLOR || '#2bb673',
  head: process.env.BS_HEAD || 'smart-caterpillar',
  tail: process.env.BS_TAIL || 'coffee',
  version: '1.0.0',
};

function send(res, code, obj) {
  const body = obj === undefined ? '' : JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET') return send(res, 200, INFO);
  if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    let body;
    try { body = JSON.parse(raw || '{}'); } catch { return send(res, 400, { error: 'bad json' }); }
    const path = req.url.split('?')[0].replace(/\/+$/, '');
    if (path === '/start' || path === '/end') return send(res, 200, {});
    if (path === '/move') {
      try {
        const opts = BUDGET != null ? { budgetMs: BUDGET } : {};
        const r = moveFromRequest(body, opts);
        if (VERBOSE) console.log(`turn ${body.turn}: ${r.move} depth=${r.info.depth} score=${Math.round(r.info.score)} nodes=${r.info.nodes} ${Math.round(r.info.ms || 0)}ms`);
        return send(res, 200, { move: r.move });
      } catch (e) {
        console.error('move error', e);
        return send(res, 200, { move: 'up' });
      }
    }
    return send(res, 404, { error: 'not found' });
  });
});

server.keepAliveTimeout = 65000;
server.listen(PORT, '0.0.0.0', () => console.log(`zmeyka listening on :${PORT}`));
