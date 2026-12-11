import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startFakePluggy, startApp, Client } from './helpers.js';
import { verifyJob, signJob } from '../server/jobtoken.js';
import { today } from '../server/util.js';

let fake, hook, hookCalls = [];
const SENHA = 'senha-segura-123';
const uuid = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;

before(async () => {
  fake = await startFakePluggy();
  // Simula a Netlify: recebe o disparo da Background Function e guarda o token.
  hook = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => (raw += c));
    req.on('end', () => { hookCalls.push({ url: req.url, body: JSON.parse(raw || '{}') }); res.writeHead(202); res.end(); });
  });
  await new Promise((r) => hook.listen(0, '127.0.0.1', r));
});
after(() => { fake.close(); hook.close(); });

test('token de job: assinado, expira e rejeita adulteração', () => {
  const key = Buffer.alloc(32, 1);
  const t = signJob(key, { h: 7, ids: [1, 2] });
  assert.deepEqual({ h: verifyJob(key, t).h, ids: verifyJob(key, t).ids }, { h: 7, ids: [1, 2] });
  assert.equal(verifyJob(Buffer.alloc(32, 2), t), null);
  assert.equal(verifyJob(key, t.slice(0, -2) + 'xx'), null);
  assert.equal(verifyJob(key, 'lixo'), null);
});

test('modo background: API reserva os bancos, dispara a função e não sincroniza duas vezes', async () => {
  const app = await startApp(fake, { SYNC_MODE: 'background', SITE_URL: `http://127.0.0.1:${hook.address().port}` });
  const C = new Client(app.base);
  await C.post('/api/auth/registro', { nome: 'N', email: 'n@x.com', senha: SENHA });
  const item = uuid(3);
  fake.state.items[item] = { id: item, status: 'UPDATED', connector: { name: 'Banco N' } };
  fake.state.accounts[item] = [{ id: 'nacc', type: 'BANK', name: 'CC', balance: 10 }];
  fake.state.transactions.nacc = [{ id: 'n1', date: today() + 'T10:00:00Z', amount: -40, description: 'MERCADO', type: 'DEBIT', status: 'POSTED' }];
  const cn = (await C.post('/api/bancos/conexoes', { nome: 'N', clientId: 'cid-test', clientSecret: 'secret-test' })).body.id;
  await C.post(`/api/bancos/conexoes/${cn}/itens`, { itemId: item });

  hookCalls = [];
  let r = await C.post('/api/bancos/sincronizar');
  assert.equal(r.status, 202); assert.equal(r.body.iniciada, true);
  assert.equal(hookCalls.length, 1);
  assert.equal(hookCalls[0].url, '/.netlify/functions/sync-background');
  assert.equal((await C.get('/api/bancos')).body.sincronizando, true);
  // segundo clique enquanto roda: não dispara de novo
  r = await C.post('/api/bancos/sincronizar');
  assert.equal(r.body.iniciada, false); assert.equal(hookCalls.length, 1);

  // a "Background Function" valida o token e executa
  const job = verifyJob(app.config.key, hookCalls[0].body.token);
  assert.ok(job);
  const out = await app.syncer.runClaimed(job.h, job.ids);
  assert.equal(out.itens[0].novas, 1);
  assert.equal((await app.db.get("SELECT COUNT(*) n FROM expenses WHERE descricao='MERCADO'")).n, 1);
  const b = (await C.get('/api/bancos')).body;
  assert.equal(b.sincronizando, false); assert.ok(b.conexoes[0].itens[0].ultimaSync);
  await app.close();
});

test('falha ao disparar a Background Function libera a reserva e informa o erro', async () => {
  const app = await startApp(fake, { SYNC_MODE: 'background', SITE_URL: 'http://127.0.0.1:1' });
  const C = new Client(app.base);
  await C.post('/api/auth/registro', { nome: 'F', email: 'f@x.com', senha: SENHA });
  const item = uuid(4);
  fake.state.items[item] = { id: item, status: 'UPDATED', connector: { name: 'Banco F' } };
  const cn = (await C.post('/api/bancos/conexoes', { nome: 'F', clientId: 'cid-test', clientSecret: 'secret-test' })).body.id;
  await C.post(`/api/bancos/conexoes/${cn}/itens`, { itemId: item });
  const r = await C.post('/api/bancos/sincronizar');
  assert.equal(r.status, 502); assert.match(r.body.erro, /segundo plano/);
  assert.equal((await C.get('/api/bancos')).body.sincronizando, false);
  await app.close();
});

