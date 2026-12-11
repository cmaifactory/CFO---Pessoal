import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function loadConfig(env = process.env) {
  const isProd = env.NODE_ENV === 'production';
  const dataDir = path.resolve(env.DATA_DIR || 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  let secretText = env.APP_SECRET || '';
  if (!secretText) {
    if (isProd) throw new Error('APP_SECRET é obrigatório em produção (cifra as credenciais da Pluggy).');
    // Desenvolvimento: gera e persiste uma chave local (fora do git).
    const keyFile = path.join(dataDir, 'dev.key');
    if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
    secretText = fs.readFileSync(keyFile, 'utf8').trim();
  } else if (secretText.length < 16) {
    throw new Error('APP_SECRET muito curto (mínimo 16 caracteres).');
  }

  return {
    isProd,
    port: Number(env.PORT) || 3000,
    dataDir,
    dbFile: env.DB_FILE || path.join(dataDir, 'cfo.db'),
    key: crypto.createHash('sha256').update(secretText).digest(),
    pluggyBase: (env.PLUGGY_BASE_URL || 'https://api.pluggy.ai').replace(/\/$/, ''),
    anthropicKey: env.ANTHROPIC_API_KEY || '',
    anthropicModel: env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
    anthropicBase: (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, ''),
    signupOpen: env.SIGNUP_OPEN !== 'false',
    maxUsers: Number(env.HOUSEHOLD_MAX_USERS) || 2,
    historyStart: env.HISTORY_START || '2026-01-01',
    autoSync: env.AUTO_SYNC !== 'false',
  };
}
