import assert from 'node:assert/strict';
import { walk, rows } from '../../support/pr-evidence.mjs';

const options = { predecessor: { 3: 1 }, closed: 1, fail: 2, squash: 4 };
const first = await walk([2, 3, 4], options);
assert.ok(first.records.find(r => r.number === 2).reasons.includes('request_failed'));
assert.deepEqual(rows().map(r => r.number), [3, 4]);
const again = await walk([2, 3, 4], options);
assert.deepEqual(again.records.find(r => r.number === 4).reasons, ['rewritten_or_unproven_merge']);
assert.ok(again.calls.some(c => c.endsWith('/pulls/1')));
assert.ok(again.calls.some(c => c.endsWith('/pulls/2')));
assert.ok(!again.calls.some(c => c.endsWith('/pulls/4')));
