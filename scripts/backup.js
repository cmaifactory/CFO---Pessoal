import { loadConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { backupDb } from '../server/backup.js';
const c = loadConfig();
const f = backupDb(openDb(c.dbFile), c.dataDir);
console.log(f ? `Backup criado: ${f}` : 'Backup de hoje já existe.');
