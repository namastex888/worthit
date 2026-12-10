import assert from 'node:assert/strict';
import { walk, rows, sql } from '../../support/pr-evidence.mjs';

await walk([1]);
sql("UPDATE pr_evidence SET lineage = '[]'");
const { calls, delivery } = await walk([1], { maxRequests: 0 });
assert.equal(calls.length, 0);
const [d] = delivery.deliveries;
assert.equal(d.first_pass.state, 'unknown');
assert.equal(d.first_pass.reason, 'request_budget');
assert.equal(d.cost_floor, true);
assert.equal(d.lead_model, null);
assert.ok(d.cost_reasons.includes('metadata_incomplete'));

// A malformed payload misses only its own row. A failed write rolls back the entire batch.
sql("UPDATE pr_evidence SET reasons = 'invalid json'");
const repaired = await walk([1]);
assert.equal(repaired.calls.length, 8);
assert.equal(repaired.delivery.deliveries[0].first_pass.state, 'first_try');
const before = rows();
sql("CREATE TRIGGER stop_insert BEFORE INSERT ON pr_evidence WHEN NEW.number = 2 BEGIN SELECT RAISE(ABORT, 'fixture'); END");
const failedWrite = await walk([1, 2, 3]);
assert.equal(failedWrite.calls.length, 16);
assert.deepEqual(rows(), before);
assert.ok(failedWrite.audit.some(([kind, msg]) => kind === 'note' && msg.includes('cache write failed')));

sql('ALTER TABLE pr_evidence RENAME COLUMN reasons TO broken');
const failedRead = await walk([1]);
assert.equal(failedRead.calls.length, 8);
assert.equal(failedRead.delivery.deliveries[0].first_pass.state, 'first_try');
assert.ok(failedRead.audit.some(([kind, msg]) => kind === 'note' && msg.includes('cache read failed')));