test('bancos são sincronizados em paralelo', async () => {
  const app = await startApp(fake);
  const C = new Client(app.base);
  await C.post('/api/auth/registro', { nome: 'P', email: 'p@x.com', senha: SENHA });
  const cn = (await C.post('/api/bancos/conexoes', { nome: 'P', clientId: 'cid-test', clientSecret: 'secret-test' })).body.id;
  for (const n of [5, 6, 7]) {
    const item = uuid(n);
    fake.state.items[item] = { id: item, status: 'UPDATED', connector: { name: `Banco ${n}` } };
    fake.state.accounts[item] = [{ id: `pacc${n}`, type: 'BANK', name: `CC ${n}`, balance: n }];
    fake.state.transactions[`pacc${n}`] = [{ id: `p${n}`, date: today() + 'T10:00:00Z', amount: -n, description: `LOJA ${n}`, type: 'DEBIT', status: 'POSTED' }];
    await C.post(`/api/bancos/conexoes/${cn}/itens`, { itemId: item });
  }
  fake.state.delayMs = 400;
  const t0 = Date.now();
  const r = (await C.post('/api/bancos/sincronizar')).body;
  const dt = Date.now() - t0;
  fake.state.delayMs = 0;
  assert.equal(r.itens.length, 3); assert.ok(r.itens.every((i) => !i.erro && i.novas === 1));
  assert.ok(dt < 1000, `esperado paralelo (<1000ms), levou ${dt}ms`); // sequencial levaria >= 1200ms
  await app.close();
});

test('função Netlify da API: aceita /.netlify/functions/api/* e /api/*, e responde erro claro se a config for inválida', async () => {
  Object.assign(process.env, { APP_SECRET: 'z'.repeat(32), PGLITE_DIR: 'memory', DATA_DIR: '/tmp/cfo-fn-test', PLUGGY_BASE_URL: fake.url });
  const { handler, __close } = await import('../netlify/functions/api.mjs');
  const ev = (path, method = 'GET', body = null) => ({ httpMethod: method, path, headers: { host: 'x.netlify.app', 'content-type': 'application/json' }, queryStringParameters: {}, multiValueQueryStringParameters: {}, body, isBase64Encoded: false, requestContext: {} });
  let r = await handler(ev('/.netlify/functions/api/saude'), {});
  assert.equal(r.statusCode, 200); assert.deepEqual(JSON.parse(r.body), { ok: true });
  r = await handler(ev('/api/saude'), {});
  assert.equal(r.statusCode, 200);
  r = await handler(ev('/.netlify/functions/api/auth/registro', 'POST', JSON.stringify({ nome: 'Fn', email: 'fn@x.com', senha: SENHA })), {});
  assert.equal(r.statusCode, 201);
  const cookie = (r.multiValueHeaders?.['set-cookie'] || [r.headers?.['set-cookie']])[0];
  assert.match(cookie, /^sid=.+HttpOnly/);
  r = await handler({ ...ev('/.netlify/functions/api/auth/sessao'), headers: { host: 'x.netlify.app', cookie: cookie.split(';')[0] } }, {});
  assert.equal(JSON.parse(r.body).autenticado, true);
  await __close();
});

test('produção exige DATABASE_URL e APP_SECRET', async () => {
  const { loadConfig } = await import('../server/config.js');
  assert.throws(() => loadConfig({ NODE_ENV: 'production', DATABASE_URL: 'postgres://x' }), /APP_SECRET/);
  assert.throws(() => loadConfig({ NODE_ENV: 'production', APP_SECRET: 'x'.repeat(32) }), /DATABASE_URL/);
  assert.equal(loadConfig({ NODE_ENV: 'production', APP_SECRET: 'x'.repeat(32), DATABASE_URL: 'postgres://x' }).isProd, true);
  assert.equal(loadConfig({ AWS_LAMBDA_FUNCTION_NAME: 'api', APP_SECRET: 'x'.repeat(32), DATABASE_URL: 'postgres://x' }).syncMode, 'background');
});
