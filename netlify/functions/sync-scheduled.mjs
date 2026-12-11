// Agendada (a cada 6 h): sincroniza tudo que está há mais de 24 h sem atualizar. Limite da Netlify p/ agendadas: 30 s.
import { createContext } from '../../server/context.js';

let ctxPromise;
export default async () => {
  try {
    ctxPromise ??= createContext();
    const ctx = await ctxPromise;
    const n = await ctx.syncer.syncDue(24, 15000);
    console.log(`[sync-scheduled] households sincronizados: ${n}`);
  } catch (e) {
    ctxPromise = undefined;
    console.error('[sync-scheduled]', e.message);
  }
};
export const config = { schedule: '0 */6 * * *' };
