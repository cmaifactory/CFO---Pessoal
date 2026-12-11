// Cria/atualiza o schema no banco apontado por DATABASE_URL (idempotente). Rodado no build da Netlify.
import { connectDb, initSchema } from '../server/db.js';

if (!process.env.DATABASE_URL) {
  console.log('[db:migrate] DATABASE_URL ausente: nada a fazer (o schema também é criado automaticamente na primeira requisição).');
  process.exit(0);
}
const db = await connectDb({ databaseUrl: process.env.DATABASE_URL });
await initSchema(db);
console.log('[db:migrate] schema OK');
await db.close();
