// RFC 0010 delivery 2: projects.delivery.coverage.evidence carries the audit line's counts.
import assert from 'node:assert/strict';
import { walk } from '../../support/pr-evidence.mjs';

const numbers = Array.from({ length: 400 }, (_, i) => i + 1);
const line = /^delivery metadata: (\d+) records from cache \((\d+) revalidated\), (\d+) from network, (\d+) not read \(request_budget\); used (\d+) of (\d+) requests \(\d+ in-window PRs\)$/;
function fromAudit(audit) {
  const notes = audit.filter(([kind, msg]) => kind === 'note' && line.test(msg));
  assert.equal(notes.length, 1, 'one delivery metadata audit line');
  const [from_cache, revalidated, from_network, not_read, requests_used, request_limit] = notes[0][1].match(line).slice(1).map(Number);
  return { from_cache, from_network, revalidated, not_read, requests_used, request_limit };
}
// Fixture (a), runs 1 and 2: 8 requests a PR, so each run proves 150 and leaves the rest unread.
for (const expected of [
  { from_cache: 0, from_network: 150, revalidated: 0, not_read: 250, requests_used: 1200, request_limit: 1200 },
  { from_cache: 150, from_network: 150, revalidated: 0, not_read: 100, requests_used: 1200, request_limit: 1200 },
]) {
  const { audit, delivery } = await walk(numbers);
  assert.deepEqual(fromAudit(audit), expected);
  assert.deepEqual(delivery.coverage.evidence, expected, 'coverage.evidence equals the audit line');
  assert.deepEqual(Object.keys(delivery.coverage.evidence), Object.keys(expected), 'no other field');
  for (const scope of ['models', 'project_models', 'daily']) {
    for (const row of delivery[scope]) assert.equal(Object.hasOwn(row.coverage, 'evidence'), false, 'evidence is global only');
  }
}

// A cut-off walk: the item was read, the commit list was not. It counts in from_network, never not_read.
const cut = await walk([401], { maxRequests: 1 });
assert.deepEqual(cut.delivery.coverage.evidence, { from_cache: 0, from_network: 1, revalidated: 0, not_read: 0, requests_used: 1, request_limit: 1 });
assert.deepEqual(cut.delivery.coverage.evidence, fromAudit(cut.audit));
assert.ok(cut.records[0].reasons.includes('request_budget'));

// WORTHIT_NO_CACHE still walks the forge: real counts, nothing from cache.
process.env.WORTHIT_NO_CACHE = '1';
const uncached = await walk([1, 2]);
delete process.env.WORTHIT_NO_CACHE;
assert.deepEqual(uncached.delivery.coverage.evidence, { from_cache: 0, from_network: 2, revalidated: 0, not_read: 0, requests_used: 16, request_limit: 1200 });
assert.deepEqual(uncached.delivery.coverage.evidence, fromAudit(uncached.audit));

// --git no: no walk, no audit line, and projects.delivery itself is null.
const off = await walk([1], { enabled: false });
assert.equal(off.records, null);
assert.deepEqual(off.audit, []);

// --demo: no walk, so evidence is null.
const { demoData } = await import('../../../src/demo.mjs');
assert.equal(demoData({ git: true }).projects.delivery.coverage.evidence, null);
console.log('pr-evidence-coverage-data: coverage.evidence matches the audit line on runs 1 and 2, cut-off, no-cache and demo cases');
