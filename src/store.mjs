import './quiet.mjs';
import { createRequire } from 'node:module';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

export function openStore(file, options = {}) {
  const db = new DatabaseSync(file, options);
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

export function storeSchemaVersion(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'meta'").get()) return 0;
  return Number(db.prepare("SELECT v FROM meta WHERE k = 'store_schema_version'").get()?.v || 0);
}
