import { Router } from 'express';
import { requireAuth } from './auth.js';
import { bad, today, isMonth, fromCents } from '../util.js';
import { resumoMes } from './finance.js';
import { consult, contextoMensal, analiseLocal, contextoDividas, planoLocal } from '../ai.js';
import { planoDividas } from '../debtplan.js';
import { resumoModalidades, gerarInsights } from './insights.js';

export default function consultorRoutes(ctx) {
  const r = Router();
  const { db, config } = ctx;
  r.use(requireAuth);
  const hid = (req) => req.user.household_id;
  const pergunta = (v) => { const s = v == null ? null : String(v).trim().slice(0, 500); return s || null; };

  r.post('/financeiro', async (req, res) => {
    const mes = req.body.mes || today().slice(0, 7);
    if (!isMonth(mes)) throw bad('mês inválido');
    const resumo = await resumoMes(db, hid(req), mes);
    const [mods, ins, inv] = await Promise.all([resumoModalidades(db, hid(req), mes), gerarInsights(db, hid(req), mes), db.get(`SELECT COALESCE(SUM(balance_cents),0) c FROM bank_products WHERE household_id = ? AND kind = 'investimento'`, hid(req))]);
    const q = pergunta(req.body.pergunta);
    const contexto = {
      ...contextoMensal(resumo),
      por_modalidade: mods.despesas.map((m) => ({ modalidade: m.nome, total: m.total, percentual: m.pct, mes_anterior: m.anterior, variacao_pct: m.variacaoPct, lancamentos: m.quantidade })),
      entradas_por_modalidade: mods.receitas.map((m) => ({ modalidade: m.nome, total: m.total })),
      alertas_e_dicas_automaticos: ins.itens.filter((i) => i.tipo !== 'ok').map((i) => ({ tipo: i.tipo, titulo: i.titulo, detalhe: i.texto })),
      economia_potencial_mensal_estimada: ins.economiaPotencial, total_investido_e_cofrinhos: fromCents(Number(inv.c)),
    };
    const localExtra = [analiseLocal(resumo), '\n### Por modalidade', ...mods.despesas.slice(0, 8).map((m) => `- ${m.icone} **${m.nome}:** R$ ${m.total.toFixed(2)} (${m.pct}%)${m.variacaoPct != null ? ` · ${m.variacaoPct > 0 ? '+' : ''}${m.variacaoPct}% vs mês anterior` : ''}`),
      ...(ins.itens.some((i) => i.tipo !== 'ok') ? ['\n### Pontos de atenção', ...ins.itens.filter((i) => i.tipo !== 'ok').slice(0, 6).map((i) => `- ${i.icone} **${i.titulo}** — ${i.texto}`)] : [])].join('\n');
    const { texto, fonte } = await consult(config, ctx.fetchImpl, {
      tarefa: 'Analise as finanças do mês: situação geral, comparação com o mês anterior, em quais MODALIDADES o casal gasta demais, o que pode estar fazendo de errado, onde economizar (use os alertas automáticos e a economia potencial), contas vencidas/próximas, reserva/investimentos e 3 a 5 ações práticas priorizadas.',
      contexto, pergunta: q, localText: localExtra,
    });
    const id = await db.insert('INSERT INTO analyses (household_id, mes, pergunta, texto, fonte) VALUES (?,?,?,?,?)', hid(req), mes, q, texto, fonte);
    res.status(201).json({ id, mes, pergunta: q, texto, fonte });
  });
  r.get('/financeiro', async (req, res) => res.json(await db.all('SELECT id, mes, pergunta, texto, fonte, created_at AS "criadaEm" FROM analyses WHERE household_id = ? ORDER BY id DESC LIMIT 50', hid(req))));

  r.post('/dividas', async (req, res) => {
    const todas = await db.all('SELECT * FROM debts WHERE household_id = ?', hid(req));
    const plano = planoDividas(todas, today().slice(0, 7));
    const q = pergunta(req.body.pergunta);
    const abertas = todas.filter((d) => !d.quitada).map((d) => ({ credor: d.credor, face: fromCents(d.face_cents), negociacao: fromCents(d.negociacao_cents), vencimento: d.vencimento }));
    const quitadas = todas.filter((d) => d.quitada).map((d) => ({ credor: d.credor, negociacao: fromCents(d.negociacao_cents), quitadaEm: d.quitada_em }));
    const { texto, fonte } = await consult(config, ctx.fetchImpl, {
      tarefa: 'Monte o plano de ação para quitar as dívidas negativadas: resumo, passos ordenados seguindo o cronograma determinístico e riscos. Você nunca negocia nem paga nada.',
      contexto: contextoDividas(plano, abertas, quitadas), pergunta: q, localText: planoLocal(plano),
    });
    const id = await db.insert('INSERT INTO debt_analyses (household_id, pergunta, texto, fonte) VALUES (?,?,?,?)', hid(req), q, texto, fonte);
    res.status(201).json({ id, pergunta: q, texto, fonte });
  });
  r.get('/dividas', async (req, res) => res.json(await db.all('SELECT id, pergunta, texto, fonte, created_at AS "criadaEm" FROM debt_analyses WHERE household_id = ? ORDER BY id DESC LIMIT 50', hid(req))));
  return r;
}
