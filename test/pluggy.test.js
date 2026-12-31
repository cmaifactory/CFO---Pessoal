import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startFakePluggy, startApp, Client } from './helpers.js';
import { today, addDays } from '../server/util.js';

const HAS = fs.existsSync(new URL('../data/dados-cfo-2026.json', import.meta.url)); // dados reais ficam fora do git
let fake, app, C;
const SENHA = 'senha-segura-123';
const ITEM1 = '11111111-1111-4111-8111-111111111111';
const ITEM2 = '22222222-2222-4222-8222-222222222222';
const T = today();

before(async () => {
  fake = await startFakePluggy();
  app = await startApp(fake);
  C = new Client(app.base);
  await C.post('/api/auth/registro', { nome: 'Gustavo', email: 'g@x.com', senha: SENHA });
  if (HAS) await C.post('/api/importar/despesas', JSON.parse(fs.readFileSync(new URL('../data/dados-cfo-2026.json', import.meta.url))));
  await C.post('/api/receitas', { descricao: 'Salario Gu', valor: 5000, data: '2026-06-05' });

  fake.state.items[ITEM1] = { id: ITEM1, status: 'UPDATED', connector: { name: 'Banco A' }, consent: { expiresAt: addDays(T, 10) + 'T00:00:00Z' } };
  fake.state.items[ITEM2] = { id: ITEM2, status: 'UPDATED', connector: { name: 'Banco B (Jessica)' } };
  fake.state.accounts[ITEM1] = [
    { id: 'acc-a', type: 'BANK', subtype: 'CHECKING_ACCOUNT', name: 'Conta Corrente A', balance: 1500.5, number: '12345-6' },
    { id: 'card-a', type: 'CREDIT', subtype: 'CREDIT_CARD', name: 'Cartão Roxo', balance: 750 },
  ];
  fake.state.accounts[ITEM2] = [{ id: 'acc-b', type: 'BANK', subtype: 'CHECKING_ACCOUNT', name: 'Conta Jessica', balance: 300 }];
  const tx = (id, date, amount, description, type, category) => ({ id, date: date + 'T12:00:00Z', amount, description, type, category, status: 'POSTED' });
  fake.state.transactions['acc-a'] = [
    tx('t1', '2026-05-30', -599.89, 'Boleto Condominio Edificio', 'DEBIT', 'Housing'),   // casa com CONDOMINIO jun (já pago, sem duplicar)
    tx('t2', '2026-04-11', -216.39, 'Pagamento Faculdade', 'DEBIT', 'Education'),       // dá baixa em FACULDADE abr (em aberto)
    tx('t3', '2026-12-01', -25, 'PADARIA XYZ', 'DEBIT', 'Groceries'),                   // vira despesa nova do banco
    tx('t4', '2026-12-05', 5000, 'SALARIO EMPRESA LTDA', 'CREDIT', 'Salary'),           // vira receita
    tx('t5', '2026-12-06', -1000, 'PIX ENVIADO JESSICA', 'DEBIT', 'Transfers'),         // par de transferência interna
    tx('t6', '2026-06-05', 5000, 'Salario Gu', 'CREDIT', 'Salary'),                     // casa com receita manual (sem duplicar)
  ];
  for (const m of ['2026-08', '2026-09', '2026-10']) fake.state.transactions['acc-a'].push(tx(`net${m}`, m + '-10', -55.9, 'NETFLIX.COM 123', 'DEBIT'));
  fake.state.transactions['acc-b'] = [tx('t7', '2026-12-06', 1000, 'PIX RECEBIDO GUSTAVO', 'CREDIT', 'Transfers')];
  fake.state.transactions['card-a'] = [tx('c1', '2026-12-02', 300, 'LOJA CARTAO', 'DEBIT', 'Shopping'), tx('c2', '2026-12-03', 450, 'MERCADO CARTAO', 'DEBIT', 'Groceries')];
  fake.state.bills['card-a'] = [{ id: 'bill-1', dueDate: addDays(T, -2) + 'T00:00:00Z', totalAmount: 750 }];
  fake.state.investments[ITEM1] = [{ id: 'inv1', name: 'CDB 110%', balance: 10000 }];
});
after(async () => { await app.close(); fake.close(); });

const count = async (sql, ...a) => (await app.db.get(sql, ...a)).n;
let connId;

test('credenciais: valida na Pluggy, guarda cifrado e nunca devolve o segredo', async () => {
  let r = await C.post('/api/bancos/conexoes', { nome: 'Gustavo', clientId: 'cid-test', clientSecret: 'errado' });
  assert.equal(r.status, 400);
  assert.ok(!JSON.stringify(r.body).includes('errado'));
  assert.equal(await count('SELECT COUNT(*) n FROM pluggy_connections'), 0);

  r = await C.post('/api/bancos/conexoes', { nome: 'Gustavo', clientId: 'cid-test', clientSecret: 'secret-test' });
  assert.equal(r.status, 201);
  connId = r.body.id;
  const raw = JSON.stringify(await app.db.all('SELECT * FROM pluggy_connections'));
  assert.ok(!raw.includes('secret-test') && !raw.includes('cid-test'), 'segredo em texto puro no banco!');
  const page = JSON.stringify((await C.get('/api/bancos')).body);
  assert.ok(!page.includes('secret-test') && !page.includes('cid-test'));

  assert.equal((await C.post(`/api/bancos/conexoes/${connId}/itens`, { itemId: 'nao-uuid' })).status, 400);
  assert.equal((await C.post(`/api/bancos/conexoes/${connId}/itens`, { itemId: '99999999-9999-4999-8999-999999999999' })).status, 400);
  assert.equal((await C.post(`/api/bancos/conexoes/${connId}/itens`, { itemId: ITEM1, nome: 'Banco A' })).status, 201);
  assert.equal((await C.post(`/api/bancos/conexoes/${connId}/itens`, { itemId: ITEM1 })).status, 400); // duplicado
  assert.equal((await C.post(`/api/bancos/conexoes/${connId}/itens`, { itemId: ITEM2, nome: 'Banco B' })).status, 201);
});

