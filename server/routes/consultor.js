import { Router } from 'express';
import { requireAuth } from './auth.js';
import { bad, today, isMonth, fromCents } from '../util.js';
import { resumoMes } from './finance.js';
import { consult, contextoMensal, analiseLocal, contextoDividas, planoLocal } from '../ai.js';
import { planoDividas } from '../debtplan.js';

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
    const q = pergunta(req.body.pergunta);
    const { texto, fonte } = await consult(config, ctx.fetchImpl, {
      tarefa: 'Analise as finanças do mês: situação geral, comparação com o mês anterior, onde cortar, contas vencidas/próximas e 3 ações práticas.',
      contexto: contextoMensal(resumo), pergunta: q, localText: analiseLocal(resumo),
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
