// Modalidades, insights financeiros, investimentos e dados de mercado.
import { Router } from 'express';
import { requireAuth } from './auth.js';
import { bad, HttpError, str, fromCents, today, addMonths, isMonth, descKey } from '../util.js';
import { MODALIDADES, MOD_POR_ID, publicMods, classificarModalidade, carregarRegrasModalidade, aprenderModalidade } from '../modalidades.js';
import { getTaxas, getNoticias, comparativo } from '../mercado.js';
import { INTERNAL_MOVE } from '../modalidades.js';
import { recorrencias } from './bank.js';

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
const modOf = (m) => MOD_POR_ID[m] || MOD_POR_ID.outros;

export const modalidadeDe = (row, tipo, rules) => (row.modalidade && MOD_POR_ID[row.modalidade] ? row.modalidade : classificarModalidade({ descricao: row.descricao, tipo, categoria: row.categoria }, rules));

/** Totais por modalidade no mês (e no anterior), para despesas e receitas. */
export async function resumoModalidades(db, hid, mes) {
  const rules = await carregarRegrasModalidade(db, hid);
  const ant = addMonths(mes, -1);
  const [desp, rec] = await Promise.all([
    db.all('SELECT id, descricao, valor_cents, categoria, modalidade, competencia FROM expenses WHERE household_id = ? AND competencia IN (?, ?)', hid, mes, ant),
    db.all('SELECT id, descricao, valor_cents, modalidade, substr(data,1,7) competencia FROM incomes WHERE household_id = ? AND substr(data,1,7) IN (?, ?)', hid, mes, ant),
  ]);
  const agg = (rows, tipo) => {
    const g = new Map();
    for (const r of rows) {
      const id = modalidadeDe(r, tipo, rules);
      const x = g.get(id) || { id, atual: 0, anterior: 0, n: 0 };
      if (r.competencia === mes) { x.atual += r.valor_cents; x.n++; } else x.anterior += r.valor_cents;
      g.set(id, x);
    }
    const total = [...g.values()].reduce((s, x) => s + x.atual, 0);
    return [...g.values()].filter((x) => x.atual || x.anterior).sort((a, b) => b.atual - a.atual).map((x) => {
      const m = modOf(x.id);
      return { id: x.id, nome: m.nome, icone: m.icone, cor: m.cor, total: fromCents(x.atual), anterior: fromCents(x.anterior), variacaoPct: x.anterior ? Math.round(((x.atual - x.anterior) / x.anterior) * 1000) / 10 : null, quantidade: x.n, pct: pct(x.atual, total) };
    });
  };
  const despesas = agg(desp, 'despesa'), receitas = agg(rec, 'receita');
  return { mes, despesas, receitas, totalDespesas: despesas.reduce((s, x) => s + x.total, 0), totalReceitas: receitas.reduce((s, x) => s + x.total, 0) };
}

