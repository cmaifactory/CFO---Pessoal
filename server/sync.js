// Importação de transações do Open Finance (via Pluggy), categorização, conciliação e contas a pagar.
import { tx as dbtx } from './db.js';
import { decrypt } from './crypto.js';
import { createPluggyClient } from './pluggy.js';
import { today, addDays, daysBetween, descKey, overlap, toCents } from './util.js';

const PAGTO_FATURA = /(pag(amento|to)?\.?\s*(de\s*)?fatura|fatura\s*(do\s*)?cart|pgto\s*cart|pagto\s*cart|pagamento\s*cart)/i;

export function mapCategory(pluggyCat) {
  const c = String(pluggyCat || '').toLowerCase();
  if (!c) return 'Custo Variável';
  if (/(grocer|supermerc|mercado|pharm|farm[aá]c|health|sa[uú]de|transport|taxi|uber|fuel|combust|gas station|posto)/.test(c)) return 'Custo Diário';
  if (/(rent|alug|housing|moradia|utilit|telecom|internet|energy|energia|water|[aá]gua|educa|school|escola|insurance|seguro|loan|empr[eé]stimo|financ|tax|imposto|condom)/.test(c)) return 'Custo Fixo';
  if (/(card|cart[aã]o|credit card)/.test(c)) return 'Cartão';
  return 'Custo Variável';
}

export function findRule(db, hid, key) {
  if (!key) return null;
  const exact = db.prepare('SELECT * FROM regras WHERE household_id = ? AND pattern = ?').get(hid, key);
  if (exact) return exact;
  return db.prepare('SELECT * FROM regras WHERE household_id = ? AND length(pattern) >= 8 AND instr(?, pattern) > 0 ORDER BY length(pattern) DESC LIMIT 1').get(hid, key) || null;
}

export function learnRule(db, hid, descricao, { categoria, classe }) {
  const key = descKey(descricao);
  if (!key) return;
  const cur = db.prepare('SELECT * FROM regras WHERE household_id = ? AND pattern = ?').get(hid, key);
  if (cur) {
    db.prepare('UPDATE regras SET categoria = COALESCE(?, categoria), classe = ? WHERE id = ?').run(categoria ?? null, classe === undefined ? cur.classe : classe, cur.id);
  } else {
    db.prepare('INSERT INTO regras (household_id, pattern, categoria, classe) VALUES (?,?,?,?)').run(hid, key, categoria ?? null, classe ?? null);
  }
}

export function classify(db, hid, acct, t) {
  const credit = t.tipo === 'CREDIT';
  if (acct.type === 'CREDIT') return { classe: 'cartao', categoria: 'Cartão', revisar: 0 };
  const rule = findRule(db, hid, descKey(t.descricao));
  const dflt = credit ? 'receita' : 'despesa';
  if (rule) {
    db.prepare('UPDATE regras SET hits = hits + 1 WHERE id = ?').run(rule.id);
    const classe = rule.classe === 'interna' || rule.classe === 'ignorada' ? rule.classe : dflt;
    return { classe, categoria: rule.categoria || mapCategory(t.categoria_pluggy), revisar: 0 };
  }
  if (!credit && PAGTO_FATURA.test(t.descricao)) return { classe: 'despesa', categoria: 'Cartão', revisar: 0 };
  return { classe: dflt, categoria: credit ? null : mapCategory(t.categoria_pluggy), revisar: /transfer/i.test(t.categoria_pluggy || '') ? 1 : 0 };
}

function bestExpenseMatch(db, hid, t) {
  const rows = db.prepare(`SELECT * FROM expenses WHERE household_id = ? AND bank_tx_id IS NULL AND vencimento BETWEEN ? AND ?`)
    .all(hid, addDays(t.data, -45), addDays(t.data, 35));
  let best = null;
  for (const e of rows) {
    const diff = Math.abs(e.valor_cents - t.valor_cents);
    let amt;
    if (diff <= 1) amt = 3;
    else if (diff <= e.valor_cents * 0.02) amt = 1;
    else continue;
    const ov = overlap(e.descricao, t.descricao);
    const dd = Math.abs(daysBetween(e.vencimento, t.data));
    const score = amt + Math.min(ov, 2) * 2 + (dd <= 3 ? 2 : dd <= 10 ? 1 : 0) + (e.status === 'Em aberto' ? 1 : 0);
    if (score < 5) continue;
    if (!best || score > best.score || (score === best.score && dd < best.dd)) best = { e, score, dd };
  }
  return best?.e || null;
}

