import fs from 'node:fs';
import path from 'node:path';
import { today } from './util.js';

// Backup consistente via VACUUM INTO, uma vez por dia, mantendo os últimos N.
export function backupDb(db, dataDir, keep = 14) {
  const dir = path.join(dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `cfo-${today()}.db`);
  if (fs.existsSync(file)) return null;
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  fs.chmodSync(file, 0o600);
  const all = fs.readdirSync(dir).filter((f) => /^cfo-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) fs.unlinkSync(path.join(dir, old));
  return file;
}