test('sincronização: dedup, conciliação com a planilha, transferência interna, cartão e fatura', { skip: !HAS && 'sem dados de migração' }, async () => {
  const antesDesp = await count('SELECT COUNT(*) n FROM expenses');
  const out = (await C.post('/api/bancos/sincronizar')).body;
  assert.ok(out.itens.every((i) => !i.erro), JSON.stringify(out));
  assert.equal(await count('SELECT COUNT(*) n FROM bank_transactions'), 12);
  assert.equal(out.transferenciasInternas, 1);

  // t1: ligou à despesa já paga da planilha, sem criar duplicada
  const cond = (await app.db.get("SELECT * FROM expenses WHERE descricao='CONDOMINIO' AND vencimento='2026-06-10'"));
  assert.ok(cond.bank_tx_id); assert.equal(cond.status, 'Pago'); assert.equal(cond.origem, 'migracao');
  // t2: baixa automática da FACULDADE de abril (estava em aberto)
  const fac = (await app.db.get("SELECT * FROM expenses WHERE descricao='FACULDADE' AND vencimento='2026-04-10'"));
  assert.equal(fac.status, 'Pago'); assert.equal(fac.pago_em, '2026-04-11'); assert.equal(fac.baixa_auto, 1);
  // a de maio continua em aberto
  assert.equal((await app.db.get("SELECT status FROM expenses WHERE descricao='FACULDADE' AND vencimento='2026-05-10'")).status, 'Em aberto');
  // t3 e t4: lançamentos novos do banco
  assert.equal(await count("SELECT COUNT(*) n FROM expenses WHERE descricao='PADARIA XYZ' AND origem='banco' AND categoria='Custo Diário'"), 1);
  assert.equal(await count("SELECT COUNT(*) n FROM incomes WHERE descricao LIKE 'SALARIO EMPRESA%' AND origem='banco'"), 1);
  // t6: receita manual conciliada, sem duplicar
  assert.equal(await count("SELECT COUNT(*) n FROM incomes WHERE data='2026-06-05'"), 1);
  assert.ok((await app.db.get("SELECT bank_tx_id FROM incomes WHERE data='2026-06-05'")).bank_tx_id);
  // t5+t7: transferência entre contas do casal NÃO é despesa nem receita
  assert.equal(await count("SELECT COUNT(*) n FROM bank_transactions WHERE classe='interna'"), 2);
  assert.equal(await count("SELECT COUNT(*) n FROM expenses WHERE descricao LIKE 'PIX ENVIADO%'"), 0);
  assert.equal(await count("SELECT COUNT(*) n FROM incomes WHERE descricao LIKE 'PIX RECEBIDO%'"), 0);
  // compras no cartão não viram despesa (a fatura é a conta a pagar)
  assert.equal(await count("SELECT COUNT(*) n FROM expenses WHERE descricao LIKE '%CARTAO'"), 0);
  const fatura = (await app.db.get("SELECT * FROM expenses WHERE external_key='bill:bill-1'"));
  assert.equal(fatura.valor_cents, 75000); assert.equal(fatura.status, 'Em aberto'); assert.equal(fatura.vencimento, addDays(T, -2));
  // saldos e produtos
  const b = (await C.get('/api/bancos')).body;
  assert.equal(b.contas.find((c) => c.nome === 'Conta Corrente A').saldo, 1500.5);
  assert.equal(b.produtos[0].saldo, 10000);
  assert.ok(b.alertas.some((a) => a.tipo === 'consentimento'));
  assert.equal(b.conexoes[0].itens[0].banco, 'Banco A');

  // novos lançamentos: despesas = antes + padaria + fatura (nada de duplicata)
  assert.equal(await count('SELECT COUNT(*) n FROM expenses'), antesDesp + 5); // padaria + fatura + 3 assinaturas
});

test('sincronizar de novo é idempotente; pagamento da fatura dá baixa; paginação', { skip: !HAS && 'sem dados de migração' }, async () => {
  const snapshot = async () => [await count('SELECT COUNT(*) n FROM expenses'), await count('SELECT COUNT(*) n FROM incomes'), await count('SELECT COUNT(*) n FROM bank_transactions')];
  const antes = await snapshot();
  await C.post('/api/bancos/sincronizar');
  assert.deepEqual(await snapshot(), antes);

  // pagamento da fatura sai da conta corrente
  fake.state.transactions['acc-a'].push({ id: 't8', date: addDays(T, -1) + 'T10:00:00Z', amount: -750, description: 'PAGAMENTO FATURA CARTAO ROXO', type: 'DEBIT', category: 'Credit card payment', status: 'POSTED' });
  // muitas transações para forçar paginação (pageSize=500)
  for (let i = 0; i < 520; i++) fake.state.transactions['acc-b'].push({ id: `bulk${i}`, date: '2026-11-15T00:00:00Z', amount: -(i + 1) / 100, description: `COMPRA ${i} LOJA${i}`, type: 'DEBIT', status: 'POSTED' });
  await C.post('/api/bancos/sincronizar');
  const fatura = (await app.db.get("SELECT * FROM expenses WHERE external_key='bill:bill-1'"));
  assert.equal(fatura.status, 'Pago'); assert.equal(fatura.baixa_auto, 1);
  assert.equal(await count("SELECT COUNT(*) n FROM expenses WHERE descricao LIKE 'PAGAMENTO FATURA%'"), 0, 'não duplicou a fatura');
  assert.equal(await count("SELECT COUNT(*) n FROM bank_transactions WHERE pluggy_id LIKE 'bulk%'"), 520);
  await C.post('/api/bancos/sincronizar');
  assert.equal(await count("SELECT COUNT(*) n FROM bank_transactions WHERE pluggy_id LIKE 'bulk%'"), 520);
});

test('correção do usuário: reclassifica, desfaz lançamento e aprende a regra', { skip: !HAS && 'sem dados de migração' }, async () => {
  const tx = (await C.get('/api/bancos/transacoes?q=PADARIA')).body[0];
  assert.equal(tx.classe, 'despesa');
  const r = await C.put(`/api/bancos/transacoes/${tx.id}`, { classe: 'interna' });
  assert.equal(r.body.classe, 'interna');
  assert.equal(await count("SELECT COUNT(*) n FROM expenses WHERE descricao='PADARIA XYZ'"), 0, 'despesa automática removida');
  // nova transação igual vem classificada pela regra aprendida
  fake.state.transactions['acc-a'].push({ id: 't9', date: addDays(T, -1) + 'T10:00:00Z', amount: -30, description: 'PADARIA XYZ', type: 'DEBIT', status: 'POSTED' });
  await C.post('/api/bancos/sincronizar');
  assert.equal((await app.db.get("SELECT classe FROM bank_transactions WHERE pluggy_id='t9'")).classe, 'interna');
  assert.equal(await count("SELECT COUNT(*) n FROM expenses WHERE descricao='PADARIA XYZ'"), 0);
  // categoria também é aprendida
  const lanc = (await C.get('/api/bancos/transacoes?q=LOJA CARTAO')).body;
  assert.ok(lanc[0]); // transação de cartão visível
  assert.equal((await C.put(`/api/bancos/transacoes/${tx.id}`, { classe: 'receita' })).status, 400); // débito não vira receita
  assert.equal((await C.put('/api/bancos/transacoes/999999', { classe: 'interna' })).status, 404);
});

