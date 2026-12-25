// Importação de transações do Open Finance (via Pluggy), categorização, conciliação e contas a pagar.
import { decrypt } from './crypto.js';
import { createPluggyClient } from './pluggy.js';
import { today, addDays, daysBetween, descKey, overlap, toCents, normKey, TITULARES } from './util.js';
import { INTERNAL_MOVE } from './modalidades.js';

const PAGTO_FATURA = /(pag(amento|to)?\.?\s*(de\s*)?fatura|fatura\s*(do\s*)?cart|pgto\s*cart|pagto\s*cart|pagamento\s*cart)/i;
const RUN_TTL_MS = 15 * 60e3; // trava de sincronização considerada órfã após 15 min

export function mapCategory(pluggyCat) {
  const c = String(pluggyCat || '').toLowerCase();
  if (!c) return 'Custo Variável';
  if (/(grocer|supermerc|mercado|pharm|farm[aá]c|health|sa[uú]de|transport|taxi|uber|fuel|combust|gas station|posto)/.test(c)) return 'Custo Diário';
  if (/(rent|alug|housing|moradia|utilit|telecom|internet|energy|energia|water|[aá]gua|educa|school|escola|insurance|seguro|loan|empr[eé]stimo|financ|tax|imposto|condom)/.test(c)) return 'Custo Fixo';
  if (/(card|cart[aã]o|credit card)/.test(c)) return 'Cartão';
  return 'Custo Variável';
}

// Campos do investimento que a Pluggy costuma informar (rentabilidade, tipo, emissor, vencimento).
export function pickMeta(p) {
  const keys = ['type', 'subtype', 'rate', 'rateType', 'fixedAnnualRate', 'annualRate', 'lastMonthRate', 'lastTwelveMonthsRate', 'issuer', 'dueDate', 'amountProfit', 'amountOriginal', 'issueDate'];
  return Object.fromEntries(keys.filter((k) => p[k] != null).map((k) => [k, p[k]]));
}

export const loadRules = (db, hid) => db.all('SELECT pattern, categoria, classe FROM regras WHERE household_id = ?', hid);

export function findRule(rules, key) {
  if (!key) return null;
  const exact = rules.find((r) => r.pattern === key);
  if (exact) return exact;
  return rules.filter((r) => r.pattern.length >= 8 && key.includes(r.pattern)).sort((a, b) => b.pattern.length - a.pattern.length)[0] || null;
}

export async function learnRule(db, hid, descricao, { categoria, classe }) {
  const key = descKey(descricao);
  if (!key) return;
  const cur = await db.get('SELECT * FROM regras WHERE household_id = ? AND pattern = ?', hid, key);
  if (cur) await db.run('UPDATE regras SET categoria = COALESCE(?, categoria), classe = ? WHERE id = ?', categoria ?? null, classe === undefined ? cur.classe : classe, cur.id);
  else await db.run('INSERT INTO regras (household_id, pattern, categoria, classe) VALUES (?,?,?,?)', hid, key, categoria ?? null, classe ?? null);
}

export const PESSOA_CAT = 'Ignorada (pessoa)';
export const loadPeople = async (db, hid) => (await db.all('SELECT chave FROM pessoas_ignoradas WHERE household_id = ?', hid)).map((r) => r.chave);
export const matchesPerson = (people, descricao) => { const k = normKey(descricao); return people.some((p) => k.includes(p)); };

export function classifyMem(rules, acct, t, people = []) {
  const credit = t.tipo === 'CREDIT';
  if (acct.type === 'CREDIT') return { classe: 'cartao', categoria: 'Cartão', revisar: 0 };
  if (people.length && matchesPerson(people, t.descricao)) return { classe: 'ignorada', categoria: PESSOA_CAT, revisar: 0 };
  const rule = findRule(rules, descKey(t.descricao));
  const dflt = credit ? 'receita' : 'despesa';
  if (!rule && INTERNAL_MOVE.test(t.descricao)) return { classe: 'interna', categoria: 'Movimentação entre cofrinhos/aplicações', revisar: 0 };
  if (rule) return { classe: rule.classe === 'interna' || rule.classe === 'ignorada' ? rule.classe : dflt, categoria: rule.categoria || mapCategory(t.categoria_pluggy), revisar: 0 };
  if (!credit && PAGTO_FATURA.test(t.descricao)) return { classe: 'despesa', categoria: 'Cartão', revisar: 0 };
  return { classe: dflt, categoria: credit ? null : mapCategory(t.categoria_pluggy), revisar: /transfer/i.test(t.categoria_pluggy || '') ? 1 : 0 };
}

