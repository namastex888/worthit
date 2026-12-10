import assert from 'node:assert/strict';
import { walk } from '../../support/pr-evidence.mjs';

const numbers = Array.from({ length: 400 }, (_, i) => i + 1);
async function pass(hits, fetched, left) {
  const { calls, audit, delivery } = await walk(numbers);
  assert.equal(calls.length, 8 * fetched);
  const pulls = calls.flatMap(endpoint => endpoint.match(/\/pulls\/(\d+)$/)?.slice(1).map(Number) || []);
  assert.deepEqual(pulls, numbers.toReversed().slice(hits, hits + fetched));
  assert.equal(delivery.deliveries.filter(d => d.first_pass.state === 'first_try').length, hits + fetched);
  assert.ok(audit.some(([kind, msg]) => kind === 'note' && msg === `delivery metadata: ${hits} records from cache (0 revalidated), ${fetched} from network, ${left} not read (request_budget); used ${calls.length} of 1200 requests (400 in-window PRs)`));
  assert.ok(audit.some(([kind, msg]) => kind === 'write' && msg.includes(`${fetched} written`) && msg.includes('0 removed')));
}
await pass(0, 150, 250);
await pass(150, 150, 100);
await pass(300, 100, 0);
await pass(400, 0, 0);