test('erro de consentimento e credencial expirada ficam visíveis; isolamento entre households', { skip: !HAS && 'sem dados de migração' }, async () => {
  fake.state.items[ITEM2].status = 'LOGIN_ERROR';
  const o = (await C.post('/api/bancos/sincronizar')).body;
  assert.match(o.itens.find((i) => i.erro).erro, /nova autorização/);
  const b = (await C.get('/api/bancos')).body;
  assert.ok(b.alertas.some((a) => a.tipo === 'erro'));
  fake.state.items[ITEM2].status = 'UPDATED';

  // outro household não vê nada e não consegue sincronizar itens alheios
  const O = new Client(app.base);
  await O.post('/api/auth/registro', { nome: 'O', email: 'o@x.com', senha: SENHA });
  assert.equal((await O.get('/api/bancos')).body.contas.length, 0);
  assert.equal((await O.get('/api/bancos/transacoes')).body.length, 0);
  assert.equal((await O.del(`/api/bancos/conexoes/${connId}`)).status, 404);
  assert.equal((await O.post(`/api/bancos/conexoes/${connId}/itens`, { itemId: ITEM1 })).status, 404);

  // chave de API expirada na Pluggy: renova sozinho e segue
  fake.state.apiKey = 'KEY-2';
  const authAntes = fake.state.authCalls;
  const o2 = (await C.post('/api/bancos/sincronizar')).body;
  assert.ok(o2.itens.every((i) => !i.erro), JSON.stringify(o2));
  assert.ok(fake.state.authCalls > authAntes);
});

test('recorrências e remoção de conexão', { skip: !HAS && 'sem dados de migração' }, async () => {
  const rec = (await C.get('/api/bancos/recorrencias')).body;
  assert.ok(rec.some((r) => /NETFLIX/.test(r.descricao) && r.meses === 3 && r.valorMedio === 55.9));
  assert.equal((await C.del(`/api/bancos/conexoes/${connId}`)).status, 200);
  assert.equal(await count('SELECT COUNT(*) n FROM bank_accounts'), 0);
});

test('Pluggy Connect: token curto sem expor credenciais', async () => {
  const lista = await C.get('/api/bancos');
  const conn = lista.body.conexoes[0] || (await C.post('/api/bancos/conexoes', { nome: 'Gustavo', clientId: fake.state.clientId, clientSecret: fake.state.clientSecret })).body;
  const r = await C.post(`/api/bancos/conexoes/${conn.id}/connect-token`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.accessToken, 'connect-token-xyz');
  assert.match(r.body.connectUrl, /^https:\/\/cdn\.pluggy\.ai\//);
  assert.ok(!JSON.stringify(r.body).includes(fake.state.clientSecret));
});

test('Conta espelho (mesma conta devolvida 2x pela Pluggy) não duplica transações nem lançamentos', async () => {
  const ITEM3 = '33333333-3333-4333-8333-333333333333';
  fake.state.items[ITEM3] = { id: ITEM3, status: 'UPDATED', connector: { name: 'Banco Espelho' } };
  fake.state.accounts[ITEM3] = [
    { id: 'mir-1', type: 'BANK', subtype: 'CHECKING_ACCOUNT', name: 'itau', balance: 0, number: '99-3' },
    { id: 'mir-2', type: 'BANK', subtype: 'CHECKING_ACCOUNT', name: 'itau', balance: 72.22, number: '99-3' },
  ];
  const mk = (id) => ({ id, date: addDays(T, -3) + 'T12:00:00Z', amount: -509.07, description: 'PAGTO FINANC VEIC ESPELHO', type: 'DEBIT', status: 'POSTED' });
  fake.state.transactions['mir-1'] = [mk('m1')];
  fake.state.transactions['mir-2'] = [mk('m2')];
  const conn = (await C.get('/api/bancos')).body.conexoes[0];
  const it = await C.post(`/api/bancos/conexoes/${conn.id}/itens`, { itemId: ITEM3, nome: 'Espelho' });
  assert.equal(it.status, 201);
  await C.post('/api/bancos/sincronizar', { itemId: it.body.id });
  const count = async () => (await C.get('/api/despesas?mes=' + addDays(T, -3).slice(0, 7))).body.filter((d) => /ESPELHO/i.test(d.descricao)).length;
  assert.equal(await count(), 1);
  await C.post('/api/bancos/sincronizar', { itemId: it.body.id }); // idempotente
  assert.equal(await count(), 1);
});

test('Mesma conta em itens diferentes do mesmo login não duplica', async () => {
  const ITEM4 = '44444444-4444-4444-8444-444444444444';
  fake.state.items[ITEM4] = { id: ITEM4, status: 'UPDATED', connector: { name: 'Banco Espelho' } };
  fake.state.accounts[ITEM4] = [{ id: 'mir-3', type: 'BANK', subtype: 'CHECKING_ACCOUNT', name: 'itau', balance: 72.22, number: '99-3' }];
  fake.state.transactions['mir-3'] = [{ id: 'm3', date: addDays(T, -3) + 'T12:00:00Z', amount: -509.07, description: 'PAGTO FINANC VEIC ESPELHO', type: 'DEBIT', status: 'POSTED' }];
  const conn = (await C.get('/api/bancos')).body.conexoes[0];
  const it = await C.post(`/api/bancos/conexoes/${conn.id}/itens`, { itemId: ITEM4, nome: 'Outro item' });
  await C.post('/api/bancos/sincronizar', { itemId: it.body.id });
  const n = (await C.get('/api/despesas?mes=' + addDays(T, -3).slice(0, 7))).body.filter((d) => /ESPELHO/i.test(d.descricao)).length;
  assert.equal(n, 1);
});

test('Diagnóstico de duplicatas responde', async () => {
  const r = await C.get('/api/bancos/diagnostico');
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.contas) && Array.isArray(r.body.transacoesRepetidas));
});

test('Remover item desfaz os lançamentos gerados e não deixa órfãos que duplicam depois', async () => {
  const ITEM5 = '55555555-5555-4555-8555-555555555555';
  fake.state.items[ITEM5] = { id: ITEM5, status: 'UPDATED', connector: { name: 'Banco Orfao' } };
  fake.state.accounts[ITEM5] = [{ id: 'orf-1', type: 'BANK', subtype: 'CHECKING_ACCOUNT', name: 'orfao', balance: 1, number: '11-1' }];
  fake.state.transactions['orf-1'] = [{ id: 'o1', date: addDays(T, -2) + 'T12:00:00Z', amount: -77.77, description: 'COMPRA ORFAO XYZ', type: 'DEBIT', status: 'POSTED' }];
  const conn = (await C.get('/api/bancos')).body.conexoes[0];
  const mes = addDays(T, -2).slice(0, 7);
  const count = async () => (await C.get('/api/despesas?mes=' + mes)).body.filter((d) => /ORFAO/i.test(d.descricao)).length;
  const it = await C.post(`/api/bancos/conexoes/${conn.id}/itens`, { itemId: ITEM5, nome: 'Orfao' });
  await C.post('/api/bancos/sincronizar', { itemId: it.body.id });
  assert.equal(await count(), 1);
  await C.del(`/api/bancos/itens/${it.body.id}`);
  assert.equal(await count(), 0);
  const it2 = await C.post(`/api/bancos/conexoes/${conn.id}/itens`, { itemId: ITEM5, nome: 'Orfao de novo' });
  await C.post('/api/bancos/sincronizar', { itemId: it2.body.id });
  assert.equal(await count(), 1);
});

