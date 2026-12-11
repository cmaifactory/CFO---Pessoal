// Background Function (até 15 min): sincroniza os bancos (em paralelo) e concilia. Disparada pela API com token HMAC.
import { createContext } from '../../server/context.js';
import { verifyJob } from '../../server/jobtoken.js';

let ctxPromise;
export const handler = async (event) => {
  try {
    ctxPromise ??= createContext();
    const ctx = await ctxPromise;
    const { token } = JSON.parse(event.body || '{}');
    const job = verifyJob(ctx.config.key, token);
    if (!job) return { statusCode: 401, body: 'token inválido' };
    const out = await ctx.syncer.runClaimed(job.h, job.ids);
    console.log('[sync-background]', JSON.stringify({ itens: out.itens.length, erros: out.itens.filter((i) => i.erro).length, processadas: out.processadas }));
    return { statusCode: 200, body: 'ok' };
  } catch (e) {
    ctxPromise = undefined;
    console.error('[sync-background]', e.message);
    return { statusCode: 500, body: 'erro' };
  }
};
