import assert from 'node:assert/strict';
import { scenario } from '../../support/delivery-forges.mjs';
import { openedSignal } from '../../../src/delivery-models.mjs';
import { walk, storeFile } from '../../support/pr-evidence.mjs';

const options = { predecessor: { 2: 1 }, squash: 3 };
const fresh = await walk([1, 2, 3, 4], options);
const hit = await walk([1, 2, 3, 4], options);
assert.equal(hit.calls.length, 0);
assert.deepEqual(hit.delivery, fresh.delivery);
assert.equal(hit.delivery.deliveries.find(d => d.members.length === 2).first_pass.state, 'not_first_try');
assert.ok(hit.delivery.deliveries.some(d => d.first_pass.state === 'first_try' && !d.cost_floor));
assert.ok(hit.delivery.deliveries.some(d => d.first_pass.state === 'unknown' && d.lead_model));

const gitlab = { docs: true, budgets: { storeFile } };
const mr = await scenario('gitlab', gitlab);
const cachedMr = await scenario('gitlab', gitlab);
assert.equal(cachedMr.calls.length, 0);
assert.deepEqual(openedSignal(cachedMr.first), openedSignal(mr.first));
assert.equal(openedSignal(cachedMr.first).state, 'first_try');
