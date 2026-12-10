import assert from 'node:assert/strict';
import { walk, rows, sql } from '../../support/pr-evidence.mjs';

await walk([1]);
sql('UPDATE pr_evidence SET ver = 0');
assert.equal((await walk([1])).calls.length, 8);
assert.equal(rows()[0].ver, 1);
assert.equal((await walk([1])).calls.length, 0);
sql('UPDATE pr_evidence SET merged_ms = 0');
const expired = await walk([]);
assert.equal(rows().length, 0);
assert.ok(expired.audit.some(([kind, s]) => kind === 'write' && s.includes('1 removed')));
