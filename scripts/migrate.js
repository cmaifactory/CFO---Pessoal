// Uso: npm run migrate -- <arquivo.json> <email-do-usuario>
// Importa a planilha de despesas (importação única; só com a tabela vazia).
import fs from 'node:fs';
import { loadConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { importDespesas } from '../server/migrate.js';

const [file, email] = process.argv.slice(2);
if (!file || !email) { console.error('Uso: npm run migrate -- <arquivo.json> <email>'); process.exit(1); }
const db = openDb(loadConfig().dbFile);
const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase());
if (!u) { console.error('Usuário não encontrado. Crie a conta primeiro.'); process.exit(1); }
const out = importDespesas(db, u.household_id, JSON.parse(fs.readFileSync(file, 'utf8')));
console.log(out.skipped ? out.reason : `${out.imported} lançamentos importados.`);
for (const w of out.warnings) console.log(' aviso:', w);
