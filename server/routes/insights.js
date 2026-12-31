// Modalidades, insights financeiros, investimentos e dados de mercado.
import { Router } from 'express';
import { requireAuth } from './auth.js';
import { bad, HttpError, str, fromCents, today, addMonths, isMonth, descKey, titularOf, normKey, TITULARES, periodo } from '../util.js';
import { MODALIDADES, MOD_POR_ID, publicMods, modsDoLar, classificarModalidade, carregarRegrasModalidade, aprenderModalidade } from '../modalidades.js';
import { getTaxas, getNoticias, comparativo } from '../mercado.js';
import { recorrencias } from './bank.js';
import { sqlDesp, sqlRec } from '../util.js';
import { titularPeloNome, learnRule } from '../sync.js';

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
const modOf = (m, mapa = null) => (mapa || MOD_POR_ID)[m] || (mapa || MOD_POR_ID).outros || MOD_POR_ID.outros;
const objMods = (map) => Object.fromEntries(map);

export const modalidadeDe = (row, tipo, rules) => (row.modalidade ? row.modalidade : classificarModalidade({ descricao: row.descricao, tipo, categoria: row.categoria }, rules));

/** Totais por modalidade no mês (e no anterior), para despesas e receitas. */
export async function resumoModalidades(db, hid, arg) {
  const P = typeof arg === 'string' ? periodo({ mes: arg }) : arg;
  const mes = P.dias ? `${P.de} a ${P.ate}` : P.mes;
  const rules = await carregarRegrasModalidade(db, hid);
  const mapa = objMods(await modsDoLar(db, hid));
  const [desp, rec] = await Promise.all(P.dias ? [
    db.all('SELECT id, descricao, valor_cents, categoria, modalidade, (CASE WHEN vencimento >= ? THEN 1 ELSE 0 END) atual FROM expenses WHERE household_id = ? AND vencimento BETWEEN ? AND ?', P.de, hid, P.antDe, P.ate),
    db.all('SELECT id, descricao, valor_cents, modalidade, (CASE WHEN data >= ? THEN 1 ELSE 0 END) atual FROM incomes WHERE household_id = ? AND data BETWEEN ? AND ?', P.de, hid, P.antDe, P.ate),
  ] : [
    db.all('SELECT id, descricao, valor_cents, categoria, modalidade, (CASE WHEN competencia = ? THEN 1 ELSE 0 END) atual FROM expenses WHERE household_id = ? AND competencia IN (?, ?)', P.mes, hid, P.mes, P.ant),
    db.all("SELECT id, descricao, valor_cents, modalidade, (CASE WHEN substr(data,1,7) = ? THEN 1 ELSE 0 END) atual FROM incomes WHERE household_id = ? AND substr(data,1,7) IN (?, ?)", P.mes, hid, P.mes, P.ant),
  ]);
  const agg = (rows, tipo) => {
    const g = new Map();
    for (const r of rows) {
      const id = modalidadeDe(r, tipo, rules);
      const x = g.get(id) || { id, atual: 0, anterior: 0, n: 0 };
      if (Number(r.atual)) { x.atual += r.valor_cents; x.n++; } else x.anterior += r.valor_cents;
      g.set(id, x);
    }
    const total = [...g.values()].reduce((s, x) => s + x.atual, 0);
    return [...g.values()].filter((x) => x.atual || x.anterior).sort((a, b) => b.atual - a.atual).map((x) => {
      const m = modOf(x.id, mapa);
      return { id: x.id, nome: m.nome, icone: m.icone, cor: m.cor, total: fromCents(x.atual), anterior: fromCents(x.anterior), variacaoPct: x.anterior ? Math.round(((x.atual - x.anterior) / x.anterior) * 1000) / 10 : null, quantidade: x.n, pct: pct(x.atual, total) };
    });
  };
  const despesas = agg(desp, 'despesa'), receitas = agg(rec, 'receita');
  return { mes, despesas, receitas, totalDespesas: despesas.reduce((s, x) => s + x.total, 0), totalReceitas: receitas.reduce((s, x) => s + x.total, 0) };
}

