import assert from 'node:assert/strict';
import { walk, rows, mergeTime } from '../../support/pr-evidence.mjs';

const original = await walk([1, 2]);
const oldHeads = new Map(original.records.map(r => [r.number, r.head_sha]));
const options = { generation: 3000, discovery: n => mergeTime(n) + 3000, predecessor: { 3: 1 } };
const changed = await walk([2, 3], options);
assert.equal(changed.calls.length, 24);
for (const row of rows()) {
  const record = changed.records.find(r => r.number === row.number);
  assert.equal(row.head_sha, record.head_sha);
  assert.notEqual(row.head_sha, oldHeads.get(row.number));
  assert.equal(row.merged_ms, mergeTime(row.number) + options.generation);
}
assert.ok(changed.audit.some(([, s]) => s.includes('0 records from cache (0 revalidated), 3 from network')));
const next = await walk([2, 3], options);
assert.deepEqual(next.calls, ['repos/example/cache-fixture/pulls/1']);
assert.ok(next.audit.some(([, s]) => s.includes('3 records from cache (1 revalidated), 0 from network')));