test('Pessoas ignoradas: Pix com a esposa não entra como receita nem despesa (retroativo e futuro)', async () => {
  const ITEM6 = '66666666-6666-4666-8666-666666666666';
  fake.state.items[ITEM6] = { id: ITEM6, status: 'UPDATED', connector: { name: 'Banco Pessoa' } };
  fake.state.accounts[ITEM6] = [{ id: 'pes-1', type: 'BANK', subtype: 'CHECKING_ACCOUNT', name: 'pessoa', balance: 1, number: '22-2' }];
  const d = addDays(T, -4);
  const tx = (id, amount, desc, type) => ({ id, date: d + 'T12:00:00Z', amount, description: desc, type, status: 'POSTED' });
  fake.state.transactions['pes-1'] = [tx('p1', -123.45, 'Pix enviado Maria Fulana de Tal', 'DEBIT'), tx('p2', 321.09, 'Pix recebido Maria Fulana de Tal', 'CREDIT'), tx('p3', -7.31, 'ZXQWV COMERCIO', 'DEBIT')];
  const conn = (await C.get('/api/bancos')).body.conexoes[0];
  const it = await C.post(`/api/bancos/conexoes/${conn.id}/itens`, { itemId: ITEM6, nome: 'Pessoa' });
  await C.post('/api/bancos/sincronizar', { itemId: it.body.id });
  const mes = d.slice(0, 7);
  const desp = async () => (await C.get('/api/despesas?mes=' + mes)).body.filter((x) => /MARIA FULANA|ZXQWV COMERCIO/i.test(x.descricao)).length;
  const rec = async () => (await C.get('/api/receitas?mes=' + mes)).body.filter((x) => /MARIA FULANA/i.test(x.descricao)).length;
  assert.equal(await desp(), 2); assert.equal(await rec(), 1);
  const add = await C.post('/api/bancos/pessoas', { nome: 'Maria Fulana' });
  assert.equal(add.status, 201); assert.equal(add.body.reclassificadas, 2);
  assert.equal(await desp(), 1); assert.equal(await rec(), 0); // só a padaria sobra
  fake.state.transactions['pes-1'].push({ id: 'p4', date: d + 'T13:00:00Z', amount: -50, description: 'PIX ENVIADO MARIA FULANA DE TAL 2', type: 'DEBIT', status: 'POSTED' });
  await C.post('/api/bancos/sincronizar', { itemId: it.body.id }); // futuro: já entra ignorada
  assert.equal(await desp(), 1);
  assert.equal((await C.post('/api/bancos/pessoas', { nome: 'Maria Fulana' })).status, 400);
  const del = await C.del(`/api/bancos/pessoas/${add.body.id}`);
  assert.equal(del.status, 200);
  assert.equal(await desp(), 3); assert.equal(await rec(), 1); // volta tudo ao normal
});

test('Modalidades, insights, investimentos e mercado respondem; correção de modalidade é aprendida', async () => {
  const mods = await C.get('/api/modalidades');
  assert.equal(mods.status, 200);
  assert.ok(mods.body.find((m) => m.id === 'alimentacao' && m.icone));
  await C.post('/api/despesas', { descricao: 'IFOOD *PEDIDO 123', valor: 45.9, vencimento: today(), pago: true });
  await C.post('/api/despesas', { descricao: 'ENEL DISTRIBUICAO', valor: 210, vencimento: today() });
  const mes = today().slice(0, 7);
  const mapa = (await C.get('/api/modalidades/mapa?mes=' + mes)).body;
  const lista = (await C.get('/api/despesas?mes=' + mes)).body;
  const ifood = lista.find((d) => /IFOOD/.test(d.descricao)), enel = lista.find((d) => /ENEL/.test(d.descricao));
  assert.equal(mapa.despesas[ifood.id], 'alimentacao');
  assert.equal(mapa.despesas[enel.id], 'consumo');
  const def = await C.post('/api/modalidades/definir', { id: ifood.id, tipo: 'despesa', modalidade: 'lazer' });
  assert.equal(def.status, 200);
  assert.equal((await C.get('/api/modalidades/mapa?mes=' + mes)).body.despesas[ifood.id], 'lazer');
  const resumo = (await C.get('/api/modalidades/resumo?mes=' + mes)).body;
  assert.ok(resumo.despesas.some((m) => m.id === 'consumo' && m.total >= 210));
  const ins = await C.get('/api/insights?mes=' + mes);
  assert.equal(ins.status, 200); assert.ok(Array.isArray(ins.body.itens));
  const inv = await C.get('/api/investimentos');
  assert.equal(inv.status, 200); assert.ok(Array.isArray(inv.body.itens));
  const news = await C.get('/api/mercado/noticias');
  assert.equal(news.status, 200); assert.ok(Array.isArray(news.body.itens));
  assert.equal((await C.post('/api/bancos/reclassificar', {})).status, 200);
});

test('Consultor recebe modalidades e alertas automáticos no contexto', async () => {
  const X = await startApp(fake, { ANTHROPIC_API_KEY: 'sk-test' });
  try {
    const CX = new Client(X.base);
    await CX.post('/api/auth/registro', { nome: 'Ana', email: 'ana@x.com', senha: SENHA });
    await CX.post('/api/despesas', { descricao: 'IFOOD *PEDIDO', valor: 80, vencimento: today(), pago: true });
    fake.state.anthropicReplies.push('Análise ok');
    const before = fake.state.anthropicCalls.length;
    const r = await CX.post('/api/consultor/financeiro', { mes: today().slice(0, 7) });
    assert.equal(r.status, 201);
    assert.equal(r.body.fonte, 'ia');
    const ctx = JSON.stringify(fake.state.anthropicCalls[before].body);
    assert.match(ctx, /por_modalidade/);
    assert.match(ctx, /Alimenta/);
    assert.match(ctx, /economia_potencial_mensal_estimada/);
  } finally { await X.close(); }
});

