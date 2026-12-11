// Servidor local (desenvolvimento / self-host). Em produção na Netlify, veja netlify/functions/.
import { createContext } from './context.js';
import { createApp } from './app.js';

const ctx = await createContext();
const server = createApp(ctx).listen(ctx.config.port, () =>
  console.log(`CFO Pessoal em http://localhost:${ctx.config.port} (banco: ${ctx.db.kind === 'pg' ? 'PostgreSQL' : 'PGlite local em ' + (ctx.config.pgliteDir || 'memória')})`));

// Sincronização automática: a cada hora sincroniza o que estiver há mais de 24 h sem atualizar.
setInterval(() => ctx.syncer.syncDue(24).catch((e) => console.error('[sync]', e.message)), 3600e3).unref();

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(async () => { await ctx.db.close(); process.exit(0); }));
