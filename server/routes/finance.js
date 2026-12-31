import { Router } from 'express';
import { requireAuth, audit } from './auth.js';
import { bad, HttpError, str, money, date, fromCents, today, addDays, addMonths, isMonth, isDate, titularOf, periodo, sqlDesp, sqlRec } from '../util.js';
import { planoDividas } from '../debtplan.js';
import { importDespesas } from '../migrate.js';

export const CATEGORIAS = ['Custo Fixo', 'Custo Variável', 'Custo Diário', 'Primícia', 'Cartão', 'Dívidas', 'Investimento', 'Outros'];

const expOut = (e) => ({
  id: e.id, descricao: e.descricao, valor: fromCents(e.valor_cents), vencimento: e.vencimento, competencia: e.competencia, categoria: e.categoria,
  status: e.status, statusExibido: e.status === 'Em aberto' && e.vencimento < today() ? 'Vencido' : e.status, pagoEm: e.pago_em, nota: e.nota,
  origem: e.origem, conciliada: !!e.bank_tx_id, titular: e.titular,
});
const incOut = (i) => ({ id: i.id, descricao: i.descricao, valor: fromCents(i.valor_cents), data: i.data, nota: i.nota, origem: i.origem, conciliada: !!i.bank_tx_id, titular: i.titular });
const debtOut = (d) => ({ id: d.id, credor: d.credor, origem: d.origem, face: fromCents(d.face_cents), negociacao: fromCents(d.negociacao_cents), vencimento: d.vencimento, nota: d.nota, quitada: !!d.quitada, quitadaEm: d.quitada_em });

export async function resumoMes(db, hid, arg) {
  const P = typeof arg === 'string' ? periodo({ mes: arg }) : arg;
  const t = today();
  const [dSql, dArgs] = sqlDesp(P), [rSql, rArgs] = sqlRec(P), [daSql, daArgs] = sqlDesp(P, true), [raSql, raArgs] = sqlRec(P, true);
  const sumDesp = async (sql, args) => (await db.get(`SELECT COALESCE(SUM(valor_cents),0) c FROM expenses WHERE household_id=? AND ${sql}`, hid, ...args)).c;
  const sumRec = async (sql, args) => (await db.get(`SELECT COALESCE(SUM(valor_cents),0) c FROM incomes WHERE household_id=? AND ${sql}`, hid, ...args)).c;
  const fim = P.mes;
  const serieMeses = Array.from({ length: 12 }, (_, i) => addMonths(fim, i - 11));
  const [receitas_cents, despesas_cents, por_categoria, por_status, dspRows, recRows, vencidas, proximas, maiores, bancos, antD, antR] = await Promise.all([
    sumRec(rSql, rArgs), sumDesp(dSql, dArgs),
    db.all(`SELECT categoria, SUM(valor_cents) cents, COUNT(*) n FROM expenses WHERE household_id=? AND ${dSql} GROUP BY categoria ORDER BY cents DESC`, hid, ...dArgs),
    db.all(`SELECT (CASE WHEN status='Em aberto' AND vencimento < ? THEN 'Vencido' ELSE status END) AS status, SUM(valor_cents) cents, COUNT(*) n
      FROM expenses WHERE household_id=? AND ${dSql} GROUP BY 1 ORDER BY 1`, t, hid, ...dArgs),
    db.all(`SELECT competencia m, SUM(valor_cents) c FROM expenses WHERE household_id=? AND competencia BETWEEN ? AND ? GROUP BY 1`, hid, serieMeses[0], fim),
    db.all(`SELECT substr(data,1,7) m, SUM(valor_cents) c FROM incomes WHERE household_id=? AND substr(data,1,7) BETWEEN ? AND ? GROUP BY 1`, hid, serieMeses[0], fim),
    db.all(`SELECT * FROM expenses WHERE household_id=? AND status='Em aberto' AND vencimento < ? ORDER BY vencimento LIMIT 50`, hid, t),
    db.all(`SELECT * FROM expenses WHERE household_id=? AND status='Em aberto' AND vencimento BETWEEN ? AND ? ORDER BY vencimento LIMIT 50`, hid, t, addDays(t, 15)),
    db.all(`SELECT * FROM expenses WHERE household_id=? AND ${dSql} ORDER BY valor_cents DESC LIMIT 5`, hid, ...dArgs),
    db.get(`SELECT SUM(balance_cents) c, COUNT(*) n FROM bank_accounts WHERE household_id=? AND type='BANK'`, hid),
    sumDesp(daSql, daArgs), sumRec(raSql, raArgs),
  ]);
  const dsp = Object.fromEntries(dspRows.map((r) => [r.m, r.c])), rec = Object.fromEntries(recRows.map((r) => [r.m, r.c]));
  const serie = serieMeses.map((m) => ({ mes: m, despesas_cents: dsp[m] || 0, receitas_cents: rec[m] || 0 }));
  const anterior = { mes: P.dias ? `${P.antDe} a ${P.antAte}` : P.ant, despesas_cents: antD, receitas_cents: antR };
  return { mes: P.dias ? `${P.de} a ${P.ate}` : P.mes, dias: !!P.dias, de: P.de || null, ate: P.ate || null, receitas_cents, despesas_cents, por_categoria, por_status, serie, vencidas, proximas, maiores, anterior, saldo_bancos_cents: bancos.n ? bancos.c : null };
}