const brl = (v) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export async function gerarInsights(db, hid, mes) {
  const rules = await carregarRegrasModalidade(db, hid);
  const res = await resumoModalidades(db, hid, mes);
  const out = [];
  const add = (tipo, icone, titulo, texto, extra = {}) => out.push({ tipo, icone, titulo, texto, ...extra });
  const { totalDespesas: desp, totalReceitas: rec } = res;

  // 1) Saúde do mês
  if (rec > 0 || desp > 0) {
    const taxa = rec ? Math.round(((rec - desp) / rec) * 100) : null;
    if (rec && desp > rec) add('alerta', '🚨', 'Você gastou mais do que ganhou', `Neste mês entraram ${brl(rec)} e saíram ${brl(desp)}: déficit de ${brl(desp - rec)}. Se isso se repetir, você consome reserva ou vira dívida.`);
    else if (taxa != null && taxa < 10) add('alerta', '⚠️', 'Quase nada sobra', `Você está guardando ${taxa}% da renda. O mínimo saudável costuma ser 10–20%.`);
    else if (taxa != null) add('ok', '✅', `Você poupou ${taxa}% da renda`, `Sobraram ${brl(rec - desp)} neste mês${taxa >= 20 ? ' — acima da meta de 20%.' : '.'}`);
  }
  // 2) Concentração e crescimento por modalidade
  for (const m of res.despesas.slice(0, 3)) if (m.pct >= 30 && !['moradia', 'dividas', 'cartao', 'taxas'].includes(m.id)) add('dica', m.icone, `${m.nome} concentra ${m.pct}% dos gastos`, `${brl(m.total)} no mês. Vale revisar esta categoria primeiro: cortar 10% aqui libera ${brl(m.total * 0.1)} por mês.`, { economia: m.total * 0.1 });
  for (const m of res.despesas) if (m.variacaoPct != null && m.variacaoPct >= 25 && m.total - m.anterior >= 100) add('alerta', '📈', `${m.nome} subiu ${m.variacaoPct}%`, `Foram ${brl(m.total)} contra ${brl(m.anterior)} no mês anterior (+${brl(m.total - m.anterior)}). O que mudou?`, { modalidade: m.id });
  for (const m of res.despesas) if (m.variacaoPct != null && m.variacaoPct <= -25 && m.anterior - m.total >= 100) add('ok', '📉', `${m.nome} caiu ${Math.abs(m.variacaoPct)}%`, `Boa: ${brl(m.anterior - m.total)} a menos que no mês anterior.`);

  // 3) Delivery / alimentação
  const mesExp = await db.all('SELECT descricao, valor_cents, categoria, modalidade, vencimento, status, origem FROM expenses WHERE household_id = ? AND competencia = ?', hid, mes);
  const delivery = mesExp.filter((e) => /\b(IFOOD|I FOOD|RAPPI|KEETA|99 ?FOOD|UBER ?EATS|DELIVERY)\b/.test(descKey(e.descricao)));
  if (delivery.length >= 3) { const t = delivery.reduce((s, e) => s + e.valor_cents, 0); add('dica', '🛵', `${delivery.length} pedidos de delivery`, `Somam ${brl(fromCents(t))} (média ${brl(fromCents(t / delivery.length))} por pedido). Substituir metade por refeições em casa economizaria cerca de ${brl(fromCents(t * 0.25))} por mês.`, { economia: fromCents(t * 0.25) }); }
  // 4) Pix pequenos
  const pequenos = mesExp.filter((e) => classificarModalidade({ descricao: e.descricao, tipo: 'despesa' }, rules) === 'pix_pessoas' && e.valor_cents <= 3000);
  if (pequenos.length >= 6) add('dica', '🪙', `${pequenos.length} Pix pequenos (até R$ 30)`, `Juntos somam ${brl(fromCents(pequenos.reduce((s, e) => s + e.valor_cents, 0)))}. Gastos miúdos passam despercebidos — vale olhar a lista.`);
  // 5) Juros, multas e tarifas
  const custoFin = mesExp.filter((e) => /\b(JUROS|MULTA|MORA|IOF|TARIFA|ANUIDADE|ENCARGO|CHEQUE ESPECIAL)\b/.test(descKey(e.descricao)));
  if (custoFin.length) { const t = fromCents(custoFin.reduce((s, e) => s + e.valor_cents, 0)); add('alerta', '🧾', 'Você pagou juros, multas ou tarifas', `${brl(t)} em ${custoFin.length} lançamento(s). É dinheiro que não compra nada: renegocie tarifas e evite atrasos.`, { economia: t }); }
  // 6) Atrasos
  const vencidas = mesExp.filter((e) => e.status === 'Em aberto' && e.vencimento < today());
  if (vencidas.length) add('alerta', '⏰', `${vencidas.length} conta(s) vencida(s)`, `Total ${brl(fromCents(vencidas.reduce((s, e) => s + e.valor_cents, 0)))}. Atrasos geram multa e juros — priorize estas.`);
  // 7) Duplicidades
  const dup = new Map();
  for (const e of mesExp) if (e.origem === 'banco') { const k = `${descKey(e.descricao)}|${e.valor_cents}|${e.vencimento}`; dup.set(k, (dup.get(k) || 0) + 1); }
  const nd = [...dup.values()].filter((n) => n > 1).length;
  if (nd) add('alerta', '🔁', `${nd} possível(is) cobrança(s) em duplicidade`, 'Mesmo valor, descrição e dia aparecem mais de uma vez. Confira no extrato (pode ser legítimo, como dois cafés).');
  // 8) Assinaturas / recorrências
  const rec3 = await recorrencias(db, hid);
  const ass = rec3.filter((r) => classificarModalidade({ descricao: r.descricao, tipo: 'despesa' }, rules) === 'assinaturas');
  if (ass.length) add('dica', '📺', `${ass.length} assinatura(s) recorrente(s)`, `${ass.map((a) => `${a.descricao} (${brl(a.valorMedio)})`).join(', ')}. Total ${brl(ass.reduce((s, a) => s + a.valorMedio, 0))}/mês — cancele o que não usa.`, { economia: ass.reduce((s, a) => s + a.valorMedio, 0) * 0.3 });
  // 9) Compromisso de renda com fixos e dívidas
  const fixos = res.despesas.filter((m) => ['moradia', 'dividas', 'consumo', 'educacao', 'saude'].includes(m.id)).reduce((s, m) => s + m.total, 0);
  if (rec && fixos / rec > 0.6) add('alerta', '⚖️', `Custos fixos pesam ${Math.round((fixos / rec) * 100)}% da renda`, `Moradia, dívidas, contas, educação e saúde somam ${brl(fixos)}. Acima de 60% sobra pouca margem para imprevistos.`);
  // 10) Reserva de emergência
  const media = await db.get(`SELECT AVG(t) a FROM (SELECT SUM(valor_cents) t FROM expenses WHERE household_id = ? AND competencia < ? AND competencia >= ? GROUP BY competencia) x`, hid, mes, addMonths(mes, -6));
  const guardado = await db.get(`SELECT COALESCE(SUM(balance_cents),0) c FROM bank_products WHERE household_id = ? AND kind = 'investimento'`, hid);
  const poup = await db.get(`SELECT COALESCE(SUM(balance_cents),0) c FROM bank_accounts WHERE household_id = ? AND subtype = 'SAVINGS_ACCOUNT'`, hid);
  const reserva = Number(guardado.c) + Number(poup.c);
  if (media?.a > 0 && reserva > 0) { const meses = Math.round((reserva / media.a) * 10) / 10; add(meses < 3 ? 'alerta' : 'ok', '🛟', `Reserva cobre ${meses} mês(es) de gastos`, `Guardado/investido: ${brl(fromCents(reserva))}; gasto médio mensal: ${brl(fromCents(Math.round(media.a)))}. A meta usual é de 3 a 6 meses.`); }
  // 11) Dívidas
  const dv = await db.get('SELECT COUNT(*) n, COALESCE(SUM(negociacao_cents),0) c FROM debts WHERE household_id = ? AND quitada = 0', hid);
  if (Number(dv.n)) add('dica', '🏦', `${dv.n} dívida(s) negativada(s) em aberto`, `Negociando, o total é ${brl(fromCents(dv.c))}. Veja o plano na aba Dívidas e use o Consultor IA para montar o passo a passo.`);

  const economia = out.reduce((s, i) => s + (i.economia || 0), 0);
  const ordem = { alerta: 0, dica: 1, ok: 2 };
  out.sort((a, b) => ordem[a.tipo] - ordem[b.tipo]);
  return { mes, itens: out, economiaPotencial: Math.round(economia * 100) / 100, totalDespesas: desp, totalReceitas: rec };
}

