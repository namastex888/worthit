import assert from 'node:assert/strict';
import { walk, rows } from '../../support/pr-evidence.mjs';

await walk([1]);
const before = rows();
process.env.WORTHIT_NO_CACHE = '1';
assert.equal((await walk([1, 2])).calls.length, 16);
assert.deepEqual(rows(), before);
delete process.env.WORTHIT_NO_CACHE;
const off = await walk([1, 2], { enabled: false });
assert.equal(off.records, null);
assert.deepEqual(off.calls, []);
assert.deepEqual(off.audit, []);
assert.deepEqual(rows(), before);
const { runForAgent, run } = await import('../../../src/query.mjs');
assert.equal(run(['sql', 'SELECT number FROM pr_evidence'])[0].number, 1);
assert.ok(run(['schema']).pr_evidence.columns.lineage);
assert.throws(() => runForAgent(['sql', 'SELECT * FROM pr_evidence'], {}), /AI SQL is limited to usage tables/);