export function bestExpenseMatch(rows, t) {
  const lo = addDays(t.data, -45), hi = addDays(t.data, 35);
  let best = null;
  for (const e of rows) {
    if (e.bank_tx_id != null || e.vencimento < lo || e.vencimento > hi) continue;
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

export function bestIncomeMatch(rows, t) {
  let best = null;
  for (const i of rows) {
    if (i.bank_tx_id != null || Math.abs(i.valor_cents - t.valor_cents) > 1) continue;
    const dd = Math.abs(daysBetween(i.data, t.data));
    if (dd > 5 || (overlap(i.descricao, t.descricao) < 1 && dd > 3)) continue;
    if (!best || dd < best.dd) best = { i, dd };
  }
  return best?.i || null;
}

// cand = { expenses, incomes } pré-carregados (reconciliação em lote) ou null (consulta pontual).
export async function processTx(db, hid, t, cand = null) {
  if (t.classe === 'despesa') {
    const rows = cand ? cand.expenses : await db.all('SELECT * FROM expenses WHERE household_id = ? AND bank_tx_id IS NULL AND vencimento BETWEEN ? AND ?', hid, addDays(t.data, -45), addDays(t.data, 35));
    const m = bestExpenseMatch(rows, t);
    if (m) {
      if (cand) cand.expenses.splice(cand.expenses.indexOf(m), 1);
      if (m.status === 'Em aberto') await db.run(`UPDATE expenses SET status='Pago', pago_em=?, valor_cents=?, bank_tx_id=?, baixa_auto=1 WHERE id=?`, t.data, t.valor_cents, t.id, m.id);
      else await db.run('UPDATE expenses SET bank_tx_id=? WHERE id=?', t.id, m.id);
      await db.run('UPDATE bank_transactions SET expense_id=?, processed=1 WHERE id=?', m.id, t.id);
    } else {
      const id = await db.insert(`INSERT INTO expenses (household_id, descricao, valor_cents, vencimento, competencia, categoria, status, pago_em, origem, bank_tx_id)
        VALUES (?,?,?,?,?,?, 'Pago', ?, 'banco', ?)`, hid, t.descricao, t.valor_cents, t.data, t.data.slice(0, 7), t.categoria || 'Custo Variável', t.data, t.id);
      await db.run('UPDATE bank_transactions SET expense_id=?, processed=1 WHERE id=?', id, t.id);
    }
  } else if (t.classe === 'receita') {
    const rows = cand ? cand.incomes : await db.all('SELECT * FROM incomes WHERE household_id = ? AND bank_tx_id IS NULL AND data BETWEEN ? AND ?', hid, addDays(t.data, -5), addDays(t.data, 5));
    const m = bestIncomeMatch(rows, t);
    if (m) {
      if (cand) cand.incomes.splice(cand.incomes.indexOf(m), 1);
      await db.run('UPDATE incomes SET bank_tx_id=? WHERE id=?', t.id, m.id);
      await db.run('UPDATE bank_transactions SET income_id=?, processed=1 WHERE id=?', m.id, t.id);
    } else {
      const id = await db.insert(`INSERT INTO incomes (household_id, descricao, valor_cents, data, origem, bank_tx_id) VALUES (?,?,?,?, 'banco', ?)`, hid, t.descricao, t.valor_cents, t.data, t.id);
      await db.run('UPDATE bank_transactions SET income_id=?, processed=1 WHERE id=?', id, t.id);
    }
  } else {
    await db.run('UPDATE bank_transactions SET processed=1 WHERE id=?', t.id);
  }
}

// Desfaz vínculos de uma transação (usado em correções do usuário).
export async function unlinkTx(db, hid, t) {
  if (t.expense_id) {
    const e = await db.get('SELECT * FROM expenses WHERE id = ? AND household_id = ?', t.expense_id, hid);
    if (e) {
      if (e.origem === 'banco') await db.run('DELETE FROM expenses WHERE id = ?', e.id);
      else if (e.baixa_auto) await db.run(`UPDATE expenses SET bank_tx_id=NULL, baixa_auto=0, status='Em aberto', pago_em=NULL WHERE id=?`, e.id);
      else await db.run('UPDATE expenses SET bank_tx_id=NULL WHERE id=?', e.id);
    }
  }
  if (t.income_id) {
    const i = await db.get('SELECT * FROM incomes WHERE id = ? AND household_id = ?', t.income_id, hid);
    if (i) {
      if (i.origem === 'banco') await db.run('DELETE FROM incomes WHERE id = ?', i.id);
      else await db.run('UPDATE incomes SET bank_tx_id=NULL WHERE id=?', i.id);
    }
  }
  await db.run('UPDATE bank_transactions SET expense_id=NULL, income_id=NULL, processed=0 WHERE id=?', t.id);
}

// Lançamentos/baixas que apontam para uma transação que não existe mais (ex.: item removido ou conta espelho limpa).
export async function cleanOrphans(db, hid) {
  await db.run(`DELETE FROM expenses WHERE household_id = ? AND origem = 'banco' AND bank_tx_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = expenses.bank_tx_id)`, hid);
  await db.run(`UPDATE expenses SET bank_tx_id = NULL, baixa_auto = 0, status = 'Em aberto', pago_em = NULL WHERE household_id = ? AND baixa_auto = 1 AND bank_tx_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = expenses.bank_tx_id)`, hid);
  await db.run(`UPDATE expenses SET bank_tx_id = NULL WHERE household_id = ? AND bank_tx_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = expenses.bank_tx_id)`, hid);
  await db.run(`DELETE FROM incomes WHERE household_id = ? AND origem = 'banco' AND bank_tx_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = incomes.bank_tx_id)`, hid);
  await db.run(`UPDATE incomes SET bank_tx_id = NULL WHERE household_id = ? AND bank_tx_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = incomes.bank_tx_id)`, hid);
}

export async function reprocessTx(db, hid, txId, { categoria, classe } = {}) {
  const t = await db.get('SELECT * FROM bank_transactions WHERE id = ? AND household_id = ?', txId, hid);
  if (!t) return null;
  await unlinkTx(db, hid, t);
  const sets = ['revisar = 0'], args = [];
  if (classe) { sets.push('classe = ?'); args.push(classe); }
  if (categoria !== undefined) { sets.push('categoria = ?'); args.push(categoria); }
  await db.run(`UPDATE bank_transactions SET ${sets.join(', ')} WHERE id = ?`, ...args, txId);
  await processTx(db, hid, await db.get('SELECT * FROM bank_transactions WHERE id = ?', txId));
  return db.get('SELECT * FROM bank_transactions WHERE id = ?', txId);
}

// Transferência entre contas do casal = movimentação interna (nunca receita nem despesa).
export async function pairInternalTransfers(db, hid, since) {
  const rows = await db.all(`SELECT t.*, e.origem AS e_origem, i.origem AS i_origem FROM bank_transactions t
      LEFT JOIN expenses e ON e.id = t.expense_id LEFT JOIN incomes i ON i.id = t.income_id
      WHERE t.household_id = ? AND t.data >= ? AND t.classe IN ('despesa','receita')`, hid, since);
  const free = (r) => (r.expense_id == null && r.income_id == null) || r.e_origem === 'banco' || r.i_origem === 'banco';
  const debits = rows.filter((r) => r.tipo === 'DEBIT' && free(r));
  const credits = rows.filter((r) => r.tipo === 'CREDIT' && free(r));
  const used = new Set();
  let n = 0;
  for (const d of debits) {
    if (used.has(d.id)) continue;
    const c = credits
      .filter((c) => !used.has(c.id) && c.account_id !== d.account_id && c.valor_cents === d.valor_cents && Math.abs(daysBetween(c.data, d.data)) <= 3)
      .sort((a, b) => Math.abs(daysBetween(a.data, d.data)) - Math.abs(daysBetween(b.data, d.data)))[0];
    if (!c) continue;
    used.add(c.id); used.add(d.id);
    await reprocessTx(db, hid, d.id, { classe: 'interna' });
    await reprocessTx(db, hid, c.id, { classe: 'interna' });
    n++;
  }
  return n;
}

async function upsertBillExpense(db, hid, acct, bill, now) {
  const due = String(bill.dueDate || '').slice(0, 10);
  const total = toCents(bill.totalAmount ?? bill.total ?? 0);
  if (!due || total <= 0) return;
  await db.run(`INSERT INTO bank_bills (household_id, account_id, pluggy_id, due_date, total_cents) VALUES (?,?,?,?,?)
    ON CONFLICT (household_id, pluggy_id) DO UPDATE SET due_date=EXCLUDED.due_date, total_cents=EXCLUDED.total_cents`, hid, acct.id, bill.id, due, total);
  if (due < addDays(now, -3)) return; // faturas antigas: o pagamento aparece como débito na conta
  const key = `bill:${bill.id}`;
  const cur = await db.get('SELECT * FROM expenses WHERE household_id = ? AND external_key = ?', hid, key);
  const nome = `Fatura ${acct.name || 'cartão'}`.slice(0, 120);
  if (!cur) {
    await db.run(`INSERT INTO expenses (household_id, descricao, valor_cents, vencimento, competencia, categoria, status, origem, external_key)
      VALUES (?,?,?,?,?, 'Cartão', 'Em aberto', 'fatura', ?) ON CONFLICT DO NOTHING`, hid, nome, total, due, due.slice(0, 7), key);
  } else if (cur.status === 'Em aberto') {
    await db.run('UPDATE expenses SET valor_cents=?, vencimento=?, competencia=? WHERE id=?', total, due, due.slice(0, 7), cur.id);
  }
}

const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));


