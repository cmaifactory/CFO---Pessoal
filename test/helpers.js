import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createContext } from '../server/context.js';
import { createApp } from '../server/app.js';

// ---- Pluggy falso: valida o contrato (POST /auth -> X-API-KEY) e serve dados configuráveis ----
export function startFakePluggy() {
  const state = {
    clientId: 'cid-test', clientSecret: 'secret-test', apiKey: 'KEY-1', authCalls: 0, items: {}, accounts: {}, transactions: {}, bills: {}, investments: {}, loans: {},
    anthropicReplies: [], anthropicCalls: [],
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (url.pathname === '/v1/messages') {
        state.anthropicCalls.push({ headers: req.headers, body: JSON.parse(raw) });
        const reply = state.anthropicReplies.shift();
        return reply ? send(200, { content: [{ type: 'text', text: reply }] }) : send(500, { error: 'x' });
      }
      if (url.pathname === '/auth' && req.method === 'POST') {
        const b = JSON.parse(raw || '{}');
        state.authCalls++;
        if (b.clientId !== state.clientId || b.clientSecret !== state.clientSecret) return send(403, { message: 'bad credentials' });
        return send(200, { apiKey: state.apiKey });
      }
      if (req.headers['x-api-key'] !== state.apiKey) return send(403, { message: 'Missing or invalid API key' });
      if (url.pathname === '/connect_token' && req.method === 'POST') return send(200, { accessToken: 'connect-token-xyz' });
      const q = url.searchParams;
      const m = url.pathname.match(/^\/items\/([^/]+)$/);
      if (m) return state.items[m[1]] ? send(200, state.items[m[1]]) : send(404, { message: 'Item not found' });
      if (url.pathname === '/consents') return send(200, { results: state.items[q.get('itemId')]?.consent ? [state.items[q.get('itemId')].consent] : [] });
      if (url.pathname === '/identity') return state.identity?.[q.get('itemId')] ? send(200, { fullName: state.identity[q.get('itemId')] }) : send(404, { message: 'not found' });
      if (url.pathname === '/accounts') return send(200, { results: state.accounts[q.get('itemId')] || [] });
      if (url.pathname === '/transactions') return send(410, { message: 'This endpoint is deprecated. Use GET /v2/transactions with cursor pagination instead.' });
      const mv2 = url.pathname.match(/^\/v2\/transactions(?:\/(.+))?$/);
      if (mv2) {
        if (state.delayMs) return setTimeout(() => respondTx(), state.delayMs);
        return respondTx();
        function respondTx() {
        if (q.has('from') || q.has('to')) return send(400, { message: "Query parameters 'from', 'to' are not accepted by this endpoint" });
        const all = state.transactions[q.get('accountId')] || [];
        for (const k of q.keys()) if (k !== 'accountId') return send(400, { message: `Query parameter '${k}' is not accepted by this endpoint` });
        const size = 200, start = Number(mv2[1]) || 0;
        const next = start + size < all.length ? `/${start + size}` : null;
        return send(200, { results: all.slice(start, start + size), next });
        }
      }
      if (url.pathname === '/bills') return send(200, { total: 1, totalPages: 1, page: 1, results: state.bills[q.get('accountId')] || [] });
      if (url.pathname === '/investments') return send(200, { results: state.investments[q.get('itemId')] || [] });
      if (url.pathname === '/loans') return send(200, { results: state.loans[q.get('itemId')] || [] });
      send(404, { message: 'not found' });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ state, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}

export async function startApp(fake, envExtra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfo-test-'));
  const env = { DATA_DIR: dir, APP_SECRET: 'x'.repeat(32), PLUGGY_BASE_URL: fake.url, ANTHROPIC_BASE_URL: fake.url, PGLITE_DIR: 'memory', ...envExtra };
  const ctx = await createContext(env);
  const server = await new Promise((r) => { const s = createApp(ctx).listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { ctx, db: ctx.db, base, config: ctx.config, syncer: ctx.syncer, close: async () => { server.close(); await ctx.db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
export class Client {
  constructor(base) { this.base = base; this.cookie = ''; }
  async req(method, p, body, headers = {}) {
    const res = await fetch(this.base + p, {
      method, headers: { 'content-type': 'application/json', ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json, headers: res.headers };
  }
  get(p) { return this.req('GET', p); }
  post(p, b = {}) { return this.req('POST', p, b); }
  put(p, b = {}) { return this.req('PUT', p, b); }
  del(p) { return this.req('DELETE', p); }
}
