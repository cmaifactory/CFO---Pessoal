import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { Syncer } from './sync.js';
import { createApp } from './app.js';
import { backupDb } from './backup.js';

const config = loadConfig();
const db = openDb(config.dbFile);
const syncer = new Syncer({ db, config });
const ctx = { db, config, syncer, fetchImpl: fetch };
const app = createApp(ctx);

const server = app.listen(config.port, () => console.log(`CFO Pessoal em http://localhost:${config.port}`));

const HOUR = 3600e3;
setInterval(async () => {
  try { backupDb(db, config.dataDir); } catch (e) { console.error('[backup]', e.message); }
  if (config.autoSync) {
    try { await syncer.syncDue(24); } catch (e) { console.error('[sync]', e.message); }
  }
}, HOUR).unref();
try { backupDb(db, config.dataDir); } catch (e) { console.error('[backup]', e.message); }

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => { db.close(); process.exit(0); }));