// Descobre o titular de cada banco pela identidade informada na Pluggy (nome do titular) e aplica às contas sem titular.
export const titularPeloNome = (nome) => { const n = normKey(nome); return TITULARES.find((t) => t !== 'Compartilhada' && n.includes(` ${t.toUpperCase()} `)) || null; };
export async function aplicarTitularAuto(db, hid) {
  const items = await db.all('SELECT id, holder_name FROM pluggy_items WHERE household_id = ? AND holder_name IS NOT NULL', hid);
  let contas = 0;
  for (const it of items) { const t = titularPeloNome(it.holder_name); if (t) contas += (await db.run('UPDATE bank_accounts SET titular = ? WHERE item_row_id = ? AND household_id = ? AND titular IS NULL', t, it.id, hid)).changes; }
  return contas;
}
export async function lerIdentidades(db, api, item) {
  const nome = await api.identity(item.item_id);
  if (nome) await db.run('UPDATE pluggy_items SET holder_name = ? WHERE id = ?', String(nome).slice(0, 120), item.id);
  return nome;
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

  // Reserva os itens (evita duas sincronizações simultâneas do mesmo banco). Devolve os ids reservados.
  async claim(hid, itemRowId = null, { onlyDueHours = null } = {}) {
    const nowIso = this.now().toISOString();
    const stale = new Date(this.now().getTime() - RUN_TTL_MS).toISOString();
    const args = [nowIso, hid, stale];
    let extra = '';
    if (itemRowId) { extra += ' AND id = ?'; args.push(itemRowId); }
    if (onlyDueHours != null) { extra += ' AND (last_sync_at IS NULL OR last_sync_at < ?)'; args.push(new Date(this.now().getTime() - onlyDueHours * 3600e3).toISOString()); }
    const r = await this.db.run(`UPDATE pluggy_items SET sync_started_at = ? WHERE household_id = ? AND (sync_started_at IS NULL OR sync_started_at < ?)${extra} RETURNING id`, ...args);
    return r.rows.map((x) => Number(x.id));
  }
  async release(ids) {
    if (ids.length) await this.db.run(`UPDATE pluggy_items SET sync_started_at = NULL WHERE id = ANY(?::bigint[])`, `{${ids.join(',')}}`);
  }

  async syncItem(item) {
    const { db, config } = this;
    const hid = item.household_id;
    const conn = await db.get('SELECT * FROM pluggy_connections WHERE id = ?', item.connection_id);
    const stats = { itemId: Number(item.id), contas: 0, novas: 0, faturas: 0, erro: null };
    const nowIso = this.now().toISOString();
    try {
      const api = this.clientFor(conn);
      const [info, consents] = await Promise.all([api.item(item.item_id), api.consents(item.item_id)]);
      const consent = consents.results?.[0];
      await db.run('UPDATE pluggy_items SET status=?, connector_name=?, consent_expires_at=? WHERE id=?',
        info.status || info.executionStatus || null, info.connector?.name || item.connector_name, consent?.expiresAt || info.consentExpiresAt || null, item.id);
      if (['LOGIN_ERROR', 'OUTDATED', 'USER_INPUT_TIMEOUT'].includes(info.status)) {
        throw new Error(`Banco pede nova autorização (status ${info.status}). Reautorize a conexão no Meu Pluggy / app do banco.`);
      }

      const accounts = await api.accounts(item.item_id);
      const hoje = today(this.now());
      const rules = await loadRules(db, hid);
      const people = await loadPeople(db, hid);
      const acctRows = [];
      for (const a of accounts) {
        const bal = a.balance == null ? null : toCents(a.balance);
        await db.run(`INSERT INTO bank_accounts (household_id, item_row_id, pluggy_id, name, type, subtype, number, balance_cents, currency, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT (household_id, pluggy_id) DO UPDATE SET
          name=EXCLUDED.name, type=EXCLUDED.type, subtype=EXCLUDED.subtype, number=EXCLUDED.number, balance_cents=EXCLUDED.balance_cents, updated_at=EXCLUDED.updated_at`,
          hid, item.id, a.id, a.marketingName || a.name || 'Conta', a.type || 'BANK', a.subtype || null, a.number ? String(a.number).slice(-4) : null, bal, a.currencyCode || 'BRL', nowIso);
        if (a.type === 'CREDIT' && a.creditData) {
          const cd = a.creditData, c = (v) => (v == null || v === '' ? null : toCents(v)), d = (v) => (v ? String(v).slice(0, 10) : null);
          await db.run('UPDATE bank_accounts SET credit_limit_cents = ?, credit_available_cents = ?, card_due_date = ?, card_close_date = ? WHERE household_id = ? AND pluggy_id = ?',
            c(cd.creditLimit), c(cd.availableCreditLimit), d(cd.balanceDueDate), d(cd.balanceCloseDate), hid, a.id);
        }
        acctRows.push({ a, acct: await db.get('SELECT * FROM bank_accounts WHERE household_id = ? AND pluggy_id = ?', hid, a.id) });
        stats.contas++;
      }
      try { await lerIdentidades(db, api, item); await aplicarTitularAuto(db, hid); } catch { /* identidade é opcional */ }

      // Contas em paralelo: busca na Pluggy (transações e faturas) simultaneamente.
      const fetched = await Promise.all(acctRows.map(async ({ a, acct }) => {
        const last = (await db.get('SELECT MAX(data) d FROM bank_transactions WHERE account_id = ?', acct.id)).d;
        const from = last ? addDays(last, -30) : config.historyStart;
        const [txs, bills] = await Promise.all([api.transactions(a.id, from, hoje), a.type === 'CREDIT' ? api.bills(a.id).catch(() => []) : []]);
        return { a, acct, from, txs, bills };
      }));

      // Contas "espelho": a Pluggy devolve a mesma conta mais de uma vez (no mesmo item ou em itens diferentes do
      // mesmo login MeuPluggy) com IDs diferentes. Vale a de menor id na casa toda (mesmo tipo/nome/final);
      // do espelho só entra o que a principal não tem (mesma data, valor, tipo e descrição).
      fetched.sort((x, y) => Number(x.acct.id) - Number(y.acct.id));
      const mirrorOf = new Map();
      for (const { acct } of fetched) {
        const c = await db.get(`SELECT MIN(id) id FROM bank_accounts WHERE household_id = ? AND type = ? AND name = ? AND COALESCE(number, '') = ?`, hid, acct.type, acct.name, acct.number || '');
        if (c && Number(c.id) !== Number(acct.id)) mirrorOf.set(acct.id, c.id);
      }
      for (const { acct, from, txs, bills } of fetched) {
        const canon = mirrorOf.get(acct.id);
        if (canon) { // limpa duplicatas já importadas deste espelho
          const dups = await db.all(`SELECT d.* FROM bank_transactions d WHERE d.account_id = ? AND EXISTS (SELECT 1 FROM bank_transactions c
            WHERE c.account_id = ? AND c.data = d.data AND c.valor_cents = d.valor_cents AND c.tipo = d.tipo AND c.descricao = d.descricao)`, acct.id, canon);
          for (const d of dups) { await unlinkTx(db, hid, d); await db.run('DELETE FROM bank_transactions WHERE id = ?', d.id); stats.duplicadas = (stats.duplicadas || 0) + 1; }
        }
        const canonSigs = canon ? new Set((await db.all('SELECT data, valor_cents, tipo, descricao FROM bank_transactions WHERE account_id = ?', canon)).map((r) => `${r.data}|${r.valor_cents}|${r.tipo}|${r.descricao}`)) : null;
        const have = new Set((await db.all('SELECT pluggy_id FROM bank_transactions WHERE account_id = ? AND data >= ?', acct.id, from)).map((r) => r.pluggy_id));
        const rows = [];
        for (const r of txs) {
          if (r.status === 'PENDING' || have.has(String(r.id))) continue; // só efetivados; dedup pelo ID da Pluggy
          have.add(String(r.id));
          const data = String(r.date || '').slice(0, 10), raw = Number(r.amount);
          if (!data || !Number.isFinite(raw) || raw === 0) continue;
          const credit = acct.type === 'CREDIT' ? r.type === 'CREDIT' : (r.type ? r.type === 'CREDIT' : raw > 0);
          const t = { descricao: String(r.description || r.descriptionRaw || 'Sem descrição').trim().slice(0, 200), tipo: credit ? 'CREDIT' : 'DEBIT', categoria_pluggy: r.category || null };
          const c = classifyMem(rules, acct, t, people);
          if (canonSigs && canonSigs.has(`${data}|${Math.abs(toCents(raw))}|${t.tipo}|${t.descricao}`)) continue; // espelho da conta principal
          rows.push([hid, acct.id, String(r.id), data, t.descricao, Math.abs(toCents(raw)), t.tipo, t.categoria_pluggy, c.categoria, c.classe, c.revisar]);
        }
        if (rows.length) {
          await db.tx(async (tx) => {
            for (const part of chunk(rows, 150)) {
              const res = await tx.run(`INSERT INTO bank_transactions (household_id, account_id, pluggy_id, data, descricao, valor_cents, tipo, categoria_pluggy, categoria, classe, revisar)
                VALUES ${part.map(() => '(?,?,?,?,?,?,?,?,?,?,?)').join(',')} ON CONFLICT (household_id, pluggy_id) DO NOTHING`, ...part.flat());
              stats.novas += res.changes;
            }
          });
        }
        if (!canon) for (const b of bills) { await upsertBillExpense(db, hid, acct, b, hoje); stats.faturas++; }
      }

      const [inv, loans] = await Promise.all([api.investments(item.item_id), api.loans(item.item_id)]);
      for (const [kind, list] of [['investimento', inv], ['emprestimo', loans]]) {
        for (const p of list) {
          const bal = p.balance ?? p.outstandingBalance ?? p.amount ?? null;
          const meta = JSON.stringify(pickMeta(p));
          await db.run(`INSERT INTO bank_products (household_id, item_row_id, pluggy_id, kind, name, balance_cents, updated_at, meta) VALUES (?,?,?,?,?,?,?,?)
            ON CONFLICT (household_id, kind, pluggy_id) DO UPDATE SET name=EXCLUDED.name, balance_cents=EXCLUDED.balance_cents, updated_at=EXCLUDED.updated_at, meta=EXCLUDED.meta`,
            hid, item.id, String(p.id || p.contractNumber || p.name), kind, String(p.name || p.productName || p.type || kind).slice(0, 120), bal == null ? null : toCents(bal), nowIso, meta);
          if (kind === 'investimento' && bal != null) { // histórico diário do saldo (rendimento realizado)
            const row = await db.get('SELECT id FROM bank_products WHERE household_id = ? AND kind = ? AND pluggy_id = ?', hid, kind, String(p.id || p.contractNumber || p.name));
            await db.run(`INSERT INTO product_history (household_id, product_id, data, balance_cents) VALUES (?,?,?,?) ON CONFLICT (product_id, data) DO UPDATE SET balance_cents = EXCLUDED.balance_cents`, hid, row.id, hoje, toCents(bal));
          }
        }
      }
      await db.run('UPDATE pluggy_items SET last_sync_at=?, last_error=NULL WHERE id=?', nowIso, item.id);
      await db.run('UPDATE pluggy_connections SET last_error=NULL WHERE id=?', conn.id);
    } catch (e) {
      stats.erro = e.message;
      await db.run('UPDATE pluggy_items SET last_error=? WHERE id=?', e.message.slice(0, 300), item.id);
      if (e.status === 401 || e.status === 403) this.forget(conn.id);
    }
    return stats;
  }

  // Sincroniza os itens reservados SIMULTANEAMENTE e depois concilia (transferências -> baixas -> lançamentos).
  async runClaimed(hid, ids) {
    try {
      const items = ids.length ? await this.db.all('SELECT * FROM pluggy_items WHERE household_id = ? AND id = ANY(?::bigint[])', hid, `{${ids.join(',')}}`) : [];
      const results = await Promise.all(items.map((it) => this.syncItem(it)));
      const proc = await this.reconcile(hid);
      return { itens: results, ...proc };
    } finally {
      await this.release(ids);
    }
  }

  async syncHousehold(hid, itemRowId = null) {
    return this.runClaimed(hid, await this.claim(hid, itemRowId));
  }

  async reconcile(hid) {
    const { db } = this;
    return db.tx(async (tx) => {
      await tx.run('SELECT pg_advisory_xact_lock(?)', hid); // um reconciliador por household
      await cleanOrphans(tx, hid);
      const pairs = await pairInternalTransfers(tx, hid, addDays(today(this.now()), -400));
      const pend = await tx.all('SELECT * FROM bank_transactions WHERE household_id = ? AND processed = 0 ORDER BY data, id', hid);
      const cand = {
        expenses: await tx.all('SELECT * FROM expenses WHERE household_id = ? AND bank_tx_id IS NULL', hid),
        incomes: await tx.all('SELECT * FROM incomes WHERE household_id = ? AND bank_tx_id IS NULL', hid),
      };
      for (const t of pend) await processTx(tx, hid, t, cand);
      return { transferenciasInternas: pairs, processadas: pend.length };
    });
  }

  // Usado pelo agendamento: sincroniza o que está há mais de N horas sem atualizar, respeitando um prazo.
  async syncDue(maxAgeHours = 24, deadlineMs = Infinity) {
    const start = Date.now();
    const hs = await this.db.all('SELECT DISTINCT household_id FROM pluggy_items');
    let n = 0;
    for (const { household_id } of hs) {
      if (Date.now() - start > deadlineMs) break;
      const ids = await this.claim(household_id, null, { onlyDueHours: maxAgeHours });
      if (ids.length) { await this.runClaimed(household_id, ids); n++; }
    }
    return n;
  }
}