test('Investimentos 100% manual: zero sem informar, soma o que for informado', async () => {
  const X = await startApp(fake);
  try {
    const CX = new Client(X.base);
    await CX.post('/api/auth/registro', { nome: 'Rita', email: 'rita2@x.com', senha: SENHA });
    let inv = (await CX.get('/api/investimentos')).body;
    assert.equal(inv.total, 0); assert.deepEqual(inv.itens, []);
    assert.equal((await CX.put('/api/investimentos-manual', { conta: 'Nubank', saldo: 1500.5 })).status, 200);
    assert.equal((await CX.put('/api/investimentos-manual', { conta: 'Itaú', saldo: 200, pctCdi: 110 })).status, 200);
    assert.equal((await CX.put('/api/investimentos-manual', { conta: 'Nubank', saldo: 1000 })).status, 200); // atualiza, não duplica
    inv = (await CX.get('/api/investimentos')).body;
    assert.equal(inv.itens.length, 2); assert.equal(inv.total, 1200);
    assert.equal((await CX.put('/api/investimentos-manual', { conta: 'X', saldo: -5 })).status, 400);
    const id = inv.itens.find((i) => i.banco === 'Itaú').id;
    assert.equal((await CX.req('DELETE', `/api/investimentos-manual/${id}`)).status, 200);
    assert.equal((await CX.get('/api/investimentos')).body.total, 1000);
  } finally { await X.close(); }
});

test('Aba Cartões: fatura, limite, compras por modalidade', async () => {
  const X = await startApp(fake);
  try {
    const CX = new Client(X.base);
    await CX.post('/api/auth/registro', { nome: 'Carla', email: 'carla@x.com', senha: SENHA });
    const hid = (await X.db.get('SELECT id FROM households LIMIT 1')).id;
    const cn = await X.db.insert('INSERT INTO pluggy_connections (household_id, label, client_id_enc, client_secret_enc) VALUES (?, ?, ?, ?)', hid, 'c', 'x', 'x');
    const it = await X.db.insert('INSERT INTO pluggy_items (household_id, connection_id, item_id, connector_name) VALUES (?, ?, ?, ?)', hid, cn, 'it1', 'MeuPluggy');
    const ac = await X.db.insert('INSERT INTO bank_accounts (household_id, item_row_id, pluggy_id, name, type, subtype, number, balance_cents, credit_limit_cents, credit_available_cents, card_due_date) VALUES (?,?,?,?,?,?,?,?,?,?,?)', hid, it, 'cc1', 'VISA TESTE', 'CREDIT', 'CREDIT_CARD', '1327', 143371, 145000, 1629, '2099-01-10');
    const mes = today().slice(0, 7);
    await X.db.run('INSERT INTO bank_transactions (household_id, account_id, pluggy_id, data, descricao, valor_cents, tipo, classe) VALUES (?,?,?,?,?,?,?,?)', hid, ac, 't1', `${mes}-02`, 'IFOOD *PEDIDO', 5000, 'DEBIT', 'cartao');
    await X.db.run('INSERT INTO bank_transactions (household_id, account_id, pluggy_id, data, descricao, valor_cents, tipo, classe) VALUES (?,?,?,?,?,?,?,?)', hid, ac, 't2', `${mes}-03`, 'Pagamento recebido', 9000, 'CREDIT', 'cartao');
    const r = (await CX.get('/api/cartoes?mes=' + mes)).body;
    assert.equal(r.cartoes.length, 1);
    const c = r.cartoes[0];
    assert.equal(c.faturaAtual, 1433.71); assert.equal(c.limite, 1450); assert.equal(c.disponivel, 16.29); assert.equal(c.usoPct, 98.9);
    assert.equal(c.comprasMes, 50); assert.equal(c.porModalidade[0].id, 'alimentacao');
    assert.equal(r.totalFaturas, 1433.71);
  } finally { await X.close(); }
});

test('Boletos (DDA): lê xlsx, csv e texto; mês escolhido pelo usuário, dia vem do documento', async () => {
  const fs = await import('node:fs');
  const { extrairBoletos, lerArquivo, lerTexto } = await import('../server/boletos.js');
  const xl = extrairBoletos(await lerArquivo('dda.xlsx', fs.readFileSync(new URL('./fixtures/dda.xlsx', import.meta.url))), '2027-02');
  assert.equal(xl.itens.length, 3);
  const enel = xl.itens.find((i) => /ENEL/.test(i.descricao));
  assert.equal(enel.valor, 312.45); assert.equal(enel.vencimento, '2027-02-28'); // dia 28 do documento, mês escolhido
  assert.equal(xl.itens.find((i) => /ESCOLA/.test(i.descricao)).valor, 1250.9);
  assert.equal(xl.itens.find((i) => /ESCOLA/.test(i.descricao)).vencimento, '2027-02-10');
  const csv = extrairBoletos(lerTexto('Cedente;Vencimento;Valor\nNET CLARO;15/03/2026;129,90\nSABESP;31/03/2026;"88,10"\n'), '2026-02'); // fevereiro não tem dia 31
  assert.deepEqual(csv.itens.map((i) => [i.vencimento, i.valor]), [['2026-02-15', 129.9], ['2026-02-28', 88.1]]);
  assert.match(csv.itens[1].aviso, /ajustado/);
  const txt = extrairBoletos(lerTexto('12/12/2026 ALUGUEL IMOBILIARIA R$ 2.500,00\n20/12/2026 INTERNET VIVO 99,90'), '2026-12');
  assert.deepEqual(txt.itens.map((i) => [i.descricao, i.vencimento, i.valor]), [['ALUGUEL IMOBILIARIA', '2026-12-12', 2500], ['INTERNET VIVO', '2026-12-20', 99.9]]);
});

test('Boletos: prévia, importação em massa no mês escolhido e sem duplicar', async () => {
  const mes = '2027-03';
  const texto = 'Beneficiário;Vencimento;Valor\nENEL SP;07/03/2027;250,00\nCONDOMINIO;12/03/2027;900,00';
  const prev = await C.post('/api/boletos/previa', { mes, texto });
  assert.equal(prev.status, 200); assert.equal(prev.body.itens.length, 2);
  const imp = await C.post('/api/boletos/importar', { mes, itens: prev.body.itens });
  assert.equal(imp.status, 201); assert.equal(imp.body.criados, 2);
  const lista = (await C.get('/api/despesas?mes=' + mes)).body;
  assert.equal(lista.length, 2); assert.equal(lista[0].vencimento, '2027-03-07'); assert.equal(lista[0].origem, 'boleto');
  const de_novo = await C.post('/api/boletos/importar', { mes, itens: prev.body.itens });
  assert.equal(de_novo.body.criados, 0); assert.equal(de_novo.body.repetidos, 2);
  assert.equal((await C.post('/api/boletos/previa', { mes, texto })).body.itens.every((i) => i.duplicado), true);
  assert.equal((await C.post('/api/boletos/importar', { mes, itens: [{ descricao: 'X', valor: 10, vencimento: '2027-04-01' }] })).status, 400);
  assert.equal((await C.post('/api/boletos/previa', { mes: 'abc', texto })).status, 400);
});