function bestIncomeMatch(db, hid, t) {
  const rows = db.prepare(`SELECT * FROM incomes WHERE household_id = ? AND bank_tx_id IS NULL AND data BETWEEN ? AND ?`)
    .all(hid, addDays(t.data, -5), addDays(t.data, 5));
  let best = null;
  for (const i of rows) {
    if (Math.abs(i.valor_cents - t.valor_cents) > 1) continue;
    const dd = Math.abs(daysBetween(i.data, t.data));
    if (overlap(i.descricao, t.descricao) < 1 && dd > 3) continue;
    if (!best || dd < best.dd) best = { i, dd };
  }
  return best?.i || null;
}

// Gera/concilia a despesa ou receita correspondente a uma transação ainda não processada.
export function processTx(db, hid, t) {
  if (t.classe === 'despesa') {
    const m = bestExpenseMatch(db, hid, t);
    if (m) {
      if (m.status === 'Em aberto') {
        db.prepare(`UPDATE expenses SET status='Pago', pago_em=?, valor_cents=?, bank_tx_id=?, baixa_auto=1 WHERE id=?`).run(t.data, t.valor_cents, t.id, m.id);
      } else {
        db.prepare('UPDATE expenses SET bank_tx_id=? WHERE id=?').run(t.id, m.id);
      }
      db.prepare('UPDATE bank_transactions SET expense_id=?, processed=1 WHERE id=?').run(m.id, t.id);
    } else {
      const r = db.prepare(`INSERT INTO expenses (household_id, descricao, valor_cents, vencimento, competencia, categoria, status, pago_em, origem, bank_tx_id)
        VALUES (?,?,?,?,?,?, 'Pago', ?, 'banco', ?)`).run(hid, t.descricao, t.valor_cents, t.data, t.data.slice(0, 7), t.categoria || 'Custo Variável', t.data, t.id);
      db.prepare('UPDATE bank_transactions SET expense_id=?, processed=1 WHERE id=?').run(Number(r.lastInsertRowid), t.id);
    }
  } else if (t.classe === 'receita') {
    const m = bestIncomeMatch(db, hid, t);
    if (m) {
      db.prepare('UPDATE incomes SET bank_tx_id=? WHERE id=?').run(t.id, m.id);
      db.prepare('UPDATE bank_transactions SET income_id=?, processed=1 WHERE id=?').run(m.id, t.id);
    } else {
      const r = db.prepare(`INSERT INTO incomes (household_id, descricao, valor_cents, data, origem, bank_tx_id) VALUES (?,?,?,?, 'banco', ?)`)
        .run(hid, t.descricao, t.valor_cents, t.data, t.id);
      db.prepare('UPDATE bank_transactions SET income_id=?, processed=1 WHERE id=?').run(Number(r.lastInsertRowid), t.id);
    }
  } else {
    db.prepare('UPDATE bank_transactions SET processed=1 WHERE id=?').run(t.id);
  }
}

// Desfaz vínculos de uma transação (usado em correções do usuário).
export function unlinkTx(db, hid, t) {
  if (t.expense_id) {
    const e = db.prepare('SELECT * FROM expenses WHERE id = ? AND household_id = ?').get(t.expense_id, hid);
    if (e) {
      if (e.origem === 'banco') db.prepare('DELETE FROM expenses WHERE id = ?').run(e.id);
      else if (e.baixa_auto) db.prepare(`UPDATE expenses SET bank_tx_id=NULL, baixa_auto=0, status='Em aberto', pago_em=NULL WHERE id=?`).run(e.id);
      else db.prepare('UPDATE expenses SET bank_tx_id=NULL WHERE id=?').run(e.id);
    }
  }
  if (t.income_id) {
    const i = db.prepare('SELECT * FROM incomes WHERE id = ? AND household_id = ?').get(t.income_id, hid);
    if (i) {
      if (i.origem === 'banco') db.prepare('DELETE FROM incomes WHERE id = ?').run(i.id);
      else db.prepare('UPDATE incomes SET bank_tx_id=NULL WHERE id=?').run(i.id);
    }
  }
  db.prepare('UPDATE bank_transactions SET expense_id=NULL, income_id=NULL, processed=0 WHERE id=?').run(t.id);
}

