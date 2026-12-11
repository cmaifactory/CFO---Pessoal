import { Router } from 'express';
import { requireAuth, audit } from './auth.js';
import { bad, HttpError, fromCents } from '../util.js';
import { verifyPassword } from '../crypto.js';

const csvCell = (v) => { const s = v == null ? '' : String(v); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const toCsv = (rows) => {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  return '﻿' + [cols.join(';'), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(';'))].join('\n');
};

export async function exportAll(db, hid) {
  const q = (sql) => db.all(sql, hid);
  const m = (rows, f) => rows.map(f);
  const [despesas, receitas, dividas, transacoes, contas, analises, analises_dividas] = await Promise.all([
    q('SELECT * FROM expenses WHERE household_id = ? ORDER BY vencimento'), q('SELECT * FROM incomes WHERE household_id = ? ORDER BY data'), q('SELECT * FROM debts WHERE household_id = ?'),
    q(`SELECT t.*, a.name conta FROM bank_transactions t JOIN bank_accounts a ON a.id = t.account_id WHERE t.household_id = ? ORDER BY t.data`),
    q('SELECT * FROM bank_accounts WHERE household_id = ?'), q('SELECT mes, pergunta, texto, created_at FROM analyses WHERE household_id = ?'), q('SELECT pergunta, texto, created_at FROM debt_analyses WHERE household_id = ?')]);
  return {
    exportadoEm: new Date().toISOString(),
    despesas: m(despesas, (e) => ({ id: e.id, descricao: e.descricao, valor: fromCents(e.valor_cents), vencimento: e.vencimento, competencia: e.competencia, categoria: e.categoria, status: e.status, pago_em: e.pago_em, nota: e.nota, origem: e.origem })),
    receitas: m(receitas, (i) => ({ id: i.id, descricao: i.descricao, valor: fromCents(i.valor_cents), data: i.data, nota: i.nota, origem: i.origem })),
    dividas: m(dividas, (d) => ({ id: d.id, credor: d.credor, origem: d.origem, face: fromCents(d.face_cents), negociacao: fromCents(d.negociacao_cents), vencimento: d.vencimento, nota: d.nota, quitada: !!d.quitada, quitada_em: d.quitada_em })),
    transacoes: m(transacoes, (t) => ({ id: t.id, data: t.data, descricao: t.descricao, valor: fromCents(t.valor_cents), tipo: t.tipo, categoria: t.categoria, classe: t.classe, conta: t.conta })),
    contas: m(contas, (a) => ({ nome: a.name, tipo: a.type, saldo: fromCents(a.balance_cents) })),
    analises, analises_dividas,
  };
}

export default function contaRoutes(ctx) {
  const r = Router();
  const { db } = ctx;
  r.use(requireAuth);

  // Exportação completa a qualquer momento (sem credenciais).
  r.get('/exportar', async (req, res) => {
    const data = await exportAll(db, req.user.household_id);
    await audit(db, req, 'exportar', req.query.tabela || 'json');
    if (req.query.formato === 'csv') {
      const t = String(req.query.tabela || 'despesas');
      if (!Array.isArray(data[t])) throw bad('tabela inválida');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="cfo-${t}.csv"`);
      return res.send(toCsv(data[t]));
    }
    res.setHeader('Content-Disposition', 'attachment; filename="cfo-pessoal-backup.json"');
    res.json(data);
  });

  r.get('/auditoria', async (req, res) => res.json(await db.all('SELECT acao, detalhe, created_at AS em, user_id FROM audit_log WHERE household_id = ? ORDER BY id DESC LIMIT 100', req.user.household_id)));

  // LGPD: exclusão completa do household (dados, bancos, usuários).
  r.post('/excluir', async (req, res) => {
    if (req.body.confirmacao !== 'EXCLUIR') throw bad('Digite EXCLUIR para confirmar');
    const u = await db.get('SELECT * FROM users WHERE id = ?', req.user.id);
    if (!verifyPassword(String(req.body.senha || ''), u.pass_hash)) throw new HttpError(403, 'Senha incorreta');
    const hid = req.user.household_id;
    ctx.syncer.clients.clear();
    await db.run('DELETE FROM audit_log WHERE household_id = ?', hid);
    await db.run('DELETE FROM households WHERE id = ?', hid); // cascata remove tudo
    await audit(db, { user: { household_id: null, id: null } }, 'conta_excluida', `household ${hid}`);
    res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    res.json({ ok: true });
  });
  return r;
}
