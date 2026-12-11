import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS households (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, invite_code TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pluggy_connections (
  id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  label TEXT NOT NULL, client_id_enc TEXT NOT NULL, client_secret_enc TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), last_error TEXT
);
CREATE TABLE IF NOT EXISTS pluggy_items (
  id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  connection_id INTEGER NOT NULL REFERENCES pluggy_connections(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL, label TEXT, connector_name TEXT, status TEXT,
  consent_expires_at TEXT, last_sync_at TEXT, last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (household_id, item_id)
);
CREATE TABLE IF NOT EXISTS bank_accounts (
  id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  item_row_id INTEGER NOT NULL REFERENCES pluggy_items(id) ON DELETE CASCADE,
  pluggy_id TEXT NOT NULL, name TEXT, type TEXT, subtype TEXT, number TEXT,
  balance_cents INTEGER, currency TEXT, updated_at TEXT,
  UNIQUE (household_id, pluggy_id)
);
CREATE TABLE IF NOT EXISTS bank_products (
  id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  item_row_id INTEGER NOT NULL REFERENCES pluggy_items(id) ON DELETE CASCADE,
  pluggy_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT, balance_cents INTEGER, updated_at TEXT,
  UNIQUE (household_id, kind, pluggy_id)
);
CREATE TABLE IF NOT EXISTS bank_bills (
  id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
  pluggy_id TEXT NOT NULL, due_date TEXT, total_cents INTEGER,
  UNIQUE (household_id, pluggy_id)
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  descricao TEXT NOT NULL, valor_cents INTEGER NOT NULL, vencimento TEXT NOT NULL, competencia TEXT NOT NULL,
  categoria TEXT NOT NULL DEFAULT 'Custo Variável', status TEXT NOT NULL DEFAULT 'Em aberto' CHECK (status IN ('Pago','Em aberto')),
  pago_em TEXT, nota TEXT, origem TEXT NOT NULL DEFAULT 'manual',
  bank_tx_id INTEGER, baixa_auto INTEGER NOT NULL DEFAULT 0, external_key TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_exp_h_comp ON expenses(household_id, competencia);
CREATE INDEX IF NOT EXISTS ix_exp_h_venc ON expenses(household_id, vencimento);
CREATE UNIQUE INDEX IF NOT EXISTS ux_exp_ext ON expenses(household_id, external_key) WHERE external_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS incomes (
  id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  descricao TEXT NOT NULL, valor_cents INTEGER NOT NULL, data TEXT NOT NULL, nota TEXT,
  origem TEXT NOT NULL DEFAULT 'manual', bank_tx_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_inc_h_data ON incomes(household_id, data);

CREATE TABLE IF NOT EXISTS bank_transactions (
  id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
  pluggy_id TEXT NOT NULL, data TEXT NOT NULL, descricao TEXT NOT NULL, valor_cents INTEGER NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('CREDIT','DEBIT')), categoria_pluggy TEXT,
  categoria TEXT, classe TEXT NOT NULL DEFAULT 'despesa' CHECK (classe IN ('despesa','receita','interna','cartao','ignorada')),
  revisar INTEGER NOT NULL DEFAULT 0, processed INTEGER NOT NULL DEFAULT 0,
  expense_id INTEGER, income_id INTEGER,
  UNIQUE (household_id, pluggy_id)
);
CREATE INDEX IF NOT EXISTS ix_tx_h_data ON bank_transactions(household_id, data);

CREATE TABLE IF NOT EXISTS regras (
  id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL, categoria TEXT, classe TEXT CHECK (classe IN ('interna','ignorada','despesa','receita')),
  hits INTEGER NOT NULL DEFAULT 0, UNIQUE (household_id, pattern)
);

CREATE TABLE IF NOT EXISTS debts (
  id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  credor TEXT NOT NULL, origem TEXT, face_cents INTEGER NOT NULL, negociacao_cents INTEGER NOT NULL,
  vencimento TEXT, nota TEXT, quitada INTEGER NOT NULL DEFAULT 0, quitada_em TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS analyses (
  id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  mes TEXT NOT NULL, pergunta TEXT, texto TEXT NOT NULL, fonte TEXT NOT NULL DEFAULT 'local',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS debt_analyses (
  id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  pergunta TEXT, texto TEXT NOT NULL, fonte TEXT NOT NULL DEFAULT 'local',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY, household_id INTEGER, user_id INTEGER, acao TEXT NOT NULL, detalhe TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

export function openDb(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
