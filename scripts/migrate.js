// Uso: npm run migrate -- <arquivo.json> <email-do-usuario>   (importação única da planilha de despesas)
import fs from 'node:fs';
import { createContext } from '../server/context.js';
import { importDespesas } from '../server/migrate.js';

const [file, email] = process.argv.slice(2);
if (!file || !email) { console.error('Uso: npm run migrate -- <arquivo.json> <email>'); process.exit(1); }
const { db } = await createContext();
const u = await db.get('SELECT * FROM users WHERE email = ?', email.toLowerCase());
if (!u) { console.error('Usuário não encontrado. Crie a conta primeiro.'); process.exit(1); }
const out = await importDespesas(db, u.household_id, JSON.parse(fs.readFileSync(file, 'utf8')));
console.log(out.skipped ? out.reason : `${out.imported} lançamentos importados.`);
for (const w of out.warnings) console.log(' aviso:', w);
await db.close();
