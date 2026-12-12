import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function loadConfig(env = process.env) {
  const onNetlify = !!(env.NETLIFY || env.NETLIFY_LOCAL || env.AWS_LAMBDA_FUNCTION_NAME);
  const isProd = env.NODE_ENV === 'production' || (onNetlify && !env.NETLIFY_DEV);
  const dataDir = path.resolve(env.DATA_DIR || 'data');

  let secretText = env.APP_SECRET || '';
  if (!secretText) {
    if (isProd) throw new Error('APP_SECRET é obrigatório em produção (cifra as credenciais da Pluggy).');
    // Desenvolvimento: gera e persiste uma chave local (fora do git).
    fs.mkdirSync(dataDir, { recursive: true });
    const keyFile = path.join(dataDir, 'dev.key');
    if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
    secretText = fs.readFileSync(keyFile, 'utf8').trim();
  } else if (secretText.length < 16) {
    throw new Error('APP_SECRET muito curto (mínimo 16 caracteres).');
  }
  if (isProd && !env.DATABASE_URL) throw new Error('DATABASE_URL (Neon) é obrigatório em produção.');

  return {
    isProd, onNetlify,
    port: Number(env.PORT) || 3000,
    dataDir,
    databaseUrl: env.DATABASE_URL || '',
    pgliteDir: env.DATABASE_URL ? '' : (env.PGLITE_DIR === 'memory' ? '' : (env.PGLITE_DIR || path.join(dataDir, 'pgdata'))),
    key: crypto.createHash('sha256').update(secretText).digest(),
    pluggyConnectUrl: env.PLUGGY_CONNECT_URL || 'https://cdn.pluggy.ai/pluggy-connect/v2.8.0/pluggy-connect.js',
    pluggyBase: (env.PLUGGY_BASE_URL || 'https://api.pluggy.ai').replace(/\/$/, ''),
    anthropicKey: env.ANTHROPIC_API_KEY || '',
    anthropicModel: env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
    anthropicBase: (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, ''),
    signupOpen: env.SIGNUP_OPEN !== 'false',
    maxUsers: Number(env.HOUSEHOLD_MAX_USERS) || 2,
    historyStart: env.HISTORY_START || '2026-01-01',
    // 'background' (Netlify): a sincronização manual dispara a Background Function; 'inline': roda na própria requisição.
    syncMode: env.SYNC_MODE || (onNetlify ? 'background' : 'inline'),
    siteUrl: (env.SITE_URL || env.URL || '').replace(/\/$/, ''),
  };
}