const brl = (v) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export async function gerarInsights(db, hid, arg) {
  const P = typeof arg === 'string' ? periodo({ mes: arg }) : arg;
  const mes = P.mes;
  const rules = await carregarRegrasModalidade(db, hid);
  const res = await resumoModalidades(db, hid, P);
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
  const [dSql, dArgs] = sqlDesp(P);
  const mesExp = await db.all(`SELECT descricao, valor_cents, categoria, modalidade, vencimento, status, origem FROM expenses WHERE household_id = ? AND ${dSql}`, hid, ...dArgs);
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
  const reserva = Number((await db.get('SELECT COALESCE(SUM(saldo_cents),0) c FROM cofrinho_saldos WHERE household_id = ?', hid)).c);
  if (media?.a > 0 && reserva > 0) { const meses = Math.round((reserva / media.a) * 10) / 10; add(meses < 3 ? 'alerta' : 'ok', '🛟', `Reserva cobre ${meses} mês(es) de gastos`, `Guardado/investido: ${brl(fromCents(reserva))}; gasto médio mensal: ${brl(fromCents(Math.round(media.a)))}. A meta usual é de 3 a 6 meses.`); }
  // 11) Dívidas
  const dv = await db.get('SELECT COUNT(*) n, COALESCE(SUM(negociacao_cents),0) c FROM debts WHERE household_id = ? AND quitada = 0', hid);
  if (Number(dv.n)) add('dica', '🏦', `${dv.n} dívida(s) negativada(s) em aberto`, `Negociando, o total é ${brl(fromCents(dv.c))}. Veja o plano na aba Dívidas e use o Consultor IA para montar o passo a passo.`);

  const economia = out.reduce((s, i) => s + (i.economia || 0), 0);
  const ordem = { alerta: 0, dica: 1, ok: 2 };
  out.sort((a, b) => ordem[a.tipo] - ordem[b.tipo]);
  return { mes: P.dias ? `${P.de} a ${P.ate}` : mes, dias: !!P.dias, itens: out, economiaPotencial: Math.round(economia * 100) / 100, totalDespesas: desp, totalReceitas: rec };
}