export const resumoOut = (r) => ({
  mes: r.mes, dias: r.dias, de: r.de, ate: r.ate, receitas: fromCents(r.receitas_cents), despesas: fromCents(r.despesas_cents), saldo: fromCents(r.receitas_cents - r.despesas_cents),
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
  const dateParam = (v, nome) => { const d = String(v); if (!isDate(d)) throw bad(`${nome} inválida (use AAAA-MM-DD)`); return d; };
  const mesParam = (v) => { const m = v || today().slice(0, 7); if (!isMonth(m)) throw bad('mês inválido (use AAAA-MM)'); return m; };
  const idParam = (req) => { const id = Number(req.params.id); if (!Number.isInteger(id)) throw bad('id inválido'); return id; };
  const getExp = (id, h) => db.get('SELECT * FROM expenses WHERE id = ? AND household_id = ?', id, h);

  r.get('/categorias', (_q, res) => res.json(CATEGORIAS));
  r.get('/resumo', async (req, res) => res.json(resumoOut(await resumoMes(db, hid(req), periodo(req.query)))));

  // ---- Despesas ----
  const expBody = (b) => {
    const vencimento = date(b.vencimento, { name: 'vencimento' });
    const pago = b.pago === true || b.status === 'Pago';
    return {
      descricao: str(b.descricao, { required: true, name: 'descrição', max: 160 }), valor_cents: money(b.valor), vencimento,
      competencia: b.competencia ? (isMonth(b.competencia) ? b.competencia : (() => { throw bad('competência inválida'); })()) : vencimento.slice(0, 7),
      categoria: str(b.categoria, { max: 40 }) || 'Custo Variável', status: pago ? 'Pago' : 'Em aberto',
      pago_em: pago ? date(b.pagoEm, { name: 'data de pagamento', required: false }) || today() : null, nota: str(b.nota, { max: 500 }), titular: titularOf(b.titular),
    };
  };
  r.get('/despesas', async (req, res) => {
    const where = ['household_id = ?'], args = [hid(req)];
    if (req.query.de || req.query.ate) { // período por dia (sobre o vencimento) em vez de mês
      if (req.query.de) { where.push('vencimento >= ?'); args.push(dateParam(req.query.de, 'data inicial')); }
      if (req.query.ate) { where.push('vencimento <= ?'); args.push(dateParam(req.query.ate, 'data final')); }
    } else if (req.query.mes) { where.push('competencia = ?'); args.push(mesParam(req.query.mes)); }
    if (req.query.q) { where.push('descricao ILIKE ?'); args.push(`%${String(req.query.q).slice(0, 60)}%`); }
    if (req.query.categoria) { where.push('categoria = ?'); args.push(String(req.query.categoria)); }
    const t = today();
    if (req.query.status === 'Vencido') { where.push(`status='Em aberto' AND vencimento < ?`); args.push(t); }
    else if (req.query.status === 'Em aberto') { where.push(`status='Em aberto' AND vencimento >= ?`); args.push(t); }
    else if (req.query.status === 'Pago') where.push(`status='Pago'`);
    res.json((await db.all(`SELECT * FROM expenses WHERE ${where.join(' AND ')} ORDER BY vencimento, id LIMIT 1000`, ...args)).map(expOut));
  });
  r.post('/despesas', async (req, res) => {
    const e = expBody(req.body);
    const id = await db.insert(`INSERT INTO expenses (household_id, descricao, valor_cents, vencimento, competencia, categoria, status, pago_em, nota, titular) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      hid(req), e.descricao, e.valor_cents, e.vencimento, e.competencia, e.categoria, e.status, e.pago_em, e.nota, e.titular);
    res.status(201).json(expOut(await getExp(id, hid(req))));
  });
  r.put('/despesas/:id', async (req, res) => {
    const id = idParam(req);
    const cur = await getExp(id, hid(req));
    if (!cur) throw new HttpError(404, 'Despesa não encontrada');
    const e = expBody({ competencia: cur.competencia, ...req.body });
    const comp = req.body.competencia || (req.body.vencimento !== cur.vencimento ? e.vencimento.slice(0, 7) : cur.competencia);
    await db.run(`UPDATE expenses SET descricao=?, valor_cents=?, vencimento=?, competencia=?, categoria=?, status=?, pago_em=?, nota=?, titular=? WHERE id=?`,
      e.descricao, e.valor_cents, e.vencimento, comp, e.categoria, e.status, e.pago_em, e.nota, e.titular, id);
    res.json(expOut(await getExp(id, hid(req))));
  });
  r.delete('/despesas/:id', async (req, res) => {
    const id = idParam(req);
    if (!(await getExp(id, hid(req)))) throw new HttpError(404, 'Despesa não encontrada');
    await db.run('UPDATE bank_transactions SET expense_id = NULL, processed = 1 WHERE expense_id = ? AND household_id = ?', id, hid(req));
    await db.run('DELETE FROM expenses WHERE id = ?', id);
    res.json({ ok: true });
  });
  r.post('/despesas/:id/pagar', async (req, res) => {
    const id = idParam(req);
    const pagoEm = date(req.body?.pagoEm, { name: 'data de pagamento', required: false }) || today();
    if (!(await db.run(`UPDATE expenses SET status='Pago', pago_em=? WHERE id=? AND household_id=?`, pagoEm, id, hid(req))).changes) throw new HttpError(404, 'Despesa não encontrada');
    res.json(expOut(await getExp(id, hid(req))));
  });
  r.post('/despesas/:id/reabrir', async (req, res) => {
    const id = idParam(req);
    if (!(await db.run(`UPDATE expenses SET status='Em aberto', pago_em=NULL, baixa_auto=0 WHERE id=? AND household_id=?`, id, hid(req))).changes) throw new HttpError(404, 'Despesa não encontrada');
    res.json(expOut(await getExp(id, hid(req))));
  });

  // ---- Receitas ----
  const incBody = (b) => ({ descricao: str(b.descricao, { required: true, name: 'descrição', max: 160 }), valor_cents: money(b.valor), data: date(b.data), nota: str(b.nota, { max: 500 }), titular: titularOf(b.titular) });
  const getInc = (id, h) => db.get('SELECT * FROM incomes WHERE id = ? AND household_id = ?', id, h);
  r.get('/receitas', async (req, res) => {
    const where = ['household_id = ?'], args = [hid(req)];
    if (req.query.de || req.query.ate) {
      if (req.query.de) { where.push('data >= ?'); args.push(dateParam(req.query.de, 'data inicial')); }
      if (req.query.ate) { where.push('data <= ?'); args.push(dateParam(req.query.ate, 'data final')); }
    } else if (req.query.mes) { where.push('substr(data,1,7) = ?'); args.push(mesParam(req.query.mes)); }
    res.json((await db.all(`SELECT * FROM incomes WHERE ${where.join(' AND ')} ORDER BY data DESC, id DESC LIMIT 1000`, ...args)).map(incOut));
  });
  r.post('/receitas', async (req, res) => {
    const i = incBody(req.body);
    const id = await db.insert('INSERT INTO incomes (household_id, descricao, valor_cents, data, nota, titular) VALUES (?,?,?,?,?,?)', hid(req), i.descricao, i.valor_cents, i.data, i.nota, i.titular);
    res.status(201).json(incOut(await getInc(id, hid(req))));
  });
  r.put('/receitas/:id', async (req, res) => {
    const id = idParam(req), i = incBody(req.body);
    if (!(await db.run('UPDATE incomes SET descricao=?, valor_cents=?, data=?, nota=?, titular=? WHERE id=? AND household_id=?', i.descricao, i.valor_cents, i.data, i.nota, i.titular, id, hid(req))).changes) throw new HttpError(404, 'Receita não encontrada');
    res.json(incOut(await getInc(id, hid(req))));
  });
  r.delete('/receitas/:id', async (req, res) => {
    const id = idParam(req);
    if (!(await getInc(id, hid(req)))) throw new HttpError(404, 'Receita não encontrada');
    await db.run('UPDATE bank_transactions SET income_id = NULL, processed = 1 WHERE income_id = ? AND household_id = ?', id, hid(req));
    await db.run('DELETE FROM incomes WHERE id=?', id);
    res.json({ ok: true });
  });

  // ---- Dívidas ----
  const debtBody = (b) => ({
    credor: str(b.credor, { required: true, name: 'credor', max: 120 }), origem: str(b.origem, { max: 120 }),
    face_cents: money(b.face, { name: 'valor de face' }), negociacao_cents: money(b.negociacao, { name: 'valor de negociação', allowZero: true }),
    vencimento: date(b.vencimento, { name: 'vencimento', required: false }), nota: str(b.nota, { max: 500 }),
  });
  const getDebt = (id, h) => db.get('SELECT * FROM debts WHERE id = ? AND household_id = ?', id, h);
  r.get('/dividas', async (req, res) => res.json((await db.all('SELECT * FROM debts WHERE household_id = ? ORDER BY quitada, negociacao_cents, id', hid(req))).map(debtOut)));
  r.post('/dividas', async (req, res) => {
    const d = debtBody(req.body);
    const id = await db.insert('INSERT INTO debts (household_id, credor, origem, face_cents, negociacao_cents, vencimento, nota) VALUES (?,?,?,?,?,?,?)', hid(req), d.credor, d.origem, d.face_cents, d.negociacao_cents, d.vencimento, d.nota);
    res.status(201).json(debtOut(await getDebt(id, hid(req))));
  });
  // Importação em lote (ex.: relatório do Serasa convertido em CSV/planilha). Ignora duplicadas (credor + face).
  r.post('/dividas/importar', async (req, res) => {
    const linhas = Array.isArray(req.body.linhas) ? req.body.linhas : null;
    if (!linhas || !linhas.length || linhas.length > 300) throw bad('envie de 1 a 300 linhas');
    const novas = linhas.map((l, i) => { try { return debtBody(l); } catch (e) { throw bad(`linha ${i + 1}: ${e.message}`); } });
    const out = await db.tx(async (t) => {
      let importadas = 0, duplicadas = 0;
      for (const d of novas) {
        const dup = await t.get('SELECT 1 x FROM debts WHERE household_id = ? AND lower(credor) = lower(?) AND face_cents = ?', hid(req), d.credor, d.face_cents);
        if (dup) { duplicadas++; continue; }
        await t.run('INSERT INTO debts (household_id, credor, origem, face_cents, negociacao_cents, vencimento, nota) VALUES (?,?,?,?,?,?,?)', hid(req), d.credor, d.origem, d.face_cents, d.negociacao_cents, d.vencimento, d.nota);
        importadas++;
      }
      return { importadas, duplicadas };
    });
    await audit(db, req, 'importar_dividas', JSON.stringify(out));
    res.status(201).json(out);
  });
  r.put('/dividas/:id', async (req, res) => {
    const id = idParam(req), d = debtBody(req.body);
    if (!(await db.run('UPDATE debts SET credor=?, origem=?, face_cents=?, negociacao_cents=?, vencimento=?, nota=? WHERE id=? AND household_id=?', d.credor, d.origem, d.face_cents, d.negociacao_cents, d.vencimento, d.nota, id, hid(req))).changes) throw new HttpError(404, 'Dívida não encontrada');
    res.json(debtOut(await getDebt(id, hid(req))));
  });
  r.delete('/dividas/:id', async (req, res) => {
    if (!(await db.run('DELETE FROM debts WHERE id=? AND household_id=?', idParam(req), hid(req))).changes) throw new HttpError(404, 'Dívida não encontrada');
    res.json({ ok: true });
  });
  r.post('/dividas/:id/quitar', async (req, res) => {
    const id = idParam(req);
    if (!(await db.run('UPDATE debts SET quitada=1, quitada_em=? WHERE id=? AND household_id=?', date(req.body?.quitadaEm, { required: false }) || today(), id, hid(req))).changes) throw new HttpError(404, 'Dívida não encontrada');
    res.json(debtOut(await getDebt(id, hid(req))));
  });
  r.post('/dividas/:id/reabrir', async (req, res) => {
    const id = idParam(req);
    if (!(await db.run('UPDATE debts SET quitada=0, quitada_em=NULL WHERE id=? AND household_id=?', id, hid(req))).changes) throw new HttpError(404, 'Dívida não encontrada');
    res.json(debtOut(await getDebt(id, hid(req))));
  });
  r.get('/dividas-plano', async (req, res) => {
    const p = planoDividas(await db.all('SELECT * FROM debts WHERE household_id = ?', hid(req)), today().slice(0, 7));
    res.json({ inicio: p.inicio, janela: p.janela,
      itens: p.itens.map((i) => ({ ordem: i.ordem, id: i.id, credor: i.credor, origem: i.origem, face: fromCents(i.face_cents), negociacao: fromCents(i.negociacao_cents), desconto: fromCents(i.desconto_cents), descontoPct: i.desconto_pct, mes: i.mes })),
      totais: { face: fromCents(p.totais.face_cents), negociacao: fromCents(p.totais.negociacao_cents), desconto: fromCents(p.totais.desconto_cents), esforcoMensal: fromCents(p.totais.esforco_mensal_cents) } });
  });

  // ---- Importação única (planilha de despesas) ----
  r.post('/importar/despesas', async (req, res) => {
    const out = await importDespesas(db, hid(req), req.body);
    await audit(db, req, 'importar_despesas', `${out.imported} lançamentos`);
    res.status(out.skipped ? 409 : 201).json(out);
  });
  return r;
}