test('Visão anual por titular: conta do banco e lançamento manual', async () => {
  const X = await startApp(fake);
  try {
    const CX = new Client(X.base);
    await CX.post('/api/auth/registro', { nome: 'Ana', email: 'ana3@x.com', senha: SENHA });
    const hid = (await X.db.get('SELECT id FROM households LIMIT 1')).id;
    const cn = await X.db.insert('INSERT INTO pluggy_connections (household_id, label, client_id_enc, client_secret_enc) VALUES (?, ?, ?, ?)', hid, 'c', 'x', 'x');
    const it = await X.db.insert('INSERT INTO pluggy_items (household_id, connection_id, item_id, connector_name) VALUES (?, ?, ?, ?)', hid, cn, 'it1', 'MeuPluggy');
    const ac = await X.db.insert('INSERT INTO bank_accounts (household_id, item_row_id, pluggy_id, name, type, subtype, number) VALUES (?,?,?,?,?,?,?)', hid, it, 'a1', 'Nu Jess', 'BANK', 'CHECKING_ACCOUNT', '9-9');
    const tx = await X.db.insert('INSERT INTO bank_transactions (household_id, account_id, pluggy_id, data, descricao, valor_cents, tipo, classe) VALUES (?,?,?,?,?,?,?,?)', hid, ac, 't1', '2027-05-03', 'IFOOD', 4000, 'DEBIT', 'despesa');
    await X.db.run(`INSERT INTO expenses (household_id, descricao, valor_cents, vencimento, competencia, categoria, status, origem, bank_tx_id) VALUES (?,?,?,?,?,?,?,?,?)`, hid, 'IFOOD', 4000, '2027-05-03', '2027-05', 'Outros', 'Pago', 'banco', tx);
    await CX.post('/api/despesas', { descricao: 'Aluguel', valor: 2000, vencimento: '2027-05-05', titular: 'Gustavo' });
    await CX.post('/api/receitas', { descricao: 'Salário J', valor: 3000, data: '2027-05-10', titular: 'Jessica' });
    assert.equal((await CX.post('/api/despesas', { descricao: 'X', valor: 1, vencimento: '2027-05-05', titular: 'Fulano' })).status, 400);
    let a = (await CX.get('/api/anual?ano=2027')).body;
    assert.equal(a.totais.Gustavo.despesas, 2000); assert.equal(a.totais.Jessica.receitas, 3000);
    assert.equal(a.totais['Sem titular'].despesas, 40); assert.ok(a.contasSemTitular.includes('Nu Jess 9-9'));
    assert.equal((await CX.put(`/api/bancos/contas/${ac}/titular`, { titular: 'Jessica' })).status, 200);
    a = (await CX.get('/api/anual?ano=2027')).body;
    assert.equal(a.totais.Jessica.despesas, 40); assert.equal(a.totais.Jessica.saldo, 2960);
    assert.equal(a.meses[4].Jessica.despesas, 40); assert.equal(a.meses[0].Jessica.despesas, 0);
  } finally { await X.close(); }
});

test('Titular por banco conectado vale para todas as contas do item', async () => {
  const X = await startApp(fake);
  try {
    const CX = new Client(X.base);
    await CX.post('/api/auth/registro', { nome: 'Lia', email: 'lia@x.com', senha: SENHA });
    const hid = (await X.db.get('SELECT id FROM households LIMIT 1')).id;
    const cn = await X.db.insert('INSERT INTO pluggy_connections (household_id, label, client_id_enc, client_secret_enc) VALUES (?, ?, ?, ?)', hid, 'c', 'x', 'x');
    const it = await X.db.insert('INSERT INTO pluggy_items (household_id, connection_id, item_id, connector_name) VALUES (?, ?, ?, ?)', hid, cn, 'item-12345', 'MeuPluggy');
    for (const [k, t] of [['a1', 'CHECKING_ACCOUNT'], ['a2', 'CREDIT_CARD']]) await X.db.run('INSERT INTO bank_accounts (household_id, item_row_id, pluggy_id, name, type, subtype) VALUES (?,?,?,?,?,?)', hid, it, k, 'Conta ' + k, t === 'CREDIT_CARD' ? 'CREDIT' : 'BANK', t);
    const r = await CX.put(`/api/bancos/itens/${it}/titular`, { titular: 'Jessica' });
    assert.equal(r.status, 200); assert.equal(r.body.contas, 2);
    assert.deepEqual((await CX.get('/api/bancos')).body.contas.map((c) => c.titular), ['Jessica', 'Jessica']);
    assert.equal((await CX.put(`/api/bancos/itens/${it}/titular`, { titular: 'Zé' })).status, 400);
  } finally { await X.close(); }
});

test('Receitas sem titular: agrupadas por descrição e atribuídas em massa', async () => {
  const X = await startApp(fake);
  try {
    const CX = new Client(X.base);
    await CX.post('/api/auth/registro', { nome: 'Teo', email: 'teo@x.com', senha: SENHA });
    for (const d of ['2027-01-05', '2027-02-05', '2026-12-05']) await CX.post('/api/receitas', { descricao: 'Salário Gustavo', valor: 5000, data: d });
    await CX.post('/api/receitas', { descricao: 'Freela', valor: 800, data: '2027-03-01' });
    let a = (await CX.get('/api/anual?ano=2027')).body;
    const g = a.semTitular.find((x) => x.descricao === 'Salário Gustavo');
    assert.equal(g.n, 3); assert.equal(g.total, 15000);
    const r = await CX.post('/api/anual/receitas-titular', { chave: g.chave, titular: 'Gustavo' });
    assert.equal(r.body.atualizadas, 3);
    a = (await CX.get('/api/anual?ano=2027')).body;
    assert.equal(a.totais.Gustavo.receitas, 10000); assert.equal(a.totais['Sem titular'].receitas, 800);
    assert.ok(!a.semTitular.some((x) => x.descricao === 'Salário Gustavo'));
  } finally { await X.close(); }
});

