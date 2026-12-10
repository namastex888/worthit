import assert from 'node:assert/strict';
import { walk, rows, sql } from '../../support/pr-evidence.mjs';

await walk([1]);
const before = rows();
sql('CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT)');
sql("INSERT INTO meta VALUES ('store_schema_version', '2')");
assert.equal((await walk([1, 2])).calls.length, 16);
assert.deepEqual(rows(), before);
sql('DROP TABLE pr_evidence');
await walk([1]);
assert.deepEqual(sql("SELECT name FROM sqlite_schema WHERE name='pr_evidence'"), []);
