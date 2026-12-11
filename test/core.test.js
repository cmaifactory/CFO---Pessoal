import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startFakePluggy, startApp, Client } from './helpers.js';
import { today, addDays } from '../server/util.js';
import { planoDividas } from '../server/debtplan.js';
import { encrypt, decrypt } from '../server/crypto.js';

const HAS = fs.existsSync(new URL('../data/dados-cfo-2026.json', import.meta.url)); // dados reais ficam fora do git
let fake, app, A, B;
const SENHA = 'senha-segura-123';
before(async () => {
  fake = await startFakePluggy();
  app = await startApp(fake);
  A = new Client(app.base); B = new Client(app.base);
});
after(async () => { await app.close(); fake.close(); });

test('cadastro, login, convite do casal e isolamento por household', async () => {
  let r = await A.post('/api/auth/registro', { nome: 'Gustavo', email: 'g@x.com', senha: 'curta' });
  assert.equal(r.status, 400);
  r = await A.post('/api/auth/registro', { nome: 'Gustavo', email: 'g@x.com', senha: SENHA });
  assert.equal(r.status, 201);
  const convite = r.body.household.codigoConvite;
  assert.equal((await A.get('/api/auth/eu')).body.email, 'g@x.com');

  // segundo usuário entra no MESMO household pelo convite; terceiro estoura o limite de 2
  const J = new Client(app.base);
  r = await J.post('/api/auth/registro', { nome: 'Jessica', email: 'j@x.com', senha: SENHA, convite });
  assert.equal(r.status, 201);
  assert.equal(r.body.household.id, (await A.get('/api/auth/eu')).body.household.id);
  r = await new Client(app.base).post('/api/auth/registro', { nome: 'Z', email: 'z@x.com', senha: SENHA, convite });
  assert.equal(r.status, 400);

  // household separado não enxerga dados do primeiro
  await B.post('/api/auth/registro', { nome: 'Outro', email: 'o@x.com', senha: SENHA });
  const d = await A.post('/api/despesas', { descricao: 'Luz', valor: 100, vencimento: '2026-12-15' });
  assert.equal(d.status, 201);
  assert.equal((await B.get('/api/despesas?mes=2026-12')).body.length, 0);
  assert.equal((await B.put(`/api/despesas/${d.body.id}`, { descricao: 'x', valor: 1, vencimento: '2026-12-15' })).status, 404);
  assert.equal((await B.del(`/api/despesas/${d.body.id}`)).status, 404);
  assert.equal((await J.get('/api/despesas?mes=2026-12')).body.length, 1); // cônjuge enxerga (consolidado)

  assert.equal((await new Client(app.base).get('/api/despesas')).status, 401);
  assert.equal((await A.post('/api/auth/login', { email: 'g@x.com', senha: 'errada-errada' })).status, 401);
  // CSRF: origem estranha e content-type errado
  assert.equal((await A.req('POST', '/api/despesas', {}, { origin: 'https://evil.example' })).status, 403);
});

test('migração: 372 lançamentos, totais mensais conferem com a especificação e é única', { skip: !HAS && 'data/dados-cfo-2026.json ausente' }, async () => {
  const json = JSON.parse(fs.readFileSync(new URL('../data/dados-cfo-2026.json', import.meta.url)));
  await A.del(`/api/despesas/${(await A.get('/api/despesas?mes=2026-12')).body.find((e) => e.descricao === 'Luz').id}`);
  const B2 = new Client(app.base);
  await B2.post('/api/auth/registro', { nome: 'M', email: 'm@x.com', senha: SENHA });
  const r = await B2.post('/api/importar/despesas', json);
  assert.equal(r.status, 201);
  assert.equal(r.body.imported, 372);
  assert.ok(r.body.warnings.length >= 6, 'avisos de datas saneadas');

  const esperado = { '2026-01': 8567.86, '2026-02': 8151.63, '2026-03': 8619.88, '2026-04': 7354.98, '2026-05': 8170.84, '2026-06': 9080.33, '2026-07': 8006.73,
    '2026-08': 7826.92, '2026-09': 9245.32, '2026-10': 17252.52, '2026-11': 10465.9, '2026-12': 10419.7, '2027-01': 9671.23 };
  let total2026 = 0;
  for (const [mes, v] of Object.entries(esperado)) {
    const res = await B2.get(`/api/resumo?mes=${mes}`);
    assert.equal(Math.round(res.body.despesas * 100), Math.round(v * 100), mes);
    if (mes.startsWith('2026')) total2026 += res.body.despesas;
  }
  assert.equal(Math.round(total2026 * 100), 11316261);
  // datas de pagamento inválidas foram saneadas
  const jul = (await B2.get('/api/despesas?mes=2026-07')).body.find((e) => e.descricao === 'ENTRADA');
  assert.equal(jul.pagoEm, '2026-07-16');
  const set = (await B2.get('/api/despesas?mes=2026-09')).body.find((e) => e.descricao === 'CAROL');
  assert.equal(set.pagoEm, '2026-09-30');
  // importação única: segunda vez não sobrescreve
  assert.equal((await B2.post('/api/importar/despesas', json)).status, 409);
});