export default function insightsRoutes(ctx) {
  const r = Router();
  const { db } = ctx;
  for (const p of ['/modalidades', '/insights', '/investimentos', '/mercado', '/cartoes', '/anual', '/ajustes']) r.use(p, requireAuth);
  const hid = (req) => req.user.household_id;
  const mesParam = (v) => { const m = v || today().slice(0, 7); if (!isMonth(m)) throw bad('mês inválido (use AAAA-MM)'); return m; };

  r.get('/modalidades', async (req, res) => res.json([...(await modsDoLar(db, hid(req))).values()]));
  r.get('/modalidades/resumo', async (req, res) => res.json(await resumoModalidades(db, hid(req), periodo(req.query))));
  r.get('/modalidades/mapa', async (req, res) => { // modalidade de cada despesa/receita do mês (para as listas)
    const P = periodo(req.query), rules = await carregarRegrasModalidade(db, hid(req)), [dSql, dArgs] = sqlDesp(P), [rSql, rArgs] = sqlRec(P);
    const d = await db.all(`SELECT id, descricao, categoria, modalidade FROM expenses WHERE household_id = ? AND ${dSql}`, hid(req), ...dArgs);
    const i = await db.all(`SELECT id, descricao, modalidade FROM incomes WHERE household_id = ? AND ${rSql}`, hid(req), ...rArgs);
    res.json({ despesas: Object.fromEntries(d.map((x) => [x.id, modalidadeDe(x, 'despesa', rules)])), receitas: Object.fromEntries(i.map((x) => [x.id, modalidadeDe(x, 'receita', rules)])) });
  });
  // ---- Ajustes: modalidades (criar/editar/excluir) e regras de classificação ----
  const corOk = (c) => (/^#[0-9a-fA-F]{6}$/.test(c || '') ? c : '#868e96');
  r.post('/ajustes/modalidades', async (req, res) => {
    const nome = str(req.body.nome, { required: true, name: 'nome', max: 40 }), icone = str(req.body.icone, { max: 8 }) || '🏷️';
    const tipo = req.body.tipo === 'receita' ? 'receita' : 'despesa';
    const id = `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    await db.run('INSERT INTO modalidades_cfg (household_id, id, nome, icone, cor, tipo, custom) VALUES (?,?,?,?,?,?,1)', hid(req), id, nome, icone, corOk(req.body.cor), tipo);
    res.status(201).json({ id });
  });
  r.put('/ajustes/modalidades/:id', async (req, res) => {
    const mapa = await modsDoLar(db, hid(req)), cur = mapa.get(req.params.id);
    if (!cur) throw new HttpError(404, 'Modalidade não encontrada');
    const nome = str(req.body.nome, { required: true, name: 'nome', max: 40 }), icone = str(req.body.icone, { max: 8 }) || cur.icone;
    await db.run('DELETE FROM modalidades_cfg WHERE household_id = ? AND id = ?', hid(req), cur.id);
    await db.run('INSERT INTO modalidades_cfg (household_id, id, nome, icone, cor, tipo, custom) VALUES (?,?,?,?,?,?,?)', hid(req), cur.id, nome, icone, corOk(req.body.cor || cur.cor), cur.custom && ['despesa', 'receita'].includes(req.body.tipo) ? req.body.tipo : cur.tipo, cur.custom ? 1 : 0);
    res.json({ ok: true });
  });
  // Criada por você: exclui (lançamentos e regras voltam à classificação automática). Padrão do sistema: só restaura o original.
  r.delete('/ajustes/modalidades/:id', async (req, res) => {
    const id = req.params.id, cur = (await modsDoLar(db, hid(req))).get(id);
    if (!cur) throw new HttpError(404, 'Modalidade não encontrada');
    if (!cur.custom) {
      if (!cur.editada) throw bad('Esta é uma modalidade padrão do sistema: não pode ser excluída (você pode editar nome, ícone e cor).');
      await db.run('DELETE FROM modalidades_cfg WHERE household_id = ? AND id = ?', hid(req), id);
      return res.json({ ok: true, restaurada: true });
    }
    await db.tx(async (tx) => {
      await tx.run('UPDATE expenses SET modalidade = NULL WHERE household_id = ? AND modalidade = ?', hid(req), id);
      await tx.run('UPDATE incomes SET modalidade = NULL WHERE household_id = ? AND modalidade = ?', hid(req), id);
      await tx.run('DELETE FROM regras WHERE household_id = ? AND modalidade = ? AND categoria IS NULL AND classe IS NULL', hid(req), id);
      await tx.run('UPDATE regras SET modalidade = NULL WHERE household_id = ? AND modalidade = ?', hid(req), id);
      await tx.run('DELETE FROM modalidades_cfg WHERE household_id = ? AND id = ?', hid(req), id);
    });
    res.json({ ok: true });
  });
  r.get('/ajustes/regras', async (req, res) => res.json(await db.all('SELECT id, pattern, modalidade FROM regras WHERE household_id = ? AND modalidade IS NOT NULL ORDER BY pattern', hid(req))));
  r.post('/ajustes/regras', async (req, res) => {
    const pattern = descKey(str(req.body.pattern, { required: true, name: 'texto', max: 80 })), modalidade = str(req.body.modalidade, { required: true, name: 'modalidade', max: 30 });
    if (pattern.length < 3) throw bad('Informe pelo menos 3 letras do texto da descrição');
    if (!(await modsDoLar(db, hid(req))).has(modalidade)) throw bad('modalidade inválida');
    await aprenderModalidade(db, hid(req), pattern, modalidade);
    res.status(201).json({ ok: true });
  });
  r.put('/ajustes/regras/:id', async (req, res) => {
    const modalidade = str(req.body.modalidade, { required: true, name: 'modalidade', max: 30 });
    if (!(await modsDoLar(db, hid(req))).has(modalidade)) throw bad('modalidade inválida');
    const cur = await db.get('SELECT id, pattern FROM regras WHERE id = ? AND household_id = ?', Number(req.params.id), hid(req));
    if (!cur) throw new HttpError(404, 'Regra não encontrada');
    const pattern = req.body.pattern ? descKey(str(req.body.pattern, { name: 'texto', max: 80 })) : cur.pattern;
    if (pattern.length < 3) throw bad('Informe pelo menos 3 letras do texto da descrição');
    if (pattern !== cur.pattern && await db.get('SELECT 1 x FROM regras WHERE household_id = ? AND pattern = ?', hid(req), pattern)) throw bad('Já existe uma regra com esse texto');
    await db.run('UPDATE regras SET pattern = ?, modalidade = ? WHERE id = ?', pattern, modalidade, cur.id);
    res.json({ ok: true });
  });
  r.delete('/ajustes/regras/:id', async (req, res) => {
    const cur = await db.get('SELECT id, categoria, classe FROM regras WHERE id = ? AND household_id = ?', Number(req.params.id), hid(req));
    if (!cur) throw new HttpError(404, 'Regra não encontrada');
    if (cur.categoria == null && cur.classe == null) await db.run('DELETE FROM regras WHERE id = ?', cur.id); else await db.run('UPDATE regras SET modalidade = NULL WHERE id = ?', cur.id);
    res.json({ ok: true });
  });

  // Regras do banco: descrição -> classe (despesa/receita/interna/ignorada) e categoria.
  const CLASSES = ['despesa', 'receita', 'interna', 'ignorada'];
  r.get('/ajustes/regras-banco', async (req, res) => res.json(await db.all('SELECT id, pattern, categoria, classe, hits FROM regras WHERE household_id = ? AND (categoria IS NOT NULL OR classe IS NOT NULL) ORDER BY pattern', hid(req))));
  r.post('/ajustes/regras-banco', async (req, res) => {
    const pattern = descKey(str(req.body.pattern, { required: true, name: 'texto', max: 80 }));
    if (pattern.length < 3) throw bad('Informe pelo menos 3 letras do texto da descrição');
    const classe = req.body.classe || null; if (classe && !CLASSES.includes(classe)) throw bad('classe inválida');
    const categoria = str(req.body.categoria, { max: 60 }) || null;
    if (!classe && !categoria) throw bad('Escolha a classe ou a categoria');
    await learnRule(db, hid(req), pattern, { categoria, classe });
    res.status(201).json({ ok: true });
  });
  r.put('/ajustes/regras-banco/:id', async (req, res) => {
    const cur = await db.get('SELECT id FROM regras WHERE id = ? AND household_id = ?', Number(req.params.id), hid(req));
    if (!cur) throw new HttpError(404, 'Regra não encontrada');
    const classe = req.body.classe || null; if (classe && !CLASSES.includes(classe)) throw bad('classe inválida');
    await db.run('UPDATE regras SET classe = ?, categoria = ? WHERE id = ?', classe, str(req.body.categoria, { max: 60 }) || null, cur.id);
    res.json({ ok: true });
  });
  r.delete('/ajustes/regras-banco/:id', async (req, res) => {
    const cur = await db.get('SELECT id, modalidade FROM regras WHERE id = ? AND household_id = ?', Number(req.params.id), hid(req));
    if (!cur) throw new HttpError(404, 'Regra não encontrada');
    if (cur.modalidade == null) await db.run('DELETE FROM regras WHERE id = ?', cur.id); else await db.run('UPDATE regras SET categoria = NULL, classe = NULL WHERE id = ?', cur.id);
    res.json({ ok: true });
  });
  // Tudo que está como "Outros" (ou "Outras receitas"), agrupado por descrição, para classificar em massa.
  r.get('/modalidades/outros', async (req, res) => {
    const tipo = req.query.tipo === 'receita' ? 'receita' : 'despesa';
    const alvo = tipo === 'receita' ? 'outras_receitas' : 'outros';
    const ano = /^\d{4}$/.test(req.query.ano || '') ? req.query.ano : null;
    const rules = await carregarRegrasModalidade(db, hid(req));
    const rows = tipo === 'receita'
      ? await db.all('SELECT id, descricao, valor_cents, data, modalidade, NULL categoria FROM incomes WHERE household_id = ?', hid(req))
      : await db.all('SELECT id, descricao, valor_cents, vencimento data, modalidade, categoria FROM expenses WHERE household_id = ?', hid(req));
    const g = new Map();
    for (const x of rows) {
      if (ano && !String(x.data).startsWith(ano)) continue;
      if (modalidadeDe(x, tipo, rules) !== alvo) continue;
      const k = descKey(x.descricao);
      const y = g.get(k) || { id: x.id, descricao: x.descricao, n: 0, total: 0, ultima: x.data };
      y.n++; y.total += Number(x.valor_cents); if (x.data > y.ultima) y.ultima = x.data; g.set(k, y);
    }
    const grupos = [...g.values()].sort((a, b) => b.total - a.total);
    res.json({ tipo, totalLancamentos: grupos.reduce((s, y) => s + y.n, 0), totalValor: fromCents(grupos.reduce((s, y) => s + y.total, 0)), grupos: grupos.slice(0, 150).map((y) => ({ ...y, total: fromCents(y.total) })), restantes: Math.max(0, grupos.length - 150) });
  });
  // Corrige a modalidade de um lançamento e aprende para os próximos com a mesma descrição.
  r.post('/modalidades/definir', async (req, res) => {
    const modalidade = str(req.body.modalidade, { required: true, name: 'modalidade', max: 30 });
    if (!(await modsDoLar(db, hid(req))).has(modalidade)) throw bad('modalidade inválida');
    const tabela = req.body.tipo === 'receita' ? 'incomes' : 'expenses';
    const id = Number(req.body.id);
    const row = await db.get(`SELECT id, descricao FROM ${tabela} WHERE id = ? AND household_id = ?`, id, hid(req));
    if (!row) throw new HttpError(404, 'Lançamento não encontrado');
    const key = descKey(row.descricao);
    const mesmos = (await db.all(`SELECT id, descricao FROM ${tabela} WHERE household_id = ?`, hid(req))).filter((x) => descKey(x.descricao) === key);
    await db.tx(async (tx) => { for (const x of mesmos) await tx.run(`UPDATE ${tabela} SET modalidade = ? WHERE id = ?`, modalidade, x.id); await aprenderModalidade(tx, hid(req), row.descricao, modalidade); });
    res.json({ ok: true, atualizados: mesmos.length });
  });

  r.get('/insights', async (req, res) => res.json(await gerarInsights(db, hid(req), periodo(req.query))));

  // ---- Investimentos (100% manual: só vale o que o usuário informa) ----
  r.get('/investimentos', async (req, res) => {
    const taxas = await getTaxas(ctx.fetchImpl).catch(() => null);
    const cdi = taxas?.cdi?.valor ?? null;
    const rows = await db.all('SELECT id, conta, saldo_cents, data, pct_cdi FROM cofrinho_saldos WHERE household_id = ? ORDER BY saldo_cents DESC, conta', hid(req));
    const mensal = (cents, p) => (cdi == null ? null : fromCents(Math.round(Number(cents) * (p / 100) * (Math.pow(1 + cdi / 100, 1 / 12) - 1))));
    const itens = rows.map((x) => { const pctCdi = x.pct_cdi ?? 100; return { id: Number(x.id), banco: x.conta, saldo: fromCents(x.saldo_cents), atualizadoEm: x.data, pctCdi, rendimentoMensalEstimado: mensal(x.saldo_cents, pctCdi) }; });
    res.json({ itens, total: Math.round(itens.reduce((s, x) => s + x.saldo, 0) * 100) / 100, rendimentoMensalEstimado: cdi == null ? null : itens.reduce((s, x) => s + (x.rendimentoMensalEstimado || 0), 0), taxas, comparativo: comparativo(taxas) });
  });
  // Cria ou atualiza o valor guardado em um banco.
  r.put('/investimentos-manual', async (req, res) => {
    const conta = str(req.body.conta, { required: true, name: 'banco', max: 80 });
    const v = Number(req.body.saldo);
    if (!Number.isFinite(v) || v < 0 || v > 1e9) throw bad('valor inválido');
    const pct = req.body.pctCdi == null || req.body.pctCdi === '' ? 100 : Number(req.body.pctCdi);
    if (!Number.isFinite(pct) || pct < 0 || pct > 400) throw bad('percentual do CDI inválido (0 a 400)');
    await db.run('DELETE FROM cofrinho_saldos WHERE household_id = ? AND conta = ?', hid(req), conta);
    await db.run('INSERT INTO cofrinho_saldos (household_id, conta, saldo_cents, data, pct_cdi) VALUES (?, ?, ?, ?, ?)', hid(req), conta, Math.round(v * 100), today(), Math.round(pct));
    res.json({ ok: true });
  });
  r.delete('/investimentos-manual/:id', async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id)) throw bad('id inválido');
    if (!(await db.run('DELETE FROM cofrinho_saldos WHERE id = ? AND household_id = ?', id, hid(req))).changes) throw new HttpError(404, 'Registro não encontrado');
    res.json({ ok: true });
  });

  // Receitas sem titular (nem no lançamento, nem na conta do banco), agrupadas por descrição.
  const receitasSemTitular = async (h) => {
    const rows = await db.all(`SELECT i.id, i.descricao, i.valor_cents, i.origem, substr(i.data,1,4) ano FROM incomes i LEFT JOIN bank_transactions t ON t.id = i.bank_tx_id LEFT JOIN bank_accounts a ON a.id = t.account_id
      WHERE i.household_id = ? AND i.titular IS NULL AND a.titular IS NULL`, h);
    const g = new Map();
    for (const x of rows) { const k = descKey(x.descricao); const y = g.get(k) || { chave: k, descricao: x.descricao, n: 0, total: 0, origem: x.origem }; y.n++; y.total += Number(x.valor_cents); g.set(k, y); }
    return [...g.values()].sort((a, b) => b.total - a.total).slice(0, 40).map((y) => ({ ...y, total: fromCents(y.total) }));
  };
  // Nomes (separados por vírgula) com que cada um aparece nas transferências, para não contar o que um recebe do outro.
  r.put('/anual/nomes', async (req, res) => {
    for (const t of ['Gustavo', 'Jessica']) {
      const v = str(req.body[t], { max: 200, name: `nomes de ${t}` }) || '';
      await db.run('DELETE FROM titular_nomes WHERE household_id = ? AND titular = ?', hid(req), t);
      if (v.trim()) await db.run('INSERT INTO titular_nomes (household_id, titular, nomes) VALUES (?,?,?)', hid(req), t, v.trim());
    }
    res.json({ ok: true });
  });
  // Atribui um titular a todas as receitas sem titular que tenham a mesma descrição.
  r.post('/anual/receitas-titular', async (req, res) => {
    const chave = str(req.body.chave, { required: true, name: 'descrição', max: 100 }), t = titularOf(req.body.titular);
    const rows = await db.all(`SELECT i.id, i.descricao FROM incomes i LEFT JOIN bank_transactions x ON x.id = i.bank_tx_id LEFT JOIN bank_accounts a ON a.id = x.account_id WHERE i.household_id = ? AND i.titular IS NULL AND a.titular IS NULL`, hid(req));
    const ids = rows.filter((x) => descKey(x.descricao) === chave).map((x) => x.id);
    await db.tx(async (tx) => { for (const id of ids) await tx.run('UPDATE incomes SET titular = ? WHERE id = ?', t, id); });
    res.json({ ok: true, atualizadas: ids.length });
  });

  // ---- Visão anual por titular (Gustavo / Jessica) ----
  r.get('/anual', async (req, res) => {
    const h = hid(req), ano = String(req.query.ano || today().slice(0, 4));
    if (!/^\d{4}$/.test(ano)) throw bad('ano inválido');
    const rules = await carregarRegrasModalidade(db, h), mapaM = objMods(await modsDoLar(db, h));
    const desp = await db.all(`SELECT e.descricao, e.valor_cents, e.competencia, e.categoria, e.modalidade, COALESCE(e.titular, a1.titular, a2.titular) titular
      FROM expenses e LEFT JOIN bank_transactions t ON t.id = e.bank_tx_id LEFT JOIN bank_accounts a1 ON a1.id = t.account_id
      LEFT JOIN bank_bills b ON 'bill:' || b.pluggy_id = e.external_key LEFT JOIN bank_accounts a2 ON a2.id = b.account_id
      WHERE e.household_id = ? AND substr(e.competencia,1,4) = ?`, h, ano);
    const rec = await db.all(`SELECT i.descricao, i.valor_cents, substr(i.data,1,7) competencia, i.modalidade, COALESCE(i.titular, a.titular) titular
      FROM incomes i LEFT JOIN bank_transactions t ON t.id = i.bank_tx_id LEFT JOIN bank_accounts a ON a.id = t.account_id
      WHERE i.household_id = ? AND substr(i.data,1,4) = ?`, h, ano);
    const chaves = ['Gustavo', 'Jessica', 'Compartilhada', 'Sem titular'];
    const novo = () => Object.fromEntries(chaves.map((c) => [c, { receitas: 0, despesas: 0 }]));
    const meses = Array.from({ length: 12 }, (_, i) => ({ mes: `${ano}-${String(i + 1).padStart(2, '0')}`, ...{ por: novo() } }));
    const totais = novo(), mods = Object.fromEntries(chaves.map((c) => [c, new Map()])), pend = { despesas: 0, receitas: 0 };
    const chave = (t) => (chaves.includes(t) ? t : 'Sem titular');
    for (const e of desp) { const k = chave(e.titular), m = meses[Number(e.competencia.slice(5)) - 1]; m.por[k].despesas += Number(e.valor_cents); totais[k].despesas += Number(e.valor_cents); const id = modalidadeDe(e, 'despesa', rules); mods[k].set(id, (mods[k].get(id) || 0) + Number(e.valor_cents)); if (k === 'Sem titular') pend.despesas++; }
    // Regra: receita de cada um = o que entrou nas contas dele vindo de OUTRAS pessoas. O que veio do outro titular não conta.
    const nomesRows = await db.all('SELECT titular, nomes FROM titular_nomes WHERE household_id = ?', h);
    const nomes = Object.fromEntries(nomesRows.map((x) => [x.titular, x.nomes]));
    const manuais = { ...nomes };
    // Nomes automáticos: titular de cada banco informado pela Pluggy (identidade). Usa nome completo, 2 primeiras palavras e o nome sem o último sobrenome.
    const holders = await db.all('SELECT DISTINCT holder_name FROM pluggy_items WHERE household_id = ? AND holder_name IS NOT NULL', h);
    for (const x of holders) {
      const t = titularPeloNome(x.holder_name); if (!t) continue;
      const w = normKey(x.holder_name).trim().split(' ').filter((p) => !['DA', 'DE', 'DO', 'DAS', 'DOS'].includes(p));
      const vars = [w.join(' '), w.slice(0, 2).join(' '), w.slice(0, -1).join(' ')].filter((s) => s.length >= 5);
      nomes[t] = [nomes[t], ...vars].filter(Boolean).join(',');
    }
    const aliases = (t) => String(nomes[t] || '').split(',').map((s) => normKey(s)).filter((s) => s.trim().length >= 5);
    const outro = { Gustavo: 'Jessica', Jessica: 'Gustavo' };
    const entreVoces = { Gustavo: { n: 0, total: 0 }, Jessica: { n: 0, total: 0 } }, proprias = { Gustavo: { n: 0, total: 0 }, Jessica: { n: 0, total: 0 } };
    for (const i of rec) {
      const k = chave(i.titular);
      if (outro[k]) {
        const d = normKey(i.descricao);
        if (/ (LTDA|EIRELI|MEI|EPP) /.test(d)) { /* pessoa jurídica (ex.: pró-labore da empresa da Jessica): conta como receita */ }
        else if (aliases(outro[k]).some((a) => d.includes(a))) { entreVoces[k].n++; entreVoces[k].total += Number(i.valor_cents); continue; }
        else if (aliases(k).some((a) => d.includes(a))) { proprias[k].n++; proprias[k].total += Number(i.valor_cents); continue; } // transferência entre as próprias contas
      }
      const m = meses[Number(i.competencia.slice(5)) - 1]; m.por[k].receitas += Number(i.valor_cents); totais[k].receitas += Number(i.valor_cents); if (k === 'Sem titular') pend.receitas++;
    }
    const conv = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { receitas: fromCents(v.receitas), despesas: fromCents(v.despesas), saldo: fromCents(v.receitas - v.despesas) }]));
    const sem = await db.all(`SELECT id, name, number FROM bank_accounts WHERE household_id = ? AND titular IS NULL ORDER BY name`, h);
    res.json({ ano, totais: conv(totais), meses: meses.map((m) => ({ mes: m.mes, ...conv(m.por) })),
      modalidades: Object.fromEntries(chaves.map((k) => { const tot = [...mods[k].values()].reduce((s, x) => s + x, 0); return [k, [...mods[k]].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([id, c]) => { const m = modOf(id, mapaM); return { id, nome: m.nome, icone: m.icone, cor: m.cor, total: fromCents(c), pct: pct(c, tot) }; })]; })),
      nomes: { Gustavo: manuais.Gustavo || '', Jessica: manuais.Jessica || '' }, automatico: holders.map((x) => ({ nome: x.holder_name, titular: titularPeloNome(x.holder_name) })), entreVoces: { Gustavo: { n: entreVoces.Gustavo.n, total: fromCents(entreVoces.Gustavo.total) }, Jessica: { n: entreVoces.Jessica.n, total: fromCents(entreVoces.Jessica.total) } },
      proprias: { Gustavo: { n: proprias.Gustavo.n, total: fromCents(proprias.Gustavo.total) }, Jessica: { n: proprias.Jessica.n, total: fromCents(proprias.Jessica.total) } },
      semTitular: await receitasSemTitular(h), lancamentosSemTitular: pend, contasSemTitular: sem.map((a) => `${String(a.name || '').trim()} ${a.number || ''}`.trim()) });
  });

  // ---- Cartões de crédito ----
  r.get('/cartoes', async (req, res) => {
    const h = hid(req), mes = mesParam(req.query.mes), ant = addMonths(mes, -1);
    const rules = await carregarRegrasModalidade(db, h), mapaM = objMods(await modsDoLar(db, h));
    const cards = await db.all(`SELECT a.*, i.connector_name banco FROM bank_accounts a JOIN pluggy_items i ON i.id = a.item_row_id WHERE a.household_id = ? AND a.type = 'CREDIT' ORDER BY a.name`, h);
    const out = [];
    for (const c of cards) {
      const txs = await db.all(`SELECT data, descricao, valor_cents, tipo FROM bank_transactions WHERE account_id = ? AND substr(data,1,7) IN (?, ?) ORDER BY data DESC`, c.id, mes, ant);
      const compras = txs.filter((t) => t.tipo === 'DEBIT'), atual = compras.filter((t) => t.data.slice(0, 7) === mes), anterior = compras.filter((t) => t.data.slice(0, 7) === ant);
      const soma = (l) => l.reduce((s, t) => s + Number(t.valor_cents), 0);
      const g = new Map();
      for (const t of atual) { const m = classificarModalidade({ descricao: t.descricao, tipo: 'despesa' }, rules); g.set(m, (g.get(m) || 0) + Number(t.valor_cents)); }
      const totalMes = soma(atual);
      const faturas = await db.all('SELECT due_date, total_cents FROM bank_bills WHERE account_id = ? ORDER BY due_date DESC LIMIT 6', c.id);
      const limite = c.credit_limit_cents != null ? Number(c.credit_limit_cents) : null, disp = c.credit_available_cents != null ? Number(c.credit_available_cents) : null;
      out.push({ id: Number(c.id), nome: String(c.name || 'Cartão').trim(), final: c.number, banco: c.banco, faturaAtual: c.balance_cents == null ? null : fromCents(c.balance_cents),
        limite: limite == null ? null : fromCents(limite), disponivel: disp == null ? null : fromCents(disp), usoPct: limite ? Math.round(((limite - (disp ?? 0)) / limite) * 1000) / 10 : null,
        vencimento: c.card_due_date, fechamento: c.card_close_date, comprasMes: fromCents(totalMes), comprasMesAnterior: fromCents(soma(anterior)), quantidadeMes: atual.length,
        porModalidade: [...g].sort((a, b) => b[1] - a[1]).map(([id, cents]) => { const m = modOf(id, mapaM); return { id, nome: m.nome, icone: m.icone, cor: m.cor, total: fromCents(cents), pct: pct(cents, totalMes) }; }),
        maiores: [...atual].sort((a, b) => Number(b.valor_cents) - Number(a.valor_cents)).slice(0, 8).map((t) => ({ data: t.data, descricao: t.descricao, valor: fromCents(t.valor_cents) })),
        faturas: faturas.map((f) => ({ vencimento: f.due_date, total: fromCents(f.total_cents) })) });
    }
    const rec = await db.get(`SELECT COALESCE(SUM(valor_cents),0) c FROM incomes WHERE household_id = ? AND substr(data,1,7) = ?`, h, mes);
    const totalFaturas = Math.round(out.reduce((s, c) => s + (c.faturaAtual || 0), 0) * 100) / 100;
    const receitas = fromCents(rec.c);
    res.json({ mes, cartoes: out, totalFaturas, totalLimite: out.reduce((s, c) => s + (c.limite || 0), 0), totalDisponivel: out.reduce((s, c) => s + (c.disponivel || 0), 0), comprasMes: Math.round(out.reduce((s, c) => s + c.comprasMes, 0) * 100) / 100, receitasMes: receitas, faturaPctRenda: receitas ? Math.round((totalFaturas / receitas) * 1000) / 10 : null });
  });

  // ---- Mercado ----
  r.get('/mercado/noticias', async (_req, res) => res.json(await getNoticias(ctx.fetchImpl).catch(() => ({ itens: [], fontesOk: 0, fontes: 0 }))));
  return r;
}