test('Receitas por titular: o que um recebe do outro não conta', async () => {
  const X = await startApp(fake);
  try {
    const CX = new Client(X.base);
    await CX.post('/api/auth/registro', { nome: 'Gus', email: 'gus@x.com', senha: SENHA });
    await CX.post('/api/receitas', { descricao: 'Pix recebido Empresa X', valor: 5000, data: '2027-06-05', titular: 'Gustavo' });
    await CX.post('/api/receitas', { descricao: 'Pix recebido Maria Jessica Souza', valor: 1000, data: '2027-06-06', titular: 'Gustavo' });
    await CX.post('/api/receitas', { descricao: 'Pix recebido LUIZ GUSTAVO DA CUNHA', valor: 700, data: '2027-06-07', titular: 'Jessica' });
    await CX.post('/api/receitas', { descricao: 'Salário Cliente Y', valor: 3000, data: '2027-06-08', titular: 'Jessica' });
    let a = (await CX.get('/api/anual?ano=2027')).body;
    assert.equal(a.totais.Gustavo.receitas, 6000); assert.equal(a.totais.Jessica.receitas, 3700); // sem nomes cadastrados, tudo conta
    assert.equal((await CX.put('/api/anual/nomes', { Gustavo: 'Luiz Gustavo da Cunha', Jessica: 'Maria Jessica Souza' })).status, 200);
    a = (await CX.get('/api/anual?ano=2027')).body;
    assert.equal(a.totais.Gustavo.receitas, 5000); assert.equal(a.entreVoces.Gustavo.total, 1000); assert.equal(a.entreVoces.Gustavo.n, 1);
    assert.equal(a.totais.Jessica.receitas, 3000); assert.equal(a.entreVoces.Jessica.total, 700);
    assert.equal(a.nomes.Jessica, 'Maria Jessica Souza');
    await CX.post('/api/receitas', { descricao: 'Pix recebido Luiz Gustavo da Cunha Junior', valor: 300, data: '2027-06-09', titular: 'Gustavo' }); // dele mesmo (outra conta)
    a = (await CX.get('/api/anual?ano=2027')).body;
    assert.equal(a.totais.Gustavo.receitas, 5000); assert.equal(a.proprias.Gustavo.total, 300);
  } finally { await X.close(); }
});

test('Titular automático pela identidade do banco e descarte entre o casal', async () => {
  const X = await startApp(fake);
  try {
    const CX = new Client(X.base);
    await CX.post('/api/auth/registro', { nome: 'Auto', email: 'auto@x.com', senha: SENHA });
    const hid = (await X.db.get('SELECT id FROM households LIMIT 1')).id;
    const cn = (await CX.post('/api/bancos/conexoes', { nome: 'Casal', clientId: 'cid-test', clientSecret: 'secret-test' })).body.id;
    const mk = async (item, nome) => { fake.state.identity = { ...(fake.state.identity || {}), [item]: nome }; return X.db.insert('INSERT INTO pluggy_items (household_id, connection_id, item_id, connector_name) VALUES (?, ?, ?, ?)', hid, cn, item, 'MeuPluggy'); };
    const i1 = await mk('it-g', 'Luiz Gustavo da Cunha Junior'), i2 = await mk('it-j', 'Jessica Martins Martildes');
    for (const [it, k] of [[i1, 'g1'], [i2, 'j1']]) await X.db.run('INSERT INTO bank_accounts (household_id, item_row_id, pluggy_id, name, type, subtype) VALUES (?,?,?,?,?,?)', hid, it, k, 'C ' + k, 'BANK', 'CHECKING_ACCOUNT');
    const r = await CX.post('/api/bancos/titulares-auto', {});
    assert.equal(r.status, 200); assert.equal(r.body.contas, 2);
    assert.deepEqual((await CX.get('/api/bancos')).body.contas.map((c) => c.titular).sort(), ['Gustavo', 'Jessica']);
    await CX.post('/api/receitas', { descricao: 'Pix recebido Jessica Martins Martildes', valor: 900, data: '2027-07-01', titular: 'Gustavo' });
    await CX.post('/api/receitas', { descricao: 'Pix recebido Cliente Z', valor: 2000, data: '2027-07-02', titular: 'Gustavo' });
    const a = (await CX.get('/api/anual?ano=2027')).body;
    assert.equal(a.totais.Gustavo.receitas, 2000); assert.equal(a.entreVoces.Gustavo.total, 900);
    await CX.post('/api/receitas', { descricao: 'Pix recebido JESSICA MARTINS MARTILDES CUNHA LTDA', valor: 4000, data: '2027-07-05', titular: 'Gustavo' }); // PJ: conta
    await CX.post('/api/receitas', { descricao: 'Pix recebido JESSICA MARTINS MARTILDES CUNHA LTDA', valor: 6000, data: '2027-07-06', titular: 'Jessica' }); // pró-labore: conta
    const b = (await CX.get('/api/anual?ano=2027')).body;
    assert.equal(b.totais.Gustavo.receitas, 6000); assert.equal(b.totais.Jessica.receitas, 6000); assert.equal(b.entreVoces.Gustavo.total, 900); assert.equal(b.proprias.Jessica.total, 0);
  } finally { await X.close(); }
});

test('Classificar "Outros": agrupa por descrição e classifica em massa', async () => {
  const X = await startApp(fake);
  try {
    const CX = new Client(X.base);
    await CX.post('/api/auth/registro', { nome: 'Oto', email: 'oto@x.com', senha: SENHA });
    for (const d of ['2027-01-03', '2027-02-03']) await CX.post('/api/despesas', { descricao: 'Zeca Marcenaria', valor: 200, vencimento: d, pago: true });
    await CX.post('/api/despesas', { descricao: 'iFood pedido', valor: 50, vencimento: '2027-01-04', pago: true });
    let o = (await CX.get('/api/modalidades/outros?tipo=despesa')).body;
    const g = o.grupos.find((x) => x.descricao === 'Zeca Marcenaria');
    assert.equal(g.n, 2); assert.equal(g.total, 400); assert.ok(!o.grupos.some((x) => /ifood/i.test(x.descricao)));
    const r = await CX.post('/api/modalidades/definir', { id: g.id, tipo: 'despesa', modalidade: 'moradia' });
    assert.equal(r.body.atualizados, 2);
    o = (await CX.get('/api/modalidades/outros?tipo=despesa')).body;
    assert.ok(!o.grupos.some((x) => x.descricao === 'Zeca Marcenaria'));
  } finally { await X.close(); }
});