test('despesas: baixa, reabrir, vencida derivada; receitas; resumo', async () => {
  const t = today();
  const v = await A.post('/api/despesas', { descricao: 'Internet', valor: '125,66', vencimento: addDays(t, -3) });
  assert.equal(v.body.valor, 125.66);
  assert.equal(v.body.statusExibido, 'Vencido');
  const p = await A.post(`/api/despesas/${v.body.id}/pagar`, {});
  assert.equal(p.body.status, 'Pago'); assert.equal(p.body.pagoEm, t);
  assert.equal((await A.post(`/api/despesas/${v.body.id}/reabrir`)).body.statusExibido, 'Vencido');
  assert.equal((await A.post('/api/despesas', { descricao: '', valor: 1, vencimento: t })).status, 400);
  assert.equal((await A.post('/api/despesas', { descricao: 'x', valor: -5, vencimento: t })).status, 400);
  assert.equal((await A.post('/api/despesas', { descricao: 'x', valor: 5, vencimento: '2026-02-30' })).status, 400);
  await A.post('/api/receitas', { descricao: 'Salário', valor: 5000, data: t });
  const r = (await A.get(`/api/resumo?mes=${t.slice(0, 7)}`)).body;
  assert.equal(r.receitas, 5000);
  assert.ok(r.vencidas.some((e) => e.descricao === 'Internet'));
  assert.equal(r.serie.length, 12);
});

test('plano de dívidas: menor negociação primeiro, esforço = total/12', () => {
  const mk = (id, neg, face) => ({ id, credor: `C${id}`, face_cents: face, negociacao_cents: neg, quitada: 0 });
  const p = planoDividas([mk(1, 90000, 500000), mk(2, 10000, 20000), mk(3, 20000, 30000), { ...mk(4, 999, 1), quitada: 1 }], '2026-12');
  assert.deepEqual(p.itens.map((i) => i.id), [2, 3, 1]);
  assert.equal(p.totais.esforco_mensal_cents, 10000);
  assert.deepEqual(p.itens.map((i) => i.mes_indice), [1, 3, 12]);
  assert.equal(p.itens[0].mes, '2026-12'); assert.equal(p.itens[2].mes, '2027-11');
  assert.equal(p.totais.desconto_cents, 430000);
});

test('dívidas via API e consultor (local e IA mockada)', async () => {
  await A.post('/api/dividas', { credor: '99PAY CashLoan', face: 58504.56, negociacao: 5058.93 });
  const d2 = await A.post('/api/dividas', { credor: 'Loja', face: 1000, negociacao: 300 });
  const plano = (await A.get('/api/dividas-plano')).body;
  assert.equal(plano.itens[0].credor, 'Loja');
  assert.equal(plano.totais.esforcoMensal, Math.round((5358.93 / 12) * 100) / 100);
  await A.post(`/api/dividas/${d2.body.id}/quitar`);
  assert.equal((await A.get('/api/dividas-plano')).body.itens.length, 1);
  const local = await A.post('/api/consultor/dividas', {});
  assert.equal(local.body.fonte, 'local'); assert.match(local.body.texto, /99PAY/);
  const fin = await A.post('/api/consultor/financeiro', { mes: today().slice(0, 7), pergunta: 'Onde economizo?' });
  assert.equal(fin.body.fonte, 'local');
  assert.equal((await A.get('/api/consultor/financeiro')).body.length, 1);
});

