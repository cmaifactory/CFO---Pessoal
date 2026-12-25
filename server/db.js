// Camada de banco assíncrona sobre PostgreSQL.
//  - Produção (Neon/Netlify): `pg` com DATABASE_URL (use a string "pooled" da Neon).
//  - Dev/testes sem DATABASE_URL: PGlite (Postgres real em WASM), em memória ou em disco.
// Interface única: get/all/run/insert/exec/tx com placeholders "?".
const toPg = (sql) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
const clean = (p) => p.map((v) => (v === undefined ? null : v));

function adapter(query, execRaw) {
  const a = {
    async all(sql, ...p) { return (await query(toPg(sql), clean(p))).rows; },
    async get(sql, ...p) { return (await a.all(sql, ...p))[0]; },
    async run(sql, ...p) { const r = await query(toPg(sql), clean(p)); return { changes: r.rowCount ?? r.affectedRows ?? 0, rows: r.rows }; },
    // INSERT ... RETURNING id -> id numérico
    async insert(sql, ...p) { const r = await query(toPg(sql) + ' RETURNING id', clean(p)); return Number(r.rows[0].id); },
    exec: execRaw,
  };
  return a;
}

export async function connectDb({ databaseUrl, pgliteDir } = {}) {
  if (databaseUrl) {
    const pg = (await import('pg')).default;
    pg.types.setTypeParser(20, Number);   // bigint -> number (centavos cabem com folga)
    pg.types.setTypeParser(1700, Number); // numeric (SUM) -> number
    const pool = new pg.Pool({ connectionString: databaseUrl, max: Number(process.env.PG_POOL_MAX) || 4, idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000 });
    const q = (text, params) => pool.query(text, params);
    const db = adapter(q, (sql) => pool.query(sql));
    db.tx = async (fn) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(adapter((t, p) => client.query(t, p), (s) => client.query(s)));
        await client.query('COMMIT');
        return out;
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
    };
    db.close = () => pool.end();
    db.kind = 'pg';
    return db;
  }
  const specifier = '@electric-sql/pglite'; // dinâmico: não entra no bundle de produção
  let PGlite;
  try { ({ PGlite } = await import(specifier)); } catch { throw new Error('Defina DATABASE_URL (Postgres/Neon) ou instale @electric-sql/pglite para desenvolvimento local.'); }
  const lite = new PGlite(pgliteDir || undefined, { parsers: { 20: Number, 1700: Number } });
  await lite.waitReady;
  const db = adapter((t, p) => lite.query(t, p), (s) => lite.exec(s));
  db.tx = (fn) => lite.transaction((t) => fn(adapter((q, p) => t.query(q, p), (s) => t.exec(s))));
  db.close = () => lite.close();
  db.kind = 'pglite';
  return db;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS households (
  id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, invite_code TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);
CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pluggy_connections (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  label TEXT NOT NULL, client_id_enc TEXT NOT NULL, client_secret_enc TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'), last_error TEXT
);
CREATE TABLE IF NOT EXISTS pluggy_items (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  connection_id BIGINT NOT NULL REFERENCES pluggy_connections(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL, label TEXT, connector_name TEXT, status TEXT,
  consent_expires_at TEXT, last_sync_at TEXT, last_error TEXT, sync_started_at TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  UNIQUE (household_id, item_id)
);
CREATE TABLE IF NOT EXISTS bank_accounts (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  item_row_id BIGINT NOT NULL REFERENCES pluggy_items(id) ON DELETE CASCADE,
  pluggy_id TEXT NOT NULL, name TEXT, type TEXT, subtype TEXT, number TEXT,
  balance_cents BIGINT, currency TEXT, updated_at TEXT, UNIQUE (household_id, pluggy_id)
);
CREATE TABLE IF NOT EXISTS bank_products (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  item_row_id BIGINT NOT NULL REFERENCES pluggy_items(id) ON DELETE CASCADE,
  pluggy_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT, balance_cents BIGINT, updated_at TEXT,
  UNIQUE (household_id, kind, pluggy_id)
);
CREATE TABLE IF NOT EXISTS bank_bills (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  account_id BIGINT NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
  pluggy_id TEXT NOT NULL, due_date TEXT, total_cents BIGINT, UNIQUE (household_id, pluggy_id)
);
CREATE TABLE IF NOT EXISTS expenses (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  descricao TEXT NOT NULL, valor_cents BIGINT NOT NULL, vencimento TEXT NOT NULL, competencia TEXT NOT NULL,
  categoria TEXT NOT NULL DEFAULT 'Custo Variável', status TEXT NOT NULL DEFAULT 'Em aberto' CHECK (status IN ('Pago','Em aberto')),
  pago_em TEXT, nota TEXT, origem TEXT NOT NULL DEFAULT 'manual',
  bank_tx_id BIGINT, baixa_auto INTEGER NOT NULL DEFAULT 0, external_key TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS ix_exp_h_comp ON expenses(household_id, competencia);
CREATE INDEX IF NOT EXISTS ix_exp_h_venc ON expenses(household_id, vencimento);
CREATE UNIQUE INDEX IF NOT EXISTS ux_exp_ext ON expenses(household_id, external_key) WHERE external_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS incomes (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  descricao TEXT NOT NULL, valor_cents BIGINT NOT NULL, data TEXT NOT NULL, nota TEXT,
  origem TEXT NOT NULL DEFAULT 'manual', bank_tx_id BIGINT,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS ix_inc_h_data ON incomes(household_id, data);
CREATE TABLE IF NOT EXISTS bank_transactions (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  account_id BIGINT NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
  pluggy_id TEXT NOT NULL, data TEXT NOT NULL, descricao TEXT NOT NULL, valor_cents BIGINT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('CREDIT','DEBIT')), categoria_pluggy TEXT, categoria TEXT,
  classe TEXT NOT NULL DEFAULT 'despesa' CHECK (classe IN ('despesa','receita','interna','cartao','ignorada')),
  revisar INTEGER NOT NULL DEFAULT 0, processed INTEGER NOT NULL DEFAULT 0, expense_id BIGINT, income_id BIGINT,
  UNIQUE (household_id, pluggy_id)
);
CREATE INDEX IF NOT EXISTS ix_tx_h_data ON bank_transactions(household_id, data);
CREATE INDEX IF NOT EXISTS ix_tx_h_proc ON bank_transactions(household_id, processed);
CREATE TABLE IF NOT EXISTS regras (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL, categoria TEXT, classe TEXT CHECK (classe IN ('interna','ignorada','despesa','receita')),
  hits INTEGER NOT NULL DEFAULT 0, UNIQUE (household_id, pattern)
);
CREATE TABLE IF NOT EXISTS pessoas_ignoradas (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  nome TEXT NOT NULL, chave TEXT NOT NULL, created_at TEXT, UNIQUE (household_id, chave)
);
CREATE TABLE IF NOT EXISTS debts (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  credor TEXT NOT NULL, origem TEXT, face_cents BIGINT NOT NULL, negociacao_cents BIGINT NOT NULL,
  vencimento TEXT, nota TEXT, quitada INTEGER NOT NULL DEFAULT 0, quitada_em TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);
CREATE TABLE IF NOT EXISTS analyses (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  mes TEXT NOT NULL, pergunta TEXT, texto TEXT NOT NULL, fonte TEXT NOT NULL DEFAULT 'local',
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);
CREATE TABLE IF NOT EXISTS debt_analyses (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  pergunta TEXT, texto TEXT NOT NULL, fonte TEXT NOT NULL DEFAULT 'local',
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);
ALTER TABLE regras ADD COLUMN IF NOT EXISTS modalidade TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS modalidade TEXT;
ALTER TABLE incomes ADD COLUMN IF NOT EXISTS modalidade TEXT;
ALTER TABLE bank_accounts ADD COLUMN IF NOT EXISTS titular TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS titular TEXT;
ALTER TABLE incomes ADD COLUMN IF NOT EXISTS titular TEXT;
ALTER TABLE bank_accounts ADD COLUMN IF NOT EXISTS credit_limit_cents BIGINT;
ALTER TABLE bank_accounts ADD COLUMN IF NOT EXISTS credit_available_cents BIGINT;
ALTER TABLE bank_accounts ADD COLUMN IF NOT EXISTS card_due_date TEXT;
ALTER TABLE bank_accounts ADD COLUMN IF NOT EXISTS card_close_date TEXT;
ALTER TABLE bank_products ADD COLUMN IF NOT EXISTS meta TEXT;
ALTER TABLE bank_products ADD COLUMN IF NOT EXISTS pct_cdi INTEGER;
CREATE TABLE IF NOT EXISTS cofrinho_saldos (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  conta TEXT NOT NULL, saldo_cents BIGINT NOT NULL, data TEXT NOT NULL, UNIQUE (household_id, conta)
);
ALTER TABLE cofrinho_saldos ADD COLUMN IF NOT EXISTS pct_cdi INTEGER;
ALTER TABLE pluggy_items ADD COLUMN IF NOT EXISTS holder_name TEXT;
CREATE TABLE IF NOT EXISTS modalidades_cfg (
  household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE, id TEXT NOT NULL,
  nome TEXT NOT NULL, icone TEXT NOT NULL, cor TEXT NOT NULL, tipo TEXT NOT NULL, custom INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (household_id, id)
);
CREATE TABLE IF NOT EXISTS titular_nomes (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  titular TEXT NOT NULL, nomes TEXT NOT NULL, UNIQUE (household_id, titular)
);
CREATE TABLE IF NOT EXISTS product_history (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  product_id BIGINT NOT NULL REFERENCES bank_products(id) ON DELETE CASCADE, data TEXT NOT NULL, balance_cents BIGINT NOT NULL,
  UNIQUE (product_id, data)
);
CREATE TABLE IF NOT EXISTS audit_log (
  id BIGSERIAL PRIMARY KEY, household_id BIGINT, user_id BIGINT, acao TEXT NOT NULL, detalhe TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);
`;

export const initSchema = (db) => db.exec(SCHEMA);