export function reprocessTx(db, hid, txId, { categoria, classe } = {}) {
  const t = db.prepare('SELECT * FROM bank_transactions WHERE id = ? AND household_id = ?').get(txId, hid);
  if (!t) return null;
  unlinkTx(db, hid, t);
  const sets = ['revisar = 0'];
  const args = [];
  if (classe) { sets.push('classe = ?'); args.push(classe); }
  if (categoria !== undefined) { sets.push('categoria = ?'); args.push(categoria); }
  db.prepare(`UPDATE bank_transactions SET ${sets.join(', ')} WHERE id = ?`).run(...args, txId);
  processTx(db, hid, db.prepare('SELECT * FROM bank_transactions WHERE id = ?').get(txId));
  return db.prepare('SELECT * FROM bank_transactions WHERE id = ?').get(txId);
}

// Transferência entre contas do casal = movimentação interna (nunca receita nem despesa).
export function pairInternalTransfers(db, hid, since) {
  const rows = db.prepare(`SELECT t.*, e.origem AS e_origem, i.origem AS i_origem FROM bank_transactions t
      LEFT JOIN expenses e ON e.id = t.expense_id LEFT JOIN incomes i ON i.id = t.income_id
      WHERE t.household_id = ? AND t.data >= ? AND t.classe IN ('despesa','receita')`).all(hid, since);
  const free = (r) => (r.expense_id == null && r.income_id == null) || r.e_origem === 'banco' || r.i_origem === 'banco';
  const debits = rows.filter((r) => r.tipo === 'DEBIT' && free(r));
  const credits = rows.filter((r) => r.tipo === 'CREDIT' && free(r));
  const used = new Set();
  let n = 0;
  for (const d of debits) {
    const c = credits
      .filter((c) => !used.has(c.id) && c.account_id !== d.account_id && c.valor_cents === d.valor_cents && Math.abs(daysBetween(c.data, d.data)) <= 3)
      .sort((a, b) => Math.abs(daysBetween(a.data, d.data)) - Math.abs(daysBetween(b.data, d.data)))[0];
    if (!c || used.has(d.id)) continue;
    used.add(c.id); used.add(d.id);
    reprocessTx(db, hid, d.id, { classe: 'interna' });
    reprocessTx(db, hid, c.id, { classe: 'interna' });
    n++;
  }
  return n;
}

function upsertBillExpense(db, hid, acct, bill, now) {
  const due = String(bill.dueDate || '').slice(0, 10);
  const total = toCents(bill.totalAmount ?? bill.total ?? 0);
  if (!due || total <= 0) return;
  db.prepare(`INSERT INTO bank_bills (household_id, account_id, pluggy_id, due_date, total_cents) VALUES (?,?,?,?,?)
    ON CONFLICT (household_id, pluggy_id) DO UPDATE SET due_date=excluded.due_date, total_cents=excluded.total_cents`).run(hid, acct.id, bill.id, due, total);
  if (due < addDays(now, -3)) return; // faturas antigas: o pagamento aparece como débito na conta
  const key = `bill:${bill.id}`;
  const cur = db.prepare('SELECT * FROM expenses WHERE household_id = ? AND external_key = ?').get(hid, key);
  const nome = `Fatura ${acct.name || 'cartão'}`.slice(0, 120);
  if (!cur) {
    db.prepare(`INSERT INTO expenses (household_id, descricao, valor_cents, vencimento, competencia, categoria, status, origem, external_key)
      VALUES (?,?,?,?,?, 'Cartão', 'Em aberto', 'fatura', ?)`).run(hid, nome, total, due, due.slice(0, 7), key);
  } else if (cur.status === 'Em aberto') {
    db.prepare('UPDATE expenses SET valor_cents=?, vencimento=?, competencia=? WHERE id=?').run(total, due, due.slice(0, 7), cur.id);
  }
}