export default function insightsRoutes(ctx) {
  const r = Router();
  const { db } = ctx;
  for (const p of ['/modalidades', '/insights', '/investimentos', '/mercado']) r.use(p, requireAuth);
  const hid = (req) => req.user.household_id;
  const mesParam = (v) => { const m = v || today().slice(0, 7); if (!isMonth(m)) throw bad('mês inválido (use AAAA-MM)'); return m; };

  r.get('/modalidades', (_q, res) => res.json(publicMods()));
  r.get('/modalidades/resumo', async (req, res) => res.json(await resumoModalidades(db, hid(req), mesParam(req.query.mes))));
  r.get('/modalidades/mapa', async (req, res) => { // modalidade de cada despesa/receita do mês (para as listas)
    const mes = mesParam(req.query.mes), rules = await carregarRegrasModalidade(db, hid(req));
    const d = await db.all('SELECT id, descricao, categoria, modalidade FROM expenses WHERE household_id = ? AND competencia = ?', hid(req), mes);
    const i = await db.all(`SELECT id, descricao, modalidade FROM incomes WHERE household_id = ? AND substr(data,1,7) = ?`, hid(req), mes);
    res.json({ despesas: Object.fromEntries(d.map((x) => [x.id, modalidadeDe(x, 'despesa', rules)])), receitas: Object.fromEntries(i.map((x) => [x.id, modalidadeDe(x, 'receita', rules)])) });
  });
  // Corrige a modalidade de um lançamento e aprende para os próximos com a mesma descrição.
  r.post('/modalidades/definir', async (req, res) => {
    const modalidade = str(req.body.modalidade, { required: true, name: 'modalidade', max: 30 });
    if (!MOD_POR_ID[modalidade]) throw bad('modalidade inválida');
    const tabela = req.body.tipo === 'receita' ? 'incomes' : 'expenses';
    const id = Number(req.body.id);
    const row = await db.get(`SELECT id, descricao FROM ${tabela} WHERE id = ? AND household_id = ?`, id, hid(req));
    if (!row) throw new HttpError(404, 'Lançamento não encontrado');
    const key = descKey(row.descricao);
    const mesmos = (await db.all(`SELECT id, descricao FROM ${tabela} WHERE household_id = ?`, hid(req))).filter((x) => descKey(x.descricao) === key);
    await db.tx(async (tx) => { for (const x of mesmos) await tx.run(`UPDATE ${tabela} SET modalidade = ? WHERE id = ?`, modalidade, x.id); await aprenderModalidade(tx, hid(req), row.descricao, modalidade); });
    res.json({ ok: true, atualizados: mesmos.length });
  });

  r.get('/insights', async (req, res) => res.json(await gerarInsights(db, hid(req), mesParam(req.query.mes))));

  // ---- Investimentos ----
  r.get('/investimentos', async (req, res) => {
    const h = hid(req);
    const taxas = await getTaxas(ctx.fetchImpl).catch(() => null);
    const cdi = taxas?.cdi?.valor ?? null;
    const prods = await db.all(`SELECT p.*, i.connector_name banco FROM bank_products p JOIN pluggy_items i ON i.id = p.item_row_id WHERE p.household_id = ? AND p.kind = 'investimento' ORDER BY p.balance_cents DESC`, h);
    const poup = await db.all(`SELECT a.id, a.name, a.balance_cents, a.updated_at, i.connector_name banco FROM bank_accounts a JOIN pluggy_items i ON i.id = a.item_row_id WHERE a.household_id = ? AND a.subtype = 'SAVINGS_ACCOUNT'`, h);
    // Cofrinhos que a Pluggy não informa com saldo (vêm zerados ou nem vêm): estimativa pelas movimentações.
    const movs = await db.all(`SELECT DISTINCT t.data, t.descricao, t.valor_cents, t.tipo, a.name aname, a.number anum, i.connector_name banco FROM bank_transactions t JOIN bank_accounts a ON a.id = t.account_id JOIN pluggy_items i ON i.id = a.item_row_id WHERE t.household_id = ? AND a.type <> 'CREDIT'`, h);
    const refs = new Map((await db.all('SELECT conta, saldo_cents, data FROM cofrinho_saldos WHERE household_id = ?', h)).map((r) => [r.conta, r]));
    const cof = new Map();
    for (const m of movs) {
      const k = descKey(m.descricao);
      if (/^DINHEIRO (RESERVADO|RETIRADO)$/.test(k)) continue; // espelho sem nome do cofrinho (Mercado Pago): evita contar em dobro
      const dir = /^(RENDIMENTO|REMUNERACAO|VALOR RECEBIDO DE INVESTIMENTO)/.test(k) ? 'rend' : /\b(RETIRAD|RESGATE)/.test(k) ? 'out' : /\b(RESERVAD|APLICA|GUARDAD)/.test(k) ? 'in' : null;
      if (!dir || (dir !== 'rend' && !INTERNAL_MOVE.test(m.descricao))) continue;
      const nome = `${String(m.aname || m.banco || '').trim()} ${m.anum || ''}`.trim();
      const x = cof.get(nome) || { banco: nome, aplicado: 0, resgatado: 0, rendimentos: 0, desde: m.data, qtd: 0, apos: 0 };
      const c = Number(m.valor_cents);
      const ref = refs.get(nome);
      if (ref && m.data > ref.data) x.apos += dir === 'out' ? -c : c;
      if (dir === 'in') x.aplicado += c; else if (dir === 'out') x.resgatado += c; else x.rendimentos += c;
      if (m.data < x.desde) x.desde = m.data; x.qtd++;
      cof.set(nome, x);
    }
    for (const [nome, ref] of refs) if (!cof.has(nome)) cof.set(nome, { banco: nome, aplicado: 0, resgatado: 0, rendimentos: 0, desde: ref.data, qtd: 0, apos: 0 });
    const cofrinhosEstimados = [...cof.values()].map((x) => { const ref = refs.get(x.banco); return { banco: x.banco, aplicado: fromCents(x.aplicado), resgatado: fromCents(x.resgatado), rendimentos: fromCents(x.rendimentos), saldoEstimado: fromCents(ref ? Number(ref.saldo_cents) + x.apos : x.aplicado - x.resgatado + x.rendimentos), saldoInformado: ref ? fromCents(ref.saldo_cents) : null, informadoEm: ref?.data || null, desde: x.desde, movimentacoes: x.qtd }; });
    const contasBanco = (await db.all(`SELECT DISTINCT a.name, a.number FROM bank_accounts a WHERE a.household_id = ? AND a.type <> 'CREDIT'`, h)).map((a) => `${String(a.name || '').trim()} ${a.number || ''}`.trim());
    const hist = await db.all('SELECT product_id, data, balance_cents FROM product_history WHERE household_id = ? ORDER BY data', h);
    const porProd = new Map();
    for (const x of hist) { if (!porProd.has(x.product_id)) porProd.set(x.product_id, []); porProd.get(x.product_id).push(x); }
    const mensal = (cents, p) => (cdi == null ? null : fromCents(Math.round(cents * (p / 100) * (Math.pow(1 + cdi / 100, 1 / 12) - 1))));
    const itens = prods.filter((p) => Number(p.balance_cents || 0) > 0).map((p) => {
      let meta = {}; try { meta = JSON.parse(p.meta || '{}'); } catch { /* ignore */ }
      const hs = porProd.get(p.id) || [];
      const pctCdi = p.pct_cdi ?? 100;
      return { id: p.id, banco: p.banco, nome: p.name, saldo: fromCents(p.balance_cents), tipo: meta.subtype || meta.type || null, taxaInformada: meta.annualRate ?? meta.rate ?? meta.fixedAnnualRate ?? null, ultimos12m: meta.lastTwelveMonthsRate ?? null, ultimoMes: meta.lastMonthRate ?? null, vencimento: meta.dueDate ?? null,
        pctCdi, pctCdiDefinido: p.pct_cdi != null, rendimentoMensalEstimado: mensal(Number(p.balance_cents), pctCdi),
        variacao: hs.length >= 2 ? fromCents(hs[hs.length - 1].balance_cents - hs[0].balance_cents) : null, desde: hs[0]?.data || null };
    });
    const poupanca = poup.map((a) => ({ id: `c${a.id}`, banco: a.banco, nome: `${a.name} (poupança)`, saldo: fromCents(a.balance_cents), tipo: 'POUPANCA', pctCdi: null, rendimentoMensalEstimado: null }));
    const totalHist = new Map();
    for (const x of hist) totalHist.set(x.data, (totalHist.get(x.data) || 0) + Number(x.balance_cents));
    res.json({
      itens: [...itens, ...poupanca.filter((x) => x.saldo > 0)], cofrinhosEstimados, contasDisponiveis: [...new Set(contasBanco)].sort(), totalConfirmado: itens.reduce((s, x) => s + x.saldo, 0) + poupanca.reduce((s, x) => s + x.saldo, 0) + cofrinhosEstimados.reduce((s, x) => s + (x.saldoInformado != null ? x.saldoEstimado : 0), 0), contasPendentes: cofrinhosEstimados.filter((x) => x.saldoInformado == null).map((x) => x.banco), total: itens.reduce((s, x) => s + x.saldo, 0) + poupanca.reduce((s, x) => s + x.saldo, 0) + cofrinhosEstimados.reduce((s, x) => s + Math.max(0, x.saldoEstimado), 0),
      rendimentoMensalEstimado: cdi == null ? null : itens.reduce((s, x) => s + (x.rendimentoMensalEstimado || 0), 0),
      evolucao: [...totalHist].map(([data, c]) => ({ data, total: fromCents(c) })), taxas, comparativo: comparativo(taxas),
    });
  });
  // Saldo atual informado pelo usuário para um cofrinho/conta; a partir daí só as movimentações novas são somadas.
  r.put('/investimentos-cofrinho', async (req, res) => {
    const conta = str(req.body.conta, { required: true, name: 'conta', max: 120 });
    const v = Number(req.body.saldo);
    if (!Number.isFinite(v) || v < 0 || v > 1e9) throw bad('saldo inválido');
    const data = today();
    await db.run('DELETE FROM cofrinho_saldos WHERE household_id = ? AND conta = ?', hid(req), conta);
    if (req.body.limpar !== true) await db.run('INSERT INTO cofrinho_saldos (household_id, conta, saldo_cents, data) VALUES (?, ?, ?, ?)', hid(req), conta, Math.round(v * 100), data);
    res.json({ ok: true });
  });
  r.put('/investimentos/:id', async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id)) throw bad('id inválido');
    const v = Number(req.body.pctCdi);
    if (!Number.isFinite(v) || v < 0 || v > 400) throw bad('percentual do CDI inválido (0 a 400)');
    if (!(await db.run('UPDATE bank_products SET pct_cdi = ? WHERE id = ? AND household_id = ?', Math.round(v), id, hid(req))).changes) throw new HttpError(404, 'Investimento não encontrado');
    res.json({ ok: true });
  });

  // ---- Mercado ----
  r.get('/mercado/noticias', async (_req, res) => res.json(await getNoticias(ctx.fetchImpl).catch(() => ({ itens: [], fontesOk: 0, fontes: 0 }))));
  return r;
}
