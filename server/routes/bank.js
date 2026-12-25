import { Router } from 'express';
import { requireAuth, audit } from './auth.js';
import { bad, HttpError, str, fromCents, descKey, today, addDays, normKey, titularOf } from '../util.js';
import { encrypt } from '../crypto.js';
import { createPluggyClient } from '../pluggy.js';
import { learnRule, reprocessTx, unlinkTx, loadPeople, matchesPerson, mapCategory, PESSOA_CAT, loadRules, findRule, lerIdentidades, aplicarTitularAuto } from '../sync.js';
import { INTERNAL_MOVE } from '../modalidades.js';
import { signJob } from '../jobtoken.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const txOut = (t) => ({ id: t.id, data: t.data, descricao: t.descricao, valor: fromCents(t.valor_cents), tipo: t.tipo, categoria: t.categoria, classe: t.classe, revisar: !!t.revisar,
  conta: t.conta_nome, conciliada: !!(t.expense_id || t.income_id), despesaId: t.expense_id, receitaId: t.income_id });

// Recorrências: mesma descrição em 3+ meses distintos com valores parecidos.
export async function recorrencias(db, hid) {
  const rows = await db.all(`SELECT descricao, valor_cents, substr(data,1,7) m FROM bank_transactions WHERE household_id=? AND classe='despesa'`, hid);
  const g = new Map();
  for (const r of rows) {
    const k = descKey(r.descricao);
    if (!k) continue;
    if (!g.has(k)) g.set(k, { descricao: r.descricao, meses: new Set(), valores: [] });
    const x = g.get(k); x.meses.add(r.m); x.valores.push(r.valor_cents);
  }
  const out = [];
  for (const x of g.values()) {
    if (x.meses.size < 3) continue;
    const media = x.valores.reduce((a, b) => a + b, 0) / x.valores.length;
    if (x.valores.every((v) => Math.abs(v - media) <= media * 0.1)) out.push({ descricao: x.descricao, meses: x.meses.size, valorMedio: fromCents(Math.round(media)) });
  }
  return out.sort((a, b) => b.valorMedio - a.valorMedio);
}

