import { loadConfig } from './config.js';
import { connectDb, initSchema } from './db.js';
import { Syncer } from './sync.js';

export async function createContext(env = process.env, overrides = {}) {
  const config = { ...loadConfig(env), ...overrides.config };
  const db = await connectDb({ databaseUrl: config.databaseUrl, pgliteDir: config.pgliteDir });
  await initSchema(db);
  const fetchImpl = overrides.fetchImpl || fetch;
  const syncer = new Syncer({ db, config, fetchImpl });
  return { db, config, syncer, fetchImpl };
}
