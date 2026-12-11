// API (Express) como Netlify Function. /api/* é redirecionado para cá (veja netlify.toml).
import express from 'express';
import serverless from 'serverless-http';
import { createContext } from '../../server/context.js';
import { createApp } from '../../server/app.js';

let cached, ctxRef;
function getHandler() {
  cached ??= createContext().then((ctx) => {
    ctxRef = ctx;
    const wrapper = express();
    // Normaliza o caminho: aceita tanto /.netlify/functions/api/x quanto /api/x -> /api/x
    wrapper.use((req, _res, next) => {
      let u = req.url.replace(/^\/\.netlify\/functions\/api(?=\/|\?|$)/, '');
      if (!/^\/api(\/|\?|$)/.test(u)) u = '/api' + (u.startsWith('/') ? u : '/' + u);
      req.url = u;
      next();
    });
    wrapper.use(createApp(ctx));
    return serverless(wrapper);
  });
  cached.catch(() => { cached = undefined; }); // permite nova tentativa após falha de configuração
  return cached;
}

export const handler = async (event, context) => {
  context.callbackWaitsForEmptyEventLoop = false;
  try {
    return await (await getHandler())(event, context);
  } catch (e) {
    console.error('[api] falha ao iniciar:', e.message);
    return { statusCode: 500, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ erro: 'Configuração do servidor inválida. Verifique as variáveis de ambiente (DATABASE_URL, APP_SECRET).' }) };
  }
};

// Somente para testes: encerra a conexão do banco.
export const __close = async () => { await ctxRef?.db.close(); cached = undefined; };