export default function bankRoutes(ctx) {
  const r = Router();
  const { db, config, syncer } = ctx;
  r.use(requireAuth);
  const hid = (req) => req.user.household_id;
  const idParam = (req) => { const id = Number(req.params.id); if (!Number.isInteger(id)) throw bad('id inválido'); return id; };

  // Pessoas ignoradas: entradas/saídas cuja descrição contém o nome não contam como receita nem despesa.
  r.get('/pessoas', async (req, res) => res.json(await db.all('SELECT id, nome FROM pessoas_ignoradas WHERE household_id = ? ORDER BY nome', hid(req))));
  // Define de quem é a conta/cartão (Gustavo, Jessica ou Compartilhada) para a visão anual.
  r.put('/contas/:id/titular', async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id)) throw bad('id inválido');
    const t = titularOf(req.body.titular);
    if (!(await db.run('UPDATE bank_accounts SET titular = ? WHERE id = ? AND household_id = ?', t, id, hid(req))).changes) throw new HttpError(404, 'Conta não encontrada');
    res.json({ ok: true });
  });
  r.post('/pessoas', async (req, res) => {
    const nome = str(req.body.nome, { required: true, name: 'nome', max: 80 });
    const chave = normKey(nome).trim();
    if (chave.length < 4) throw bad('Informe pelo menos 4 letras do nome (ex.: Jessica Martins)');
    if (await db.get('SELECT 1 x FROM pessoas_ignoradas WHERE household_id = ? AND chave = ?', hid(req), ` ${chave} `)) throw bad('Esta pessoa já está na lista');
    const people = [` ${chave} `];
    const id = await db.insert('INSERT INTO pessoas_ignoradas (household_id, nome, chave, created_at) VALUES (?,?,?,?)', hid(req), nome, ` ${chave} `, new Date().toISOString().slice(0, 19).replace('T', ' '));
    // reclassifica o que já foi importado
    const cand = await db.all(`SELECT t.id, t.descricao FROM bank_transactions t JOIN bank_accounts a ON a.id = t.account_id WHERE t.household_id = ? AND t.classe IN ('despesa','receita','interna') AND a.type <> 'CREDIT'`, hid(req));
    let n = 0;
    await db.tx(async (tx) => { for (const t of cand) if (matchesPerson(people, t.descricao)) { await reprocessTx(tx, hid(req), t.id, { classe: 'ignorada', categoria: PESSOA_CAT }); n++; } });
    await audit(db, req, 'pessoa_ignorada', nome);
    res.status(201).json({ id, reclassificadas: n });
  });
  r.delete('/pessoas/:id', async (req, res) => {
    const id = idParam(req);
    if (!(await db.run('DELETE FROM pessoas_ignoradas WHERE id = ? AND household_id = ?', id, hid(req))).changes) throw new HttpError(404, 'Pessoa não encontrada');
    // devolve ao fluxo normal o que só estava ignorado por causa dela
    const people = await loadPeople(db, hid(req));
    const cand = await db.all(`SELECT id, descricao, tipo, categoria_pluggy FROM bank_transactions WHERE household_id = ? AND classe = 'ignorada' AND categoria = ?`, hid(req), PESSOA_CAT);
    let n = 0;
    await db.tx(async (tx) => { for (const t of cand) if (!matchesPerson(people, t.descricao)) {
      await reprocessTx(tx, hid(req), t.id, { classe: t.tipo === 'CREDIT' ? 'receita' : 'despesa', categoria: t.tipo === 'CREDIT' ? null : mapCategory(t.categoria_pluggy) }); n++; } });
    res.json({ ok: true, restauradas: n });
  });

  // Reaplica ao histórico a regra "movimentação entre cofrinhos/aplicações = interna" (não conta como receita/despesa).
  r.post('/reclassificar', async (req, res) => {
    const rules = await loadRules(db, hid(req));
    const cand = await db.all(`SELECT t.id, t.descricao FROM bank_transactions t JOIN bank_accounts a ON a.id = t.account_id WHERE t.household_id = ? AND t.classe IN ('despesa','receita') AND a.type <> 'CREDIT'`, hid(req));
    let n = 0;
    await db.tx(async (tx) => { for (const t of cand) if (INTERNAL_MOVE.test(t.descricao) && !findRule(rules, descKey(t.descricao))) { await reprocessTx(tx, hid(req), t.id, { classe: 'interna', categoria: 'Movimentação entre cofrinhos/aplicações' }); n++; } });
    res.json({ reclassificadas: n });
  });

  // Diagnóstico de duplicatas: grupos de transações idênticas (data, valor, tipo, descrição) e de quais contas/itens vêm.
  r.get('/diagnostico', async (req, res) => {
    const h = hid(req);
    const grupos = await db.all(`SELECT t.data, t.valor_cents, t.tipo, t.descricao, COUNT(*) n,
        STRING_AGG(a.id::text || ':' || a.name || ' ' || COALESCE(a.number, '') || ' [' || a.type || '/' || COALESCE(a.subtype, '') || '] item ' || SUBSTRING(i.item_id, 1, 8), ' | ') contas
      FROM bank_transactions t JOIN bank_accounts a ON a.id = t.account_id JOIN pluggy_items i ON i.id = a.item_row_id
      WHERE t.household_id = ? GROUP BY t.data, t.valor_cents, t.tipo, t.descricao HAVING COUNT(*) > 1 ORDER BY t.data DESC LIMIT 15`, h);
    const contas = await db.all(`SELECT a.id, a.name, a.number, a.type, a.subtype, SUBSTRING(i.item_id, 1, 8) item, (SELECT COUNT(*) FROM bank_transactions t WHERE t.account_id = a.id) txs
      FROM bank_accounts a JOIN pluggy_items i ON i.id = a.item_row_id WHERE a.household_id = ? ORDER BY a.id`, h);
    const dupDesp = await db.all(`SELECT descricao, vencimento, valor_cents, origem, COUNT(*) n FROM expenses WHERE household_id = ? AND origem = 'banco' GROUP BY descricao, vencimento, valor_cents, origem HAVING COUNT(*) > 1 ORDER BY vencimento DESC LIMIT 15`, h).catch(() => []);
    const produtos = await db.all(`SELECT p.kind, p.name, p.balance_cents, p.meta, SUBSTRING(i.item_id, 1, 8) item FROM bank_products p JOIN pluggy_items i ON i.id = p.item_row_id WHERE p.household_id = ? ORDER BY p.kind, p.name`, h);
    const poup = await db.all(`SELECT a.name, a.subtype, a.balance_cents, SUBSTRING(i.item_id, 1, 8) item FROM bank_accounts a JOIN pluggy_items i ON i.id = a.item_row_id WHERE a.household_id = ? AND a.type = 'BANK' AND a.subtype <> 'CHECKING_ACCOUNT'`, h);
    const cand = await db.all(`SELECT i.connector_name banco, t.descricao, t.tipo, COUNT(*) n, SUM(t.valor_cents) total_cents, MIN(t.data) de, MAX(t.data) ate FROM bank_transactions t JOIN bank_accounts a ON a.id = t.account_id JOIN pluggy_items i ON i.id = a.item_row_id WHERE t.household_id = ? AND a.type <> 'CREDIT' AND t.descricao ~* '(cofrinho|caixinha|rdb|cdb|guardad|reserv|resgat|aplica|rendiment|invest|poupan|retirad)' GROUP BY 1, 2, 3 ORDER BY 1, n DESC LIMIT 80`, h);
    res.json({ movimentosPossiveisCofrinho: cand.map((c) => ({ banco: c.banco, descricao: c.descricao, tipo: c.tipo, n: Number(c.n), total: fromCents(c.total_cents), de: c.de, ate: c.ate })), produtos: produtos.map((p) => ({ kind: p.kind, nome: p.name, saldo: fromCents(p.balance_cents), item: p.item, meta: p.meta })), contasNaoCorrentes: poup.map((a) => ({ ...a, saldo: fromCents(a.balance_cents), balance_cents: undefined })), contas, transacoesRepetidas: grupos.map((g) => ({ ...g, valor: fromCents(g.valor_cents), n: Number(g.n) })), despesasBancoRepetidas: dupDesp });
  });

  r.get('/', async (req, res) => {
    const h = hid(req);
    const [conns, itens, contasRaw, produtosRaw, rev] = await Promise.all([
      db.all('SELECT id, label, created_at, last_error FROM pluggy_connections WHERE household_id = ? ORDER BY id', h),
      db.all('SELECT * FROM pluggy_items WHERE household_id = ? ORDER BY id', h),
      db.all(`SELECT a.*, i.label item_label, i.connector_name, i.item_id FROM bank_accounts a JOIN pluggy_items i ON i.id = a.item_row_id WHERE a.household_id = ? ORDER BY a.type, a.name`, h),
      db.all('SELECT * FROM bank_products WHERE household_id = ? ORDER BY kind, name', h),
      db.get('SELECT COUNT(*) n FROM bank_transactions WHERE household_id = ? AND revisar = 1', h),
    ]);
    const stale = new Date(Date.now() - 15 * 60e3).toISOString();
    const conexoes = conns.map((c) => ({
      id: c.id, nome: c.label, criadaEm: c.created_at, erro: c.last_error,
      itens: itens.filter((i) => i.connection_id === c.id).map((i) => ({ id: i.id, itemId: i.item_id, nome: i.label, banco: i.connector_name, status: i.status, ultimaSync: i.last_sync_at, erro: i.last_error,
        consentimentoExpiraEm: i.consent_expires_at, sincronizando: !!(i.sync_started_at && i.sync_started_at > stale) })),
    }));
    const contas = contasRaw.map((a) => ({ id: a.id, nome: a.name, tipo: a.type, subtipo: a.subtype, final: a.number, saldo: fromCents(a.balance_cents), banco: a.connector_name || a.item_label, item: String(a.item_id || '').slice(0, 8), atualizadoEm: a.updated_at, titular: a.titular }));
    const produtos = produtosRaw.map((p) => ({ tipo: p.kind, nome: p.name, saldo: fromCents(p.balance_cents) }));
    const limite = addDays(today(), 30);
    const alertas = [];
    for (const c of conexoes) for (const i of c.itens) {
      if (i.erro) alertas.push({ tipo: 'erro', mensagem: `${i.nome || i.banco || 'Conexão'}: ${i.erro}` });
      if (i.consentimentoExpiraEm && i.consentimentoExpiraEm.slice(0, 10) <= limite) alertas.push({ tipo: 'consentimento', mensagem: `${i.nome || i.banco || 'Conexão'}: consentimento expira em ${i.consentimentoExpiraEm.slice(0, 10).split('-').reverse().join('/')}. Renove no Meu Pluggy.` });
    }
    const pessoas = await db.all('SELECT id, nome FROM pessoas_ignoradas WHERE household_id = ? ORDER BY nome', h);
    res.json({ pessoas, conexoes, contas, produtos, revisar: rev.n, alertas, sincronizando: conexoes.some((c) => c.itens.some((i) => i.sincronizando)) });
  });

  // Credenciais: cifradas (AES-256-GCM) e nunca devolvidas ao navegador.
  r.post('/conexoes', async (req, res) => {
    const nome = str(req.body.nome, { required: true, name: 'nome', max: 60 });
    const clientId = str(req.body.clientId, { required: true, name: 'Client ID', max: 200 });
    const clientSecret = str(req.body.clientSecret, { required: true, name: 'Client Secret', max: 300 });
    const client = createPluggyClient({ baseUrl: config.pluggyBase, clientId, clientSecret, fetchImpl: ctx.fetchImpl });
    try { await client.ping(); } catch (e) { throw bad(e.message); }
    const id = await db.insert('INSERT INTO pluggy_connections (household_id, user_id, label, client_id_enc, client_secret_enc) VALUES (?,?,?,?,?)',
      hid(req), req.user.id, nome, encrypt(config.key, clientId), encrypt(config.key, clientSecret));
    await audit(db, req, 'pluggy_conexao_criada', nome);
    res.status(201).json({ id, nome });
  });
  r.delete('/conexoes/:id', async (req, res) => {
    const id = idParam(req);
    if (!(await db.run('DELETE FROM pluggy_connections WHERE id = ? AND household_id = ?', id, hid(req))).changes) throw new HttpError(404, 'Conexão não encontrada');
    syncer.forget(id);
    await audit(db, req, 'pluggy_conexao_removida', String(id));
    res.json({ ok: true });
  });

