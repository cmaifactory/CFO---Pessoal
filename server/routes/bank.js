import { Router } from 'express';
import { requireAuth, audit } from './auth.js';
import { bad, HttpError, str, fromCents, descKey, today, addDays } from '../util.js';
import { encrypt } from '../crypto.js';
import { createPluggyClient } from '../pluggy.js';
import { learnRule, reprocessTx } from '../sync.js';
import { tx as dbtx } from '../db.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const txOut = (t) => ({ id: t.id, data: t.data, descricao: t.descricao, valor: fromCents(t.valor_cents), tipo: t.tipo, categoria: t.categoria, classe: t.classe, revisar: !!t.revisar,
  conta: t.conta_nome, conciliada: !!(t.expense_id || t.income_id), despesaId: t.expense_id, receitaId: t.income_id });

// Recorrências: mesma descrição em 3+ meses distintos com valores parecidos.
export function recorrencias(db, hid) {
  const rows = db.prepare(`SELECT descricao, valor_cents, substr(data,1,7) m FROM bank_transactions WHERE household_id=? AND classe='despesa'`).all(hid);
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

  r.get('/', (req, res) => {
    const h = hid(req);
    const conexoes = db.prepare('SELECT id, label, created_at, last_error, user_id FROM pluggy_connections WHERE household_id = ? ORDER BY id').all(h).map((c) => ({
      id: c.id, nome: c.label, criadaEm: c.created_at, erro: c.last_error,
      itens: db.prepare('SELECT * FROM pluggy_items WHERE connection_id = ? ORDER BY id').all(c.id).map((i) => ({
        id: i.id, itemId: i.item_id, nome: i.label, banco: i.connector_name, status: i.status, ultimaSync: i.last_sync_at, erro: i.last_error, consentimentoExpiraEm: i.consent_expires_at })),
    }));
    const contas = db.prepare(`SELECT a.*, i.label item_label, i.connector_name FROM bank_accounts a JOIN pluggy_items i ON i.id = a.item_row_id WHERE a.household_id = ? ORDER BY a.type, a.name`).all(h)
      .map((a) => ({ id: a.id, nome: a.name, tipo: a.type, subtipo: a.subtype, final: a.number, saldo: fromCents(a.balance_cents), banco: a.connector_name || a.item_label, atualizadoEm: a.updated_at }));
    const produtos = db.prepare('SELECT * FROM bank_products WHERE household_id = ? ORDER BY kind, name').all(h).map((p) => ({ tipo: p.kind, nome: p.name, saldo: fromCents(p.balance_cents) }));
    const revisar = db.prepare('SELECT COUNT(*) n FROM bank_transactions WHERE household_id = ? AND revisar = 1').get(h).n;
    const limite = addDays(today(), 30);
    const alertas = [];
    for (const c of conexoes) for (const i of c.itens) {
      if (i.erro) alertas.push({ tipo: 'erro', mensagem: `${i.nome || i.banco || 'Conexão'}: ${i.erro}` });
      if (i.consentimentoExpiraEm && i.consentimentoExpiraEm.slice(0, 10) <= limite) alertas.push({ tipo: 'consentimento', mensagem: `${i.nome || i.banco || 'Conexão'}: consentimento expira em ${i.consentimentoExpiraEm.slice(0, 10).split('-').reverse().join('/')}. Renove no Meu Pluggy.` });
    }
    res.json({ conexoes, contas, produtos, revisar, alertas });
  });

  // Credenciais: cifradas (AES-256-GCM) e nunca devolvidas ao navegador.
  r.post('/conexoes', async (req, res) => {
    const nome = str(req.body.nome, { required: true, name: 'nome', max: 60 });
    const clientId = str(req.body.clientId, { required: true, name: 'Client ID', max: 200 });
    const clientSecret = str(req.body.clientSecret, { required: true, name: 'Client Secret', max: 300 });
    const client = createPluggyClient({ baseUrl: config.pluggyBase, clientId, clientSecret, fetchImpl: ctx.fetchImpl });
    try { await client.ping(); } catch (e) { throw bad(e.message); }
    const id = db.prepare('INSERT INTO pluggy_connections (household_id, user_id, label, client_id_enc, client_secret_enc) VALUES (?,?,?,?,?)')
      .run(hid(req), req.user.id, nome, encrypt(config.key, clientId), encrypt(config.key, clientSecret)).lastInsertRowid;
    audit(db, req, 'pluggy_conexao_criada', nome);
    res.status(201).json({ id: Number(id), nome });
  });
  r.delete('/conexoes/:id', (req, res) => {
    const id = idParam(req);
    const x = db.prepare('DELETE FROM pluggy_connections WHERE id = ? AND household_id = ?').run(id, hid(req));
    if (!x.changes) throw new HttpError(404, 'Conexão não encontrada');
    syncer.forget(id);
    audit(db, req, 'pluggy_conexao_removida', String(id));
    res.json({ ok: true });
  });

  // Cada banco conectado no Meu Pluggy vira um "item" (guarde o ID).
  r.post('/conexoes/:id/itens', async (req, res) => {
    const id = idParam(req);
    const conn = db.prepare('SELECT * FROM pluggy_connections WHERE id = ? AND household_id = ?').get(id, hid(req));
    if (!conn) throw new HttpError(404, 'Conexão não encontrada');
    const itemId = str(req.body.itemId, { required: true, name: 'ID do item', max: 60 }).toLowerCase();
    if (!UUID.test(itemId)) throw bad('ID do item inválido (esperado um UUID)');
    if (db.prepare('SELECT 1 FROM pluggy_items WHERE household_id = ? AND item_id = ?').get(hid(req), itemId)) throw bad('Este item já está cadastrado');
    const nome = str(req.body.nome, { max: 60 });
    let info;
    try { info = await syncer.clientFor(conn).item(itemId); } catch (e) { throw bad(`Não foi possível ler o item na Pluggy: ${e.message}`); }
    const rid = db.prepare('INSERT INTO pluggy_items (household_id, connection_id, item_id, label, connector_name, status) VALUES (?,?,?,?,?,?)')
      .run(hid(req), id, itemId, nome, info.connector?.name || null, info.status || null).lastInsertRowid;
    audit(db, req, 'pluggy_item_criado', info.connector?.name || itemId);
    res.status(201).json({ id: Number(rid), banco: info.connector?.name || null, status: info.status || null });
  });
  r.delete('/itens/:id', (req, res) => {
    const x = db.prepare('DELETE FROM pluggy_items WHERE id = ? AND household_id = ?').run(idParam(req), hid(req));
    if (!x.changes) throw new HttpError(404, 'Item não encontrado');
    res.json({ ok: true });
  });

  r.post('/sincronizar', async (req, res) => {
    const itemId = req.body?.itemId ? Number(req.body.itemId) : null;
    const out = await syncer.syncHousehold(hid(req), itemId);
    audit(db, req, 'sincronizacao', JSON.stringify({ novas: out.itens.reduce((s, i) => s + i.novas, 0) }));
    res.json(out);
  });

  r.get('/transacoes', (req, res) => {
    const where = ['t.household_id = ?'], args = [hid(req)];
    if (req.query.revisar === '1') where.push('t.revisar = 1');
    if (req.query.classe) { where.push('t.classe = ?'); args.push(String(req.query.classe)); }
    if (req.query.q) { where.push('t.descricao LIKE ?'); args.push(`%${String(req.query.q).slice(0, 60)}%`); }
    if (req.query.mes) { where.push('substr(t.data,1,7) = ?'); args.push(String(req.query.mes)); }
    const limit = Math.min(Number(req.query.limite) || 200, 500);
    const rows = db.prepare(`SELECT t.*, a.name conta_nome FROM bank_transactions t JOIN bank_accounts a ON a.id = t.account_id WHERE ${where.join(' AND ')} ORDER BY t.data DESC, t.id DESC LIMIT ${limit}`).all(...args);
    res.json(rows.map(txOut));
  });

  // Correção do usuário: reclassifica, refaz a conciliação e aprende a regra.
  r.put('/transacoes/:id', (req, res) => {
    const id = idParam(req);
    const t = db.prepare('SELECT * FROM bank_transactions WHERE id = ? AND household_id = ?').get(id, hid(req));
    if (!t) throw new HttpError(404, 'Transação não encontrada');
    const classe = req.body.classe;
    if (classe !== undefined && !['despesa', 'receita', 'interna', 'ignorada'].includes(classe)) throw bad('classe inválida');
    if (classe === 'despesa' && t.tipo === 'CREDIT') throw bad('um crédito não pode ser despesa');
    if (classe === 'receita' && t.tipo === 'DEBIT') throw bad('um débito não pode ser receita');
    const categoria = req.body.categoria === undefined ? undefined : str(req.body.categoria, { max: 40 });
    const out = dbtx(db, () => {
      const upd = reprocessTx(db, hid(req), id, { classe, categoria });
      learnRule(db, hid(req), t.descricao, { categoria: categoria ?? undefined, classe: classe === 'interna' || classe === 'ignorada' ? classe : classe ? null : undefined });
      return upd;
    });
    res.json(txOut({ ...out, conta_nome: null }));
  });

  r.get('/recorrencias', (req, res) => res.json(recorrencias(db, hid(req))));
  return r;
}