test('Ajustes: criar, editar e excluir modalidades e regras', async () => {
  const X = await startApp(fake);
  try {
    const CX = new Client(X.base);
    await CX.post('/api/auth/registro', { nome: 'Aj', email: 'aj@x.com', senha: SENHA });
    const c = await CX.post('/api/ajustes/modalidades', { nome: 'Pets', icone: '🐶', cor: '#ff0000', tipo: 'despesa' });
    assert.equal(c.status, 201); const id = c.body.id;
    assert.ok((await CX.get('/api/modalidades')).body.some((m) => m.id === id && m.custom && m.nome === 'Pets'));
    assert.equal((await CX.post('/api/ajustes/regras', { pattern: 'Petz Vila', modalidade: id })).status, 201);
    await CX.post('/api/despesas', { descricao: 'PETZ VILA 123', valor: 80, vencimento: '2027-03-01', pago: true });
    let m = (await CX.get('/api/modalidades/mapa?mes=2027-03')).body;
    assert.ok(Object.values(m.despesas).includes(id));
    assert.equal((await CX.put(`/api/ajustes/modalidades/${id}`, { nome: 'Bichos', icone: '🐱', cor: '#00ff00' })).status, 200);
    assert.equal((await CX.get('/api/modalidades')).body.find((x) => x.id === id).nome, 'Bichos');
    const rg = (await CX.get('/api/ajustes/regras')).body[0];
    assert.equal((await CX.put(`/api/ajustes/regras/${rg.id}`, { modalidade: 'lazer' })).status, 200);
    assert.equal((await CX.put(`/api/ajustes/regras/${rg.id}`, { modalidade: 'nao_existe' })).status, 400);
    // padrão do sistema: edita, restaura, mas não exclui
    assert.equal((await CX.del('/api/ajustes/modalidades/moradia')).status, 400);
    await CX.put('/api/ajustes/modalidades/moradia', { nome: 'Casa', icone: '🏠', cor: '#123456' });
    assert.equal((await CX.get('/api/modalidades')).body.find((x) => x.id === 'moradia').nome, 'Casa');
    assert.equal((await CX.del('/api/ajustes/modalidades/moradia')).body.restaurada, true);
    // excluir a criada: lançamentos e regras voltam ao automático
    await CX.post('/api/modalidades/definir', { id: Number(Object.keys(m.despesas)[0]), tipo: 'despesa', modalidade: id });
    assert.equal((await CX.del(`/api/ajustes/modalidades/${id}`)).status, 200);
    assert.ok(!(await CX.get('/api/modalidades')).body.some((x) => x.id === id));
    m = (await CX.get('/api/modalidades/mapa?mes=2027-03')).body;
    assert.ok(!Object.values(m.despesas).includes(id));
    assert.equal((await CX.get('/api/ajustes/regras')).body.length, 0);
  } finally { await X.close(); }
});

test('Ajustes: regras do banco (criar, editar, excluir)', async () => {
  const X = await startApp(fake);
  try {
    const CX = new Client(X.base);
    await CX.post('/api/auth/registro', { nome: 'Rb', email: 'rb@x.com', senha: SENHA });
    assert.equal((await CX.post('/api/ajustes/regras-banco', { pattern: 'Netflix', classe: 'despesa', categoria: 'Custo Fixo' })).status, 201);
    let l = (await CX.get('/api/ajustes/regras-banco')).body; assert.equal(l.length, 1); assert.equal(l[0].classe, 'despesa');
    assert.equal((await CX.put(`/api/ajustes/regras-banco/${l[0].id}`, { classe: 'ignorada', categoria: '' })).status, 200);
    assert.equal((await CX.get('/api/ajustes/regras-banco')).body[0].classe, 'ignorada');
    assert.equal((await CX.post('/api/ajustes/regras-banco', { pattern: 'xx', classe: 'despesa' })).status, 400);
    assert.equal((await CX.post('/api/ajustes/regras-banco', { pattern: 'Abcde', classe: 'voa' })).status, 400);
    assert.equal((await CX.del(`/api/ajustes/regras-banco/${l[0].id}`)).status, 200);
    assert.equal((await CX.get('/api/ajustes/regras-banco')).body.length, 0);
  } finally { await X.close(); }
});

test('Filtro por dias em despesas e receitas', async () => {
  const X = await startApp(fake);
  try {
    const CX = new Client(X.base);
    await CX.post('/api/auth/registro', { nome: 'Di', email: 'di@x.com', senha: SENHA });
    for (const d of ['2027-05-02', '2027-05-10', '2027-05-20', '2027-06-01']) { await CX.post('/api/despesas', { descricao: 'D' + d, valor: 10, vencimento: d, pago: true }); await CX.post('/api/receitas', { descricao: 'R' + d, valor: 5, data: d }); }
    assert.equal((await CX.get('/api/despesas?de=2027-05-09&ate=2027-05-20')).body.length, 2);
    assert.equal((await CX.get('/api/despesas?de=2027-05-10')).body.length, 3);
    assert.equal((await CX.get('/api/despesas?ate=2027-05-02')).body.length, 1);
    assert.equal((await CX.get('/api/receitas?de=2027-05-09&ate=2027-06-01')).body.length, 3);
    assert.equal((await CX.get('/api/receitas?de=2027-05-30&ate=2027-05-31')).body.length, 0);
    assert.equal((await CX.get('/api/receitas?de=abc')).status, 400);
    assert.equal((await CX.get('/api/despesas?mes=2027-05')).body.length, 3);
  } finally { await X.close(); }
});

test('Visão geral e Insights por intervalo de dias', async () => {
  const X = await startApp(fake);
  try {
    const CX = new Client(X.base);
    await CX.post('/api/auth/registro', { nome: 'Pe', email: 'pe@x.com', senha: SENHA });
    for (const [d, v] of [['2027-05-02', 10], ['2027-05-10', 20], ['2027-05-20', 40], ['2027-05-25', 80]]) { await CX.post('/api/despesas', { descricao: 'D' + d, valor: v, vencimento: d, pago: true }); await CX.post('/api/receitas', { descricao: 'R' + d, valor: v * 2, data: d }); }
    let r = (await CX.get('/api/resumo?de=2027-05-10&ate=2027-05-20')).body;
    assert.equal(r.despesas, 60); assert.equal(r.receitas, 120); assert.equal(r.dias, true);
    assert.equal(r.anterior.despesas, 10); // 10 dias antes: 2027-04-29 a 2027-05-09
    r = (await CX.get('/api/resumo?mes=2027-05')).body; assert.equal(r.despesas, 150); assert.equal(r.dias, false);
    const m = (await CX.get('/api/modalidades/resumo?de=2027-05-20&ate=2027-05-31')).body;
    assert.equal(m.totalDespesas, 120);
    const i = (await CX.get('/api/insights?de=2027-05-20&ate=2027-05-31')).body;
    assert.equal(i.totalDespesas, 120); assert.equal(i.dias, true);
    assert.equal((await CX.get('/api/resumo?de=nao')).status, 400);
    const mp = (await CX.get('/api/modalidades/mapa?de=2027-05-20&ate=2027-05-31')).body;
    assert.equal(Object.keys(mp.despesas).length, 2);
  } finally { await X.close(); }
});
