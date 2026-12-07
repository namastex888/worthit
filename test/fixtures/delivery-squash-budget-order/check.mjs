import assert from 'node:assert/strict';
import test from 'node:test';
import { openedSignal } from '../../../src/delivery-models.mjs';
import { scenario } from '../../support/delivery-forges.mjs';

async function checkBudget(forge, maxRequests) {
  const { records, calls } = await scenario(forge, {
    numbers: [42, 41], squashNumber: 42, budgets: { maxRequests },
  });
  const squash = records.find(r => r.number === 42);
  const merge = records.find(r => r.number === 41);
  const firstPass = openedSignal(merge);
  assert.equal(firstPass.state, 'first_try', firstPass.reason);
  const unknown = openedSignal(squash);
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.reason, 'rewritten_or_unproven_merge');
  assert.ok(!calls.some(c => c.endpoint.includes('/42/commits?')), 'squash commit list was requested');
}

// Two requests for the squash plus the full merge proof, including the empty final pages.
test('GitHub squash leaves nine requests for the merge', () => checkBudget('github', 11));
test('GitLab squash leaves thirteen requests for the merge', () => checkBudget('gitlab', 15));
