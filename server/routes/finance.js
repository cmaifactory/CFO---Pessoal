import { Router } from 'express';
import { requireAuth } from './auth.js';
import { audit } from './auth.js';
import { bad, HttpError, str, money, date, fromCents, today, addDays, addMonths, isMonth } from '../util.js';
import { planoDividas } from '../debtplan.js';
import { importDespesas } from '../migrate.js';

export const CATEGORIAS = ['Custo Fixo', 'Custo Variável', 'Custo Diário', 'Primícia', 'Cartão', 'Dívidas', 'Investimento', 'Outros'];

const expOut = (e) => ({
  id: e.id, descricao: e.descricao, valor: fromCents(e.valor_cents), vencimento: e.vencimento, competencia: e.competencia, categoria: e.categoria,
  status: e.status, statusExibido: e.status === 'Em aberto' && e.vencimento < today() ? 'Vencido' : e.status, pagoEm: e.pago_em, nota: e.nota,
  origem: e.origem, conciliada: !!e.bank_tx_id,
});
const incOut = (i) => ({ id: i.id, descricao: i.descricao, valor: fromCents(i.valor_cents), data: i.data, nota: i.nota, origem: i.origem, conciliada: !!i.bank_tx_id });
const debtOut = (d) => ({ id: d.id, credor: d.credor, origem: d.origem, face: fromCents(d.face_cents), negociacao: fromCents(d.negociacao_cents), vencimento: d.vencimento, nota: d.nota, quitada: !!d.quitada, quitadaEm: d.quitada_em });

export function resumoMes(db, hid, mes) {
  const t = today();
  const sum = (sql, ...a) => db.prepare(sql).get(...a);
  const receitas_cents = sum(`SELECT COALESCE(SUM(valor_cents),0) c FROM incomes WHERE household_id=? AND substr(data,1,7)=?`, hid, mes).c;
  const despesas_cents = sum(`SELECT COALESCE(SUM(valor_cents),0) c FROM expenses WHERE household_id=? AND competencia=?`, hid, mes).c;
  const por_categoria = db.prepare(`SELECT categoria, SUM(valor_cents) cents, COUNT(*) n FROM expenses WHERE household_id=? AND competencia=? GROUP BY categoria ORDER BY cents DESC`).all(hid, mes);
  const por_status = db.prepare(`SELECT CASE WHEN status='Em aberto' AND vencimento < ? THEN 'Vencido' ELSE status END status, SUM(valor_cents) cents, COUNT(*) n
    FROM expenses WHERE household_id=? AND competencia=? GROUP BY 1 ORDER BY 1`).all(t, hid, mes);
  const serieMeses = Array.from({ length: 12 }, (_, i) => addMonths(mes, i - 11));
  const dsp = Object.fromEntries(db.prepare(`SELECT competencia m, SUM(valor_cents) c FROM expenses WHERE household_id=? AND competencia BETWEEN ? AND ? GROUP BY 1`).all(hid, serieMeses[0], mes).map((r) => [r.m, r.c]));
  const rec = Object.fromEntries(db.prepare(`SELECT substr(data,1,7) m, SUM(valor_cents) c FROM incomes WHERE household_id=? AND substr(data,1,7) BETWEEN ? AND ? GROUP BY 1`).all(hid, serieMeses[0], mes).map((r) => [r.m, r.c]));
  const serie = serieMeses.map((m) => ({ mes: m, despesas_cents: dsp[m] || 0, receitas_cents: rec[m] || 0 }));
  const vencidas = db.prepare(`SELECT * FROM expenses WHERE household_id=? AND status='Em aberto' AND vencimento < ? ORDER BY vencimento LIMIT 50`).all(hid, t);
  const proximas = db.prepare(`SELECT * FROM expenses WHERE household_id=? AND status='Em aberto' AND vencimento BETWEEN ? AND ? ORDER BY vencimento LIMIT 50`).all(hid, t, addDays(t, 15));
  const maiores = db.prepare(`SELECT * FROM expenses WHERE household_id=? AND competencia=? ORDER BY valor_cents DESC LIMIT 5`).all(hid, mes);
  const ant = addMonths(mes, -1);
  const anterior = { mes: ant, despesas_cents: dsp[ant] ?? sum(`SELECT COALESCE(SUM(valor_cents),0) c FROM expenses WHERE household_id=? AND competencia=?`, hid, ant).c,
    receitas_cents: rec[ant] ?? sum(`SELECT COALESCE(SUM(valor_cents),0) c FROM incomes WHERE household_id=? AND substr(data,1,7)=?`, hid, ant).c };
  const bancos = sum(`SELECT SUM(balance_cents) c, COUNT(*) n FROM bank_accounts WHERE household_id=? AND type='BANK'`, hid);
  return { mes, receitas_cents, despesas_cents, por_categoria, por_status, serie, vencidas, proximas, maiores, anterior, saldo_bancos_cents: bancos.n ? bancos.c : null };
}

