import express from 'express';
import path from 'node:path';
import { HttpError } from './util.js';
import authRoutes, { authMiddleware } from './routes/auth.js';
import insightsRoutes from './routes/insights.js';
import boletosRoutes from './routes/boletos.js';
import financeRoutes from './routes/finance.js';
import bankRoutes from './routes/bank.js';
import consultorRoutes from './routes/consultor.js';
import contaRoutes from './routes/conta.js';

const PUBLIC = path.join(process.cwd(), 'public'); // sem import.meta: o bundle da Netlify é CJS (na Netlify o CDN serve o estático)

// Express 5 encaminha rejeições de handlers async para o handler de erro abaixo.
export function createApp(ctx) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://cdn.pluggy.ai; connect-src 'self' https://*.pluggy.ai; frame-src https://*.pluggy.ai; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (req.path.startsWith('/api')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '2mb' }));

  // Defesa contra CSRF: mutações exigem JSON e, se houver Origin, ele deve ser do próprio host.
  app.use('/api', (req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return next(new HttpError(403, 'Origem não permitida'));
    // Formulários cross-site não conseguem enviar application/json sem preflight (que falha).
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) return next(new HttpError(415, 'Use Content-Type: application/json'));
    req.body ??= {};
    next();
  });
  app.use('/api', authMiddleware(ctx));

  app.get('/api/saude', (_req, res) => res.json({ ok: true }));
  app.use('/api/auth', authRoutes(ctx));
  app.use('/api/bancos', bankRoutes(ctx));
  app.use('/api/consultor', consultorRoutes(ctx));
  app.use('/api/conta', contaRoutes(ctx));
  app.use('/api', insightsRoutes(ctx));
  app.use('/api', boletosRoutes(ctx));
  app.use('/api', financeRoutes(ctx));

  app.use(express.static(PUBLIC, { extensions: ['html'] }));
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Rota não encontrada')));

  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ erro: 'JSON inválido' });
    if (err instanceof HttpError || (err.status && err.status < 500)) return res.status(err.status).json({ erro: err.message }); // mensagens de HttpError são seguras (sem segredos)
    console.error('[erro]', err.message); // nunca registrar corpo/credenciais
    res.status(500).json({ erro: 'Erro interno' });
  });
  return app;
}