test('consultor com chave Anthropic usa o contexto real e sem inventar; falha cai no local', async () => {
  const X = await startApp(fake, { ANTHROPIC_API_KEY: 'sk-test' });
  const C = new Client(X.base);
  await C.post('/api/auth/registro', { nome: 'IA', email: 'ia@x.com', senha: SENHA });
  await C.post('/api/despesas', { descricao: 'Aluguel', valor: 1500, vencimento: addDays(today(), 2) });
  fake.state.anthropicReplies.push('## Plano\nCorte o supérfluo.');
  const r = await C.post('/api/consultor/financeiro', { pergunta: 'resumo' });
  assert.equal(r.body.fonte, 'ia'); assert.match(r.body.texto, /Corte/);
  const call = fake.state.anthropicCalls.at(-1);
  assert.equal(call.headers['x-api-key'], 'sk-test');
  assert.match(call.body.messages[0].content, /Aluguel/);
  assert.match(call.body.system, /Nunca execute|nunca execute/i);
  const r2 = await C.post('/api/consultor/financeiro', {}); // sem resposta programada -> HTTP 500 da IA
  assert.equal(r2.body.fonte, 'local'); assert.match(r2.body.texto, /IA indisponível/);
  await X.close();
});

test('importação de dívidas em lote (CSV do Serasa) ignora duplicadas e valida linhas', async () => {
  const D = new Client(app.base);
  await D.post('/api/auth/registro', { nome: 'D', email: 'd@x.com', senha: SENHA });
  const linhas = [{ credor: '99PAY CashLoan', origem: 'Serasa', face: 58504.56, negociacao: 5058.93, vencimento: '2025-03-10' }, { credor: 'Loja Y', face: 300, negociacao: 90 }];
  let r = await D.post('/api/dividas/importar', { linhas });
  assert.deepEqual(r.body, { importadas: 2, duplicadas: 0 });
  r = await D.post('/api/dividas/importar', { linhas });
  assert.deepEqual(r.body, { importadas: 0, duplicadas: 2 });
  assert.equal((await D.post('/api/dividas/importar', { linhas: [{ credor: '', face: 1 }] })).status, 400);
  assert.equal((await D.post('/api/dividas/importar', { linhas: [] })).status, 400);
  assert.equal((await D.get('/api/dividas')).body.length, 2);
});

test('criptografia de credenciais', () => {
  const k = Buffer.alloc(32, 7);
  const c = encrypt(k, 'segredo');
  assert.ok(!c.includes('segredo')); assert.equal(decrypt(k, c), 'segredo');
  assert.throws(() => decrypt(Buffer.alloc(32, 8), c));
});

test('exportação, auditoria e exclusão LGPD', async () => {
  const E = new Client(app.base);
  await E.post('/api/auth/registro', { nome: 'E', email: 'e@x.com', senha: SENHA });
  await E.post('/api/despesas', { descricao: 'Teste; com "aspas"', valor: 10, vencimento: '2026-12-20' });
  const ex = await E.get('/api/conta/exportar');
  assert.equal(ex.body.despesas.length, 1);
  const csv = await E.get('/api/conta/exportar?formato=csv&tabela=despesas');
  assert.match(csv.body, /"Teste; com ""aspas"""/);
  assert.ok((await E.get('/api/conta/auditoria')).body.length >= 2);
  assert.equal((await E.post('/api/conta/excluir', { confirmacao: 'EXCLUIR', senha: 'errada-errada' })).status, 403);
  assert.equal((await E.post('/api/conta/excluir', { confirmacao: 'EXCLUIR', senha: SENHA })).status, 200);
  assert.equal((await E.post('/api/auth/login', { email: 'e@x.com', senha: SENHA })).status, 401);
  assert.equal((await app.db.get("SELECT COUNT(*) n FROM expenses WHERE descricao LIKE 'Teste%'")).n, 0);
});