export const resumoOut = (r) => ({
  mes: r.mes, receitas: fromCents(r.receitas_cents), despesas: fromCents(r.despesas_cents), saldo: fromCents(r.receitas_cents - r.despesas_cents),
  porCategoria: r.por_categoria.map((c) => ({ categoria: c.categoria, total: fromCents(c.cents), quantidade: c.n })),
  porStatus: r.por_status.map((s) => ({ status: s.status, total: fromCents(s.cents), quantidade: s.n })),
  serie: r.serie.map((s) => ({ mes: s.mes, despesas: fromCents(s.despesas_cents), receitas: fromCents(s.receitas_cents) })),
  vencidas: r.vencidas.map(expOut), proximas: r.proximas.map(expOut), maiores: r.maiores.map(expOut),
  anterior: { mes: r.anterior.mes, despesas: fromCents(r.anterior.despesas_cents), receitas: fromCents(r.anterior.receitas_cents) },
  saldoEmConta: r.saldo_bancos_cents == null ? null : fromCents(r.saldo_bancos_cents),
});

export default function financeRoutes(ctx) {
  const r = Router();
  const { db } = ctx;
  r.use(requireAuth);
  const hid = (req) => req.user.household_id;
  const mesParam = (v) => { const m = v || today().slice(0, 7); if (!isMonth(m)) throw bad('mês inválido (use AAAA-MM)'); return m; };
  const idParam = (req) => { const id = Number(req.params.id); if (!Number.isInteger(id)) throw bad('id inválido'); return id; };

  r.get('/categorias', (_q, res) => res.json(CATEGORIAS));
  r.get('/resumo', (req, res) => res.json(resumoOut(resumoMes(db, hid(req), mesParam(req.query.mes)))));

  // ---- Despesas ----
  const expBody = (b, partial = null) => {
    const vencimento = date(b.vencimento, { name: 'vencimento' });
    const pago = b.pago === true || b.status === 'Pago';
    return {
      descricao: str(b.descricao, { required: true, name: 'descrição', max: 160 }),
      valor_cents: money(b.valor),
      vencimento,
      competencia: b.competencia ? (isMonth(b.competencia) ? b.competencia : (() => { throw bad('competência inválida'); })()) : vencimento.slice(0, 7),
      categoria: str(b.categoria, { max: 40 }) || 'Custo Variável',
      status: pago ? 'Pago' : 'Em aberto',
      pago_em: pago ? date(b.pagoEm, { name: 'data de pagamento', required: false }) || today() : null,
      nota: str(b.nota, { max: 500 }),
    };
  };
  r.get('/despesas', (req, res) => {
    const where = ['household_id = ?'], args = [hid(req)];
    if (req.query.mes) { where.push('competencia = ?'); args.push(mesParam(req.query.mes)); }
    if (req.query.q) { where.push('descricao LIKE ?'); args.push(`%${String(req.query.q).slice(0, 60)}%`); }
    if (req.query.categoria) { where.push('categoria = ?'); args.push(String(req.query.categoria)); }
    const t = today();
    if (req.query.status === 'Vencido') { where.push(`status='Em aberto' AND vencimento < ?`); args.push(t); }
    else if (req.query.status === 'Em aberto') { where.push(`status='Em aberto' AND vencimento >= ?`); args.push(t); }
    else if (req.query.status === 'Pago') where.push(`status='Pago'`);
    res.json(db.prepare(`SELECT * FROM expenses WHERE ${where.join(' AND ')} ORDER BY vencimento, id LIMIT 1000`).all(...args).map(expOut));
  });
  r.post('/despesas', (req, res) => {
    const e = expBody(req.body);
    const id = db.prepare(`INSERT INTO expenses (household_id, descricao, valor_cents, vencimento, competencia, categoria, status, pago_em, nota) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(hid(req), e.descricao, e.valor_cents, e.vencimento, e.competencia, e.categoria, e.status, e.pago_em, e.nota).lastInsertRowid;
    res.status(201).json(expOut(db.prepare('SELECT * FROM expenses WHERE id = ?').get(id)));
  });
  r.put('/despesas/:id', (req, res) => {
    const id = idParam(req);
    const cur = db.prepare('SELECT * FROM expenses WHERE id = ? AND household_id = ?').get(id, hid(req));
    if (!cur) throw new HttpError(404, 'Despesa não encontrada');
    const e = expBody({ competencia: cur.competencia, ...req.body });
    db.prepare(`UPDATE expenses SET descricao=?, valor_cents=?, vencimento=?, competencia=?, categoria=?, status=?, pago_em=?, nota=? WHERE id=?`)
      .run(e.descricao, e.valor_cents, e.vencimento, req.body.competencia || (req.body.vencimento !== cur.vencimento ? e.vencimento.slice(0, 7) : cur.competencia), e.categoria, e.status, e.pago_em, e.nota, id);
    res.json(expOut(db.prepare('SELECT * FROM expenses WHERE id = ?').get(id)));
  });
  r.delete('/despesas/:id', (req, res) => {
    const id = idParam(req);
    const cur = db.prepare('SELECT * FROM expenses WHERE id = ? AND household_id = ?').get(id, hid(req));
    if (!cur) throw new HttpError(404, 'Despesa não encontrada');
    db.prepare('UPDATE bank_transactions SET expense_id = NULL, processed = 1 WHERE expense_id = ?').run(id);
    db.prepare('DELETE FROM expenses WHERE id = ?').run(id);
    res.json({ ok: true });
  });
  r.post('/despesas/:id/pagar', (req, res) => {
    const id = idParam(req);
    const pagoEm = date(req.body?.pagoEm, { name: 'data de pagamento', required: false }) || today();
    const x = db.prepare(`UPDATE expenses SET status='Pago', pago_em=? WHERE id=? AND household_id=?`).run(pagoEm, id, hid(req));
    if (!x.changes) throw new HttpError(404, 'Despesa não encontrada');
    res.json(expOut(db.prepare('SELECT * FROM expenses WHERE id = ?').get(id)));
  });
  r.post('/despesas/:id/reabrir', (req, res) => {
    const id = idParam(req);
    const x = db.prepare(`UPDATE expenses SET status='Em aberto', pago_em=NULL, baixa_auto=0 WHERE id=? AND household_id=?`).run(id, hid(req));
    if (!x.changes) throw new HttpError(404, 'Despesa não encontrada');
    res.json(expOut(db.prepare('SELECT * FROM expenses WHERE id = ?').get(id)));
  });

  // ---- Receitas ----
  const incBody = (b) => ({ descricao: str(b.descricao, { required: true, name: 'descrição', max: 160 }), valor_cents: money(b.valor), data: date(b.data), nota: str(b.nota, { max: 500 }) });
  r.get('/receitas', (req, res) => {
    const where = ['household_id = ?'], args = [hid(req)];
    if (req.query.mes) { where.push('substr(data,1,7) = ?'); args.push(mesParam(req.query.mes)); }
    res.json(db.prepare(`SELECT * FROM incomes WHERE ${where.join(' AND ')} ORDER BY data DESC, id DESC LIMIT 1000`).all(...args).map(incOut));
  });
  r.post('/receitas', (req, res) => {
    const i = incBody(req.body);
    const id = db.prepare('INSERT INTO incomes (household_id, descricao, valor_cents, data, nota) VALUES (?,?,?,?,?)').run(hid(req), i.descricao, i.valor_cents, i.data, i.nota).lastInsertRowid;
    res.status(201).json(incOut(db.prepare('SELECT * FROM incomes WHERE id = ?').get(id)));
  });
  r.put('/receitas/:id', (req, res) => {
    const id = idParam(req), i = incBody(req.body);
    const x = db.prepare('UPDATE incomes SET descricao=?, valor_cents=?, data=?, nota=? WHERE id=? AND household_id=?').run(i.descricao, i.valor_cents, i.data, i.nota, id, hid(req));
    if (!x.changes) throw new HttpError(404, 'Receita não encontrada');
    res.json(incOut(db.prepare('SELECT * FROM incomes WHERE id = ?').get(id)));
  });
  r.delete('/receitas/:id', (req, res) => {
    const id = idParam(req);
    db.prepare('UPDATE bank_transactions SET income_id = NULL, processed = 1 WHERE income_id = ?').run(id);
    if (!db.prepare('DELETE FROM incomes WHERE id=? AND household_id=?').run(id, hid(req)).changes) throw new HttpError(404, 'Receita não encontrada');
    res.json({ ok: true });
  });

  // ---- Dívidas ----
  const debtBody = (b) => {
    const face = money(b.face, { name: 'valor de face' }), neg = money(b.negociacao, { name: 'valor de negociação', allowZero: true });
    return { credor: str(b.credor, { required: true, name: 'credor', max: 120 }), origem: str(b.origem, { max: 120 }), face_cents: face, negociacao_cents: neg,
      vencimento: date(b.vencimento, { name: 'vencimento', required: false }), nota: str(b.nota, { max: 500 }) };
  };
  const planoAtual = (req) => planoDividas(db.prepare('SELECT * FROM debts WHERE household_id = ?').all(hid(req)), today().slice(0, 7));
  r.get('/dividas', (req, res) => res.json(db.prepare('SELECT * FROM debts WHERE household_id = ? ORDER BY quitada, negociacao_cents, id').all(hid(req)).map(debtOut)));
  r.post('/dividas', (req, res) => {
    const d = debtBody(req.body);
    const id = db.prepare('INSERT INTO debts (household_id, credor, origem, face_cents, negociacao_cents, vencimento, nota) VALUES (?,?,?,?,?,?,?)')
      .run(hid(req), d.credor, d.origem, d.face_cents, d.negociacao_cents, d.vencimento, d.nota).lastInsertRowid;
    res.status(201).json(debtOut(db.prepare('SELECT * FROM debts WHERE id = ?').get(id)));
  });
  r.put('/dividas/:id', (req, res) => {
    const id = idParam(req), d = debtBody(req.body);
    const x = db.prepare('UPDATE debts SET credor=?, origem=?, face_cents=?, negociacao_cents=?, vencimento=?, nota=? WHERE id=? AND household_id=?')
      .run(d.credor, d.origem, d.face_cents, d.negociacao_cents, d.vencimento, d.nota, id, hid(req));
    if (!x.changes) throw new HttpError(404, 'Dívida não encontrada');
    res.json(debtOut(db.prepare('SELECT * FROM debts WHERE id = ?').get(id)));
  });
  r.delete('/dividas/:id', (req, res) => {
    if (!db.prepare('DELETE FROM debts WHERE id=? AND household_id=?').run(idParam(req), hid(req)).changes) throw new HttpError(404, 'Dívida não encontrada');
    res.json({ ok: true });
  });
  r.post('/dividas/:id/quitar', (req, res) => {
    const id = idParam(req);
    const x = db.prepare('UPDATE debts SET quitada=1, quitada_em=? WHERE id=? AND household_id=?').run(date(req.body?.quitadaEm, { required: false }) || today(), id, hid(req));
    if (!x.changes) throw new HttpError(404, 'Dívida não encontrada');
    res.json(debtOut(db.prepare('SELECT * FROM debts WHERE id = ?').get(id)));
  });
  r.post('/dividas/:id/reabrir', (req, res) => {
    const id = idParam(req);
    const x = db.prepare('UPDATE debts SET quitada=0, quitada_em=NULL WHERE id=? AND household_id=?').run(id, hid(req));
    if (!x.changes) throw new HttpError(404, 'Dívida não encontrada');
    res.json(debtOut(db.prepare('SELECT * FROM debts WHERE id = ?').get(id)));
  });
  r.get('/dividas-plano', (req, res) => {
    const p = planoAtual(req);
    res.json({ inicio: p.inicio, janela: p.janela,
      itens: p.itens.map((i) => ({ ordem: i.ordem, id: i.id, credor: i.credor, origem: i.origem, face: fromCents(i.face_cents), negociacao: fromCents(i.negociacao_cents), desconto: fromCents(i.desconto_cents), descontoPct: i.desconto_pct, mes: i.mes })),
      totais: { face: fromCents(p.totais.face_cents), negociacao: fromCents(p.totais.negociacao_cents), desconto: fromCents(p.totais.desconto_cents), esforcoMensal: fromCents(p.totais.esforco_mensal_cents) } });
  });

  // ---- Importação única (planilha de despesas) ----
  r.post('/importar/despesas', (req, res) => {
    const out = importDespesas(db, hid(req), req.body);
    audit(db, req, 'importar_despesas', `${out.imported} lançamentos`);
    res.status(out.skipped ? 409 : 201).json(out);
  });
  return r;
}