export class Syncer {
  constructor({ db, config, fetchImpl = fetch, now = () => new Date() }) {
    this.db = db; this.config = config; this.fetchImpl = fetchImpl; this.now = now;
    this.clients = new Map();
  }

  clientFor(conn) {
    const cached = this.clients.get(conn.id);
    if (cached && cached.sig === conn.client_secret_enc) return cached.client;
    const client = createPluggyClient({
      baseUrl: this.config.pluggyBase,
      clientId: decrypt(this.config.key, conn.client_id_enc),
      clientSecret: decrypt(this.config.key, conn.client_secret_enc),
      fetchImpl: this.fetchImpl,
    });
    this.clients.set(conn.id, { sig: conn.client_secret_enc, client });
    return client;
  }
  forget(connId) { this.clients.delete(connId); }

  async syncItem(item) {
    const { db, config } = this;
    const hid = item.household_id;
    const conn = db.prepare('SELECT * FROM pluggy_connections WHERE id = ?').get(item.connection_id);
    const stats = { itemId: item.id, contas: 0, novas: 0, faturas: 0, erro: null };
    const nowIso = this.now().toISOString();
    try {
      const api = this.clientFor(conn);
      const info = await api.item(item.item_id);
      const consent = (await api.consents(item.item_id)).results?.[0];
      db.prepare('UPDATE pluggy_items SET status=?, connector_name=?, consent_expires_at=? WHERE id=?')
        .run(info.status || info.executionStatus || null, info.connector?.name || item.connector_name, consent?.expiresAt || info.consentExpiresAt || null, item.id);
      if (['LOGIN_ERROR', 'OUTDATED', 'USER_INPUT_TIMEOUT'].includes(info.status)) {
        throw new Error(`Banco pede nova autorização (status ${info.status}). Reautorize a conexão no Meu Pluggy / app do banco.`);
      }

      const accounts = await api.accounts(item.item_id);
      const hoje = today(this.now());
      for (const a of accounts) {
        const bal = a.balance == null ? null : toCents(a.balance);
        db.prepare(`INSERT INTO bank_accounts (household_id, item_row_id, pluggy_id, name, type, subtype, number, balance_cents, currency, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT (household_id, pluggy_id) DO UPDATE SET
          name=excluded.name, type=excluded.type, subtype=excluded.subtype, number=excluded.number, balance_cents=excluded.balance_cents, updated_at=excluded.updated_at`)
          .run(hid, item.id, a.id, a.marketingName || a.name || 'Conta', a.type || 'BANK', a.subtype || null, a.number ? String(a.number).slice(-4) : null, bal, a.currencyCode || 'BRL', nowIso);
        const acct = db.prepare('SELECT * FROM bank_accounts WHERE household_id = ? AND pluggy_id = ?').get(hid, a.id);
        stats.contas++;

        const last = db.prepare('SELECT MAX(data) d FROM bank_transactions WHERE account_id = ?').get(acct.id).d;
        const from = last ? addDays(last, -30) : config.historyStart;
        const txs = await api.transactions(a.id, from, hoje);
        dbtx(db, () => {
          for (const r of txs) {
            if (r.status === 'PENDING') continue; // só lançamentos efetivados
            const data = String(r.date || '').slice(0, 10);
            const raw = Number(r.amount);
            if (!data || !Number.isFinite(raw) || raw === 0) continue;
            if (db.prepare('SELECT 1 FROM bank_transactions WHERE household_id = ? AND pluggy_id = ?').get(hid, r.id)) continue; // deduplicação por ID
            const credit = acct.type === 'CREDIT'
              ? (r.type === 'CREDIT')
              : (r.type ? r.type === 'CREDIT' : raw > 0);
            const t = {
              descricao: String(r.description || r.descriptionRaw || 'Sem descrição').trim().slice(0, 200),
              tipo: credit ? 'CREDIT' : 'DEBIT', categoria_pluggy: r.category || null,
            };
            const c = classify(db, hid, acct, t);
            const res = db.prepare(`INSERT OR IGNORE INTO bank_transactions
              (household_id, account_id, pluggy_id, data, descricao, valor_cents, tipo, categoria_pluggy, categoria, classe, revisar)
              VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(hid, acct.id, r.id, data, t.descricao, Math.abs(toCents(raw)), t.tipo, t.categoria_pluggy, c.categoria, c.classe, c.revisar);
            if (res.changes) stats.novas++;
          }
        });

        if (a.type === 'CREDIT') {
          try {
            const bills = await api.bills(a.id);
            for (const b of bills) { upsertBillExpense(db, hid, acct, b, hoje); stats.faturas++; }
          } catch { /* faturas são opcionais: nem todo cartão as expõe */ }
        }
      }

      for (const [kind, list] of [['investimento', await api.investments(item.item_id)], ['emprestimo', await api.loans(item.item_id)]]) {
        for (const p of list) {
          const bal = p.balance ?? p.outstandingBalance ?? p.amount ?? null;
          db.prepare(`INSERT INTO bank_products (household_id, item_row_id, pluggy_id, kind, name, balance_cents, updated_at) VALUES (?,?,?,?,?,?,?)
            ON CONFLICT (household_id, kind, pluggy_id) DO UPDATE SET name=excluded.name, balance_cents=excluded.balance_cents, updated_at=excluded.updated_at`)
            .run(hid, item.id, String(p.id || p.contractNumber || p.name), kind, String(p.name || p.productName || p.type || kind).slice(0, 120), bal == null ? null : toCents(bal), nowIso);
        }
      }
      db.prepare('UPDATE pluggy_items SET last_sync_at=?, last_error=NULL WHERE id=?').run(nowIso, item.id);
      db.prepare('UPDATE pluggy_connections SET last_error=NULL WHERE id=?').run(conn.id);
    } catch (e) {
      stats.erro = e.message;
      db.prepare('UPDATE pluggy_items SET last_error=? WHERE id=?').run(e.message.slice(0, 300), item.id);
      if (e.status === 401 || e.status === 403) this.forget(conn.id);
    }
    return stats;
  }

  // Sincroniza todos os itens do household e depois concilia (transferências -> baixas -> lançamentos).
  async syncHousehold(hid, itemRowId = null) {
    const items = itemRowId
      ? this.db.prepare('SELECT * FROM pluggy_items WHERE household_id = ? AND id = ?').all(hid, itemRowId)
      : this.db.prepare('SELECT * FROM pluggy_items WHERE household_id = ?').all(hid);
    const results = [];
    for (const it of items) results.push(await this.syncItem(it));
    const proc = this.reconcile(hid);
    return { itens: results, ...proc };
  }

  reconcile(hid) {
    const { db } = this;
    return dbtx(db, () => {
      const pairs = pairInternalTransfers(db, hid, addDays(today(this.now()), -400));
      const pend = db.prepare('SELECT * FROM bank_transactions WHERE household_id = ? AND processed = 0 ORDER BY data, id').all(hid);
      for (const t of pend) processTx(db, hid, db.prepare('SELECT * FROM bank_transactions WHERE id = ?').get(t.id));
      return { transferenciasInternas: pairs, processadas: pend.length };
    });
  }

  async syncDue(maxAgeHours = 24) {
    const cutoff = new Date(this.now().getTime() - maxAgeHours * 3600e3).toISOString();
    const due = this.db.prepare('SELECT DISTINCT household_id FROM pluggy_items WHERE last_sync_at IS NULL OR last_sync_at < ?').all(cutoff);
    for (const { household_id } of due) {
      const items = this.db.prepare('SELECT * FROM pluggy_items WHERE household_id = ? AND (last_sync_at IS NULL OR last_sync_at < ?)').all(household_id, cutoff);
      for (const it of items) await this.syncItem(it);
      this.reconcile(household_id);
    }
    return due.length;
  }
}