// Token curto para abrir o widget Pluggy Connect no navegador (não expõe Client ID/Secret).
  r.post('/conexoes/:id/connect-token', async (req, res) => {
    const conn = await db.get('SELECT * FROM pluggy_connections WHERE id = ? AND household_id = ?', idParam(req), hid(req));
    if (!conn) throw new HttpError(404, 'Conexão não encontrada');
    let accessToken;
    try { accessToken = await syncer.clientFor(conn).connectToken(); } catch (e) { throw bad(`Não foi possível iniciar o Pluggy Connect: ${e.message}`); }
    res.json({ accessToken, connectUrl: config.pluggyConnectUrl });
  });

  // Cada banco conectado no Meu Pluggy vira um "item" (guarde o ID).
  r.post('/conexoes/:id/itens', async (req, res) => {
    const id = idParam(req);
    const conn = await db.get('SELECT * FROM pluggy_connections WHERE id = ? AND household_id = ?', id, hid(req));
    if (!conn) throw new HttpError(404, 'Conexão não encontrada');
    const itemId = str(req.body.itemId, { required: true, name: 'ID do item', max: 60 }).toLowerCase();
    if (!UUID.test(itemId)) throw bad('ID do item inválido (esperado um UUID)');
    if (await db.get('SELECT 1 x FROM pluggy_items WHERE household_id = ? AND item_id = ?', hid(req), itemId)) throw bad('Este item já está cadastrado');
    const nome = str(req.body.nome, { max: 60 });
    let info;
    try { info = await syncer.clientFor(conn).item(itemId); } catch (e) { throw bad(`Não foi possível ler o item na Pluggy: ${e.message}`); }
    const rid = await db.insert('INSERT INTO pluggy_items (household_id, connection_id, item_id, label, connector_name, status) VALUES (?,?,?,?,?,?)',
      hid(req), id, itemId, nome, info.connector?.name || null, info.status || null);
    await audit(db, req, 'pluggy_item_criado', info.connector?.name || itemId);
    res.status(201).json({ id: rid, banco: info.connector?.name || null, status: info.status || null });
  });
  // Define o titular de todas as contas e cartões de um banco conectado de uma vez.
  r.put('/itens/:id/titular', async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id)) throw bad('id inválido');
    const t = titularOf(req.body.titular);
    if (!(await db.get('SELECT id FROM pluggy_items WHERE id = ? AND household_id = ?', id, hid(req)))) throw new HttpError(404, 'Banco não encontrado');
    const r2 = await db.run('UPDATE bank_accounts SET titular = ? WHERE item_row_id = ? AND household_id = ?', t, id, hid(req));
    res.json({ ok: true, contas: r2.changes });
  });
  r.delete('/itens/:id', async (req, res) => {
    // desfaz lançamentos/baixas gerados pelas transações deste item antes de apagá-lo
    const txs = await db.all('SELECT t.* FROM bank_transactions t JOIN bank_accounts a ON a.id = t.account_id WHERE a.item_row_id = ? AND t.household_id = ?', idParam(req), hid(req));
    for (const t of txs) await unlinkTx(db, hid(req), t);
    if (!(await db.run('DELETE FROM pluggy_items WHERE id = ? AND household_id = ?', idParam(req), hid(req))).changes) throw new HttpError(404, 'Item não encontrado');
    res.json({ ok: true });
  });

  // Descobre o titular de cada banco pela identidade da Pluggy (sem digitar nada) e aplica às contas sem titular.
  r.post('/titulares-auto', async (req, res) => {
    const items = await db.all('SELECT i.*, c.id cid FROM pluggy_items i JOIN pluggy_connections c ON c.id = i.connection_id WHERE i.household_id = ?', hid(req));
    const out = [];
    for (const it of items) {
      try { const conn = await db.get('SELECT * FROM pluggy_connections WHERE id = ?', it.connection_id); out.push({ banco: it.label || it.connector_name, nome: await lerIdentidades(db, syncer.clientFor(conn), it) }); } catch (e) { out.push({ banco: it.label || it.connector_name, nome: null }); }
    }
    const contas = await aplicarTitularAuto(db, hid(req));
    res.json({ ok: true, contas, bancos: out.map((o) => ({ banco: o.banco, identificado: !!o.nome })) });
  });

  // Sincronização: inline (dev/testes) ou em Background Function (Netlify, até 15 min). Os bancos rodam em paralelo.
  r.post('/sincronizar', async (req, res) => {
    const itemId = req.body?.itemId ? Number(req.body.itemId) : null;
    if (config.syncMode !== 'background') {
      const out = await syncer.syncHousehold(hid(req), itemId);
      await audit(db, req, 'sincronizacao', JSON.stringify({ novas: out.itens.reduce((s, i) => s + i.novas, 0) }));
      return res.json(out);
    }
    const ids = await syncer.claim(hid(req), itemId);
    if (!ids.length) return res.status(202).json({ iniciada: false, motivo: 'Nenhum banco para sincronizar (ou já em andamento).' });
    const base = config.siteUrl || `${req.protocol}://${req.get('host')}`;
    try {
      const r2 = await ctx.fetchImpl(`${base}/.netlify/functions/sync-background`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: signJob(config.key, { h: hid(req), ids }) }),
      });
      if (r2.status >= 300) throw new Error(`HTTP ${r2.status}`);
    } catch (e) {
      await syncer.release(ids);
      throw new HttpError(502, `Não consegui iniciar a sincronização em segundo plano (${e.message}). Confira SITE_URL e se as Background Functions estão ativas no seu plano.`);
    }
    await audit(db, req, 'sincronizacao_iniciada', String(ids.length));
    res.status(202).json({ iniciada: true, itens: ids.length });
  });

  r.get('/transacoes', async (req, res) => {
    const where = ['t.household_id = ?'], args = [hid(req)];
    if (req.query.revisar === '1') where.push('t.revisar = 1');
    if (req.query.classe) { where.push('t.classe = ?'); args.push(String(req.query.classe)); }
    if (req.query.q) { where.push('t.descricao ILIKE ?'); args.push(`%${String(req.query.q).slice(0, 60)}%`); }
    if (req.query.mes) { where.push('substr(t.data,1,7) = ?'); args.push(String(req.query.mes)); }
    const limit = Math.min(Number(req.query.limite) || 200, 500);
    const rows = await db.all(`SELECT t.*, a.name conta_nome FROM bank_transactions t JOIN bank_accounts a ON a.id = t.account_id WHERE ${where.join(' AND ')} ORDER BY t.data DESC, t.id DESC LIMIT ${limit}`, ...args);
    res.json(rows.map(txOut));
  });

  // Correção do usuário: reclassifica, refaz a conciliação e aprende a regra.
  r.put('/transacoes/:id', async (req, res) => {
    const id = idParam(req);
    const t = await db.get('SELECT * FROM bank_transactions WHERE id = ? AND household_id = ?', id, hid(req));
    if (!t) throw new HttpError(404, 'Transação não encontrada');
    const classe = req.body.classe;
    if (classe !== undefined && !['despesa', 'receita', 'interna', 'ignorada'].includes(classe)) throw bad('classe inválida');
    if (classe === 'despesa' && t.tipo === 'CREDIT') throw bad('um crédito não pode ser despesa');
    if (classe === 'receita' && t.tipo === 'DEBIT') throw bad('um débito não pode ser receita');
    const categoria = req.body.categoria === undefined ? undefined : str(req.body.categoria, { max: 40 });
    const out = await db.tx(async (tx) => {
      const upd = await reprocessTx(tx, hid(req), id, { classe, categoria });
      await learnRule(tx, hid(req), t.descricao, { categoria: categoria ?? undefined, classe: classe === 'interna' || classe === 'ignorada' ? classe : classe ? null : undefined });
      return upd;
    });
    res.json(txOut({ ...out, conta_nome: null }));
  });

  r.get('/recorrencias', async (req, res) => res.json(await recorrencias(db, hid(req))));
  return r;
}
